// The server's relays to Rex hosts. For each Rex host thing used, the server keeps one `rex -S <host> forward new -L`
// process (a loopback port here, carried by Rex to the relay's port on the host) and, when the host has none yet, puts
// `rex-relay` and the `pi-env` daemon in `~/.local/share/pi-roam-rex` there and starts the relay in a detached terminal
// block of the plugin's own session ("pi-roam-rex"). A pi-env connection opened through the forward reaches a fresh
// `pi-env serve --token <token>` on the host, started by the relay; see `transport.ts`.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect, createServer } from "node:net";
import { pluginFile } from "@earendil-works/chord/plugins";
import type { Ctx, FacetHost, PiRoamPrincipal, Reference, SessionId } from "@earendil-works/pi-roam/v1";
import { piEnvDaemons } from "@earendil-works/pi-roam/v1/server";
import type { RexHostId } from "./contract.ts";
import { HOST_DIR, RexRelays, type RexTarget } from "./own.ts";
import type { RexPlacement } from "./placement.ts";
import { parseRexJson, rexBin, rexOn } from "./rex.ts";
import { ensureRexSession, hostName, newRexBlock, runInRexBlock, sleep } from "./rex-blocks.ts";
import { RexStore } from "./store.ts";

/** The server's store reference, as the relay manager reads and writes hosts. */
type Store = Reference<typeof RexStore>;

/** One Rex host's forward, kept while it works. */
type Entry = {
	readonly host: string;
	readonly remote: number;
	readonly local: number;
	readonly forward: ChildProcess;
	/** The forward's last diagnostic lines, for problem details. */
	log: string;
};

/** The label of the relay's terminal block on a Rex host. */
const RELAY_LABEL = "pi-roam-rex-relay";

/** Every wait's step. */
const POLL_MS = 150;

/** Whether `child` still runs. */
function alive(child: ChildProcess): boolean {
	return child.exitCode === null && child.signalCode === null;
}

/** A free loopback TCP port on this machine. */
function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address !== null ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

/** Whether the forward at `port` accepts a connection. */
function reachable(port: number, timeoutMs = 1200): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = connect(port, "127.0.0.1");
		let done = false;
		const end = (value: boolean) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			socket.destroy();
			resolve(value);
		};
		const timer = setTimeout(() => end(false), timeoutMs);
		socket.on("connect", () => end(true));
		socket.on("error", () => end(false));
	});
}

/** Whether the relay behind the forward at `port` answers its health check. */
function ping(port: number, timeoutMs = 1500): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = connect(port, "127.0.0.1");
		let answer = "";
		let done = false;
		const end = (value: boolean) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			socket.destroy();
			resolve(value);
		};
		const timer = setTimeout(() => end(false), timeoutMs);
		socket.on("connect", () => socket.write("PING\n"));
		socket.on("data", (chunk: Buffer) => {
			answer += chunk.toString("latin1");
			if (answer.includes("PONG")) end(true);
		});
		socket.on("error", () => end(false));
		socket.on("close", () => end(answer.includes("PONG")));
	});
}

/** Waits until `check` answers true, or `timeoutMs` passes; answers whether it did. */
async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
	const until = Date.now() + timeoutMs;
	for (;;) {
		if (await check()) return true;
		if (Date.now() >= until) return false;
		await sleep(POLL_MS);
	}
}

/** Stops a forward process: interrupted, so it closes its blocks; killed if it lingers. */
function stopForward(forward: ChildProcess): void {
	if (!alive(forward)) return;
	forward.kill("SIGINT");
	const timer = setTimeout(() => {
		if (alive(forward)) forward.kill("SIGKILL");
	}, 1500);
	timer.unref?.();
}

/** The server's relays to the Rex hosts in use, and their forwards. */
export class RelayManager {
	readonly #store: Store;
	readonly #placement: RexPlacement;
	readonly #entries = new Map<RexHostId, Entry>();
	readonly #starting = new Map<RexHostId, Promise<Entry>>();
	#closed = false;

	constructor(store: Store, placement: RexPlacement) {
		this.#store = store;
		this.#placement = placement;
	}

	/** Ends every forward. The manager takes no more work. */
	close(): void {
		this.#closed = true;
		for (const entry of this.#entries.values()) stopForward(entry.forward);
		this.#entries.clear();
	}

	/** Stops host `machine`'s forward (its thing is gone). */
	forget(machine: RexHostId): void {
		const entry = this.#entries.get(machine);
		if (entry !== undefined) {
			stopForward(entry.forward);
			this.#entries.delete(machine);
		}
	}

	/** Host `machine`'s target: its relay up and its forward listening; answers the forward's local port. */
	async ensure(machine: RexHostId, ctx: Ctx<PiRoamPrincipal>): Promise<RexTarget> {
		if (this.#closed) throw new Error("aranw.rex: the plugin is stopping");
		const entry = await this.#entry(machine, ctx);
		return { port: entry.local };
	}

	/**
	 * Host `machine`'s target for session `session`'s worker: the same as `ensure`, unless that worker runs on
	 * this machine, in which case it is answered the relay's own port on its host (reachable from the worker there
	 * directly), not this server's local forward.
	 */
	async workerTarget(machine: RexHostId, session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<RexTarget> {
		const target = await this.ensure(machine, ctx);
		const where = this.#placement.of(session);
		return where !== undefined && where.machine === machine ? { port: where.relayPort } : target;
	}

	/** Host `machine`'s working entry: the kept one while it answers, else a new one. One start at a time. */
	#entry(machine: RexHostId, ctx: Ctx<PiRoamPrincipal>): Promise<Entry> {
		const starting = this.#starting.get(machine);
		if (starting !== undefined) return starting;
		const promise = this.#resolve(machine, ctx).finally(() => this.#starting.delete(machine));
		this.#starting.set(machine, promise);
		return promise;
	}

	async #resolve(machine: RexHostId, ctx: Ctx<PiRoamPrincipal>): Promise<Entry> {
		const existing = this.#entries.get(machine);
		if (existing !== undefined) {
			if (alive(existing.forward) && (await ping(existing.local))) return existing;
			this.forget(machine);
		}
		const entry = await this.#start(machine, ctx);
		this.#entries.set(machine, entry);
		return entry;
	}

	async #start(machine: RexHostId, ctx: Ctx<PiRoamPrincipal>): Promise<Entry> {
		const config = await this.#store.config({ thing: machine }, ctx);
		if (config.port <= 0) throw new Error("aranw.rex: this Rex machine has no configuration");
		const remote = config.port;
		const session = await ensureRexSession(config.host);
		// A forward an earlier life left behind, nothing carrying it, would hold the block: close those first.
		await rexOn(config.host, ["forward", "close", "--orphaned", "-s", session], { timeoutMs: 10_000 });
		const local = await freePort();
		const forward = spawn(
			rexBin(),
			["-S", config.host, "forward", "new", "-s", session, "-L", `127.0.0.1:${local}:127.0.0.1:${remote}`, "-v"],
			{ stdio: ["ignore", "ignore", "pipe"] },
		);
		const entry: Entry = { host: config.host, remote, local, forward, log: "" };
		forward.stderr?.setEncoding("utf8");
		forward.stderr?.on("data", (chunk: string) => {
			entry.log = (entry.log + chunk).slice(-4000);
		});
		forward.on("error", (error) => {
			entry.log = `${entry.log}\n${error.message}`.slice(-4000);
		});
		try {
			const listening = await waitFor(async () => (alive(forward) ? reachable(local) : false), 10_000);
			if (!listening) {
				throw new Error(
					`the forward to ${hostName(config.host)} did not come up${entry.log.trim() === "" ? "" : `: ${entry.log.trim().slice(-600)}`}`,
				);
			}
			if (!(await ping(local))) {
				await this.#deploy(config.host, session, remote);
				const answering = await waitFor(() => ping(local), 15_000);
				if (!answering) {
					throw new Error(
						`the relay on ${hostName(config.host)} did not answer${entry.log.trim() === "" ? "" : `: ${entry.log.trim().slice(-600)}`}`,
					);
				}
			}
			return entry;
		} catch (error) {
			stopForward(forward);
			throw error;
		}
	}

	/** Puts `rex-relay` and `pi-env` on Rex host `host` and starts the relay on `port`, detached. */
	async #deploy(host: string, session: string, port: number): Promise<void> {
		const version = await rexOn(host, ["api", "call", "server.version"], { timeoutMs: 15_000 });
		const { platform } = parseRexJson<{ platform?: string }>(version, `reading ${host}'s platform`);
		const match = /^(linux|darwin)_(amd64|arm64)$/.exec(platform ?? "");
		if (match === null) {
			throw new Error(
				`this Rex host runs ${platform ?? "an unknown system"}: only linux and macOS on amd64 or arm64 are supported so far`,
			);
		}
		const system = match[1] as "linux" | "darwin";
		const goArch = match[2] as "amd64" | "arm64";
		const daemon = piEnvDaemons().for({ platform: system, arch: goArch === "amd64" ? "x64" : "arm64" });
		if (daemon === undefined || !existsSync(daemon)) {
			throw new Error(`this Pi has no pi-env daemon for ${system} ${goArch}`);
		}
		const relay = pluginFile(`bin/rex-relay-${system}-${goArch}`);
		if (!existsSync(relay)) {
			throw new Error(
				`this copy of the plugin has no helper for ${system} ${goArch} (bin/rex-relay-${system}-${goArch})`,
			);
		}
		// The folder for the helper and the daemon, made in a detached block that we wait for.
		await runInRexBlock(host, session, "pi-roam-rex-mkdir", ["/bin/sh", "-c", `mkdir -p "$HOME/${HOST_DIR}"`]);
		for (const [local, name] of [
			[relay, "rex-relay"],
			[daemon, "pi-env"],
		] as const) {
			const copied = await rexOn(host, ["cp", "-s", session, local, `:${HOST_DIR}/${name}`], { timeoutMs: 120_000 });
			if (!copied.ok) {
				throw new Error(
					`copying ${name} to ${host} failed: ${copied.error ?? (copied.stderr.trim() || `rex exited with ${copied.code}`)}`,
				);
			}
		}
		// Through the account's login shell: the relay and the pi-env it starts give every worker's bash tool their
		// environment, and that should be the person's own PATH (node, npm, rex, ...), not Rex's bare one. REX_BLOCK
		// goes: it names this relay block, and a `rex` command in a worker's bash that inherits it takes the plugin's
		// session as its context (a block in another session is then "not found").
		const command = `unset REX_BLOCK; exec "$HOME/${HOST_DIR}/rex-relay" --port ${port} --daemon "$HOME/${HOST_DIR}/pi-env"`;
		await newRexBlock(host, session, RELAY_LABEL, ["/bin/sh", "-c", command], true, true);
	}
}

/** Serves `RexRelays` on `host`: the server's relay manager. */
export function serveRelays(host: FacetHost<PiRoamPrincipal>, placement: RexPlacement): void {
	host.serve(RexRelays, (_params, self) => {
		const store = self.get(RexStore, {});
		const manager = self.open(
			async () => new RelayManager(store, placement),
			(opened) => opened.close(),
		);
		return {
			target: ({ machine }, ctx) => manager.value.ensure(machine, ctx),
			workerTarget: ({ machine, session }, ctx) => manager.value.workerTarget(machine, session, ctx),
			forget: async ({ machine }) => {
				manager.value.forget(machine);
				return null;
			},
		};
	});
}
