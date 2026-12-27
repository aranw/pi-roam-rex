// The rex plugin's own names, which its facets share: not its public API (its contract files).

import {
	arr,
	bool,
	int,
	method,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { RexHostId } from "./contract.ts";
import { rexPlugin } from "./plugin.ts";
import {
	RexBlockAnswer,
	RexCaptureAnswer,
	RexCaptureFormat,
	RexCloseAnswer,
	RexCloseForwardAnswer,
	RexCopyAnswer,
	RexForwardActionAnswer,
	RexForwardsAnswer,
	RexHostsAnswer,
	RexNewSessionAnswer,
	RexRenameAnswer,
	RexRunAnswer,
	RexSendAnswer,
	RexSessionAnswer,
	RexSessionsAnswer,
} from "./tool-answers.ts";

/** A Rex host's stored configuration: the host's label in Rex and the port its relay listens on there. */
export const RexHostConfig = obj({ host: str(), port: int() });

/** A Rex host's stored configuration (see `RexHostConfig`). */
export type RexHostConfig = Static<typeof RexHostConfig>;

/** What the server's relay manager gives a caller: the local port of the server's forward to the host. */
export const RexTarget = obj({ port: int() });

/** What the server's relay manager gives (see `RexTarget`). */
export type RexTarget = Static<typeof RexTarget>;

/**
 * Where a session's worker runs in Rex, answered to that worker only: `onRex` false when it runs elsewhere (on This
 * device), else its Rex coordinates. Its own awareness section, own-pane guard and program-status reports use it.
 */
export const RexWhereAnswer = obj({
	onRex: bool(),
	/** The Rex host label, or `""` for Rex on this machine. */
	host: str(),
	/** The Rex session the worker's launcher runs in. */
	rexSession: opt(str()),
	/** The Rex block (pane) that runs the worker's launcher. */
	rexBlock: opt(str()),
	/** The Rex session's label. */
	sessionLabel: opt(str()),
	/** The pane's label. */
	blockLabel: opt(str()),
	/** The tab's label. */
	windowLabel: opt(str()),
});

/** Where a worker runs in Rex (see `RexWhereAnswer`). */
export type RexWhereAnswer = Static<typeof RexWhereAnswer>;

/**
 * A session's worker's way to a Rex host: for the session's agent with Work on `machine` in `workspace` (the machine
 * rule), `target` makes sure the relay and the server's forward are up and answers the port the worker should connect
 * to: the server's forward, or, for a worker running on that Rex machine itself, the relay's own port there.
 */
export const RexTargets = rexPlugin.remote("targets", {
	version: 1,
	params: { workspace: WorkspaceId, machine: RexHostId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		target: method(undefined, RexTarget),
	},
});

/** The server's relay manager (`RelayManager`, in `relays.ts`): a Rex host's local forward port, made ready first. */
export const RexRelays = rexPlugin.local("relays", {
	version: 1,
	params: {},
	members: {
		/** Makes host `machine`'s relay and forward ready and answers the forward's local port. */
		target: method(obj({ machine: RexHostId }), RexTarget),
		/**
		 * Session `session`'s worker's target on Rex machine `machine`: its host's own relay port when the worker runs
		 * on that machine, else the same as `target`.
		 */
		workerTarget: method(obj({ machine: RexHostId, session: SessionId }), RexTarget),
		/** Stops the forward kept for host `machine` (its thing is gone). */
		forget: method(obj({ machine: RexHostId })),
	},
});

/** The execution environment id of files on Rex host `machine` (`FileSystem.id`). */
export function filesOf(machine: RexHostId): string {
	return `aranw.rex:${machine}`;
}

/** The label of the one Rex session this plugin keeps its relay blocks and forwards in, on every Rex host. */
export const REX_SESSION_LABEL = "pi-roam-rex";

/** The folder, below a Rex host's home, where the plugin puts `rex-relay` and `pi-env`. */
export const HOST_DIR = ".local/share/pi-roam-rex";

/** The longest selector, label or host argument the Rex tools take. */
const REX_NAME_MAX = 256;

/** The longest command line, text or path the Rex tools take. */
const REX_TEXT_MAX = 4096;

/** The longest command line (`run`, `new_session`) or typed text (`send`) the Rex tools take, in characters. */
const REX_SCRIPT_MAX = 64 * 1024;

/** A Rex host parameter: a label from `rex_hosts`, or left out for Rex on this machine. */
const Host = opt(str({ min: 1, max: REX_NAME_MAX }));

/** A session selector: id, label, or a unique id suffix. */
const SessionName = str({ min: 1, max: REX_NAME_MAX });

/** A tab selector: label, id, unique id suffix, or 1-based number in its session. */
const WindowName = str({ min: 1, max: REX_NAME_MAX });

/** A block selector: id, label, or unique id suffix (an id or suffix alone when no session is given). */
const BlockName = str({ min: 1, max: REX_NAME_MAX });

/** A path on This device or a Rex host. */
const PathText = str({ min: 1, max: REX_TEXT_MAX });

/**
 * The agents' Rex tools on the server: each method does what the tool of the same verb does in the session it is
 * admitted for (`session`: its worker's session, the one whose agents' Work gates the target host). Admitted only to
 * session workers (`admit: workerOnly` in `tools-object.ts`); every method reads the session's agents' answers now to
 * check the machine rule: Work on Rex (this machine) for Rex here, or on a Rex host machine for a host by its label.
 */
export const RexTools = rexPlugin.remote("rex-tools", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		/** Where the calling session's own worker runs in Rex (not a tool; the worker's awareness and status read it). */
		where: method(undefined, RexWhereAnswer),
		/** `rex_hosts`: the hosts this machine's rex knows, with reachability when `check`. */
		hosts: method(obj({ check: opt(bool()) }), RexHostsAnswer),
		/** `rex_sessions`: a host's Rex sessions, optionally filtered by a text in the label or id. */
		sessions: method(obj({ host: Host, filter: opt(str({ min: 1, max: REX_NAME_MAX })) }), RexSessionsAnswer),
		/** `rex_session`: one session's tabs (windows), layout and blocks, and its detached blocks. */
		session: method(obj({ host: Host, session: SessionName }), RexSessionAnswer),
		/** `rex_block`: one block's details and live process state (foreground command and cwd, screen, modes). */
		block: method(
			obj({
				host: Host,
				block: opt(BlockName),
				session: opt(SessionName),
				window: opt(WindowName),
				modes: opt(bool()),
			}),
			RexBlockAnswer,
		),
		/** `rex_capture`: a block's output as bounded text, HTML or VT. */
		capture: method(
			obj({
				host: Host,
				block: opt(BlockName),
				session: opt(SessionName),
				window: opt(WindowName),
				trim: opt(bool()),
				unwrap: opt(bool()),
				format: opt(RexCaptureFormat),
				maxChars: opt(int({ min: 100, max: 64_000 })),
			}),
			RexCaptureAnswer,
		),
		/** `rex_forwards`: forwards on a host, in one session or in all. */
		forwards: method(obj({ host: Host, session: opt(SessionName) }), RexForwardsAnswer),
		/** `rex_new_session`: a new session with one tab and one block (a shell, or running `command`). */
		newSession: method(
			obj({
				host: Host,
				label: opt(str({ min: 1, max: REX_NAME_MAX })),
				window: opt(str({ min: 1, max: REX_NAME_MAX })),
				cwd: opt(str({ min: 1, max: REX_TEXT_MAX })),
				command: opt(str({ min: 1, max: REX_SCRIPT_MAX })),
				keepOpen: opt(bool()),
			}),
			RexNewSessionAnswer,
		),
		/** `rex_run`: a command (or an interactive shell) in a new tab, or in a split beside an anchor block. */
		run: method(
			obj({
				host: Host,
				session: SessionName,
				command: opt(str({ min: 1, max: REX_SCRIPT_MAX })),
				tab: opt(str({ min: 1, max: REX_NAME_MAX })),
				split: opt(oneOf("right", "left", "above", "below")),
				anchor: opt(BlockName),
				cwd: opt(str({ min: 1, max: REX_TEXT_MAX })),
				label: opt(str({ min: 1, max: REX_NAME_MAX })),
				focus: opt(bool()),
				wait: opt(bool()),
				keepOpen: opt(bool()),
			}),
			RexRunAnswer,
		),
		/** `rex_send`: text (sent exactly) and/or Rex key presses into a block. */
		send: method(
			obj({
				host: Host,
				block: opt(BlockName),
				session: opt(SessionName),
				window: opt(WindowName),
				text: opt(str({ min: 1, max: REX_SCRIPT_MAX })),
				keys: opt(arr(str({ min: 1, max: 64 }), { min: 1, max: 64 })),
			}),
			RexSendAnswer,
		),
		/** `rex_close`: close a block, a tab (window) in a session, or a whole session. */
		close: method(
			obj({
				host: Host,
				block: opt(BlockName),
				session: opt(SessionName),
				window: opt(WindowName),
			}),
			RexCloseAnswer,
		),
		/** `rex_rename`: rename a session, a tab (window), or a block. */
		rename: method(
			obj({
				host: Host,
				session: opt(SessionName),
				window: opt(WindowName),
				block: opt(BlockName),
				name: str({ min: 1, max: REX_NAME_MAX }),
			}),
			RexRenameAnswer,
		),
		/** `rex_copy_to_host`: copy a file or folder from This device to a Rex host. */
		copyToHost: method(
			obj({
				host: str({ min: 1, max: REX_NAME_MAX }),
				local: PathText,
				remote: PathText,
				recursive: opt(bool()),
				session: opt(SessionName),
			}),
			RexCopyAnswer,
		),
		/** `rex_copy_from_host`: copy a file or folder from a Rex host to This device. */
		copyFromHost: method(
			obj({
				host: str({ min: 1, max: REX_NAME_MAX }),
				remote: PathText,
				local: PathText,
				recursive: opt(bool()),
				session: opt(SessionName),
			}),
			RexCopyAnswer,
		),
		/** `rex_new_forward`: raw `rex forward new` -L/-R forwards, detached in a session (default pi-roam-rex). */
		newForward: method(
			obj({
				host: Host,
				session: opt(SessionName),
				forwards: arr(
					obj({
						direction: oneOf("local", "remote"),
						spec: str({ min: 1, max: 1024 }),
					}),
					{ min: 1, max: 32 },
				),
				expose: opt(bool()),
			}),
			RexForwardActionAnswer,
		),
		/** `rex_open_forward`: `rex forward open --url-only` a Rex-side target, listening on This device. */
		openForward: method(
			obj({
				host: Host,
				session: opt(SessionName),
				target: str({ min: 1, max: 1024 }),
				bind: opt(str({ min: 1, max: 256 })),
				port: opt(int({ min: 0, max: 65535 })),
				expose: opt(bool()),
			}),
			RexForwardActionAnswer,
		),
		/** `rex_share_forward`: `rex forward share` a local target, listening on the Rex server. */
		shareForward: method(
			obj({
				host: Host,
				session: opt(SessionName),
				target: str({ min: 1, max: 1024 }),
				bind: opt(str({ min: 1, max: 256 })),
				port: opt(int({ min: 0, max: 65535 })),
				expose: opt(bool()),
			}),
			RexForwardActionAnswer,
		),
		/** `rex_close_forward`: close forwards by id, or the orphaned or all forwards in a session (or every session). */
		closeForward: method(
			obj({
				host: Host,
				ids: opt(arr(str({ min: 1, max: 200 }), { min: 1, max: 64 })),
				session: opt(SessionName),
				orphaned: opt(bool()),
				all: opt(bool()),
			}),
			RexCloseForwardAnswer,
		),
	},
});
