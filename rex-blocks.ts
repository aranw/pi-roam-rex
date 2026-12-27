// The plugin's way around Rex's blocks and sessions on a Rex target: the one session it keeps on every target, blocks
// that run a command to its end (`runInRexBlock`), blocks that stay (`newRexBlock`), and what a block's `process` call
// says about it. A target is a Rex host's label, or `""` for the Rex server on this machine (`rexOn`).

import { REX_SESSION_LABEL } from "./own.ts";
import { parseRexJson, rexOn } from "./rex.ts";

/** How often a wait asks again. */
export const POLL_MS = 150;

/** Sleeps `ms`. */
export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** What `rex block call ... process` answers that the plugin reads: the last exit and the home blocks start in. */
export type RexBlockProcess = {
	readonly last_exit?: { readonly exit_code?: number | null } | null;
	readonly home?: string;
};

/**
 * The id of the plugin's session on Rex target `host` (`""`: this machine), made there when it has none. Every
 * relay, worker and short command the plugin runs on a target lives in this one session.
 */
export async function ensureRexSession(host: string): Promise<string> {
	const listed = await rexOn(host, ["ls", "--json"], { timeoutMs: 15_000 });
	const sessions = parseRexJson<{ sessions?: { session_id: string; label?: string }[] }>(
		listed,
		`listing the sessions on ${hostName(host)}`,
	);
	const found = (sessions.sessions ?? []).find((session) => session.label === REX_SESSION_LABEL);
	if (found !== undefined) return found.session_id;
	const made = await rexOn(host, ["api", "call", "session.create", JSON.stringify({ label: REX_SESSION_LABEL })], {
		timeoutMs: 15_000,
	});
	const { session_id } = parseRexJson<{ session_id?: string }>(
		made,
		`making the plugin's session on ${hostName(host)}`,
	);
	if (session_id === undefined) throw new Error(`aranw.rex: ${hostName(host)} made no session for the plugin`);
	return session_id;
}

/** `host`'s name in the plugin's plain words. */
export function hostName(host: string): string {
	return host === "" ? "this machine's Rex" : host;
}

/**
 * A detached terminal block in `session` on `host` running `command`; `closes` closes the block when the command
 * ends. With `login`, the command runs through the account's default login shell, which reads its startup files, so
 * it starts with the PATH and other variables the person's shell gives them (without it the block runs `command`
 * directly, in Rex's own environment). Answers the block's id.
 */
export async function newRexBlock(
	host: string,
	session: string,
	label: string,
	command: readonly string[],
	closes: boolean,
	login = false,
): Promise<string> {
	const args = {
		flavor: "com.superlogical.terminal.shell",
		label,
		options: {
			...(login ? {} : { shell: "none" }),
			command: [...command],
			exit: { on_completion: closes },
		},
	};
	const made = await rexOn(host, ["api", "call", "-s", session, "session.new_block", JSON.stringify(args)], {
		timeoutMs: 15_000,
	});
	const { block_id } = parseRexJson<{ block_id?: string | null }>(made, `starting ${label} on ${hostName(host)}`);
	if (block_id === null || block_id === undefined)
		throw new Error(`aranw.rex: ${hostName(host)} made no block for ${label}`);
	return block_id;
}

/**
 * A fresh Rex session on `host` with one visible window and one terminal block that runs `command`; the block closes
 * when the command ends (and with it the session, in `destroyRexSession`). Answers the session's and the block's ids.
 */
export async function newRexSessionBlock(
	host: string,
	sessionLabel: string,
	windowLabel: string,
	blockLabel: string,
	command: readonly string[],
): Promise<{ readonly session: string; readonly block: string }> {
	const args = {
		label: sessionLabel,
		initial_windows: [
			{
				window_label: windowLabel,
				layout: {
					block: {
						flavor: "com.superlogical.terminal.shell",
						label: blockLabel,
						options: { shell: "none", command: [...command], exit: { on_completion: true } },
					},
				},
			},
		],
	};
	const made = await rexOn(host, ["api", "call", "session.create", JSON.stringify(args)], { timeoutMs: 15_000 });
	const parsed = parseRexJson<{
		session_id?: string | null;
		initial_windows?: readonly { readonly block_ids?: readonly (string | null)[] | null }[] | null;
	}>(made, `starting ${blockLabel} on ${hostName(host)}`);
	const block = parsed.initial_windows?.[0]?.block_ids?.[0];
	if (typeof parsed.session_id !== "string" || parsed.session_id === "" || typeof block !== "string" || block === "") {
		throw new Error(`aranw.rex: ${hostName(host)} made no block for ${blockLabel}`);
	}
	return { session: parsed.session_id, block };
}

/** Destroys the Rex session `session` on `host`, quietly: a session already gone is no problem. */
export async function destroyRexSession(host: string, session: string): Promise<void> {
	await rexOn(host, ["api", "call", "session.destroy", JSON.stringify({ session_id: session })], {
		timeoutMs: 8000,
	}).catch(() => {});
}

/** Closes block `block` in `session` on `host`, quietly: a block already gone is no problem. */
export async function closeRexBlock(host: string, session: string, block: string): Promise<void> {
	await rexOn(host, ["api", "call", "-s", session, "block.close", JSON.stringify({ block_id: block })], {
		timeoutMs: 8000,
	}).catch(() => {});
}

/** Asks block `block` in `session` on `host` about itself: its last exit, and the home its commands start in. */
export async function blockProcess(host: string, session: string, block: string): Promise<RexBlockProcess | undefined> {
	const asked = await rexOn(host, ["block", "call", "-s", session, "-b", block, "process"], { timeoutMs: 8000 });
	if (!asked.ok) return undefined;
	try {
		return JSON.parse(asked.stdout) as RexBlockProcess;
	} catch {
		return undefined;
	}
}

/** What `runInRexBlock` learned: the command's exit code (0 when it worked) and the home blocks start in. */
export type RanBlock = { readonly home: string | undefined };

/** What a block's command did: its exit code (`null`: still running at the timeout) and the home blocks start in. */
export type BlockExit = { readonly code: number | null; readonly home: string | undefined };

/**
 * Runs `command` in a detached block of `session` on `host` and waits for its exit (`timeoutMs`, default 20 s);
 * answers its exit code (`null` when it did not end in time). The block is closed either way.
 */
export async function exitInRexBlock(
	host: string,
	session: string,
	label: string,
	command: readonly string[],
	timeoutMs = 20_000,
): Promise<BlockExit> {
	const block = await newRexBlock(host, session, label, command, false);
	let code: number | null = null;
	let home: string | undefined;
	try {
		const until = Date.now() + timeoutMs;
		while (Date.now() < until && code === null) {
			const process = await blockProcess(host, session, block);
			if (process?.home !== undefined) home = process.home;
			const exit = process?.last_exit;
			if (exit !== null && exit !== undefined && typeof exit.exit_code === "number") code = exit.exit_code;
			if (code === null) await sleep(POLL_MS);
		}
	} finally {
		await closeRexBlock(host, session, block);
	}
	return { code, home };
}

/**
 * Runs `command` in a detached block of `session` on `host`, waits for its exit (`timeoutMs`, default 20 s) and
 * answers what the block said. Throws when the command failed or did not end in time.
 */
export async function runInRexBlock(
	host: string,
	session: string,
	label: string,
	command: readonly string[],
	timeoutMs = 20_000,
): Promise<RanBlock> {
	const { code, home } = await exitInRexBlock(host, session, label, command, timeoutMs);
	if (code !== 0) {
		throw new Error(
			`${label} on ${hostName(host)} ${code === null ? "did not finish in time" : `failed (exit ${code})`}`,
		);
	}
	return { home };
}

/**
 * The home folder of the account `host`'s Rex blocks start in (`""`: this machine's own home). Asked once per call:
 * a block answers it in its `process`, and the plugin's session on `host` is where that block lives.
 */
export async function rexHome(host: string): Promise<string> {
	const session = await ensureRexSession(host);
	const ran = await runInRexBlock(host, session, "pi-roam-rex-home", ["/bin/sh", "-c", ":"]);
	if (ran.home === undefined || !ran.home.startsWith("/")) {
		throw new Error(`aranw.rex: could not read the home folder of ${hostName(host)}`);
	}
	return ran.home;
}

/** The folder on `home` below which the plugin keeps its things on a Rex target. */
export function hostDirPath(home: string): string {
	return `${home}/.local/share/pi-roam-rex`;
}
