// The agents' Rex tools (`aranw__rex__tools__*`, behind code mode, in the namespace of the Rex tools kind): look at
// and act on Rex sessions, tabs and blocks on This machine's Rex and the Rex hosts a session's agents may work on.
// Each call holds the server's `RexTools` object for its call scope (`chord`), which runs This device's `rex`
// command and checks the machine rule there; the worker only shapes the call and writes the answer's text. Reads set
// `replay: "safe"`; writes keep Durable's default.

import { arr, bool, type Context, described, int, obj, oneOf, opt, str } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { RexTools } from "./own.ts";
import {
	RexBlockAnswer,
	RexCaptureAnswer,
	RexCaptureFormat,
	RexCloseAnswer,
	RexCloseForwardAnswer,
	RexCopyAnswer,
	RexForwardsAnswer,
	RexHostsAnswer,
	RexNewSessionAnswer,
	RexRenameAnswer,
	RexRunAnswer,
	RexSendAnswer,
	RexSessionAnswer,
	RexSessionsAnswer,
} from "./tool-answers.ts";
import {
	REX_BLOCK,
	REX_CAPTURE,
	REX_CLOSE,
	REX_CLOSE_FORWARD,
	REX_COPY_FROM_HOST,
	REX_COPY_TO_HOST,
	REX_FORWARDS,
	REX_HOSTS,
	REX_NEW_SESSION,
	REX_RENAME,
	REX_RUN,
	REX_SEND,
	REX_SESSION,
	REX_SESSIONS,
} from "./tool-names.ts";
import * as text from "./tool-text.ts";

/** The namespace's one line in every request's `codemode` section. */
export const REX_TOOLS_DESCRIPTION =
	"Rex: sessions, tabs and panes on this machine's Rex and the Rex hosts your session may work on.";

/**
 * What every Rex tool needs, on demand (`api("aranw__rex__tools")`): which Rex thing is which, how targets are
 * named, and which host to use. Each tool's own rules are in its description, gone with it while its switch is off.
 */
export const REX_TOOLS_INSTRUCTIONS =
	"A Rex server holds sessions; a session holds tabs (Rex windows); a tab holds panes (Rex blocks: terminals, etc.). " +
	"Omit `host` for Rex on this machine; otherwise it is a label from aranw__rex__tools__hosts. Sessions, tabs and blocks " +
	"take ids, labels or unique id suffixes (tabs also 1-based numbers). Acting on a host needs Work on its Rex machine.";

/** The parameters every host-targeting tool shares. */
const HOST = opt(
	described(
		str({ min: 1, max: 256 }),
		"The Rex host's label from aranw__rex__tools__hosts; omit for Rex on this machine.",
	),
);

/** A session parameter, as the tools name sessions. */
const SESSION = described(
	str({ min: 1, max: 256 }),
	"A Rex session: its id (session:…), label, or a unique id suffix (as aranw__rex__tools__sessions lists it).",
);

/** A tab parameter, as the tools name tabs. */
const WINDOW = described(
	str({ min: 1, max: 256 }),
	"A tab (Rex window): its label, id, or 1-based number in its session.",
);

/** A block parameter, as the tools name blocks. */
const BLOCK = described(
	str({ min: 1, max: 256 }),
	"A block (pane): its id (block:…), label, or unique id suffix; with session (and window) a label or suffix is looked up there.",
);

/** A block locator's shared fields: look a block up by block (with session/window), or take session's focused block. */
const BLOCK_LOCATOR = {
	block: opt(BLOCK),
	session: opt(SESSION),
	window: opt(WINDOW),
};

/** What a tool's call answers the model: its text and the value scripts get. */
function reply<T extends object>(value: T, said: string) {
	return { output: [{ type: "text" as const, text: said }], structuredOutput: value };
}

/** The host field for a remote call: omitted when left out. */
function hostArg(host: string | undefined): { host?: string } {
	return host === undefined ? {} : { host };
}

/** The Rex tools, in `REX_SWITCHES`' order. */
export function rexTools() {
	return [
		hostsTool(),
		sessionsTool(),
		sessionTool(),
		blockTool(),
		captureTool(),
		forwardsTool(),
		newSessionTool(),
		runTool(),
		sendTool(),
		closeTool(),
		renameTool(),
		copyToHostTool(),
		copyFromHostTool(),
		closeForwardTool(),
	];
}

/** `aranw__rex__tools__hosts`: the Rex hosts this machine's rex knows. */
function hostsTool() {
	return defineTool({
		name: REX_HOSTS,
		description:
			"List the Rex hosts this machine's rex knows (from its home and the local server): each host's label and " +
			"endpoints; with `check: true`, whether each is reachable from this machine and why not (can take a while, " +
			"as unreachable hosts time out). Rex on this machine is not listed: omit `host` in the other Rex tools for " +
			"it. Answers { checked, hosts: [{ host, endpoints, status?, detail? }] }.",
		parameters: obj({
			check: opt(described(bool(), "Check each host's reachability from the Pi server's machine (default false).")),
		}),
		structuredOutputSchema: RexHostsAnswer,
		replay: "safe", // a read
		execute: async ({ check }, _api, context) => {
			const answer = await chord(
				async (ctx) => (await ctx.get(RexTools, {})).hosts({ ...(check === undefined ? {} : { check }) }, ctx),
				context,
			);
			return reply(answer, text.hostsText(answer));
		},
	});
}

/** `aranw__rex__tools__sessions`: a host's Rex sessions. */
function sessionsTool() {
	return defineTool({
		name: REX_SESSIONS,
		description:
			"List the Rex sessions on a host (`host`: a label from aranw__rex__tools__hosts; omit for Rex on this " +
			"machine): each session's id and label. `filter` keeps those whose label or id contains it (ignoring case). " +
			"Answers { host, sessions: [{ session, label }] }.",
		parameters: obj({
			host: HOST,
			filter: opt(
				described(str({ min: 1, max: 256 }), "Only sessions whose label or id contains this (ignoring case)."),
			),
		}),
		structuredOutputSchema: RexSessionsAnswer,
		replay: "safe", // a read
		execute: async ({ host, filter }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).sessions(
						{ ...hostArg(host), ...(filter === undefined ? {} : { filter }) },
						ctx,
					),
				context,
			);
			return reply(answer, text.sessionsText(answer));
		},
	});
}

/** `aranw__rex__tools__session`: a session's tabs, layout and blocks. */
function sessionTool() {
	return defineTool({
		name: REX_SESSION,
		description:
			"Inspect one Rex session: its tabs (Rex windows), in tab order, each with its layout and blocks (panes), and " +
			"its detached blocks (in no tab, such as forwards). Answers { host, session, label, activeWindow?, windows: " +
			"[{ window, label, number, active, focused?, layout, blocks }], detached }, each block { block, label, " +
			"flavor, creator?, placement?, window?, owner? }. `session` is a session id, label, or unique id suffix; " +
			"`host` is a label from aranw__rex__tools__hosts, omitted for Rex on this machine.",
		parameters: obj({ host: HOST, session: SESSION }),
		structuredOutputSchema: RexSessionAnswer,
		replay: "safe", // a read
		execute: async ({ host, session }, _api, context) => {
			const answer = await chord(
				async (ctx) => (await ctx.get(RexTools, {})).session({ ...hostArg(host), session }, ctx),
				context,
			);
			return reply(answer, text.sessionText(answer));
		},
	});
}

/** `aranw__rex__tools__block`: one block's details and live terminal state. */
function blockTool() {
	return defineTool({
		name: REX_BLOCK,
		description:
			"Inspect one Rex block (pane) and its live state, for terminal blocks: the foreground program and the folder " +
			"it runs in (`process.foreground.cwd`), the block's child, its home, its last exit, the terminal `title` the " +
			"program reports (OSC 0/2), the folder the program reports (`pwd`, OSC 7 — distinct from the live process's " +
			"cwd), `programStatus` records it reports (OSC 7501: state, app, kind, progress, message), the grid `size` " +
			"(columns and rows, cell pixels when known), `inputMode` (echo, canonical line mode, signal keys; all off " +
			"means raw or full-screen input), its `screen` and set modes. Find the block by `block` (id, label, or unique " +
			"suffix; with `session`/`window` to look up a label or suffix), or leave `block` out to take the focused block " +
			"of `window` in `session` (omit window: the active tab). Answers { host, session, sessionLabel, window?, " +
			"windowLabel?, windowNumber?, block: { block, label, flavor, creator?, placement?, window?, owner? }, " +
			"process?: { foreground?: { name, pid?, cwd?, path?, argv0?, user? }, child?, home?, lastExit?: { exitCode, " +
			"error? } }, title?, pwd?, programStatus?: [{ state?, kind?, app?, effectiveApp?, title?, message?, " +
			"progress?, id?, updatedAt?, owner?: { pid?, name? } }], size?: { columns, rows, cellWidthPx?, " +
			"cellHeightPx? }, inputMode?: { echo, canonical, signals }, screen?, modes? }. The new terminal state is " +
			"returned whenever the block's server offers it; `modes: true` lists the non-default terminal modes set now.",
		parameters: obj({
			host: HOST,
			...BLOCK_LOCATOR,
			modes: opt(described(bool(), "Also list the non-default terminal modes set now (default false).")),
		}),
		structuredOutputSchema: RexBlockAnswer,
		replay: "safe", // a read
		execute: async ({ host, block, session, window, modes }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).block(
						{
							...hostArg(host),
							...(block === undefined ? {} : { block }),
							...(session === undefined ? {} : { session }),
							...(window === undefined ? {} : { window }),
							...(modes === undefined ? {} : { modes }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.blockText(answer));
		},
	});
}

/** `aranw__rex__tools__capture`: a block's output. */
function captureTool() {
	return defineTool({
		name: REX_CAPTURE,
		description:
			"Capture a terminal block's output (its screen and scrollback so far), bounded to its last `maxChars` " +
			"characters (default 16000, at most 64000; `truncated` says earlier output was left out, `chars` is the full " +
			"length). `trim` removes trailing blank lines (default true); `unwrap` joins soft-wrapped lines (default " +
			"true); `format` is `text` (default), `html` (styling), or `vt` (escape sequences). A full-screen program " +
			"(screen alternate) shows only its own screen. Identify the block as aranw__rex__tools__block does (`block`, " +
			"or `session` and `window`). Answers { host, session?, window?, block, label?, format, output, chars, truncated }.",
		parameters: obj({
			host: HOST,
			...BLOCK_LOCATOR,
			trim: opt(described(bool(), "Remove trailing blank lines (default true).")),
			unwrap: opt(described(bool(), "Join soft-wrapped lines (default true).")),
			format: opt(described(RexCaptureFormat, "text (default), html for styling, or vt for escape sequences.")),
			maxChars: opt(
				described(
					int({ min: 100, max: 64_000 }),
					"The most characters output holds, the last ones (default 16000).",
				),
			),
		}),
		structuredOutputSchema: RexCaptureAnswer,
		replay: "safe", // a read
		execute: async ({ host, block, session, window, trim, unwrap, format, maxChars }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).capture(
						{
							...hostArg(host),
							...(block === undefined ? {} : { block }),
							...(session === undefined ? {} : { session }),
							...(window === undefined ? {} : { window }),
							...(trim === undefined ? {} : { trim }),
							...(unwrap === undefined ? {} : { unwrap }),
							...(format === undefined ? {} : { format }),
							...(maxChars === undefined ? {} : { maxChars }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.captureText(answer));
		},
	});
}

/** `aranw__rex__tools__forwards`: Rex port forwards. */
function forwardsTool() {
	return defineTool({
		name: REX_FORWARDS,
		description:
			"List the Rex port forwards on a host: with `session`, only that session's; without, every session's. Each " +
			"is { forward, session, state, direction, listen, connect, connections }: `forward` is the id " +
			"aranw__rex__tools__close_forward takes; `state` is active, away (its client disconnected), or orphaned (no " +
			"client carries it: safe to close once sure). Answers { host, forwards, warning? }.",
		parameters: obj({ host: HOST, session: opt(SESSION) }),
		structuredOutputSchema: RexForwardsAnswer,
		replay: "safe", // a read
		execute: async ({ host, session }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).forwards(
						{ ...hostArg(host), ...(session === undefined ? {} : { session }) },
						ctx,
					),
				context,
			);
			return reply(answer, text.forwardsText(answer));
		},
	});
}

/** `aranw__rex__tools__new_session`: create a Rex session. */
function newSessionTool() {
	return defineTool({
		name: REX_NEW_SESSION,
		description:
			"Create a Rex session on a host: one tab with one terminal block. `label` names the session; `window` " +
			"names its first tab; `cwd` is the folder its shell starts in (absolute on the host, or relative to its " +
			"account's home; the account's home by default; it must exist, or Rex silently falls back to home). " +
			"`command` runs instead of an interactive shell (a command line through `sh -c` with the login " +
			"environment); the tab stays open after it exits unless `keepOpen: false`. Answers { host, session, " +
			"window, blocks }.",
		parameters: obj({
			host: HOST,
			label: opt(described(str({ min: 1, max: 256 }), "The new session's label.")),
			window: opt(described(str({ min: 1, max: 256 }), "The label of its first tab.")),
			cwd: opt(
				described(
					str({ min: 1, max: 4096 }),
					"The folder its shell starts in, on the host (must exist; else Rex falls back to home; default home).",
				),
			),
			command: opt(
				described(str({ min: 1, max: 64 * 1024 }), "A command line to run instead of an interactive shell."),
			),
			keepOpen: opt(described(bool(), "Keep the tab open after command exits (default true with command).")),
		}),
		structuredOutputSchema: RexNewSessionAnswer,
		execute: async ({ host, label, window, cwd, command, keepOpen }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).newSession(
						{
							...hostArg(host),
							...(label === undefined ? {} : { label }),
							...(window === undefined ? {} : { window }),
							...(cwd === undefined ? {} : { cwd }),
							...(command === undefined ? {} : { command }),
							...(keepOpen === undefined ? {} : { keepOpen }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.newSessionText(answer));
		},
	});
}

/** `aranw__rex__tools__run`: a command in a new tab or split. */
function runTool() {
	return defineTool({
		name: REX_RUN,
		description:
			"Run a command in a new pane of a Rex session on a host (or open an interactive shell there when `command` " +
			"is omitted). By default it opens a new tab; with `split` (right, left, above or below) it goes beside " +
			"`anchor` (a block: id, label or suffix in `session`; default the focused block of the active tab) in that " +
			"tab. `command` runs through `sh -c` with the login environment. `tab` labels the new tab (not with " +
			"`split`); `label` labels the pane; `cwd` starts it in a folder (default the host account's home); " +
			"`focus: true` gives it focus (default " +
			"false: leaves the person's focus). With `wait: true` it waits up to 30 s for a command to exit and answers " +
			"`exitCode` (null when still running after 30 s: `timedOut: true`; check later with " +
			"aranw__rex__tools__block). `keepOpen` keeps the pane after it exits (default true with wait, else false). " +
			"`session` is required. Answers { host, session, window, blocks, exitCode?, timedOut? }.",
		parameters: obj({
			host: HOST,
			session: SESSION,
			command: opt(
				described(str({ min: 1, max: 64 * 1024 }), "The command line to run through sh -c; omit for a shell."),
			),
			tab: opt(described(str({ min: 1, max: 256 }), "The new tab's label (not with split).")),
			split: opt(described(oneOf("right", "left", "above", "below"), "Place the pane beside anchor, in its tab.")),
			anchor: opt(
				described(
					str({ min: 1, max: 256 }),
					"The block to split beside (id, label or unique suffix); default the focused block of the active tab.",
				),
			),
			cwd: opt(described(str({ min: 1, max: 4096 }), "The folder it starts in, on the host (default home).")),
			label: opt(described(str({ min: 1, max: 256 }), "The new pane's label.")),
			focus: opt(described(bool(), "Give the new pane focus (default false: leave the person's focus alone).")),
			wait: opt(described(bool(), "Wait up to 30 s for the command's exit (needs command; default false).")),
			keepOpen: opt(
				described(bool(), "Keep the pane after the command exits (default true with wait, else false)."),
			),
		}),
		structuredOutputSchema: RexRunAnswer,
		execute: async (
			{ host, session, command, tab, split, anchor, cwd, label, focus, wait, keepOpen },
			_api,
			context,
		) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).run(
						{
							...hostArg(host),
							session,
							...(command === undefined ? {} : { command }),
							...(tab === undefined ? {} : { tab }),
							...(split === undefined ? {} : { split }),
							...(anchor === undefined ? {} : { anchor }),
							...(cwd === undefined ? {} : { cwd }),
							...(label === undefined ? {} : { label }),
							...(focus === undefined ? {} : { focus }),
							...(wait === undefined ? {} : { wait }),
							...(keepOpen === undefined ? {} : { keepOpen }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.runText(answer));
		},
	});
}

/** `aranw__rex__tools__send`: type text or keys into a block. */
function sendTool() {
	return defineTool({
		name: REX_SEND,
		description:
			"Type into a Rex block (a terminal pane): `text` is sent exactly as given (no Enter added); `keys` are " +
			"Rex key names pressed in order (such as enter, ctrl+c, shift+left, F1; not text: use text for that). Give " +
			"text, keys, or both (text first), for example `{ text: 'ls -la', keys: ['enter'] }`. Identify the block " +
			"like aranw__rex__tools__block: by `block` (id, label or suffix; with session/window for a label or suffix), " +
			"or session + window for its focused block. Capture the result with aranw__rex__tools__capture afterward; " +
			"this session's own worker pane is refused. Answers { host, block, textSent, keys }.",
		parameters: obj({
			host: HOST,
			...BLOCK_LOCATOR,
			text: opt(described(str({ min: 1, max: 64 * 1024 }), "Text sent exactly as given, with no Enter added.")),
			keys: opt(
				described(
					arr(str({ min: 1, max: 64 }), { min: 1, max: 64 }),
					"Rex key names pressed in order, such as enter, ctrl+c, shift+left.",
				),
			),
		}),
		structuredOutputSchema: RexSendAnswer,
		execute: async ({ host, block, session, window, text: words, keys }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).send(
						{
							...hostArg(host),
							...(block === undefined ? {} : { block }),
							...(session === undefined ? {} : { session }),
							...(window === undefined ? {} : { window }),
							...(words === undefined ? {} : { text: words }),
							...(keys === undefined ? {} : { keys }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.sendText(answer));
		},
	});
}

/** `aranw__rex__tools__close`: close a block, a tab, or a session. */
function closeTool() {
	return defineTool({
		name: REX_CLOSE,
		description:
			"Close a Rex block (a pane), a tab (window), or a whole session. Give `block` (id, label or suffix; " +
			"optionally with session/window to resolve it) to close that pane — its program is killed. Give `session` " +
			"and `window` (a tab: label, id or 1-based number) to close that tab and every pane in it. Give `session` " +
			"alone to close the whole session: every program in it ends. Closing this session's own worker pane, its tab " +
			"or its session is refused. Only close another person's work when they asked; report what was closed. " +
			"Answers { host, closed: block|window|session, target, session? }.",
		parameters: obj({ host: HOST, ...BLOCK_LOCATOR }),
		structuredOutputSchema: RexCloseAnswer,
		execute: async ({ host, block, session, window }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).close(
						{
							...hostArg(host),
							...(block === undefined ? {} : { block }),
							...(session === undefined ? {} : { session }),
							...(window === undefined ? {} : { window }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.closeText(answer));
		},
	});
}

/** `aranw__rex__tools__rename`: rename a session, tab or block. */
function renameTool() {
	return defineTool({
		name: REX_RENAME,
		description:
			"Rename a Rex session, a tab (window), or a block: give `session` alone (or with `window`) to rename the " +
			"session or a tab, or `block` (with session/window if looking it up by label or suffix) to rename a block; " +
			"`name` is the new label. Give the session a short name that says what its work is. Answers { host, renamed: " +
			"session|window|block, target, name, session? }.",
		parameters: obj({
			host: HOST,
			session: opt(SESSION),
			window: opt(WINDOW),
			block: opt(BLOCK),
			name: described(str({ min: 1, max: 256 }), "The new label."),
		}),
		structuredOutputSchema: RexRenameAnswer,
		execute: async ({ host, session, window, block, name }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).rename(
						{
							...hostArg(host),
							...(session === undefined ? {} : { session }),
							...(window === undefined ? {} : { window }),
							...(block === undefined ? {} : { block }),
							name,
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.renameText(answer));
		},
	});
}

/** A copy tool's shared parameters. */
const COPY_PARAMS = {
	host: described(
		str({ min: 1, max: 256 }),
		"The Rex host's label from aranw__rex__tools__hosts (required; copy needs a host).",
	),
	recursive: opt(
		described(bool(), "Copy directories and everything in them (default false: a directory is an error)."),
	),
	session: opt(
		described(
			str({ min: 1, max: 256 }),
			"The session on the host to run the copy in; default the plugin's pi-roam-rex session (made if absent).",
		),
	),
};

/** `aranw__rex__tools__copy_to_host`: upload from This device to a Rex host. */
function copyToHostTool() {
	return defineTool({
		name: REX_COPY_TO_HOST,
		description:
			"Copy a file or directory from This device (the Pi server's machine, where this tool runs; `local` is an " +
			"absolute path or starts with ~/ for the server account's home) to a Rex host. `remote` is the path on the " +
			"host: absolute, or relative to its account's home (a leading ~ is that home too). `recursive: true` " +
			"copies directories. Existing files are replaced and directories merged without asking: check the " +
			"destination first when unsure. Uses `session` on the host, or the plugin's pi-roam-rex session (made " +
			"there if none). Answers { host, toHost: true, local, remote, recursive, session }.",
		parameters: obj({
			...COPY_PARAMS,
			local: described(str({ min: 1, max: 4096 }), "The path on This device: absolute, or starting ~/."),
			remote: described(str({ min: 1, max: 4096 }), "The path on the host: absolute, or relative to its home."),
		}),
		structuredOutputSchema: RexCopyAnswer,
		execute: async ({ host, local, remote, recursive, session }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).copyToHost(
						{
							host,
							local,
							remote,
							...(recursive === undefined ? {} : { recursive }),
							...(session === undefined ? {} : { session }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.copyText(answer));
		},
	});
}

/** `aranw__rex__tools__copy_from_host`: download from a Rex host to This device. */
function copyFromHostTool() {
	return defineTool({
		name: REX_COPY_FROM_HOST,
		description:
			"Copy a file or directory from a Rex host to This device (the Pi server's machine, where this tool runs). " +
			"`remote` is the path on the host: absolute, or relative to its account's home (a leading ~ is that home " +
			"too); `local` is the path on This device: absolute, or starts with ~/ for the server account's home. " +
			"`recursive: true` copies directories. Existing files are replaced and directories merged without asking: " +
			"check the destination first when unsure. Uses `session` on the host, or the plugin's pi-roam-rex session " +
			"(made there if none). Answers { host, toHost: false, local, remote, recursive, session }.",
		parameters: obj({
			...COPY_PARAMS,
			remote: described(str({ min: 1, max: 4096 }), "The path on the host: absolute, or relative to its home."),
			local: described(str({ min: 1, max: 4096 }), "The path on This device: absolute, or starting ~/."),
		}),
		structuredOutputSchema: RexCopyAnswer,
		execute: async ({ host, local, remote, recursive, session }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).copyFromHost(
						{
							host,
							local,
							remote,
							...(recursive === undefined ? {} : { recursive }),
							...(session === undefined ? {} : { session }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.copyText(answer));
		},
	});
}

/** `aranw__rex__tools__close_forward`: close Rex forwards. */
function closeForwardTool() {
	return defineTool({
		name: REX_CLOSE_FORWARD,
		description:
			"Close Rex port forwards: give `ids` (the `forward` id of rows from aranw__rex__tools__forwards), or " +
			"`orphaned: true` (every orphaned forward: in `session`, or on every session when session is omitted), or " +
			"`all: true` (every forward there) — exactly one of the three. Forwards in use close their connections: " +
			"confirm with the person before closing those; orphaned ones carry no client and are safe to close. Answers " +
			"{ host, closed: [forward ids] }.",
		parameters: obj({
			host: HOST,
			ids: opt(
				described(
					arr(str({ min: 1, max: 200 }), { min: 1, max: 64 }),
					"Forward ids to close (each row's forward from aranw__rex__tools__forwards).",
				),
			),
			session: opt(described(str({ min: 1, max: 256 }), "Restrict orphaned or all to this session.")),
			orphaned: opt(described(bool(), "Close every orphaned forward in scope.")),
			all: opt(described(bool(), "Close every forward in scope (session, or every session).")),
		}),
		structuredOutputSchema: RexCloseForwardAnswer,
		execute: async ({ host, ids, session, orphaned, all }, _api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(RexTools, {})).closeForward(
						{
							...hostArg(host),
							...(ids === undefined ? {} : { ids }),
							...(session === undefined ? {} : { session }),
							...(orphaned === undefined ? {} : { orphaned }),
							...(all === undefined ? {} : { all }),
						},
						ctx,
					),
				context,
			);
			return reply(answer, text.closeForwardText(answer));
		},
	});
}

/** Unused type imports kept only for their declaration sides in the tool definitions above. */
export type RexToolContext = Context;
