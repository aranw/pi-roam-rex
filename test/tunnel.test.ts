// The tunnel between the server and a worker's launcher (`worker-host.mjs`): a token line opens it, the launcher
// forks the entry it is given and carries control messages as JSON frames and link messages as binary frames both
// ways, and its worker's exit reaches the server as an exit frame before the connection closes.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { TellingLink } from "@earendil-works/pi-roam/v1";
import { tunnelLink, WorkerTunnels } from "../worker-tunnel.ts";

const LAUNCHER = fileURLToPath(new URL("../worker-host.mjs", import.meta.url));

let dir: string;
let entry: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), "rex-tunnel-"));
	// A stand-in worker: answers control messages with the same message tagged and echoes bytes back.
	entry = join(dir, "worker.mjs");
	await writeFile(
		entry,
		`process.on("message", (message) => {
			if (message instanceof Uint8Array) return process.send(message);
			process.send({ piRoam: { echo: message.piRoam ?? message } });
			if ((message.piRoam ?? message)?.kind === "leave") process.exit(0);
			if ((message.piRoam ?? message)?.kind === "crash") process.exit(3);
		});
		process.send({ piRoam: { kind: "hello", pid: process.pid } });
		`,
	);
});
after(async () => {
	await rm(dir, { recursive: true, force: true });
});

it("carries control messages and link bytes both ways, then the worker's exit", async () => {
	const tunnels = new WorkerTunnels();
	const port = await tunnels.port();
	const token = "0123456789abcdef0123456789abcdef";
	const waiting = tunnels.expect(token, 10_000);
	const child = spawn(process.execPath, [LAUNCHER, "--entry", entry, "--tcp", `127.0.0.1:${port}`, "--token", token], {
		stdio: "ignore",
	});
	try {
		const connection = await waiting;
		const controls: unknown[] = [];
		const closed = new Promise<void>((resolve) => connection.onClose(() => resolve()));
		connection.onControl((message) => controls.push(message));
		// Link bytes flow through a TellingLink as the worker sees them; its echo comes back the same way.
		const link = new TellingLink(tunnelLink(connection), { linkLost: () => {}, linkClosed: () => {} });
		const got = new Promise<Uint8Array>((resolve) => link.onMessage((bytes) => resolve(bytes)));
		connection.sendControl({ piRoam: { kind: "ping" } });
		link.send(new Uint8Array([1, 2, 3]));
		assert.deepEqual([...(await got)], [1, 2, 3]);
		// Wait for the echo control message.
		for (let i = 0; i < 100 && !controls.some((c) => JSON.stringify(c).includes("ping")); i++) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		assert.ok(
			controls.some((c) => JSON.stringify(c).includes("ping")),
			`controls: ${JSON.stringify(controls)}`,
		);
		// The worker leaving exits cleanly: the launcher says so and closes the tunnel.
		connection.sendControl({ piRoam: { kind: "leave" } });
		await closed;
		const exit = controls.find((c) => (c as { rex?: { kind?: string; code?: number } }).rex?.kind === "exit") as
			| { rex: { code: number | null; signal: string | null } }
			| undefined;
		assert.equal(exit?.rex.code, 0);
	} finally {
		child.kill("SIGKILL");
		tunnels.close();
	}
});

it("refuses a connection without a waiting token", async () => {
	const tunnels = new WorkerTunnels();
	const port = await tunnels.port();
	const child = spawn(
		process.execPath,
		[LAUNCHER, "--entry", entry, "--tcp", `127.0.0.1:${port}`, "--token", "ffffffffffffffffffffffffffffffff"],
		{
			stdio: "ignore",
		},
	);
	try {
		await new Promise((resolve) => setTimeout(resolve, 800));
		// The launcher keeps trying (its token is never expected), so nothing of it reached a worker.
		const closed = new Promise<void>((resolve) =>
			tunnels.expect("eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", 150, undefined).catch(() => resolve()),
		);
		await closed;
	} finally {
		child.kill("SIGKILL");
		tunnels.close();
	}
});
