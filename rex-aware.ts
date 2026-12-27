// The Rex awareness extension every session worker gets: a `rex` prompt section telling an agent its own Rex
// block, session and host while its worker runs in a Rex pane (never on This device), the server-side guard's own-pane
// rule in words, and OSC 7501 program-status reports (working / done / idle) written to the pane's terminal for the
// main conversation's runs. Where the worker runs comes from the server's placement (`RexTools.where`), not REX_*
// environment variables or a TTY: a local worker can inherit the server's Rex TTY too.

import type { Context } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, type Extension, GenerationTask, hook, section } from "@earendil-works/pi-roam/v1/worker";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { RexWhereAnswer } from "./own.ts";
import { rexPlugin } from "./plugin.ts";

/** The OSC 7501 application name this plugin reports as. */
export const STATUS_APP = "pi-roam";

/** What the section reads: where this worker's server says it runs in Rex. */
export type RexWhereSource = (context: Context) => Promise<RexWhereAnswer | undefined>;

/** What the status reporter writes to (the worker's stdout, which is the Rex pane's terminal). */
export type StatusStream = { readonly isTTY?: boolean; write(chunk: string): unknown };

/**
 * One OSC 7501 Program Status Protocol sequence: `ESC ] 7501 ; key=value[:…] ESC \\`. Rex shows the record as a
 * spinner/symbol in tab headers and the session picker and answers it through `block`'s `programStatus`.
 */
export function oscStatus(state: string, extraPairs: readonly string[] = []): string {
	const pairs = [`state=${state}`, `app=${STATUS_APP}`, ...extraPairs].join(":");
	return `\x1b]7501;${pairs}\x1b\\`;
}

/** The `rex` section's text for placement `where`: the own block, session, tab and host, and the rules that follow. */
export function rexWhereText(where: RexWhereAnswer): string {
	const host = where.host === "" ? "Rex on this machine" : `Rex host "${where.host}"`;
	const session = `${where.rexSession ?? "(unknown)"}${where.sessionLabel === undefined ? "" : ` (label "${where.sessionLabel}")`}`;
	const block = `${where.rexBlock ?? "(unknown)"}${where.blockLabel === undefined ? "" : ` (label "${where.blockLabel}")`}`;
	const tab = where.windowLabel === undefined ? "" : `, tab "${where.windowLabel}"`;
	return [
		`Your worker runs inside a Rex terminal block: block ${block} in session ${session}${tab}, on ${host}.`,
		`This pane is your worker's launcher, not an interactive shell: never send text or keys to it (${where.rexBlock ?? "your own block"}), close it, or close its tab or session. You may read it with aranw__rex__tools__block and aranw__rex__tools__capture.`,
		`Use the aranw__rex__tools namespace (api("aranw__rex__tools")) for other Rex sessions, tabs, panes and forwards. Omit host for Rex on this machine; hosts come from aranw__rex__tools__hosts; acting on a host needs Work on its Rex machine.`,
		`Native subagents (pi__subagents__tools) you launch share this worker process and this pane: they get no Rex tabs of their own, and a subagent's location only chooses where its tools run. Do not start separate pi/CLI processes or fake Rex tabs for delegation; if asked to place a subagent in its own Rex tab, say Pi Roam does not support that yet.`,
	].join("\n");
}

/** Options for the awareness extension. */
export type RexAwarenessOptions = {
	/** The session's settings (which conversation is main). */
	readonly settings: { readonly value: SessionSettings | undefined | null };
	/** Where the server says this worker runs in Rex (cached by the caller). */
	readonly where: RexWhereSource;
	/** Where status sequences go; the worker's stdout by default (the Rex pane's terminal). */
	readonly stream?: StatusStream;
};

/**
 * The always-installed awareness extension: the `rex` section while the worker runs on Rex, and the OSC 7501 status
 * reporter for the main conversation. `working` on each request attempt, `done` when a run answers (or ends other
 * than aborted), `idle` when it is aborted, with `idle` as the baseline the first section render establishes.
 * Status is written only while the server says the worker runs in a Rex pane and stdout is a TTY.
 */
export function rexAwarenessExtension(options: RexAwarenessOptions): Extension {
	const stream = options.stream ?? process.stdout;
	const isMain = (conversation: Parameters<typeof conversationKey>[0]): boolean => {
		const now = options.settings.value;
		return now?.known === true && now.main === conversationKey(conversation);
	};
	/** The last state written for this worker; `undefined` until the first one. */
	let last: string | undefined;
	const report = (where: RexWhereAnswer | undefined, state: string): void => {
		if (where?.onRex !== true || stream.isTTY !== true) return;
		if (last === state) return;
		last = state;
		try {
			stream.write(oscStatus(state));
		} catch {
			// A closed or broken terminal is not a failure of the agent's work.
		}
	};
	const baseline = (where: RexWhereAnswer | undefined): void => {
		if (last === undefined) report(where, "idle");
	};
	const place = async (context: Context): Promise<RexWhereAnswer | undefined> => {
		try {
			return await options.where(context);
		} catch {
			return undefined;
		}
	};
	return defineExtension({
		name: rexPlugin.id("awareness"),
		sections: [
			section("rex", async (_input, context) => {
				const where = await place(context);
				if (where?.onRex !== true) return undefined;
				baseline(where);
				return rexWhereText(where);
			}),
		],
		hooks: [
			hook(GenerationTask, {
				// Before every request attempt of a run (retries included): the run is working. Repeated writes are skipped.
				beforeRequest: async (_request, api, context) => {
					if (!isMain(api.conversationId)) return undefined;
					report(await place(context), "working");
					return undefined;
				},
				// Observe-only, once per run end: an aborted run goes idle; an answer (or another end) is done.
				onRunEnd: async (end, api, context) => {
					if (!isMain(api.conversationId)) return;
					const state = end.kind === "unanswered" && end.reason === "aborted" ? "idle" : "done";
					report(await place(context), state);
				},
			}),
		],
	});
}

/**
 * Caches the server's answer for this worker's life: placement changes only when the worker restarts (a new worker
 * process with its own Rex session). A failed lookup is retried on the next call.
 */
export function cachedWhere(read: RexWhereSource): RexWhereSource {
	let pending: Promise<RexWhereAnswer | undefined> | undefined;
	return (context) => {
		if (pending === undefined) {
			pending = read(context).catch(() => {
				pending = undefined;
				return undefined;
			});
		}
		return pending;
	};
}
