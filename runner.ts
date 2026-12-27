// The Rex side of how session workers run (Pi Roam's `WorkerRunnerWraps`): a session whose location is on a Rex
// machine (a Rex host, or Rex on this machine) has its worker started in a Rex session on that machine, not forked on
// This device. Everything else is the runner's own (`inner`). For a Rex session the wrap starts the worker through
// the relay manager (which puts a relay on the machine), a tunnel connection back from the machine, and a fresh Rex
// session of the worker's own there whose one pane runs `worker-host.mjs` (so the agent shows in Pi Roam and in
// Rex); see `rex-worker.ts` for the worker it becomes and `worker-runtime.ts` for what a remote machine needs. A session that already ran locally stays local,
// and a session whose worker data is on a Rex machine keeps to it, so no transcript is silently left behind.

import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FacetHost } from "@earendil-works/pi-roam/v1";
import {
	type Address,
	ChordError,
	type Context,
	contribute,
	invalid,
	type PiRoamPrincipal,
	type PluginName,
	reportError,
	Session,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import {
	callerKey,
	type PluginScript,
	type RolloutHost,
	ServerRuntime,
	SessionAccess,
	type StartedWorker,
	type ToWorker,
	type WorkerRunner,
	WorkerRunnerWraps,
	type WorkerState,
} from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import type { RexHostId } from "./contract.ts";
import { RexRelays } from "./own.ts";
import type { RexPlacement } from "./placement.ts";
import { rexPlugin } from "./plugin.ts";
import { destroyRexSession, ensureRexSession, hostName, newRexSessionBlock, runInRexBlock } from "./rex-blocks.ts";
import { RexWorker, START_MS } from "./rex-worker.ts";
import { RexStore } from "./store.ts";
import { WorkerForwards } from "./worker-forwards.ts";
import { type TunnelDial, WorkerRuntimes, workerCommand } from "./worker-runtime.ts";
import { type TunnelConnection, WorkerTunnels } from "./worker-tunnel.ts";

/** A session id as the things store makes it (a UUID; a test's short name): one path segment, never `.` or `..`. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** How long after a session recovered from a lost link another one fails it. */
const RECOVERY_MS = 60_000;

/** How long a session's first failure waits before it recovers; each failure in a row doubles it. */
const RETRY_MS = 1_000;

/** The longest a failed session waits before it recovers. */
const RETRY_MAX_MS = 10 * 60_000;

/** How long after a session's last failure the next one counts as the first again. */
const FAILURES_MS = 60 * 60_000;

/** Where a session's worker runs, as the runner reads it from the session's location. */
type RexTargetInfo = { readonly machine: RexHostId; readonly host: string; readonly relayPort: number };

/** What the runner remembers on This device of a session whose worker ran on a Rex target. */
type RexRecord = { readonly machine: RexHostId; readonly host: string; readonly hostDir: string };

/** One session's operations and worker on Rex, as `LocalRunner` keeps its own. */
type Queue = {
	readonly session: SessionId;
	tail: Promise<void>;
	pending: number;
	worker: RexWorker | undefined;
	forking: Promise<RexWorker | undefined> | undefined;
	failed: string | undefined;
	retrying: ReturnType<typeof setTimeout> | undefined;
	failures: { readonly count: number; readonly at: number } | undefined;
	recovered: { readonly at: number; readonly clear: ReturnType<typeof setTimeout> } | undefined;
};

/**
 * The server's Rex worker runner: the wrap contributed to `WorkerRunnerWraps`. One object lives as long as the
 * plugin's server object (the runner it wraps is set on each composition); `close()` stops its workers when the
 * plugin reloads or the server closes.
 */
export class RexRunState implements WorkerRunner {
	readonly #runtime: () => ServerRuntime;
	readonly #placement: RexPlacement;
	#inner: WorkerRunner | undefined;
	readonly #tunnels = new WorkerTunnels();
	readonly #runtimes: WorkerRuntimes;
	readonly #forwards = new WorkerForwards();
	readonly #queues = new Map<SessionId, Queue>();
	#closing = false;

	constructor(runtime: () => ServerRuntime, placement: RexPlacement) {
		this.#runtime = runtime;
		this.#placement = placement;
		this.#runtimes = new WorkerRuntimes(runtime);
	}

	/** The runner beneath this wrap (`LocalRunner`), as the registry composes them. */
	setInner(inner: WorkerRunner): void {
		this.#inner = inner;
	}

	#in(): WorkerRunner {
		if (this.#inner === undefined) throw closed();
		return this.#inner;
	}

	// ---- WorkerRunner ----

	async start(address: Address<typeof Session>, context: Context): Promise<StartedWorker> {
		if (this.#closing) throw closed();
		const { session } = address.params;
		let target: RexTargetInfo | undefined;
		try {
			target = await this.#desired(session, context);
		} catch (error) {
			if (context.abortSignal?.aborted === true || this.#closing) throw error;
			// A session whose location cannot be read right now runs here, as before.
			target = undefined;
		}
		if (this.#closing) throw closed();
		const record = await this.#recordOf(session);
		if (target === undefined) {
			if (record !== undefined) {
				throw new ChordError({
					code: "unavailable",
					message: `rex runner: session ${session}'s worker data is on ${hostName(record.host)}; move its location back there to run it again`,
				});
			}
			return this.#in().start(address, context);
		}
		if (record !== undefined && (record.machine !== target.machine || record.host !== target.host)) {
			throw new ChordError({
				code: "unavailable",
				message: `rex runner: session ${session}'s worker data is on ${hostName(record.host)}; moving a session between machines is not supported yet`,
			});
		}
		if (record === undefined && (await this.#hasLocalData(session))) {
			// A session that ran on This device before this feature keeps its worker and its store here.
			return this.#in().start(address, context);
		}
		const queue = this.#queueOf(session);
		return this.#enqueue(queue, async () => {
			if (queue.worker !== undefined) await queue.worker.gone;
			if (queue.failed !== undefined) {
				throw new ChordError({
					code: "unavailable",
					message: `rex runner: session ${session}: worker ${queue.failed}`,
				});
			}
			const forking = this.#fork(queue, target, context);
			queue.forking = forking.catch(() => undefined);
			try {
				const worker = await forking;
				// The route refused its link (the session was stopped while it started): this worker's stop, no crash.
				return { link: worker.link, refused: () => void worker.stop() };
			} finally {
				queue.forking = undefined;
			}
		});
	}

	async stop(session: SessionId): Promise<void> {
		const queue = this.#queues.get(session);
		if (queue === undefined) return this.#in().stop(session);
		await this.#stopOurs(session, queue);
	}

	retry(session: SessionId): void {
		const queue = this.#queues.get(session);
		if (queue === undefined) {
			this.#in().retry(session);
			return;
		}
		this.#clearFailure(session);
		this.#runtime().sessions.retry(Session({ session }));
	}

	async remove(session: SessionId, context: Context): Promise<void> {
		if (!SESSION_ID.test(session)) throw invalid("args", `rex runner: ${JSON.stringify(session)} is no session id`);
		context.abortSignal?.throwIfAborted();
		const queue = this.#queues.get(session);
		if (queue !== undefined) await this.#stopOurs(session, queue);
		const record = await this.#recordOf(session);
		if (record !== undefined) {
			context.abortSignal?.throwIfAborted();
			await this.#deleteWorkerDir(record, session);
			await rm(this.#recordPath(session), { force: true });
		}
		await this.#in().remove(session, context);
	}

	async stored(context: Context): Promise<readonly SessionId[]> {
		const inner = await this.#in().stored(context);
		const ours = await this.#recordIds();
		return [...new Set([...inner, ...ours])];
	}

	state(): Readonly<Record<SessionId, WorkerState>> {
		const state: Record<SessionId, WorkerState> = { ...this.#in().state() };
		for (const [session, queue] of this.#queues) {
			if (queue.failed !== undefined) {
				state[session] = { status: "failed", reason: queue.failed };
				continue;
			}
			const worker = queue.worker;
			if (worker === undefined) continue;
			const pid = worker.pid ?? 0;
			state[session] =
				worker.status === "starting" && !worker.locked
					? { status: "starting", pid, waiting: "lock" }
					: { status: worker.status, pid };
		}
		return state;
	}

	pids(): readonly number[] {
		// The workers on Rex hosts are not processes of this machine: `pi-roam stop` has nothing to kill here.
		return this.#in().pids();
	}

	async reload(context: Context): Promise<{ readonly hosts: readonly RolloutHost[] }> {
		for (const [session, queue] of this.#queues) {
			if (queue.failed === undefined) continue;
			this.#clearFailure(session);
			this.#runtime().sessions.recover(Session({ session }));
		}
		const scripts = await this.#runtime().workerScripts(context);
		const excluded = this.#runtime().excluded();
		const ours = await Promise.all(
			[...this.#queues.values()].map((queue) => this.#reloadOf(queue, scripts, excluded)),
		);
		const theirs = await this.#in().reload(context);
		return { hosts: [...ours.filter((entry): entry is RolloutHost => entry !== undefined), ...theirs.hosts] };
	}

	/** Stops every worker on Rex, closes the tunnels and forwards. The runner takes no more work. */
	async close(): Promise<void> {
		this.#closing = true;
		for (const queue of this.#queues.values()) {
			clearTimeout(queue.recovered?.clear);
			clearTimeout(queue.retrying);
		}
		await Promise.all(
			[...this.#queues.values()].map(async (queue) => {
				try {
					this.#runtime().sessions.recover(Session({ session: queue.session }));
				} catch {
					// the server is closing: nothing to recover it for
				}
				await queue.worker?.stop().catch(() => {});
			}),
		);
		this.#tunnels.close();
		this.#forwards.close();
	}

	// ---- where a session's worker runs ----

	/** The Rex target the session's location names now; none when it is not on a Rex machine. */
	async #desired(session: SessionId, context: Context): Promise<RexTargetInfo | undefined> {
		const runtime = this.#runtime();
		return runtime.host.root(async (root) => {
			const access = await root.get(SessionAccess, {
				session,
				callerKey: callerKey(root.principal as PiRoamPrincipal),
			});
			try {
				const answer = await until(access.answer, (value) => value !== undefined, root);
				if (answer === null) return undefined;
				const agent = await root.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
				let location: Location | null;
				try {
					location = await until(agent.location, (value) => value !== undefined, root);
				} finally {
					agent.release();
				}
				if (location === null) return undefined;
				// Which machines are Rex machines is what the store knows of them: only they have a configuration.
				const store = await root.get(RexStore, {});
				const config = await store.config({ thing: location.machine as RexHostId }, root);
				if (config.port <= 0) return undefined;
				return { machine: location.machine as RexHostId, host: config.host, relayPort: config.port };
			} finally {
				access.release();
			}
		}, context);
	}

	/** Whether session `session` has worker data on This device from a local worker. */
	async #hasLocalData(session: SessionId): Promise<boolean> {
		try {
			await stat(join(this.#runtime().dataDir, "workers", session));
			return true;
		} catch {
			return false;
		}
	}

	/** Where a session's Rex record is kept on This device. */
	#recordPath(session: SessionId): string {
		return join(this.#runtime().dataDir, "rex", "workers", `${session}.json`);
	}

	/** What This device remembers of session `session`'s Rex worker, if it ran on one. */
	async #recordOf(session: SessionId): Promise<RexRecord | undefined> {
		if (!SESSION_ID.test(session)) return undefined;
		try {
			const parsed = JSON.parse(await readFile(this.#recordPath(session), "utf8")) as Partial<RexRecord>;
			if (
				typeof parsed.machine !== "string" ||
				typeof parsed.host !== "string" ||
				typeof parsed.hostDir !== "string"
			) {
				return undefined;
			}
			return { machine: parsed.machine as RexHostId, host: parsed.host, hostDir: parsed.hostDir };
		} catch {
			return undefined;
		}
	}

	async #remember(session: SessionId, record: RexRecord): Promise<void> {
		const path = this.#recordPath(session);
		await mkdir(join(this.#runtime().dataDir, "rex", "workers"), { recursive: true });
		await writeFile(path, JSON.stringify(record));
	}

	/** The sessions with a Rex record on This device. */
	async #recordIds(): Promise<SessionId[]> {
		try {
			const entries = await readdir(join(this.#runtime().dataDir, "rex", "workers"));
			return entries
				.filter((name) => name.endsWith(".json"))
				.map((name) => name.slice(0, -".json".length))
				.filter((id) => SESSION_ID.test(id)) as SessionId[];
		} catch {
			return [];
		}
	}

	/** Deletes session `session`'s worker folder on the Rex target `record` names. */
	async #deleteWorkerDir(record: RexRecord, session: SessionId): Promise<void> {
		const folder = `${record.hostDir}/workers/${session}`;
		if (record.host === "") {
			await rm(folder, { recursive: true, force: true });
			return;
		}
		const rexSession = await ensureRexSession(record.host);
		const quoted = folder.replaceAll("'", `'\\''`);
		await runInRexBlock(
			record.host,
			rexSession,
			"pi-roam-rex-worker-rm",
			["/bin/sh", "-c", `rm -rf '${quoted}'`],
			60_000,
		);
	}

	// ---- starting a worker on Rex ----

	/** Starts session `queue.session`'s worker on Rex target `target`: relay, tunnel, runtime, block, worker. */
	async #fork(queue: Queue, target: RexTargetInfo, context: Context): Promise<RexWorker> {
		const runtime = this.#runtime();
		const session = queue.session;
		const host = target.host;
		// 1. The relay on the machine (and this server's forward to it) is up, or is put there now.
		await runtime.host.root(async (root) => {
			const relays = await root.get(RexRelays, {});
			await relays.target({ machine: target.machine }, root);
		}, context);
		// 2. The plugin's session on that Rex server, where the runtime's files and forwards go.
		const rexSession = await ensureRexSession(host);
		// 3. What runs the worker there: this machine's own runtime, or the copy on a remote host.
		const wrt = await this.#runtimes.ensure(host, rexSession);
		// 4. The tunnel: one listener here, one token for this start, and a reverse forward for a remote host.
		const port = await this.#tunnels.port();
		if (host !== "") await this.#forwards.ensure(host, rexSession, port);
		const token = randomBytes(24).toString("hex");
		const dial: TunnelDial =
			host === "" ? { kind: "tcp", port } : { kind: "unix", path: `${wrt.hostDir}/worker.sock` };
		const connection = this.#tunnels.expect(token, START_MS, context.abortSignal);
		// 5. What the worker starts with: its own folder on the target, the current scripts and limits, and the session
		// and pane that run the launcher. A failure here leaves the wait for the launcher nothing to wait for.
		let workerSession = "";
		let excluded: readonly PluginName[];
		let start: Extract<ToWorker, { readonly kind: "start" }>;
		try {
			const scripts = await runtime.workerScripts(context);
			if (this.#closing) throw closed();
			excluded = runtime.excluded();
			start = {
				kind: "start",
				session,
				dir: `${wrt.hostDir}/workers/${session}`,
				lock: `pi-roam-session:${wrt.hostDir}/workers/${session}`,
				idleMs: runtime.workerIdleMs,
				codeCache: `${wrt.hostDir}/cache/v8`,
				scripts,
				excluded,
				contracts: runtime.worker.contracts,
			};
			// 6. A fresh Rex session of the worker's own, with one visible pane running the worker's launcher. The
			// short name is the session id's last 8 hex digits: the first 8 are the same for sessions made together.
			const short = session.replaceAll("-", "").slice(-8);
			const sessionLabel = `pi-roam-rex-${short}`;
			const blockLabel = `pi-roam-rex-worker-${short}`;
			const started = await newRexSessionBlock(
				host,
				sessionLabel,
				"agent",
				blockLabel,
				workerCommand(wrt, runtime, dial, token),
			);
			workerSession = started.session;
			// Where this worker runs in Rex, for its own awareness section, its own-pane guard and its program-status
			// reports, and for the workspace's tools: recorded before the launcher connects so a resumed run sees it.
			this.#placement.set(session, {
				machine: target.machine,
				host,
				relayPort: target.relayPort,
				rexSession: started.session,
				rexBlock: started.block,
				sessionLabel,
				blockLabel,
				windowLabel: "agent",
			});
		} catch (error) {
			connection.catch(() => {});
			throw error;
		}
		// 7. The launcher connecting back with its token.
		let tunnel: TunnelConnection;
		try {
			tunnel = await connection;
		} catch (error) {
			if (this.#placement.of(session)?.rexSession === workerSession) this.#placement.clear(session);
			await destroyRexSession(host, workerSession);
			const log = this.#forwards.logOf(host);
			const why = error instanceof Error ? error.message : String(error);
			throw new Error(`${why}${host !== "" && log !== "" ? ` (${log.slice(-400)})` : ""}`);
		}
		// 8. The worker over that tunnel.
		const worker = new RexWorker(tunnel, {
			session,
			incarnation: performance.now(),
			runtime,
			context,
			start,
			excluded,
			closeBlock: () => void destroyRexSession(host, workerSession),
		});
		queue.worker = worker;
		await this.#remember(session, { machine: target.machine, host, hostDir: wrt.hostDir }).catch(() => {});
		void worker.gone.then((exit) => {
			if (queue.worker === worker) {
				queue.worker = undefined;
				if (this.#placement.of(session)?.host === host) this.#placement.clear(session);
			}
			if (exit.kind === "crash") this.#fail(queue, exit.reason, context);
			else if (exit.kind === "lost") this.#lost(queue, exit.reason, context);
			this.#forget(queue);
		});
		return worker;
	}

	// ---- stopping, failing, forgetting (as the local runner keeps them) ----

	/** Stops our worker of `session`: suspends its route, recovers it for the next runner, waits for the exit. */
	async #stopOurs(session: SessionId, queue: Queue): Promise<void> {
		const runtime = this.#runtime();
		runtime.sessions.suspend(Session({ session }));
		runtime.sessions.recover(Session({ session }));
		void queue.worker?.stop();
		await this.#enqueue(queue, async () => void (await queue.worker?.stop()));
	}

	/**
	 * `queue`'s running worker lost its link (`lost` says how) and exited: its session's next start starts again on
	 * Rex, unless it recovered less than a minute ago: a worker that loses every link then fails its session instead
	 * of restarting in a tight loop.
	 */
	#lost(queue: Queue, lost: string, context: Context): void {
		if (this.#closing) return;
		if (queue.recovered !== undefined && performance.now() - queue.recovered.at < RECOVERY_MS) {
			this.#fail(queue, `${lost} again within ${RECOVERY_MS / 1000} s of the last`, context);
			return;
		}
		this.#recovered(queue);
		reportError(
			`pi-roam runner: ${queue.session}: worker`,
			`${lost}; its next start starts again on its Rex host`,
			context,
		);
	}

	/** Fails `queue`'s session for `reason` and arms its recovery after the backoff. */
	#fail(queue: Queue, reason: string, context: Context): void {
		queue.failed = reason;
		reportError(`pi-roam runner: ${queue.session}: worker`, reason, context);
		if (this.#closing) return;
		const now = performance.now();
		const before = queue.failures;
		const count = before !== undefined && now - before.at < FAILURES_MS ? before.count + 1 : 1;
		queue.failures = { count, at: now };
		clearTimeout(queue.retrying);
		queue.retrying = setTimeout(
			() => {
				queue.retrying = undefined;
				if (this.#closing) return;
				queue.failed = undefined;
				this.#recovered(queue);
				this.#runtime().sessions.recover(Session({ session: queue.session }));
			},
			Math.min(RETRY_MS * 2 ** (count - 1), RETRY_MAX_MS),
		);
		queue.retrying.unref?.();
	}

	/** Marks `queue`'s session recovered now: a lost link within the next minute fails it. */
	#recovered(queue: Queue): void {
		clearTimeout(queue.recovered?.clear);
		const clear = setTimeout(() => {
			queue.recovered = undefined;
			this.#forget(queue);
		}, RECOVERY_MS);
		clear.unref?.();
		queue.recovered = { at: performance.now(), clear };
	}

	/** Clears `session`'s failure and its count: its next start starts. */
	#clearFailure(session: SessionId): void {
		const queue = this.#queues.get(session);
		if (queue === undefined) return;
		clearTimeout(queue.retrying);
		queue.retrying = undefined;
		queue.failed = undefined;
		queue.failures = undefined;
		this.#forget(queue);
	}

	/**
	 * Ships `scripts` to `queue`'s worker unless it stops: once a start under way has a worker, and after the
	 * worker's earlier reloads. No result when it has none.
	 */
	async #reloadOf(
		queue: Queue,
		scripts: readonly PluginScript[],
		excluded: readonly PluginName[],
	): Promise<RolloutHost | undefined> {
		const worker = queue.worker ?? (await queue.forking);
		if (worker === undefined || worker.status === "stopping") return undefined;
		return worker.reload(scripts, excluded);
	}

	/** Session `session`'s queue, made by its first use. */
	#queueOf(session: SessionId): Queue {
		let queue = this.#queues.get(session);
		if (queue === undefined) {
			queue = {
				session,
				tail: Promise.resolve(),
				pending: 0,
				worker: undefined,
				forking: undefined,
				failed: undefined,
				retrying: undefined,
				failures: undefined,
				recovered: undefined,
			};
			this.#queues.set(session, queue);
		}
		return queue;
	}

	/** Runs `operation` after the session's earlier ones; the tail keeps only that it ended, never its value. */
	#enqueue<T>(queue: Queue, operation: () => Promise<T>): Promise<T> {
		queue.pending++;
		const run = queue.tail.then(operation);
		const done = (): void => {
			queue.pending--;
			this.#forget(queue);
		};
		queue.tail = run.then(done, done);
		return run;
	}

	/** Forgets `queue` once it has no operation, no worker, no failure and no recovery within the last minute. */
	#forget(queue: Queue): void {
		const { pending, worker, failed, recovered } = queue;
		if (pending > 0 || worker !== undefined || failed !== undefined || recovered !== undefined) return;
		if (this.#queues.get(queue.session) === queue) this.#queues.delete(queue.session);
	}
}

/** What a start rejects with once the runner closes: its holders wait for the next runner. */
function closed(): ChordError {
	return new ChordError({ code: "unavailable", message: "rex runner: closed" });
}

/** Serves the Rex worker runner on `host`: contributes it as a wrap of the runner beneath it. */
export function serveRexRunner(host: FacetHost<PiRoamPrincipal>, placement: RexPlacement): void {
	// A host-lifetime object, so its workers, tunnels and forwards live as long as the plugin and stop with it.
	contribute(host, rexPlugin.id("runner"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const state = new RexRunState(() => runtime.value, placement);
		self.open(
			async () => state,
			(opened) => opened.close(),
		);
		self.contribute(WorkerRunnerWraps, (inner) => {
			state.setInner(inner);
			return state;
		});
	});
}
