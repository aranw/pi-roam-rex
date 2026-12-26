// The server's relays to Rex hosts. For each Rex host thing used, the server keeps one `rex -S <host> forward new -L`
// process (a loopback port here, carried by Rex to the relay's port on the host) and, when the host has none yet, puts
// `rex-relay` and the `pi-env` daemon in `~/.local/share/pi-roam-rex` there and starts the relay in a detached terminal
// block of the plugin's own session ("pi-roam-rex"). A pi-env connection opened through the forward reaches a fresh
// `pi-env serve --token <token>` on the host, started by the relay; see `transport.ts`.

import { type ChildProcess, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import { connect, createServer } from "node:net";
import { pluginFile } from "@earendil-works/chord/plugins";
import type { Ctx, FacetHost, PiRoamPrincipal, Reference } from "@earendil-works/pi-roam/v1";
import { piEnvDaemons } from "@earendil-works/pi-roam/v1/server";
import type { RexHostId } from "./contract.ts";
import { HOST_DIR, REX_SESSION_LABEL, RexRelays, type RexTarget } from "./own.ts";
import { parseRexJson, rexBin, rexOn } from "./rex.ts";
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

/** Sleeps `ms`. */
function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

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
	readonly #entries = new Map<RexHostId, Entry>();
	readonly #starting = new Map<RexHostId, Promise<Entry>>();
	#closed = false;

	constructor(store: Store) {
		this.#store = store;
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
		if (config.host === "") throw new Error("aranw.rex: this Rex host has no host label");
		let remote = config.port;
		if (remote <= 0) {
			remote = randomInt(42_000, 60_000);
			await this.#store.set({ thing: machine, config: { host: config.host, port: remote } }, ctx);
		}
		const session = await this.#session(config.host);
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
					`the forward to ${config.host} did not come up${entry.log.trim() === "" ? "" : `: ${entry.log.trim().slice(-600)}`}`,
				);
			}
			if (!(await ping(local))) {
				await this.#deploy(config.host, session, remote);
				const answering = await waitFor(() => ping(local), 15_000);
				if (!answering) {
					throw new Error(
						`the relay on ${config.host} did not answer${entry.log.trim() === "" ? "" : `: ${entry.log.trim().slice(-600)}`}`,
					);
				}
			}
			return entry;
		} catch (error) {
			stopForward(forward);
			throw error;
		}
	}

	/** The id of the plugin's session on Rex host `host`, made there when it has none. */
	async #session(host: string): Promise<string> {
		const listed = await rexOn(host, ["ls", "--json"], { timeoutMs: 15_000 });
		const sessions = parseRexJson<{ sessions?: { session_id: string; label?: string }[] }>(
			listed,
			`listing the sessions on ${host}`,
		);
		const found = (sessions.sessions ?? []).find((session) => session.label === REX_SESSION_LABEL);
		if (found !== undefined) return found.session_id;
		const made = await rexOn(host, ["api", "call", "session.create", JSON.stringify({ label: REX_SESSION_LABEL })], {
			timeoutMs: 15_000,
		});
		const { session_id } = parseRexJson<{ session_id?: string }>(made, `making the plugin's session on ${host}`);
		if (session_id === undefined) throw new Error(`aranw.rex: ${host} made no session for the plugin`);
		return session_id;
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
		await this.#run(host, session, "pi-roam-rex-mkdir", ["/bin/sh", "-c", `mkdir -p "$HOME/${HOST_DIR}"`]);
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
		const command = `exec "$HOME/${HOST_DIR}/rex-relay" --port ${port} --daemon "$HOME/${HOST_DIR}/pi-env"`;
		await this.#newBlock(host, session, RELAY_LABEL, ["/bin/sh", "-c", command], true);
	}

	/** Runs a command in a detached block of `session` and waits for its exit; answers its exit code. */
	async #run(host: string, session: string, label: string, command: string[]): Promise<void> {
		const block = await this.#newBlock(host, session, label, command, false);
		let code: number | null = null;
		try {
			const until = Date.now() + 20_000;
			while (Date.now() < until && code === null) {
				const asked = await rexOn(host, ["block", "call", "-s", session, "-b", block, "process"], {
					timeoutMs: 8000,
				});
				if (asked.ok) {
					try {
						const parsed = JSON.parse(asked.stdout) as { last_exit?: { exit_code?: number } | null };
						if (
							parsed.last_exit !== null &&
							parsed.last_exit !== undefined &&
							typeof parsed.last_exit.exit_code === "number"
						) {
							code = parsed.last_exit.exit_code;
						}
					} catch {
						// not JSON yet; ask again
					}
				}
				if (code === null) await sleep(POLL_MS);
			}
		} finally {
			await rexOn(host, ["api", "call", "-s", session, "block.close", JSON.stringify({ block_id: block })], {
				timeoutMs: 8000,
			});
		}
		if (code !== 0) throw new Error(`${label} on ${host} failed (exit ${code ?? "unknown"})`);
	}

	/** A detached terminal block in `session` on `host` running `command`; answers its id. */
	async #newBlock(host: string, session: string, label: string, command: string[], closes: boolean): Promise<string> {
		const args = {
			flavor: "com.superlogical.terminal.shell",
			label,
			options: { shell: "none", command, exit: { on_completion: closes } },
		};
		const made = await rexOn(host, ["api", "call", "-s", session, "session.new_block", JSON.stringify(args)], {
			timeoutMs: 15_000,
		});
		const { block_id } = parseRexJson<{ block_id?: string | null }>(made, `starting ${label} on ${host}`);
		if (block_id === null || block_id === undefined) throw new Error(`aranw.rex: ${host} made no block for ${label}`);
		return block_id;
	}
}

/** Serves `RexRelays` on `host`: the server's relay manager. */
export function serveRelays(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(RexRelays, (_params, self) => {
		const store = self.get(RexStore, {});
		const manager = self.open(
			async () => new RelayManager(store),
			(opened) => opened.close(),
		);
		return {
			target: ({ machine }, ctx) => manager.value.ensure(machine, ctx),
			forget: async ({ machine }) => {
				manager.value.forget(machine);
				return null;
			},
		};
	});
}
