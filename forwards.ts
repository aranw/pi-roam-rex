// The server's detached `rex forward new|open|share` runs and forward listing, shared by the agents' Rex tools and the
// pi.ports carrier. A detached run is a `rex` child in its own process group with its output in a log file: it outlives
// the tool call (and a plugin reload) because the tunnel block it keeps in Rex carries the forward until closed. An
// outcome is evidence-based: ready only when `rex forward ls --json` shows the new active forward(s) (and the child is
// still alive), failed when the child exits (with the log tail), uncertain when the bounded wait runs out.

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChordError } from "@earendil-works/pi-roam/v1";
import { type RexResult, rexBin, rexOn } from "./rex.ts";
import { hostName, POLL_MS, sleep } from "./rex-blocks.ts";
import { forwardOutputLines, forwardPollOutcome, forwardRowsOf, forwardUrlFor, type RawForward } from "./rex-parse.ts";

/** How long a detached forward may take to show itself active in `rex forward ls`. */
export const FORWARD_READY_TIMEOUT_MS = 15_000;

/** The most characters of a forward's log kept in an error or uncertain answer. */
const LOG_TAIL_MAX = 1600;

/** A `rex` result's words for an error. */
function detailOf(result: RexResult): string {
	return (
		result.error ?? (result.stderr.trim() || result.stdout.trim().slice(0, 400) || `rex exited with ${result.code}`)
	);
}

/** Lists the forwards of session `session` on `host`, or of every session when it is left out. */
export async function listForwards(
	host: string,
	session?: string,
): Promise<{ readonly forwards: RawForward[]; readonly warning?: string }> {
	const argv = ["forward", "ls", "--json", ...(session === undefined ? ["-A"] : ["-s", session])];
	const result = await rexOn(host, argv, { timeoutMs: 20_000 });
	let parsed: unknown;
	try {
		parsed = JSON.parse(result.stdout);
	} catch {
		if (!result.ok) {
			throw new ChordError({
				code: "unavailable",
				message: `rex: listing forwards on ${hostName(host)}: ${detailOf(result)}`,
			});
		}
		throw new ChordError({
			code: "unavailable",
			message: `rex: listing forwards on ${hostName(host)}: rex answered something that is not JSON: ${result.stdout.slice(0, 200)}`,
		});
	}
	const forwards = forwardRowsOf(parsed, session);
	const warning = result.stderr.trim();
	return { forwards, ...(warning === "" ? {} : { warning }) };
}

/** Closes forwards `rows` on `host`, grouped by the session each lives in; quietly (best effort). */
export async function closeForwardRows(host: string, rows: readonly RawForward[]): Promise<void> {
	const bySession = new Map<string, string[]>();
	for (const row of rows) {
		if (row.session === "") continue;
		const list = bySession.get(row.session) ?? [];
		if (!list.includes(row.forward)) list.push(row.forward);
		bySession.set(row.session, list);
	}
	for (const [session, ids] of bySession) {
		await rexOn(host, ["forward", "close", "-s", session, ...ids], { timeoutMs: 15_000 });
	}
}

/** The last characters of a log file, trimmed; none when it cannot be read. */
export function forwardLogTail(path: string, max = LOG_TAIL_MAX): string {
	try {
		const content = readFileSync(path, "utf8");
		return content.slice(-max).trim();
	} catch {
		return "";
	}
}

/** Creates the log file for a detached forward, in a private folder under the system temp folder. */
function newLogFile(kind: string): string {
	const dir = join(tmpdir(), "pi-roam-rex-forwards");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return join(dir, `forward-${kind}-${Date.now()}-${process.pid}-${randomBytes(4).toString("hex")}.log`);
}

/** Stops a child: interrupted, killed if it lingers (the timer does not hold the process open). */
function stopChild(child: ChildProcess): void {
	if (child.exitCode !== null || child.signalCode !== null) return;
	try {
		child.kill("SIGINT");
	} catch {
		// Already gone.
	}
	const timer = setTimeout(() => {
		if (child.exitCode === null && child.signalCode === null) {
			try {
				child.kill("SIGKILL");
			} catch {
				// Already gone.
			}
		}
	}, 1500);
	timer.unref?.();
}

/** What `runDetachedForward` asks. */
export type DetachedForwardRun = {
	/** The Rex host label, `""` for this machine's Rex. */
	readonly host: string;
	/** The Rex session id the forward's block lives in. */
	readonly session: string;
	/** The full `rex` arguments after `rex [-S host]`, e.g. `forward open -s … --url-only …`. */
	readonly args: readonly string[];
	readonly kind: "new" | "open" | "share";
	/** The forward ids in `session` before starting: rows not among these are this run's. */
	readonly beforeIds: ReadonlySet<string>;
	/** How many new active forwards to wait for. */
	readonly expectedCount: number;
	/** For `open`/`share`: the target, to derive a URL from a listen address when the log names none. */
	readonly target?: string;
	/** What this run is doing, for error messages (`opening a forward on this machine's Rex`). */
	readonly what: string;
	readonly timeoutMs?: number;
	readonly signal?: AbortSignal;
	/**
	 * `report` (default): on timeout return an uncertain answer (the detached process is left running, its ids reported).
	 * `cleanup`: stop the process and close the new forwards, then throw `unavailable` (the carrier opens only ready).
	 */
	readonly onTimeout?: "report" | "cleanup";
};

/** What `runDetachedForward` answers when the wait ends without a failure. */
export type DetachedForwardOutcome = {
	readonly status: "ready" | "uncertain";
	readonly ids: readonly string[];
	readonly addresses: readonly string[];
	readonly urls: readonly string[];
	readonly forwards: readonly RawForward[];
	readonly detail?: string;
	readonly log?: string;
};

/**
 * Starts `rex` detached (its own process group, output to a log file) and waits up to `timeoutMs` for the new active
 * forward(s) to show in `rex forward ls --json`. Throws a `rex:` tool error with the log tail when the child exits
 * before ready (closing any new blocks it left) or the call is aborted; returns ready or uncertain otherwise.
 */
export async function runDetachedForward(run: DetachedForwardRun): Promise<DetachedForwardOutcome> {
	const timeoutMs = run.timeoutMs ?? FORWARD_READY_TIMEOUT_MS;
	const logPath = newLogFile(run.kind);
	let child: ChildProcess;
	const argv = [...(run.host === "" ? [] : ["-S", run.host]), ...run.args];
	const fd = openSync(logPath, "a", 0o600);
	try {
		child = spawn(rexBin(), argv, { detached: true, stdio: ["ignore", fd, fd] });
	} catch (error) {
		closeSync(fd);
		const detail = error instanceof Error ? error.message : String(error);
		throw new ChordError({ code: "unavailable", message: `rex: ${run.what}: ${detail}` });
	}
	closeSync(fd);
	let exited = false;
	let exitCode: number | null = null;
	let exitSignal: string | null = null;
	let startError: string | undefined;
	child.on("error", (error) => {
		startError = error.message;
		exited = true;
	});
	child.on("exit", (code, signal) => {
		exited = true;
		exitCode = code;
		exitSignal = signal;
	});

	const started = Date.now();
	let rows: RawForward[] = [];
	let lastListError: string | undefined;

	/** Closes the forward rows this run made (rows in `session` not in `beforeIds`), quietly. */
	const cleanupNew = async () => {
		let current = rows;
		try {
			current = (await listForwards(run.host, run.session)).forwards;
		} catch {
			// Keep the last rows seen.
		}
		const fresh = current.filter((row) => !run.beforeIds.has(row.forward));
		if (fresh.length > 0) await closeForwardRows(run.host, fresh);
	};
	const fail = async (detail: string): Promise<never> => {
		await cleanupNew();
		const log = forwardLogTail(logPath);
		throw new ChordError({
			code: "unavailable",
			message: `rex: ${run.what}: ${detail}${log === "" ? "" : `: ${log}`}`,
		});
	};

	for (;;) {
		if (run.signal?.aborted === true) {
			stopChild(child);
			await cleanupNew();
			throw new ChordError({ code: "unavailable", message: `rex: ${run.what} was cancelled` });
		}
		if (!exited) {
			try {
				rows = (await listForwards(run.host, run.session)).forwards;
				lastListError = undefined;
			} catch (error) {
				lastListError = error instanceof Error ? error.message : String(error);
			}
		}
		const timedOut = Date.now() - started >= timeoutMs;
		const outcome = forwardPollOutcome({
			exited,
			exitCode,
			exitSignal,
			rows,
			beforeIds: run.beforeIds,
			expectedCount: run.expectedCount,
			timedOut,
		});
		if (outcome.kind === "ready") {
			child.unref();
			child.removeAllListeners();
			const log = forwardLogTail(logPath);
			const printed = forwardOutputLines(log);
			const addresses = outcome.rows.map((row) => row.listen);
			const urls =
				run.kind === "new"
					? []
					: printed.length > 0
						? printed
						: outcome.rows.flatMap((row) => {
								const url =
									run.target === undefined
										? undefined
										: forwardUrlFor(run.kind as "open" | "share", run.target, row.listen);
								return url === undefined ? [] : [url];
							});
			return {
				status: "ready",
				ids: outcome.rows.map((row) => row.forward),
				addresses,
				urls,
				forwards: rows,
			};
		}
		if (outcome.kind === "failed") {
			await fail(startError ?? outcome.detail);
		}
		if (outcome.kind === "uncertain") {
			const log = forwardLogTail(logPath);
			const detail = `${outcome.detail}${lastListError === undefined ? "" : `; last listing failed: ${lastListError}`}`;
			if (run.onTimeout === "cleanup") {
				stopChild(child);
				await cleanupNew();
				throw new ChordError({
					code: "unavailable",
					message: `rex: ${run.what}: ${detail}${log === "" ? "" : `: ${log}`}`,
				});
			}
			child.unref();
			child.removeAllListeners();
			return {
				status: "uncertain",
				ids: outcome.newRows.map((row) => row.forward),
				addresses: [],
				urls: [],
				forwards: rows,
				detail,
				...(log === "" ? {} : { log }),
			};
		}
		await sleep(POLL_MS);
	}
}
