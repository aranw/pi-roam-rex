// The agents' Rex tools' answers (`aranw__rex__tools__*`, behind code mode): what each answers a script as
// `structuredOutput`, and what the server's `RexTools` object answers the worker. Shapes only; the tools' texts are
// in `agent-tools.ts` and their doing in `tools-object.ts`.

import { arr, bool, described, int, nul, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";

/** The Rex host an answer came from: its label in `rex hosts`, or the empty string for Rex on the machine Pi runs on. */
export const RexHostField = described(str(), "The Rex host: its label in rex hosts, or empty for Rex on this machine.");
export type RexHostField = Static<typeof RexHostField>;

/** A session's id at the wire, as Rex spells it (`session:…`). */
export const RexSessionField = described(str(), "The Rex session's id (session:…).");
export type RexSessionField = Static<typeof RexSessionField>;

/** A tab's (Rex window's) id at the wire (`window:…`). */
export const RexWindowField = described(str(), "The Rex tab's (window's) id (window:…).");
export type RexWindowField = Static<typeof RexWindowField>;

/** A block's (pane's) id at the wire (`block:…`). */
export const RexBlockField = described(str(), "The Rex block's (pane's) id (block:…).");
export type RexBlockField = Static<typeof RexBlockField>;

/** One host as `rex hosts` lists it, with its reachability when checked. */
export const RexHostRow = obj({
	host: described(str(), "The host's label, what other Rex tools take as host."),
	endpoints: described(arr(str()), "The addresses Rex reaches the host at."),
	status: opt(
		described(str(), "With check: reachable, else why not (such as unreachable_from_here or unreachable_from_host)."),
	),
	detail: opt(described(str(), "With check, the failure's detail, such as timed out.")),
});

/** One host as `rex hosts` lists it (see `RexHostRow`). */
export type RexHostRow = Static<typeof RexHostRow>;

/** What `rex_hosts` answers. */
export const RexHostsAnswer = obj({
	checked: described(bool(), "Whether Rex checked each host's reachability from here."),
	hosts: described(arr(RexHostRow), "The hosts this machine's rex knows, in its order."),
});

/** What `rex_hosts` answers (see `RexHostsAnswer`). */
export type RexHostsAnswer = Static<typeof RexHostsAnswer>;

/** One Rex session as listed. */
export const RexSessionRow = obj({
	session: RexSessionField,
	label: described(str(), "The session's label; empty when it has none."),
});

/** One Rex session as listed (see `RexSessionRow`). */
export type RexSessionRow = Static<typeof RexSessionRow>;

/** What `rex_sessions` answers. */
export const RexSessionsAnswer = obj({
	host: RexHostField,
	sessions: described(arr(RexSessionRow), "The sessions on that host, in Rex's order."),
});

/** What `rex_sessions` answers (see `RexSessionsAnswer`). */
export type RexSessionsAnswer = Static<typeof RexSessionsAnswer>;

/** A block as a session's listing shows it. */
export const RexBlockSummary = obj({
	block: RexBlockField,
	label: described(str(), "The block's label; empty when it has none."),
	flavor: described(
		str(),
		"Its Rex block flavor (what kind of block it is, such as com.superlogical.terminal.shell).",
	),
	creator: opt(described(str(), "The block type's creator (such as com.superlogical.terminal).")),
	placement: opt(described(str(), "Where it lives: placed in a tab, or detached (in no tab, as a forward may be).")),
	window: opt(RexWindowField),
	owner: opt(described(str(), "The client or party that owns the block, when one does.")),
});

/** A block as a session's listing shows it (see `RexBlockSummary`). */
export type RexBlockSummary = Static<typeof RexBlockSummary>;

/** One tab (Rex window) of a session, with its layout and blocks. */
export const RexWindowRow = obj({
	window: RexWindowField,
	label: described(str(), "The tab's label."),
	number: described(int(), "Its 1-based position in the session's tab list."),
	active: described(bool(), "Whether the session's active tab is this one."),
	focused: opt(described(str(), "The block focused in this tab, when it has one.")),
	layout: described(str(), "The tab's pane layout as text, with split directions and block ids."),
	blocks: described(arr(RexBlockSummary), "The blocks placed in this tab."),
});

/** One tab of a session (see `RexWindowRow`). */
export type RexWindowRow = Static<typeof RexWindowRow>;

/** What `rex_session` answers: a session's tabs, layout and blocks. */
export const RexSessionAnswer = obj({
	host: RexHostField,
	session: RexSessionField,
	label: described(str(), "The session's label."),
	activeWindow: opt(RexWindowField),
	windows: described(arr(RexWindowRow), "Its tabs (Rex windows), in tab order."),
	detached: described(arr(RexBlockSummary), "Its blocks that are in no tab (such as forward blocks)."),
});

/** What `rex_session` answers (see `RexSessionAnswer`). */
export type RexSessionAnswer = Static<typeof RexSessionAnswer>;

/** A program running in a block, as Rex's process call reports it. */
export const RexProcessInfo = obj({
	name: described(str(), "The program's name."),
	pid: opt(described(int(), "Its process id.")),
	cwd: opt(described(str(), "The folder it runs in, as that machine spells it.")),
	path: opt(described(str(), "The program's executable path.")),
	argv0: opt(described(str(), "The name it was started as (argv[0]).")),
	user: opt(described(str(), "The account it runs as.")),
});

/** A program running in a block (see `RexProcessInfo`). */
export type RexProcessInfo = Static<typeof RexProcessInfo>;

/** A block's process's last exit. */
export const RexLastExit = obj({
	exitCode: described(union([int(), nul()]), "Its exit code; null or -1 when it had none (a signal ended it)."),
	error: opt(described(str(), "Why the program failed, when Rex says.")),
});

/** A block's process's last exit (see `RexLastExit`). */
export type RexLastExit = Static<typeof RexLastExit>;

/** A block's live process state. */
export const RexBlockProcess = obj({
	foreground: opt(RexProcessInfo),
	child: opt(described(RexProcessInfo, "The block's own program, under the login it runs as.")),
	home: opt(described(str(), "The account's home folder on the block's machine.")),
	lastExit: opt(RexLastExit),
});

/** A block's live process state (see `RexBlockProcess`). */
export type RexBlockProcess = Static<typeof RexBlockProcess>;

/** A program's reported status (an OSC 7501 record). */
export const RexProgramStatusRecord = obj({
	state: opt(described(str(), "Its state, such as working, idle, blocked, error or done.")),
	kind: opt(described(str(), "The kind of work it reports, when Rex says.")),
	app: opt(described(str(), "The program that reported it.")),
	effectiveApp: opt(described(str(), "The app Rex attributes the record to, when it differs.")),
	title: opt(described(str(), "A short title for the work.")),
	message: opt(described(str(), "What it says it is doing, or why it stopped.")),
	progress: opt(described(int({ min: 0, max: 100 }), "Progress percentage 0–100, when reported.")),
	id: opt(described(str(), "The record's id, when it has one.")),
	updatedAt: opt(described(str(), "When it last updated, as Rex spells the time.")),
	owner: opt(described(obj({ pid: opt(int()), name: opt(str()) }), "The process that reported it, when known.")),
});

/** A program's reported status (see `RexProgramStatusRecord`). */
export type RexProgramStatusRecord = Static<typeof RexProgramStatusRecord>;

/** A terminal block's grid size. */
export const RexBlockSize = obj({
	columns: described(int(), "Columns (cells) across."),
	rows: described(int(), "Rows (cells) down."),
	cellWidthPx: opt(described(int(), "Cell width in pixels, when known.")),
	cellHeightPx: opt(described(int(), "Cell height in pixels, when known.")),
});

/** A terminal block's grid size (see `RexBlockSize`). */
export type RexBlockSize = Static<typeof RexBlockSize>;

/** A terminal block's input mode. */
export const RexBlockInputMode = obj({
	echo: described(bool(), "Whether typed input is echoed by the terminal."),
	canonical: described(bool(), "Whether input is line-buffered (canonical) rather than delivered per keystroke."),
	signals: described(bool(), "Whether keys such as Ctrl+C deliver signals."),
});

/** A terminal block's input mode (see `RexBlockInputMode`). */
export type RexBlockInputMode = Static<typeof RexBlockInputMode>;

/** What `rex_block` answers: one block's details and live state. */
export const RexBlockAnswer = obj({
	host: RexHostField,
	session: RexSessionField,
	sessionLabel: described(str(), "The label of the block's session."),
	window: opt(RexWindowField),
	windowLabel: opt(described(str(), "The label of the tab the block is placed in.")),
	windowNumber: opt(described(int(), "That tab's 1-based position in its session.")),
	block: RexBlockSummary,
	process: opt(
		described(
			RexBlockProcess,
			"Its live processes, for terminal blocks: foreground is the program in front (its cwd is the folder it runs in).",
		),
	),
	title: opt(described(str(), "The terminal title the program reported (OSC 0/2), when non-empty.")),
	pwd: opt(
		described(
			str(),
			"The folder the program reported (OSC 7), when non-empty; process.foreground.cwd is the live foreground process's folder.",
		),
	),
	programStatus: opt(
		described(
			arr(RexProgramStatusRecord),
			"The program's reported status records (OSC 7501), when non-empty; newest report first, as Rex lists them.",
		),
	),
	size: opt(
		described(RexBlockSize, "The terminal's grid size: columns and rows in cells, with cell pixels when known."),
	),
	inputMode: opt(
		described(
			RexBlockInputMode,
			"The terminal's input mode: echo, canonical line mode and signal keys; all off means raw or full-screen input.",
		),
	),
	screen: opt(described(str(), "primary, or alternate while a full-screen program shows its own screen.")),
	modes: opt(described(arr(str()), "With modes: true, the non-default terminal modes set now.")),
});

/** What `rex_block` answers (see `RexBlockAnswer`). */
export type RexBlockAnswer = Static<typeof RexBlockAnswer>;

/** A captured piece of output's format. */
export const RexCaptureFormat = oneOf("text", "html", "vt");

/** A captured piece of output's format (see `RexCaptureFormat`). */
export type RexCaptureFormat = Static<typeof RexCaptureFormat>;

/** What `rex_capture` answers: a block's output, bounded. */
export const RexCaptureAnswer = obj({
	host: RexHostField,
	session: opt(RexSessionField),
	window: opt(RexWindowField),
	block: RexBlockField,
	label: opt(described(str(), "The block's label.")),
	format: RexCaptureFormat,
	output: described(str(), "The output: plain text, HTML, or VT escape sequences, as format says."),
	chars: described(int(), "The full captured length before cutting."),
	truncated: described(bool(), "Whether output holds the last maxChars characters and earlier output was left out."),
});

/** What `rex_capture` answers (see `RexCaptureAnswer`). */
export type RexCaptureAnswer = Static<typeof RexCaptureAnswer>;

/** One Rex forward as listed. */
export const RexForwardRow = obj({
	forward: described(str(), "A forward's id (its block id), what close_forward takes."),
	session: RexSessionField,
	state: described(str(), "active, away while its client is disconnected, or orphaned once nothing carries it."),
	direction: described(str(), "local (-L: listens where the rex command runs) or remote (-R: listens on the server)."),
	listen: described(str(), "The address, port or socket it listens on."),
	connect: described(str(), "The address, port or socket it connects to."),
	connections: described(int(), "How many connections it carries now."),
});

/** One Rex forward (see `RexForwardRow`). */
export type RexForwardRow = Static<typeof RexForwardRow>;

/** What `rex_forwards` answers. */
export const RexForwardsAnswer = obj({
	host: RexHostField,
	forwards: described(arr(RexForwardRow), "The forwards there, in Rex's order."),
	warning: opt(described(str(), "What Rex warned on stderr (such as orphaned forwards to close).")),
});

/** What `rex_forwards` answers (see `RexForwardsAnswer`). */
export type RexForwardsAnswer = Static<typeof RexForwardsAnswer>;

/** What `rex_new_session` answers: the new session and its first block. */
export const RexNewSessionAnswer = obj({
	host: RexHostField,
	session: RexSessionField,
	window: RexWindowField,
	blocks: described(arr(RexBlockField), "The blocks of its first tab, oldest first."),
});

/** What `rex_new_session` answers (see `RexNewSessionAnswer`). */
export type RexNewSessionAnswer = Static<typeof RexNewSessionAnswer>;

/** What `rex_run` answers: the new tab/pane, and its exit when waited for. */
export const RexRunAnswer = obj({
	host: RexHostField,
	session: RexSessionField,
	window: RexWindowField,
	blocks: described(arr(RexBlockField), "The blocks the command opened (the new pane's id is blocks[0])."),
	exitCode: opt(
		described(
			union([int(), nul()]),
			"With wait: the command's exit code; null when it was still running after 30 seconds.",
		),
	),
	timedOut: opt(described(bool(), "With wait: true when the command had not ended after 30 seconds.")),
});

/** What `rex_run` answers (see `RexRunAnswer`). */
export type RexRunAnswer = Static<typeof RexRunAnswer>;

/** What `rex_send` answers: what was typed and where. */
export const RexSendAnswer = obj({
	host: RexHostField,
	block: RexBlockField,
	textSent: described(bool(), "Whether text was sent (via rex send, exactly as given, no Enter added)."),
	keys: described(arr(str()), "The key presses sent after it, in order (Rex key names such as enter or ctrl+c)."),
});

/** What `rex_send` answers (see `RexSendAnswer`). */
export type RexSendAnswer = Static<typeof RexSendAnswer>;

/** What `rex_close` closed. */
export const RexCloseAnswer = obj({
	host: RexHostField,
	closed: described(oneOf("block", "window", "session"), "What was closed: a block (pane), window (tab), or session."),
	target: described(str(), "The closed block's, window's or session's id."),
	session: opt(described(str(), "The session it belonged to, when it was closed by block or window.")),
});

/** What `rex_close` closed (see `RexCloseAnswer`). */
export type RexCloseAnswer = Static<typeof RexCloseAnswer>;

/** What `rex_rename` renamed. */
export const RexRenameAnswer = obj({
	host: RexHostField,
	renamed: described(
		oneOf("session", "window", "block"),
		"What was renamed: the session, a tab (window), or a block.",
	),
	target: described(str(), "The renamed session's, window's or block's id."),
	name: described(str(), "Its new label."),
	session: opt(described(str(), "Its session's id, when a window or block was renamed.")),
});

/** What `rex_rename` renamed (see `RexRenameAnswer`). */
export type RexRenameAnswer = Static<typeof RexRenameAnswer>;

/** What `rex_copy_to_host` and `rex_copy_from_host` answer. */
export const RexCopyAnswer = obj({
	host: RexHostField,
	toHost: described(bool(), "Whether it copied to the host (else from the host to This device)."),
	local: described(str(), "The path on This device, as resolved."),
	remote: described(str(), "The path on the host, as given (relative to its account's home unless absolute)."),
	recursive: described(bool(), "Whether directories were copied too."),
	session: RexSessionField,
});

/** What a copy answers (see `RexCopyAnswer`). */
export type RexCopyAnswer = Static<typeof RexCopyAnswer>;

/** What `rex_close_forward` answers. */
export const RexCloseForwardAnswer = obj({
	host: RexHostField,
	closed: described(arr(str()), "The forward ids closed."),
});

/** What `rex_close_forward` answers (see `RexCloseForwardAnswer`). */
export type RexCloseForwardAnswer = Static<typeof RexCloseForwardAnswer>;

/** What a forward-opening tool answers: ready only on evidence, or explicitly uncertain. */
export const RexForwardActionAnswer = obj({
	host: RexHostField,
	action: described(
		oneOf("new", "open", "share"),
		"Which verb ran: new (raw -L/-R), open (a Rex-side target on This device), or share (a local target on the Rex server).",
	),
	status: described(
		oneOf("ready", "uncertain"),
		"ready: rex forward ls showed the new active forward(s); uncertain: the wait ran out and nothing is confirmed listening.",
	),
	session: RexSessionField,
	ids: described(
		arr(str()),
		"The forward ids (block:…) this call opened or reused, from rex forward ls; with uncertain, any ids that appeared.",
	),
	addresses: described(
		arr(str()),
		"The listening addresses from rex forward ls (e.g. 127.0.0.1:54321), aligned with ids; empty when uncertain.",
	),
	urls: described(
		arr(str()),
		"URLs printed by rex forward open/share (or derived for reused/new rows), aligned where known; empty for new and when uncertain.",
	),
	reused: described(
		bool(),
		"True when matching active forwards already existed and were reused instead of starting new ones.",
	),
	forwards: described(arr(RexForwardRow), "The forwards in the session after the call."),
	detail: opt(described(str(), "Why the outcome is uncertain.")),
	log: opt(described(str(), "The tail of the rex command's log (with uncertain, for what it printed).")),
});

/** What a forward-opening tool answers (see `RexForwardActionAnswer`). */
export type RexForwardActionAnswer = Static<typeof RexForwardActionAnswer>;
