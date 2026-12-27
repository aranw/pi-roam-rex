// The agents' Rex tools on the server (`RexTools`, served on `host`): each call runs This device's `rex` command (the
// server's, where rex is installed and signed in), never through the relay or a session's worker, so looking at and
// acting on Rex works for a session's agents wherever their worker runs. Admission is the session's own worker
// (`workerOnly`, carrying its session). Each call reads that session's agents' answers now (the machine rule): Work on
// Rex (this machine) for Rex here, or on a Rex host machine for a host by its label; a host with no such Rex host
// thing is refused. Reads are bounded and answers are shapes from `tool-answers.ts`.

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	allow,
	type ChordError,
	ChordError as ChordErrorClass,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	forbidden,
	invalid,
	type KindName,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { givesTo } from "@earendil-works/pi-roam/v1/server";
import { RexHost, type RexHostId, RexLocal } from "./contract.ts";
import { listForwards, runDetachedForward } from "./forwards.ts";
import { messages } from "./messages.ts";
import { RexTools, type RexWhereAnswer } from "./own.ts";
import type { RexPlacement } from "./placement.ts";
import { type RexResult, rexOn } from "./rex.ts";
import { ensureRexSession, hostName, sleep } from "./rex-blocks.ts";
import {
	bindRequiresExpose,
	blockRowsOf,
	blockSummary,
	forwardMatches,
	forwardSpecOf,
	forwardTargetConnect,
	forwardUrlFor,
	inputModeAnswer,
	malformed,
	programStatusRecords,
	pwdAnswer,
	type RawBlockInspect,
	type RawForward,
	rawBlockInspect,
	rawBlocksOf,
	record,
	resolveBlockRow,
	resolveSessionRow,
	resolveWindowRow,
	sessionAnswer,
	sessionRows,
	sizeAnswer,
	text,
	titleAnswer,
	whole,
} from "./rex-parse.ts";
import { RexStore } from "./store.ts";
import type {
	RexBlockAnswer,
	RexBlockProcess,
	RexBlockSummary,
	RexCaptureAnswer,
	RexCloseAnswer,
	RexCloseForwardAnswer,
	RexCopyAnswer,
	RexForwardActionAnswer,
	RexForwardsAnswer,
	RexHostRow,
	RexHostsAnswer,
	RexLastExit,
	RexNewSessionAnswer,
	RexProcessInfo,
	RexRenameAnswer,
	RexRunAnswer,
	RexSendAnswer,
	RexSessionAnswer,
	RexSessionsAnswer,
	RexWindowRow,
} from "./tool-answers.ts";

/** The default length of a captured output, in characters (its last ones). */
export const DEFAULT_CAPTURE_CHARS = 16 * 1024;

/** The longest a captured output may be, in characters. */
export const MAX_CAPTURE_CHARS = 64 * 1024;

/** How long `run` with `wait` waits for its command in a tab: 30 seconds, then `timedOut` with no exit code. */
const WAIT_MS = 30_000;

/** How long a copy may take (large folders over a slow link). */
const COPY_TIMEOUT_MS = 300_000;

/** How long `rex hosts check` may take: it asks every host, each may time out. */
const CHECK_TIMEOUT_MS = 60_000;

/** What a `givesTo` answer of the session's agents holds of each thing, as the gate reads it. */
type Given = Readonly<Record<string, { readonly kind: KindName; readonly ticks: readonly string[] }>>;

/** Admits a session's own worker with its session; anything else is denied: the Rex tools are the agents' only. */
function workerOnly(_params: object, principal: PiRoamPrincipal) {
	return constant(
		principal.kind === "worker" ? allow({ session: principal.session }) : deny("rex: a session's agents only"),
	);
}

/** The session's agents' answers now (one look, stopped). */
async function givenNow(given: ReturnType<typeof givesTo>, ctx: Ctx<PiRoamPrincipal>): Promise<Given> {
	const watch = await given.watch(ctx);
	const value = watch.value;
	await watch.stop();
	return value;
}

/** Runs `rex` with `args` against target `host` (`""`: This machine's Rex). */
function call(
	host: string,
	args: readonly string[],
	options: { timeoutMs?: number; input?: string } = {},
): Promise<RexResult> {
	return rexOn(host, args, options);
}

/** A command failure as the tool's refusal, with Rex's own words. */
function failed(result: RexResult, what: string): ChordError {
	const detail =
		result.error ?? (result.stderr.trim() || result.stdout.trim().slice(0, 400) || `rex exited with ${result.code}`);
	return new ChordErrorClass({ code: "unavailable", message: `rex: ${what}: ${detail}` });
}

/** Parses a command's JSON answer, even when the command exited non-zero after printing it (wait's exit status). */
function parse<T>(result: RexResult, what: string): T {
	try {
		return JSON.parse(result.stdout) as T;
	} catch {
		if (!result.ok) throw failed(result, what);
		throw new ChordErrorClass({
			code: "unavailable",
			message: `rex: ${what}: rex answered something that is not JSON: ${result.stdout.slice(0, 200)}`,
		});
	}
}

/** Runs `rex` and parses its JSON answer. */
async function ask<T>(
	host: string,
	args: readonly string[],
	what: string,
	options: { timeoutMs?: number; input?: string } = {},
): Promise<T> {
	return parse<T>(await call(host, args, options), what);
}

/** Runs `rex` and refuses unless it exited 0. */
async function succeed(
	host: string,
	args: readonly string[],
	what: string,
	options: { timeoutMs?: number; input?: string } = {},
): Promise<RexResult> {
	const result = await call(host, args, options);
	if (!result.ok) throw failed(result, what);
	return result;
}

/** The sessions `rex ls --json` lists on `host`. */
async function allSessions(host: string): Promise<ReturnType<typeof sessionRows>> {
	const listed = await ask<unknown>(host, ["ls", "--json"], `listing Rex sessions on ${hostName(host)}`, {
		timeoutMs: 15_000,
	});
	return sessionRows(listed);
}

/** The session row `selector` names on `host`. */
async function sessionRowOf(host: string, selector: string) {
	const where = host === "" ? "on this machine" : `on ${host}`;
	return resolveSessionRow(await allSessions(host), selector, where);
}

/** One session's inspection: its row, answer and raw block list. */
type SessionInfo = {
	readonly row: { readonly session: string; readonly label: string };
	readonly answer: RexSessionAnswer;
	readonly rawBlocks: readonly Record<string, unknown>[];
};

/** Inspects session `selector` on `host`: `rex session inspect --json` and its `block ls --json`, summarized. */
async function inspectSession(host: string, selector: string): Promise<SessionInfo> {
	const row = await sessionRowOf(host, selector);
	const inspected = await ask<unknown>(
		host,
		["session", "inspect", row.session, "--json"],
		`inspecting session "${row.label}" on ${hostName(host)}`,
	);
	const listed = await ask<unknown>(
		host,
		["block", "ls", "-s", row.session, "--json"],
		`listing the blocks of session "${row.label}" on ${hostName(host)}`,
	);
	const rawBlocks = rawBlocksOf(listed);
	return { row, answer: sessionAnswer(host, inspected, rawBlocks), rawBlocks };
}

/**
 * Runs `rex block inspect` for block `block` (an id) on `host`. `knownSession` fills in the session when the server
 * leaves `session_id` out of its answer (rexweb's single-block inspect).
 */
async function inspectRawBlock(host: string, block: string, knownSession?: string): Promise<RawBlockInspect> {
	const root = await ask<unknown>(
		host,
		["block", "inspect", block, "--json"],
		`inspecting block ${block} on ${hostName(host)}`,
	);
	return rawBlockInspect(root, knownSession);
}

/** The blocks of a session's answer: those placed in its tabs, then the detached ones. */
function allBlocksOf(answer: RexSessionAnswer): readonly RexBlockSummary[] {
	return [...answer.windows.flatMap((window) => window.blocks), ...answer.detached];
}

/** The tab `id` of `answer`, when it is there. */
function windowOf(answer: RexSessionAnswer, id: string | undefined): RexWindowRow | undefined {
	if (id === undefined) return undefined;
	return answer.windows.find((window) => window.window === id);
}

/** The session's active tab, else its first. */
function activeWindow(answer: RexSessionAnswer): RexWindowRow | undefined {
	return answer.windows.find((window) => window.window === answer.activeWindow) ?? answer.windows[0];
}

/** A block found from a block tool's selectors, with its session and tab. */
type LocatedBlock = {
	readonly host: string;
	readonly session: { readonly session: string; readonly label: string };
	readonly window?: RexWindowRow;
	readonly block: RexBlockSummary;
};

/**
 * Finds the block a block tool names: `block` by id, label or unique id suffix; with `session` and `window` for a
 * label or suffix in that tab or session; or no `block`, the focused block of `window` (else the active tab).
 */
async function locateBlock(
	host: string,
	args: { readonly block?: string; readonly session?: string; readonly window?: string },
): Promise<LocatedBlock> {
	const { block, session, window: windowSelector } = args;
	if (session === undefined) {
		if (windowSelector !== undefined) {
			throw invalid("args", "rex: a tab (window) needs its session: give session with window");
		}
		if (block === undefined) {
			throw invalid(
				"args",
				"rex: give a block (an id, label or id suffix), or give session (and window) to pick its focused block",
			);
		}
		let inspected: RawBlockInspect;
		if (block.startsWith("block:")) {
			inspected = await inspectRawBlock(host, block);
		} else {
			const listed = rawBlocksOf(
				await ask<unknown>(host, ["block", "ls", "-A", "--json"], `listing blocks on ${hostName(host)}`),
			);
			const found = resolveBlockRow(blockRowsOf(listed), block, `on ${hostName(host)}`);
			inspected = await inspectRawBlock(host, found.block);
		}
		const info = await inspectSession(host, inspected.session);
		const summary =
			allBlocksOf(info.answer).find((each) => each.block === inspected.blockId) ?? blockSummary(inspected.block);
		return {
			host,
			session: { session: info.answer.session, label: info.answer.label },
			...(summary.window === undefined ? {} : { window: windowOf(info.answer, summary.window) }),
			block: summary,
		};
	}
	const info = await inspectSession(host, session);
	const win =
		windowSelector === undefined
			? undefined
			: resolveWindowRow(info.answer.windows, windowSelector, info.answer.label);
	if (block !== undefined) {
		const where =
			win === undefined
				? `in session "${info.answer.label}"`
				: `in tab "${win.label}" of session "${info.answer.label}"`;
		const pool = win === undefined ? allBlocksOf(info.answer) : win.blocks;
		const summary = resolveBlockRow(pool, block, where);
		const blockWindow = win ?? windowOf(info.answer, summary.window);
		return {
			host,
			session: { session: info.answer.session, label: info.answer.label },
			...(blockWindow === undefined ? {} : { window: blockWindow }),
			block: summary,
		};
	}
	const pick = win ?? activeWindow(info.answer);
	if (pick === undefined) {
		throw invalid("args", `rex: session "${info.answer.label}" has no tabs to pick a block from`);
	}
	const focused = pick.focused === undefined ? undefined : pick.blocks.find((each) => each.block === pick.focused);
	const chosen = focused ?? pick.blocks[0];
	if (chosen === undefined) {
		throw invalid("args", `rex: tab "${pick.label}" in session "${info.answer.label}" has no blocks`);
	}
	return {
		host,
		session: { session: info.answer.session, label: info.answer.label },
		window: pick,
		block: chosen,
	};
}

/** A process info as `rex block call process` reports it. */
function processInfo(raw: unknown): RexProcessInfo | undefined {
	const item = record(raw);
	if (item === undefined) return undefined;
	const pid = whole(item.pid);
	const cwd = text(item.cwd);
	const path = text(item.path);
	const argv0 = text(item.argv0);
	const user = text(item.user);
	return {
		name: text(item.name) ?? "",
		...(pid === undefined ? {} : { pid }),
		...(cwd === undefined ? {} : { cwd }),
		...(path === undefined ? {} : { path }),
		...(argv0 === undefined ? {} : { argv0 }),
		...(user === undefined ? {} : { user }),
	};
}

/** A block's process answer as `RexBlockProcess`. */
function processAnswer(raw: unknown): RexBlockProcess {
	const item = record(raw) ?? {};
	const foreground = processInfo(item.foreground);
	const child = processInfo(item.child);
	const home = text(item.home);
	const exit = record(item.last_exit);
	const error = text(exit?.error);
	const lastExit: RexLastExit | undefined =
		exit === undefined
			? undefined
			: {
					exitCode: typeof exit.exit_code === "number" ? exit.exit_code : null,
					...(error === undefined ? {} : { error }),
				};
	return {
		...(foreground === undefined ? {} : { foreground }),
		...(child === undefined ? {} : { child }),
		...(home === undefined ? {} : { home }),
		...(lastExit === undefined ? {} : { lastExit }),
	};
}

/** The non-default terminal modes set now, from `rex block call modes`'s answer. */
function modeNames(raw: unknown): string[] {
	const item = record(raw);
	if (item === undefined || !Array.isArray(item.modes)) return [];
	const names: string[] = [];
	for (const entry of item.modes) {
		const mode = record(entry);
		if (mode === undefined || mode.set !== true || mode.default === true) continue;
		const name = text(mode.name);
		if (name !== undefined) names.push(name);
	}
	return names;
}

/** The exit a `run --wait` (or `split --wait`) command left: 0, its code, or none when the wait ran out. */
function waitOutcome(result: RexResult): { readonly exitCode?: number | null; readonly timedOut?: boolean } {
	if (result.ok) return { exitCode: 0 };
	if (result.error?.includes("took longer")) return { exitCode: null, timedOut: true };
	if (result.code !== null) return { exitCode: result.code };
	return { exitCode: null, timedOut: true };
}

/** Waits up to `WAIT_MS` for block `block`'s command (a tab opened with `window new`, which has no `--wait`). */
async function pollExit(
	host: string,
	session: string,
	block: string,
): Promise<{ readonly exitCode?: number | null; readonly timedOut?: boolean }> {
	const until = Date.now() + WAIT_MS;
	for (;;) {
		const result = await call(host, ["block", "call", "-s", session, "-b", block, "process"], { timeoutMs: 5000 });
		if (result.ok) {
			const proc = record(parse<unknown>(result, "reading the process"));
			const exit = record(proc?.last_exit);
			if (exit !== undefined && typeof exit.exit_code === "number") return { exitCode: exit.exit_code };
		}
		if (Date.now() >= until) return { exitCode: null, timedOut: true };
		await sleep(150);
	}
}

/** A local path on This device as `rex cp` takes it: `~` and `~/` expanded to the server's home, else absolute. */
function localPath(path: string): string {
	const expanded = path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
	if (!isAbsolute(expanded)) {
		throw invalid(
			"args",
			`rex: local path "${path}" must be absolute or start with ~/: paths are on This device, the Pi server's machine`,
		);
	}
	return expanded;
}

/** The URLs to report for a reused forward, derived from its listen address. */
function derivedUrls(kind: "open" | "share", target: string, addresses: readonly string[]): string[] {
	return addresses.flatMap((listen) => {
		const url = forwardUrlFor(kind, target, listen);
		return url === undefined ? [] : [url];
	});
}

/** Serves `RexTools` on `host`: the agents' Rex tools, for a session's own worker only. */
export function serveRexTools(host: FacetHost<PiRoamPrincipal>, placement: RexPlacement): void {
	host.serve(
		RexTools,
		(_params, _principal, { session }, self) => {
			const store = self.get(RexStore, {});
			const given = givesTo(self, session, { kind: "agent", session });

			/**
			 * Checks the session's agents may use Rex target `host` (a label, or left out for This machine's Rex) and
			 * answers the target's normalized label (`""`: local): Work on Rex (this machine), or on a Rex host machine
			 * whose stored label is `host`.
			 */
			const gate = async (target: string | undefined, ctx: Ctx<PiRoamPrincipal>): Promise<string> => {
				const label = (target ?? "").trim();
				if (target !== undefined && label === "") {
					throw invalid("args", "rex: host is empty: omit host for Rex on this machine");
				}
				const answers = await givenNow(given, ctx);
				if (label === "") {
					const works = Object.values(answers).some(
						(answer) => answer.kind === RexLocal.name && answer.ticks.includes("work"),
					);
					if (works) return "";
					throw forbidden(
						"rex: agents here may not use Rex on this machine: this session's agents need Work on the Rex (this machine) machine here",
						{ message: messages.message("localDenied") },
					);
				}
				const rexHosts: { readonly label: string; readonly work: boolean }[] = [];
				for (const [thing, answer] of Object.entries(answers)) {
					if (answer.kind !== RexHost.name) continue;
					const config = await store.config({ thing: thing as RexHostId }, ctx);
					rexHosts.push({ label: config.host, work: answer.ticks.includes("work") });
				}
				if (rexHosts.some((each) => each.label === label && each.work)) return label;
				if (rexHosts.some((each) => each.label === label)) {
					throw forbidden(
						`rex: agents here may not use Rex host "${label}": this session's agents need Work on its Rex host machine here`,
						{ message: messages.message("hostDenied", label) },
					);
				}
				throw forbidden(
					`rex: Rex host "${label}" is not one of the Rex host machines given to this session's agents here: add it as a Rex host machine (or pick one you may work on)`,
					{ message: messages.message("hostUnknown", label) },
				);
			};

			/** This worker's own Rex coordinates when it runs on `target`, else nothing. */
			const ownEntry = (target: string) => {
				const entry = placement.of(session);
				return entry !== undefined && entry.host === target ? entry : undefined;
			};
			/** Refuses acting on the session's own worker pane: it is the launcher, and typing into or closing it harms the worker. */
			const refuseOwnBlock = (target: string, block: string, verb: string): void => {
				const entry = ownEntry(target);
				if (entry?.rexBlock !== block) return;
				throw forbidden(
					`rex: block ${block} is this session's own worker pane: ${verb} it would act on the agent's own worker (read it with aranw__rex__tools__block or aranw__rex__tools__capture instead)`,
				);
			};

			/** Both copy tools: `toHost` copies This device to `hostArg`, else from it. */
			const copy = async (
				hostArg: string,
				args: {
					readonly local: string;
					readonly remote: string;
					readonly recursive?: boolean;
					readonly session?: string;
				},
				toHost: boolean,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<RexCopyAnswer> => {
				if (hostArg.trim() === "") throw invalid("args", "rex: copying needs a Rex host label");
				const target = await gate(hostArg, ctx);
				const sessionId =
					args.session === undefined
						? await ensureRexSession(target)
						: (await sessionRowOf(target, args.session)).session;
				const local = localPath(args.local);
				const remoteArg = args.remote.startsWith(":") ? args.remote : `:${args.remote}`;
				const recursive = args.recursive ?? false;
				const argv = [
					"cp",
					...(recursive ? ["-r"] : []),
					"-s",
					sessionId,
					...(toHost ? [local, remoteArg] : [remoteArg, local]),
				];
				const what = toHost
					? `copying ${local} to ${hostName(target)}`
					: `copying ${args.remote} from ${hostName(target)}`;
				await succeed(target, argv, what, { timeoutMs: COPY_TIMEOUT_MS });
				return { host: target, toHost, local, remote: args.remote, recursive, session: sessionId };
			};

			/** The Rex session a forward tool works in: `selector` resolved, else the plugin's pi-roam-rex session (made if absent). */
			const forwardSessionOf = async (target: string, selector: string | undefined): Promise<string> =>
				selector === undefined ? ensureRexSession(target) : (await sessionRowOf(target, selector)).session;

			return {
				// ---- where ----
				where: async (): Promise<RexWhereAnswer> => {
					const entry = placement.of(session);
					if (entry === undefined) return { onRex: false, host: "" };
					return {
						onRex: true,
						host: entry.host,
						rexSession: entry.rexSession,
						rexBlock: entry.rexBlock,
						sessionLabel: entry.sessionLabel,
						blockLabel: entry.blockLabel,
						windowLabel: entry.windowLabel,
					};
				},

				// ---- look ----
				hosts: async ({ check }): Promise<RexHostsAnswer> => {
					if (check === true) {
						const root = record(
							await ask<unknown>("", ["hosts", "check", "--json"], "checking Rex hosts", {
								timeoutMs: CHECK_TIMEOUT_MS,
							}),
						);
						if (root === undefined || !Array.isArray(root.hosts)) throw malformed("rex hosts check --json");
						const hosts: RexHostRow[] = [];
						for (const item of root.hosts) {
							const row = record(item);
							if (row === undefined) continue;
							const label = text(row.label) ?? text(record(row.host)?.label);
							if (label === undefined) continue;
							const endpoint = text(row.endpoint);
							const attempts = Array.isArray(row.attempts)
								? row.attempts.flatMap((attempt) => {
										const value = text(record(attempt)?.endpoint);
										return value === undefined ? [] : [value];
									})
								: [];
							const status = text(row.status);
							const detail = text(row.detail);
							hosts.push({
								host: label,
								endpoints: endpoint === undefined ? attempts : [endpoint],
								...(status === undefined ? {} : { status }),
								...(detail === undefined ? {} : { detail }),
							});
						}
						return { checked: true, hosts };
					}
					const root = record(
						await ask<unknown>("", ["hosts", "--json"], "listing Rex hosts", { timeoutMs: 15_000 }),
					);
					if (root === undefined || !Array.isArray(root.hosts)) throw malformed("rex hosts --json");
					const hosts: RexHostRow[] = [];
					for (const item of root.hosts) {
						const hostObj = record(record(item)?.host);
						const label = text(hostObj?.label);
						if (hostObj === undefined || label === undefined) continue;
						const endpoints = Array.isArray(hostObj.endpoints)
							? hostObj.endpoints.filter((each): each is string => typeof each === "string")
							: [];
						hosts.push({ host: label, endpoints });
					}
					return { checked: false, hosts };
				},

				sessions: async ({ host: hostArg, filter }, ctx): Promise<RexSessionsAnswer> => {
					const target = await gate(hostArg, ctx);
					const rows = await allSessions(target);
					const wanted = filter?.toLowerCase();
					const sessions =
						wanted === undefined
							? rows
							: rows.filter(
									(row) =>
										row.label.toLowerCase().includes(wanted) || row.session.toLowerCase().includes(wanted),
								);
					return { host: target, sessions };
				},

				session: async ({ host: hostArg, session: selector }, ctx): Promise<RexSessionAnswer> => {
					const target = await gate(hostArg, ctx);
					return (await inspectSession(target, selector)).answer;
				},

				block: async ({ host: hostArg, modes, ...selector }, ctx): Promise<RexBlockAnswer> => {
					const target = await gate(hostArg, ctx);
					const located = await locateBlock(target, selector);
					const inspected = await inspectRawBlock(target, located.block.block, located.session.session);
					const has = (method: string) => inspected.methods.includes(method);
					const optional = async (method: string): Promise<unknown> => {
						if (!has(method)) return undefined;
						try {
							return await ask<unknown>(
								target,
								["block", "call", "-s", located.session.session, "-b", located.block.block, method],
								`reading ${method} of block ${located.block.block} on ${hostName(target)}`,
								{ timeoutMs: 8000 },
							);
						} catch {
							return undefined; // optional metadata: a refusal or timeout omits the field, it never fails the block read
						}
					};
					const [titleRaw, pwdRaw, programStatusRaw, sizeRaw, inputModeRaw] = await Promise.all([
						optional("title"),
						optional("pwd"),
						optional("program_status"),
						optional("size"),
						optional("input_mode"),
					]);
					const title = titleAnswer(titleRaw);
					const pwd = pwdAnswer(pwdRaw);
					const programStatus = programStatusRecords(programStatusRaw);
					const size = sizeAnswer(sizeRaw);
					const inputMode = inputModeAnswer(inputModeRaw);
					let proc: RexBlockProcess | undefined;
					if (has("process")) {
						const raw = await ask<unknown>(
							target,
							["block", "call", "-s", located.session.session, "-b", located.block.block, "process"],
							`reading the process of block ${located.block.block} on ${hostName(target)}`,
						);
						proc = processAnswer(raw);
					}
					let screen: string | undefined;
					let setModes: string[] | undefined;
					if (has("modes")) {
						const raw = record(
							await ask<unknown>(
								target,
								["block", "call", "-s", located.session.session, "-b", located.block.block, "modes"],
								`reading the modes of block ${located.block.block} on ${hostName(target)}`,
							),
						);
						screen = text(raw?.screen);
						if (modes === true) setModes = modeNames(raw);
					}
					const block: RexBlockSummary =
						located.block.window === undefined && located.window !== undefined
							? { ...located.block, window: located.window.window }
							: located.block;
					return {
						host: target,
						session: located.session.session,
						sessionLabel: located.session.label,
						...(located.window === undefined
							? {}
							: {
									window: located.window.window,
									windowLabel: located.window.label,
									windowNumber: located.window.number,
								}),
						block,
						...(proc === undefined ? {} : { process: proc }),
						...(title === undefined ? {} : { title }),
						...(pwd === undefined ? {} : { pwd }),
						...(programStatus.length === 0 ? {} : { programStatus }),
						...(size === undefined ? {} : { size }),
						...(inputMode === undefined ? {} : { inputMode }),
						...(screen === undefined ? {} : { screen }),
						...(setModes === undefined ? {} : { modes: setModes }),
					};
				},

				capture: async (
					{ host: hostArg, trim, unwrap, format: requested, maxChars, ...selector },
					ctx,
				): Promise<RexCaptureAnswer> => {
					const target = await gate(hostArg, ctx);
					const located = await locateBlock(target, selector);
					const trimIt = trim ?? true;
					const unwrapIt = unwrap ?? true;
					const format = requested ?? "text";
					const argv = ["capture", "-s", located.session.session, "-b", located.block.block, "--format", format];
					if (trimIt) argv.push("--trim");
					if (unwrapIt) argv.push("--unwrap");
					const result = await call(target, argv, { timeoutMs: 60_000 });
					if (!result.ok) {
						throw failed(result, `capturing block ${located.block.block} on ${hostName(target)}`);
					}
					const full = result.stdout;
					const limit = maxChars ?? DEFAULT_CAPTURE_CHARS;
					const truncated = full.length > limit;
					const output = truncated ? full.slice(full.length - limit) : full;
					return {
						host: target,
						session: located.session.session,
						...(located.window === undefined ? {} : { window: located.window.window }),
						block: located.block.block,
						label: located.block.label,
						format,
						output,
						chars: full.length,
						truncated,
					};
				},

				forwards: async ({ host: hostArg, session: selector }, ctx): Promise<RexForwardsAnswer> => {
					const target = await gate(hostArg, ctx);
					const sessionId = selector === undefined ? undefined : (await sessionRowOf(target, selector)).session;
					const listed = await listForwards(target, sessionId);
					return { host: target, ...listed };
				},

				// ---- act ----
				newSession: async (
					{ host: hostArg, label, window, cwd, command, keepOpen },
					ctx,
				): Promise<RexNewSessionAnswer> => {
					const target = await gate(hostArg, ctx);
					// Rex's process cwd is the server's (arbitrary): start at the home folder, as a remote host does.
					const start = cwd ?? (target === "" ? homedir() : undefined);
					const argv = ["new"];
					if (label !== undefined) argv.push(label);
					if (start !== undefined) argv.push("-c", start);
					if (window !== undefined) argv.push("--window", window);
					if (command !== undefined && (keepOpen ?? true)) argv.push("--keep-open");
					argv.push("--json");
					if (command !== undefined) argv.push("--", "sh", "-c", command);
					const result = await succeed(target, argv, `creating a Rex session on ${hostName(target)}`, {
						timeoutMs: 20_000,
					});
					const created = record(parse<unknown>(result, "creating a Rex session"));
					const session = text(created?.session_id);
					const first = record(Array.isArray(created?.initial_windows) ? created.initial_windows[0] : undefined);
					const windowId = text(first?.window_id);
					const blocks = Array.isArray(first?.block_ids)
						? first.block_ids.filter((each): each is string => typeof each === "string")
						: [];
					if (session === undefined || windowId === undefined) throw malformed("rex new --json");
					return { host: target, session, window: windowId, blocks };
				},

				run: async (args, ctx): Promise<RexRunAnswer> => {
					const target = await gate(args.host, ctx);
					const info = await inspectSession(target, args.session);
					const sessionId = info.answer.session;
					const focus = args.focus ?? false;
					const wait = args.wait ?? false;
					const keepOpen = args.keepOpen ?? wait;
					if (wait && args.command === undefined) throw invalid("args", "rex: wait needs a command");
					if (args.split !== undefined && args.tab !== undefined) {
						throw invalid(
							"args",
							"rex: a tab name is for a new tab: omit split, or omit tab when splitting beside a block",
						);
					}
					let created: Record<string, unknown> = {};
					let windowId: string | undefined;
					let waitMode: "result" | "poll" | undefined;
					let outcome: { readonly exitCode?: number | null; readonly timedOut?: boolean } = {};
					if (args.anchor !== undefined && args.split === undefined) {
						throw invalid("args", "rex: anchor is for split: give split beside it, or omit anchor for a new tab");
					}
					const focusArg = focus ? "--focus" : "--focus=false";
					// Rex's process cwd is the server's (arbitrary): start at the home folder, as a remote host does.
					const start = args.cwd ?? (target === "" ? homedir() : undefined);
					if (args.split !== undefined) {
						let anchor: RexBlockSummary;
						if (args.anchor !== undefined) {
							anchor = resolveBlockRow(
								allBlocksOf(info.answer),
								args.anchor,
								`in session "${info.answer.label}"`,
							);
						} else {
							const pick = activeWindow(info.answer);
							if (pick === undefined) {
								throw invalid("args", `rex: session "${info.answer.label}" has no tabs to split in`);
							}
							const focused =
								pick.focused === undefined
									? undefined
									: pick.blocks.find((each) => each.block === pick.focused);
							const chosen = focused ?? pick.blocks[0];
							if (chosen === undefined) {
								throw invalid(
									"args",
									`rex: tab "${pick.label}" in session "${info.answer.label}" has no blocks`,
								);
							}
							anchor = chosen;
						}
						const anchorWindow = windowOf(info.answer, anchor.window);
						if (anchorWindow === undefined) {
							throw invalid(
								"args",
								`rex: anchor block ${anchor.block} is in no tab: give a placed block to split beside`,
							);
						}
						const argv = ["split", "-s", sessionId, "-b", anchor.block, `--split=${args.split}`, "--json"];
						if (args.label !== undefined) argv.push("--label", args.label);
						if (start !== undefined) argv.push("-c", start);
						argv.push(focusArg);
						if (keepOpen) argv.push("--keep-open");
						if (wait) argv.push("--wait");
						if (args.command !== undefined) argv.push("--", "sh", "-c", args.command);
						const result = await call(target, argv, { timeoutMs: wait ? WAIT_MS : 20_000 });
						created = (record(parse<unknown>(result, `splitting session "${info.answer.label}"`)) ??
							{}) as Record<string, unknown>;
						windowId = anchorWindow.window;
						if (wait) outcome = waitOutcome(result);
					} else if (args.command === undefined || args.tab !== undefined) {
						// `window new`: a new tab, with the tab's own label and an optional command (or a shell).
						const argv = ["window", "new"];
						if (args.tab !== undefined) argv.push(args.tab);
						argv.push("-s", sessionId, "--json");
						if (start !== undefined) argv.push("-c", start);
						argv.push(focusArg);
						if (keepOpen) argv.push("--keep-open");
						if (args.command !== undefined) argv.push("--", "sh", "-c", args.command);
						const result = await succeed(target, argv, `opening a tab in session "${info.answer.label}"`, {
							timeoutMs: 20_000,
						});
						created = (record(parse<unknown>(result, "opening a tab")) ?? {}) as Record<string, unknown>;
						windowId = text(created.window_id);
						const tabBlocks = Array.isArray(created.block_ids)
							? created.block_ids.filter((each): each is string => typeof each === "string")
							: [];
						// `rex window new` has no pane label flag: name the new pane after making it.
						if (args.label !== undefined && tabBlocks[0] !== undefined) {
							await succeed(
								target,
								["block", "rename", "-s", sessionId, tabBlocks[0], args.label],
								`labelling the new pane in session "${info.answer.label}"`,
								{ timeoutMs: 15_000 },
							);
						}
						if (wait) waitMode = "poll";
					} else {
						const argv = ["run", "-s", sessionId, "--json"];
						if (args.label !== undefined) argv.push("--label", args.label);
						if (start !== undefined) argv.push("-c", start);
						argv.push(focusArg);
						if (keepOpen) argv.push("--keep-open");
						if (wait) argv.push("--wait");
						argv.push("--", "sh", "-c", args.command);
						const result = await call(target, argv, { timeoutMs: wait ? WAIT_MS : 20_000 });
						created = (record(parse<unknown>(result, `running a command in session "${info.answer.label}"`)) ??
							{}) as Record<string, unknown>;
						windowId = text(created.window_id);
						if (wait) outcome = waitOutcome(result);
					}
					const blocks = Array.isArray(created.block_ids)
						? created.block_ids.filter((each): each is string => typeof each === "string")
						: [];
					const window = windowId ?? text(created.window_id);
					if (window === undefined) throw malformed("a new tab's result (no window_id)");
					if (waitMode === "poll") {
						const block = blocks[0];
						if (block === undefined) throw malformed("a new tab's result (no block_ids)");
						outcome = await pollExit(target, sessionId, block);
					}
					return { host: target, session: sessionId, window, blocks, ...outcome };
				},

				send: async ({ host: hostArg, text: words, keys, ...selector }, ctx): Promise<RexSendAnswer> => {
					const typed = words !== undefined && words.length > 0;
					const presses = keys ?? [];
					if (!typed && presses.length === 0) throw invalid("args", "rex: give text or keys to send");
					const target = await gate(hostArg, ctx);
					const located = await locateBlock(target, selector);
					refuseOwnBlock(target, located.block.block, "sending input to");
					if (typed) {
						await succeed(
							target,
							["send", "-s", located.session.session, "-b", located.block.block],
							`sending text to block ${located.block.block} on ${hostName(target)}`,
							{ input: words, timeoutMs: 15_000 },
						);
					}
					if (presses.length > 0) {
						await succeed(
							target,
							["send-key", "-s", located.session.session, "-b", located.block.block, "--", ...presses],
							`sending keys to block ${located.block.block} on ${hostName(target)}`,
							{ timeoutMs: 15_000 },
						);
					}
					return { host: target, block: located.block.block, textSent: typed, keys: presses };
				},

				close: async ({ host: hostArg, block, session, window }, ctx): Promise<RexCloseAnswer> => {
					const target = await gate(hostArg, ctx);
					if (block !== undefined) {
						const located = await locateBlock(target, { block, session, window });
						refuseOwnBlock(target, located.block.block, "closing");
						await succeed(
							target,
							["block", "close", "-s", located.session.session, located.block.block],
							`closing block ${located.block.block} on ${hostName(target)}`,
							{ timeoutMs: 15_000 },
						);
						return {
							host: target,
							closed: "block",
							target: located.block.block,
							session: located.session.session,
						};
					}
					if (session === undefined) {
						throw invalid(
							"args",
							"rex: give a block to close, or session and window (a tab), or session (the whole session)",
						);
					}
					const info = await inspectSession(target, session);
					if (window !== undefined) {
						const tab = resolveWindowRow(info.answer.windows, window, info.answer.label);
						const entry = ownEntry(target);
						if (
							entry !== undefined &&
							info.answer.session === entry.rexSession &&
							tab.blocks.some((each) => each.block === entry.rexBlock)
						) {
							throw forbidden(
								`rex: tab "${tab.label}" holds this session's own worker pane (${entry.rexBlock}): closing it would close the agent's own worker`,
							);
						}
						await succeed(
							target,
							["window", "close", "-s", info.answer.session, tab.window],
							`closing tab "${tab.label}" in session "${info.answer.label}" on ${hostName(target)}`,
							{ timeoutMs: 15_000 },
						);
						return { host: target, closed: "window", target: tab.window, session: info.answer.session };
					}
					const entry = ownEntry(target);
					if (entry !== undefined && info.answer.session === entry.rexSession) {
						throw forbidden(
							`rex: session "${info.answer.label}" is this session's own worker session: closing it would kill the agent's own worker`,
						);
					}
					await succeed(
						target,
						["kill", info.answer.session],
						`closing session "${info.answer.label}" on ${hostName(target)}`,
						{ timeoutMs: 15_000 },
					);
					return { host: target, closed: "session", target: info.answer.session };
				},

				rename: async ({ host: hostArg, session, window, block, name }, ctx): Promise<RexRenameAnswer> => {
					const target = await gate(hostArg, ctx);
					if (block !== undefined) {
						const located = await locateBlock(target, { block, session, window });
						await succeed(
							target,
							["block", "rename", "-s", located.session.session, located.block.block, name],
							`renaming block ${located.block.block} on ${hostName(target)}`,
							{ timeoutMs: 15_000 },
						);
						return {
							host: target,
							renamed: "block",
							target: located.block.block,
							name,
							session: located.session.session,
						};
					}
					if (session === undefined) {
						throw invalid(
							"args",
							"rex: give a session to rename, or session and window (a tab), or a block (with session or a full id)",
						);
					}
					const info = await inspectSession(target, session);
					if (window !== undefined) {
						const tab = resolveWindowRow(info.answer.windows, window, info.answer.label);
						await succeed(
							target,
							["window", "rename", "-s", info.answer.session, tab.window, name],
							`renaming tab "${tab.label}" in session "${info.answer.label}" on ${hostName(target)}`,
							{ timeoutMs: 15_000 },
						);
						return {
							host: target,
							renamed: "window",
							target: tab.window,
							name,
							session: info.answer.session,
						};
					}
					await succeed(
						target,
						["session", "rename", info.answer.session, name],
						`renaming session "${info.answer.label}" on ${hostName(target)}`,
						{ timeoutMs: 15_000 },
					);
					return { host: target, renamed: "session", target: info.answer.session, name };
				},

				copyToHost: async (args, ctx): Promise<RexCopyAnswer> => copy(args.host, args, true, ctx),

				copyFromHost: async (args, ctx): Promise<RexCopyAnswer> => copy(args.host, args, false, ctx),

				newForward: async (
					{ host: hostArg, session: selector, forwards: requests, expose },
					ctx,
				): Promise<RexForwardActionAnswer> => {
					const target = await gate(hostArg, ctx);
					if (requests.length === 0) throw invalid("args", "rex: give at least one forward (direction and spec)");
					for (const request of requests) {
						const spec = forwardSpecOf(request.spec);
						if (spec?.bind !== undefined && bindRequiresExpose(spec.bind) && expose !== true) {
							throw invalid(
								"args",
								`rex: forward spec "${request.spec}" binds ${spec.bind} (all interfaces): pass expose: true to allow it (default is 127.0.0.1)`,
							);
						}
					}
					const sessionId = await forwardSessionOf(target, selector);
					const listedBefore = await listForwards(target, sessionId);
					const covered: RawForward[] = [];
					const missing: typeof requests = [];
					const takenCovered = new Set<string>();
					for (const request of requests) {
						const spec = forwardSpecOf(request.spec);
						const match =
							spec === undefined
								? undefined
								: listedBefore.forwards.find(
										(row) =>
											!takenCovered.has(row.forward) &&
											forwardMatches(
												{
													direction: request.direction,
													connect: spec.target,
													...(spec.port !== undefined && spec.port > 0 ? { listenPort: spec.port } : {}),
												},
												row,
											),
									);
						if (match !== undefined) {
							takenCovered.add(match.forward);
							covered.push(match);
						} else missing.push(request);
					}
					if (missing.length === 0) {
						return {
							host: target,
							action: "new",
							status: "ready",
							session: sessionId,
							ids: covered.map((row) => row.forward),
							addresses: covered.map((row) => row.listen),
							urls: [],
							reused: true,
							forwards: listedBefore.forwards,
						};
					}
					const args = ["forward", "new", "-s", sessionId];
					for (const request of missing) args.push(request.direction === "remote" ? "-R" : "-L", request.spec);
					const result = await runDetachedForward({
						host: target,
						session: sessionId,
						args,
						kind: "new",
						beforeIds: new Set(listedBefore.forwards.map((row) => row.forward)),
						expectedCount: missing.length,
						what: `opening ${missing.length === 1 ? "a forward" : `${missing.length} forwards`} on ${hostName(target)}`,
						signal: ctx.abortSignal,
					});
					return {
						host: target,
						action: "new",
						status: result.status,
						session: sessionId,
						ids: [...covered.map((row) => row.forward), ...result.ids],
						addresses:
							result.status === "ready" ? [...covered.map((row) => row.listen), ...result.addresses] : [],
						urls: [],
						reused: covered.length > 0,
						forwards: [...result.forwards],
						...(result.detail === undefined ? {} : { detail: result.detail }),
						...(result.log === undefined ? {} : { log: result.log }),
					};
				},

				openForward: async (
					{ host: hostArg, session: selector, target: destination, bind: requestedBind, port, expose },
					ctx,
				): Promise<RexForwardActionAnswer> => {
					const target = await gate(hostArg, ctx);
					const bind =
						requestedBind === undefined || requestedBind.trim() === "" ? "127.0.0.1" : requestedBind.trim();
					if (bindRequiresExpose(bind) && expose !== true) {
						throw invalid(
							"args",
							`rex: binding ${bind} listens on all interfaces: pass expose: true to allow it (default is 127.0.0.1)`,
						);
					}
					const sessionId = await forwardSessionOf(target, selector);
					const listedBefore = await listForwards(target, sessionId);
					const expectedConnect = forwardTargetConnect(destination);
					const wantedPort = port !== undefined && port > 0 ? port : undefined;
					const existing =
						expectedConnect === undefined && wantedPort === undefined
							? undefined
							: listedBefore.forwards.find((row) =>
									forwardMatches(
										{
											direction: "local",
											...(expectedConnect === undefined ? {} : { connect: expectedConnect }),
											...(wantedPort === undefined ? {} : { listenPort: wantedPort }),
										},
										row,
									),
								);
					if (existing !== undefined) {
						return {
							host: target,
							action: "open",
							status: "ready",
							session: sessionId,
							ids: [existing.forward],
							addresses: [existing.listen],
							urls: derivedUrls("open", destination, [existing.listen]),
							reused: true,
							forwards: listedBefore.forwards,
						};
					}
					const args = ["forward", "open", "-s", sessionId];
					if (requestedBind !== undefined && requestedBind.trim() !== "") args.push("--bind", bind);
					if (port !== undefined) args.push("--port", String(port));
					args.push("--url-only", destination);
					const result = await runDetachedForward({
						host: target,
						session: sessionId,
						args,
						kind: "open",
						beforeIds: new Set(listedBefore.forwards.map((row) => row.forward)),
						expectedCount: 1,
						target: destination,
						what: `opening a forward to ${destination} on ${hostName(target)}`,
						signal: ctx.abortSignal,
					});
					return {
						host: target,
						action: "open",
						status: result.status,
						session: sessionId,
						ids: [...result.ids],
						addresses: [...result.addresses],
						urls: [...result.urls],
						reused: false,
						forwards: [...result.forwards],
						...(result.detail === undefined ? {} : { detail: result.detail }),
						...(result.log === undefined ? {} : { log: result.log }),
					};
				},

				shareForward: async (
					{ host: hostArg, session: selector, target: destination, bind: requestedBind, port, expose },
					ctx,
				): Promise<RexForwardActionAnswer> => {
					const target = await gate(hostArg, ctx);
					const bind =
						requestedBind === undefined || requestedBind.trim() === "" ? "127.0.0.1" : requestedBind.trim();
					if (bindRequiresExpose(bind) && expose !== true) {
						throw invalid(
							"args",
							`rex: binding ${bind} listens on all interfaces: pass expose: true to allow it (default is 127.0.0.1)`,
						);
					}
					const sessionId = await forwardSessionOf(target, selector);
					const listedBefore = await listForwards(target, sessionId);
					const expectedConnect = forwardTargetConnect(destination);
					const wantedPort = port !== undefined && port > 0 ? port : undefined;
					const existing =
						expectedConnect === undefined && wantedPort === undefined
							? undefined
							: listedBefore.forwards.find((row) =>
									forwardMatches(
										{
											direction: "remote",
											...(expectedConnect === undefined ? {} : { connect: expectedConnect }),
											...(wantedPort === undefined ? {} : { listenPort: wantedPort }),
										},
										row,
									),
								);
					if (existing !== undefined) {
						return {
							host: target,
							action: "share",
							status: "ready",
							session: sessionId,
							ids: [existing.forward],
							addresses: [existing.listen],
							urls: derivedUrls("share", destination, [existing.listen]),
							reused: true,
							forwards: listedBefore.forwards,
						};
					}
					const args = ["forward", "share", "-s", sessionId];
					if (requestedBind !== undefined && requestedBind.trim() !== "") args.push("--bind", bind);
					if (port !== undefined) args.push("--port", String(port));
					args.push(destination);
					const result = await runDetachedForward({
						host: target,
						session: sessionId,
						args,
						kind: "share",
						beforeIds: new Set(listedBefore.forwards.map((row) => row.forward)),
						expectedCount: 1,
						target: destination,
						what: `sharing ${destination} on ${hostName(target)}`,
						signal: ctx.abortSignal,
					});
					return {
						host: target,
						action: "share",
						status: result.status,
						session: sessionId,
						ids: [...result.ids],
						addresses: [...result.addresses],
						urls: [...result.urls],
						reused: false,
						forwards: [...result.forwards],
						...(result.detail === undefined ? {} : { detail: result.detail }),
						...(result.log === undefined ? {} : { log: result.log }),
					};
				},

				closeForward: async (
					{ host: hostArg, ids, session: selector, orphaned, all },
					ctx,
				): Promise<RexCloseForwardAnswer> => {
					const target = await gate(hostArg, ctx);
					const givenIds = ids ?? [];
					const modes = (givenIds.length > 0 ? 1 : 0) + (orphaned === true ? 1 : 0) + (all === true ? 1 : 0);
					if (modes !== 1) {
						throw invalid("args", "rex: give forward ids, or orphaned: true, or all: true (exactly one)");
					}
					const sessionId = selector === undefined ? undefined : (await sessionRowOf(target, selector)).session;
					const listed = await listForwards(target, sessionId);
					let picked: readonly RawForward[];
					if (givenIds.length > 0) {
						const missing = givenIds.filter((id) => !listed.forwards.some((each) => each.forward === id));
						if (missing.length > 0) {
							const where =
								selector === undefined
									? `on ${hostName(target)}`
									: `in session "${selector}" on ${hostName(target)}`;
							const available =
								listed.forwards.length === 0 ? "none" : listed.forwards.map((each) => each.forward).join(", ");
							throw invalid("args", `rex: no forward ${missing[0]} ${where}; forwards: ${available}`);
						}
						const wanted = new Set(givenIds);
						picked = listed.forwards.filter((each) => wanted.has(each.forward));
					} else if (orphaned === true) {
						picked = listed.forwards.filter((each) => each.state === "orphaned");
					} else {
						picked = listed.forwards;
					}
					if (picked.length === 0) return { host: target, closed: [] };
					const bySession = new Map<string, string[]>();
					for (const row of picked) {
						const list = bySession.get(row.session) ?? [];
						list.push(row.forward);
						bySession.set(row.session, list);
					}
					for (const [sessionOfForward, forwardIds] of bySession) {
						await succeed(
							target,
							["forward", "close", "-s", sessionOfForward, ...forwardIds],
							`closing forwards on ${hostName(target)}`,
							{ timeoutMs: 20_000 },
						);
					}
					return { host: target, closed: picked.map((each) => each.forward) };
				},
			};
		},
		{ admit: workerOnly },
	);
}
