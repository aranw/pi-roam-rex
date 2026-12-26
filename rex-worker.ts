// One session's worker running in a Rex session, as the server's runner sees it: the link it speaks over the tunnel
// (`worker-tunnel.ts`), the control messages the runner and the worker exchange on the same connection, its start and
// reloads, and how its end counts. It is the Rex counterpart of Pi Roam's local `WorkerProcess`: same messages, same
// numbers in the reports (`WorkerIncarnation`), same kinds of exit (clean, a lost link, a crash), so the rest of Pi
// Roam treats a worker on a Rex host like one forked here.

import {
	ChordError,
	type Context,
	type PluginName,
	reportError,
	type SessionId,
	TellingLink,
} from "@earendil-works/pi-roam/v1";
import {
	type FromWorker,
	type PluginScript,
	type RolloutHost,
	type ServerRuntime,
	type ToWorker,
	uncrossed,
	uncrossedReport,
	workerControl,
	workerMessage,
} from "@earendil-works/pi-roam/v1/server";
import { type TunnelConnection, tunnelLink } from "./worker-tunnel.ts";

/** How long a worker gets to exit once it was asked to stop or its link is gone, before it is killed. */
export const GRACE_MS = 5000;

/** How long a worker may take to be ready before it is killed. */
export const START_MS = 60_000;

/** How a worker's exit ended: asked for (a stop, or leaving idle); a lost link of a running worker; or a crash. */
export type RexExit = { readonly kind: "clean" } | { readonly kind: "lost" | "crash"; readonly reason: string };

/** What the launcher says besides the worker's own control messages: it is here, or the worker exited. */
type RexFrame = {
	readonly rex:
		| { readonly kind: "hello"; readonly pid?: number }
		| { readonly kind: "exit"; readonly code: number | null; readonly signal: string | null };
};

/** What settles a reload: the worker's answer, or its exit. */
type ReloadReply =
	| Extract<FromWorker, { readonly kind: "reloaded" | "reload_failed" | "ending" }>
	| { readonly kind: "exited" };

/** Whether a tunnel control frame is the launcher's own. */
function isRexFrame(message: unknown): message is RexFrame {
	return typeof message === "object" && message !== null && "rex" in message;
}

/** One start's worker, over the tunnel connection its launcher opened. */
export class RexWorker {
	readonly link: TellingLink;
	readonly gone: Promise<RexExit>;
	status: "starting" | "running" | "stopping" = "starting";
	readonly #connection: TunnelConnection;
	readonly #session: SessionId;
	/** Its number in its reports: the server's monotonic clock when it started. */
	readonly #incarnation: number;
	readonly #runtime: ServerRuntime;
	readonly #context: Context;
	readonly #closeBlock: () => void;
	readonly #started = Promise.withResolvers<void>();
	readonly #exited = Promise.withResolvers<RexExit>();
	/** What the launcher said of the worker's exit, once it did. */
	#exitInfo: { readonly code: number | null; readonly signal: string | null } | undefined;
	#exit: RexExit | undefined;
	#cause: string | undefined;
	#outdated = false;
	#locked = false;
	#pid: number | undefined;
	#lost: { readonly by: "server" | "worker"; decided: boolean } | undefined;
	#reloaded: ((reply: ReloadReply) => void) | undefined;
	#reloading: Promise<void>;
	#excluded: readonly PluginName[];
	readonly #startTimer: ReturnType<typeof setTimeout>;
	#grace: ReturnType<typeof setTimeout> | undefined;

	constructor(
		connection: TunnelConnection,
		options: {
			readonly session: SessionId;
			readonly incarnation: number;
			readonly runtime: ServerRuntime;
			readonly context: Context;
			readonly start: Extract<ToWorker, { readonly kind: "start" }>;
			readonly excluded: readonly PluginName[];
			/** Closes the worker's Rex block (called when the worker has to be killed). */
			readonly closeBlock: () => void;
		},
	) {
		this.#connection = connection;
		this.#session = options.session;
		this.#incarnation = options.incarnation;
		this.#runtime = options.runtime;
		this.#context = options.context;
		this.#closeBlock = options.closeBlock;
		this.#excluded = options.excluded;
		this.gone = this.#exited.promise;
		this.link = new TellingLink(tunnelLink(connection), {
			linkLost: () => this.#linkGone("server"),
			linkClosed: () => this.#linkGone("worker"),
		});
		this.#reloading = this.#started.promise;
		connection.onControl((message) => this.#frame(message));
		connection.onClose(() => this.#socketClosed());
		this.#startTimer = setTimeout(() => {
			const within = `did not start within ${START_MS / 1000} s`;
			this.#cause ??= this.#locked
				? within
				: `${within}: the session's previous worker still holds the session's lock (it has not exited)`;
			this.#kill();
		}, START_MS);
		connection.sendControl(workerMessage(options.start));
	}

	/** Whether it exits because the code on disk no longer speaks with this server. */
	get outdated(): boolean {
		return this.#outdated;
	}

	/** Whether it said it holds its session's lock. */
	get locked(): boolean {
		return this.#locked;
	}

	/** The launcher's process id on the Rex target (none before its greeting). */
	get pid(): number | undefined {
		return this.#pid;
	}

	/** Whether its link still lives: started or running, not exited. */
	get alive(): boolean {
		return this.#exit === undefined;
	}

	/**
	 * Asks it to shut down and kills it after the grace; resolves once its exit counts. A stop asked once counts,
	 * whatever ended its link before, so its exit is clean. Once it exited, nothing is left to stop.
	 */
	stop(): Promise<RexExit> {
		if (this.#exit !== undefined || this.status === "stopping") return this.gone;
		this.status = "stopping";
		this.#connection.sendControl(workerMessage({ kind: "shutdown" }));
		this.#grace ??= setTimeout(() => this.#kill(), GRACE_MS);
		return this.gone;
	}

	/**
	 * Ships `scripts` after its start and its outstanding reloads: its report, the error, or stopped/failed once it
	 * exited. `undefined` when it runs them already (this runner keeps no digest bookkeeping: every live worker is
	 * sent the reload).
	 */
	reload(scripts: readonly PluginScript[], excluded: readonly PluginName[]): Promise<RolloutHost | undefined> {
		this.#tell(excluded);
		if (this.#exit !== undefined) return Promise.resolve(this.#entry({ kind: "exited" }));
		const reload = this.#reloading.then(() => this.#turn(scripts));
		this.#reloading = reload.then(() => {});
		return reload;
	}

	/** Tells it the plugins `excluded` when they differ from what it was last told, unless it exited. */
	#tell(excluded: readonly PluginName[]): void {
		const told = this.#excluded;
		if (excluded.length === told.length && excluded.every((name, i) => name === told[i])) return;
		this.#excluded = excluded;
		if (this.#exit === undefined) this.#connection.sendControl(workerMessage({ kind: "excluded", names: excluded }));
	}

	/** A reload's turn: nothing once it exited; otherwise one send at a time. */
	async #turn(scripts: readonly PluginScript[]): Promise<RolloutHost | undefined> {
		if (this.#exit !== undefined) return this.#entry({ kind: "exited" });
		const reply = await new Promise<ReloadReply>((resolve) => {
			this.#reloaded = resolve;
			this.#connection.sendControl(workerMessage({ kind: "reload", scripts }));
		});
		this.#reloaded = undefined;
		return this.#entry(reply);
	}

	/** A reload's result from `reply`. */
	#entry(reply: ReloadReply): RolloutHost {
		const host = this.#session;
		switch (reply.kind) {
			case "reloaded":
				return { kind: "reloaded", host, report: uncrossedReport(reply.report) };
			case "reload_failed":
				return { kind: "failed", host, error: uncrossed(reply.error) };
			case "ending":
				return { kind: "stopped", host };
			case "exited":
				return this.#exit === undefined || this.#exit.kind === "clean"
					? { kind: "stopped", host }
					: {
							kind: "failed",
							host,
							error: new ChordError({ code: "unavailable", message: `rex runner: ${this.#exit.reason}` }),
						};
		}
	}

	/** A control frame from the tunnel: the launcher's own, or the worker's. */
	#frame(message: unknown): void {
		if (isRexFrame(message)) {
			if (message.rex.kind === "hello" && typeof message.rex.pid === "number") this.#pid = message.rex.pid;
			else if (message.rex.kind === "exit") {
				this.#exitInfo = { code: message.rex.code, signal: message.rex.signal };
			}
			return;
		}
		const control = workerControl<FromWorker>(message);
		if (control !== undefined) this.#control(control);
	}

	/** The connection closed: the worker exited (the launcher said how) or the tunnel went away. */
	#socketClosed(): void {
		if (this.#exit !== undefined) return;
		if (this.status === "stopping") {
			this.#finish({ kind: "clean" });
			return;
		}
		if (this.#exitInfo !== undefined) {
			this.#finish(this.#exitOf());
			return;
		}
		if (this.#lost !== undefined) {
			this.#finish(this.#exitOf());
			return;
		}
		// The peer side closed without the launcher's exit frame: a lost link (a starting worker's: a crash).
		if (this.status === "starting") {
			this.#cause ??= "its link was lost (closed by the peer)";
			this.#finish({ kind: "crash", reason: this.#cause });
		} else {
			const reason = "lost its link (closed by the worker)";
			this.#finish({ kind: "lost", reason });
		}
	}

	/** A control message from the worker. */
	#control(message: FromWorker): void {
		switch (message.kind) {
			case "outdated":
				this.#outdated = true;
				this.#cause ??= "can't run: Pi's code on disk changed since this server started; restart Pi";
				return;
			case "locked":
				this.#locked = true;
				return;
			case "ready":
				clearTimeout(this.#startTimer);
				if (this.status === "starting") this.status = "running";
				this.#started.resolve();
				this.#runtime.workerReported(this.#session, {
					kind: "ready",
					incarnation: this.#incarnation,
					report: uncrossedReport(message.report),
				});
				if (message.report.failed.length > 0) {
					reportError(`pi-roam runner: ${this.#session}: plugins failed`, message.report.failed, this.#context);
				}
				return;
			case "closed":
				// It leaves idle: one that then hangs is killed after the grace.
				void this.stop();
				return;
			case "reloaded":
				this.#runtime.workerReported(this.#session, {
					kind: "reloaded",
					incarnation: this.#incarnation,
					report: uncrossedReport(message.report),
				});
				this.#reloaded?.(message);
				return;
			case "reload_failed":
				this.#reloaded?.(message);
				return;
			case "ending":
				this.#reloaded?.(message);
		}
	}

	/** How its exit counts, from what the launcher said and how it ended. */
	#exitOf(): RexExit {
		const info = this.#exitInfo;
		if (this.status === "stopping") {
			// Asked to stop: gone by itself with 0, by a signal, or killed after the grace.
			if (info === undefined || info.code === 0 || info.signal !== null) return { kind: "clean" };
			return { kind: "crash", reason: this.#cause ?? `exited (code ${info.code})` };
		}
		if (this.status === "running" && (info?.code === 0 || this.#lost?.decided === true)) {
			return { kind: "lost", reason: `lost its link (closed by the ${this.#lost?.by ?? "worker"})` };
		}
		const how =
			info === undefined
				? "its link closed"
				: info.signal !== null
					? `exited (${info.signal})`
					: `exited (code ${info.code})`;
		return { kind: "crash", reason: this.#cause ?? how };
	}

	/**
	 * Its link is gone (TellingLink): the server's close is a stop when the context ended, else a lost link decided at
	 * once; the worker's own close is a lost link decided by its exit (or what the launcher told us).
	 */
	#linkGone(by: "server" | "worker"): void {
		if (by === "server" && this.#context.abortSignal?.aborted === true) this.status = "stopping";
		else if (this.status === "running") this.#lost = { by, decided: by === "server" };
		else if (by === "server" && this.status === "starting")
			this.#cause ??= "its link was lost (closed by the server)";
		this.#grace ??= setTimeout(() => {
			if (this.#lost !== undefined) this.#lost.decided = true;
			else if (this.status !== "stopping")
				this.#cause ??= `its link closed and it did not exit within ${GRACE_MS / 1000} s`;
			this.#kill();
		}, GRACE_MS);
	}

	/** Finishes the worker: stops timers, closes the link without telling (its end is told here), reports the exit. */
	#finish(exit: RexExit): void {
		if (this.#exit !== undefined) return;
		this.#exit = exit;
		clearTimeout(this.#startTimer);
		clearTimeout(this.#grace);
		this.link.end();
		this.#closeBlock();
		this.#started.resolve();
		this.#reloaded?.({ kind: "exited" });
		this.#runtime.workerReported(this.#session, { kind: "exited", incarnation: this.#incarnation });
		void this.#runtime.store.settled().then(() => this.#exited.resolve(exit));
	}

	/** Kills it now: the tunnel closes (the launcher lets its worker go) and its Rex block closes. */
	#kill(): void {
		this.#connection.destroy();
		this.#closeBlock();
		if (this.#exit === undefined) {
			// The socket close above delivers the close; if the connection was closed already, finish by what we know.
			queueMicrotask(() => {
				if (this.#exit === undefined) this.#finish(this.#exitOf());
			});
		}
	}
}
