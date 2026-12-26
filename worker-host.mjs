#!/usr/bin/env node
// The launcher of a session's worker inside a Rex session. It runs on the Rex target (this machine or a remote
// host), opens the first connection it can to the Pi Roam server, forks Pi Roam's own worker entry with an IPC
// channel to it, and carries messages both ways: the worker's link messages as binary frames, the runner's control
// messages (its start, reloads, shutdown and the worker's reports) as JSON frames. When either end of its child's
// life ends it tells the server (an exit frame) and lets the child go, so a Rex block never outlives its worker.
//
// Framing on the connection, after the token line: one byte (0 JSON, 1 binary), four bytes big-endian length, that
// many bytes. The server side is `worker-tunnel.ts`; keep the two in step.

import { fork } from "node:child_process";
import { connect } from "node:net";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	options: {
		entry: { type: "string" },
		tcp: { type: "string" },
		unix: { type: "string" },
		token: { type: "string" },
		"exec-arg": { type: "string", multiple: true },
	},
});

const log = (message) => process.stderr.write(`rex-worker: ${message}\n`);
const entry = values.entry;
const token = values.token;
if (entry === undefined || token === undefined || (values.tcp === undefined) === (values.unix === undefined)) {
	log("usage: worker-host.mjs --entry <file> (--tcp <host:port> | --unix <path>) --token <hex>");
	process.exit(64);
}
const execArgv = values["exec-arg"] ?? [];

// The worker itself: Pi Roam's worker entry, forked with an IPC channel as the local runner forks it.
const child = fork(entry, [], {
	execArgv,
	serialization: "advanced",
	stdio: ["ignore", "inherit", "inherit", "ipc"],
});
let childGone = false;
let childCode = null;
let exiting = false;

child.on("error", (error) => {
	log(`could not fork the worker: ${error.message}`);
	process.exit(1);
});

// Frames out.
let socket;
const sendFrame = (type, payload) => {
	if (socket === undefined || socket.destroyed) return;
	const header = Buffer.alloc(5);
	header[0] = type;
	header.writeUInt32BE(payload.length, 1);
	socket.write(header);
	socket.write(payload);
};
const sendControl = (message) => sendFrame(0, Buffer.from(JSON.stringify(message)));
const sendBinary = (bytes) => sendFrame(1, Buffer.from(bytes));

child.on("message", (message) => {
	if (message instanceof Uint8Array) sendBinary(message);
	else sendControl(message);
});

child.on("exit", (code, signal) => {
	childGone = true;
	childCode = code;
	sendControl({ rex: { kind: "exit", code, signal } });
	finish(code ?? 1);
});

/** Closes the connection and exits once the exit frame had a moment to leave. */
function finish(code) {
	if (exiting) return;
	exiting = true;
	const exit = () => process.exit(code);
	if (socket === undefined || socket.destroyed) return exit();
	socket.end(() => {
		socket.destroy();
		exit();
	});
	setTimeout(() => {
		socket.destroy();
		exit();
	}, 300).unref();
}

/** The child is asked to go: its own shutdown, then killed if it lingers. */
function stopChild() {
	if (childGone) return;
	try {
		child.kill("SIGTERM");
	} catch {}
	setTimeout(() => {
		if (!childGone) {
			try {
				child.kill("SIGKILL");
			} catch {}
			if (!exiting) finish(childCode ?? 1);
		}
	}, 3000).unref();
}

// Frames in.
let buffered = Buffer.alloc(0);
const onFrame = (type, payload) => {
	if (type === 1) {
		if (child.connected) child.send(new Uint8Array(payload));
		return;
	}
	let message;
	try {
		message = JSON.parse(payload.toString("utf8"));
	} catch {
		log("ignored a control frame that was not JSON");
		return;
	}
	if (message !== null && typeof message === "object" && "rex" in message) return;
	if (child.connected) child.send(message);
};

const onData = (chunk) => {
	buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
	while (buffered.length >= 5) {
		const type = buffered[0];
		const length = buffered.readUInt32BE(1);
		if (buffered.length < 5 + length) return;
		const payload = buffered.subarray(5, 5 + length);
		buffered = buffered.subarray(5 + length);
		onFrame(type, payload);
	}
};

// Connecting: the server may not have its forward ready for a moment after it starts us, so try again for a while.
const deadline = Date.now() + 20_000;
function attempt() {
	const options = values.unix !== undefined ? { path: values.unix } : {};
	if (values.tcp !== undefined) {
		const colon = values.tcp.lastIndexOf(":");
		options.host = values.tcp.slice(0, colon);
		options.port = Number(values.tcp.slice(colon + 1));
	}
	const candidate = connect(options);
	let settled = false;
	candidate.once("connect", () => {
		settled = true;
		socket = candidate;
		socket.setNoDelay(true);
		socket.on("data", onData);
		socket.on("error", () => {});
		socket.on("close", () => {
			// The server let go: the worker's link is gone, so it shuts down and exits; this launcher follows it.
			stopChild();
			setTimeout(() => finish(childCode ?? 1), childGone ? 0 : 3500).unref();
		});
		socket.write(`${token}\n`);
		sendControl({ rex: { kind: "hello", pid: process.pid } });
	});
	candidate.once("error", () => {
		if (settled) return;
		candidate.destroy();
		if (Date.now() >= deadline) {
			log("could not reach the Pi Roam server");
			stopChild();
			finish(69);
			return;
		}
		setTimeout(attempt, 200);
	});
}
attempt();

for (const signal of ["SIGTERM", "SIGINT"]) {
	process.once(signal, () => {
		stopChild();
	});
}
process.on("uncaughtException", (error) => {
	log(`launcher failed: ${error?.stack ?? error}`);
	stopChild();
	finish(1);
});
