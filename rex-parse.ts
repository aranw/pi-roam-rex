// Pure reading of the JSON Rex commands answer: resolving a session, tab (Rex window) or block (pane) by id, label or
// id suffix, saying a window's layout as text, and summarizing a session's inspection (`rex session inspect --json`
// and `rex block ls --json`) as the agents' `rex_session` answer. No I/O: `tools-object.ts` runs rex and hands the
// answers here; the tests drive the fixtures directly.

import { ChordError, invalid } from "@earendil-works/pi-roam/v1";
import type {
	RexBlockInputMode,
	RexBlockSize,
	RexBlockSummary,
	RexProgramStatusRecord,
	RexSessionAnswer,
	RexWindowRow,
} from "./tool-answers.ts";

/** A value of unknown JSON as an object, or none. */
export function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/** The string `value` is, or none (a number or boolean is no text). */
export function text(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

/** The finite integer `value` is, or none. */
export function whole(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** A Rex answer in no shape this plugin reads (a newer or older rex): reported, never silently taken as empty. */
export function malformed(what: string): ChordError {
	return new ChordError({
		code: "unavailable",
		message: `rex: ${what} was not in the shape this plugin reads; check that rex is installed and up to date on the server`,
	});
}

/** The non-empty string `value` is, or none. */
function nonEmpty(value: unknown): string | undefined {
	const valueText = text(value);
	return valueText === undefined || valueText === "" ? undefined : valueText;
}

/** A terminal title answer (`rex block call title`): its non-empty title, else none. */
export function titleAnswer(raw: unknown): string | undefined {
	return nonEmpty(record(raw)?.title);
}

/** A reported folder answer (`rex block call pwd`): its non-empty pwd, else none. */
export function pwdAnswer(raw: unknown): string | undefined {
	return nonEmpty(record(raw)?.pwd);
}

/**
 * The records of `rex block call program_status`: official Rex's and rexweb's shapes, read tolerantly. Optional
 * metadata: odd fields are ignored and an unreadable answer is no records, never `malformed`.
 */
export function programStatusRecords(raw: unknown): RexProgramStatusRecord[] {
	const root = record(raw);
	if (root === undefined || !Array.isArray(root.records)) return [];
	const records: RexProgramStatusRecord[] = [];
	for (const item of root.records) {
		const row = record(item);
		if (row === undefined) continue;
		const state = nonEmpty(row.state);
		const kind = nonEmpty(row.kind);
		const app = nonEmpty(row.app);
		const effectiveApp = nonEmpty(row.effective_app);
		const title = nonEmpty(row.title);
		const message = nonEmpty(row.message);
		const id = nonEmpty(row.id);
		const updatedAt = nonEmpty(row.updated_at);
		const progressValue = whole(row.progress);
		const progress =
			progressValue !== undefined && progressValue >= 0 && progressValue <= 100 ? progressValue : undefined;
		const ownerRaw = record(row.owner);
		const ownerPid = whole(ownerRaw?.pid);
		const ownerName = nonEmpty(ownerRaw?.name);
		const owner =
			ownerPid === undefined && ownerName === undefined
				? undefined
				: {
						...(ownerPid === undefined ? {} : { pid: ownerPid }),
						...(ownerName === undefined ? {} : { name: ownerName }),
					};
		const entry: RexProgramStatusRecord = {
			...(state === undefined ? {} : { state }),
			...(kind === undefined ? {} : { kind }),
			...(app === undefined ? {} : { app }),
			...(effectiveApp === undefined ? {} : { effectiveApp }),
			...(title === undefined ? {} : { title }),
			...(message === undefined ? {} : { message }),
			...(progress === undefined ? {} : { progress }),
			...(id === undefined ? {} : { id }),
			...(updatedAt === undefined ? {} : { updatedAt }),
			...(owner === undefined ? {} : { owner }),
		};
		if (Object.keys(entry).length > 0) records.push(entry);
	}
	return records;
}

/** A terminal grid size answer (`rex block call size`): positive columns and rows, else none. */
export function sizeAnswer(raw: unknown): RexBlockSize | undefined {
	const root = record(raw);
	if (root === undefined) return undefined;
	const columns = whole(root.columns);
	const rows = whole(root.rows);
	if (columns === undefined || rows === undefined || columns <= 0 || rows <= 0) return undefined;
	const cellWidthPx = whole(root.cell_width_px);
	const cellHeightPx = whole(root.cell_height_px);
	return {
		columns,
		rows,
		...(cellWidthPx === undefined || cellWidthPx <= 0 ? {} : { cellWidthPx }),
		...(cellHeightPx === undefined || cellHeightPx <= 0 ? {} : { cellHeightPx }),
	};
}

/** A terminal input mode answer (`rex block call input_mode`): all three booleans, else none. */
export function inputModeAnswer(raw: unknown): RexBlockInputMode | undefined {
	const root = record(raw);
	if (root === undefined) return undefined;
	const { echo, canonical, signals } = root;
	if (typeof echo !== "boolean" || typeof canonical !== "boolean" || typeof signals !== "boolean") {
		return undefined;
	}
	return { echo, canonical, signals };
}

/** One block inspection: its id, session, raw block record and the API methods its flavor offers. */
export type RawBlockInspect = {
	readonly blockId: string;
	readonly session: string;
	readonly block: Record<string, unknown>;
	readonly methods: readonly string[];
};

/**
 * Reads `rex block inspect --json` (`raw`): official Rex includes `session_id`, while rexweb's single-block answer
 * has only `block` and `api`; `knownSession` fills the session in when the caller already knows it. Without either,
 * the answer is refused as malformed.
 */
export function rawBlockInspect(raw: unknown, knownSession?: string): RawBlockInspect {
	const root = record(raw);
	const blockObj = record(root?.block);
	const blockId = nonEmpty(blockObj?.block_id);
	const session = nonEmpty(root?.session_id) ?? nonEmpty(knownSession);
	if (root === undefined || blockObj === undefined || blockId === undefined || session === undefined) {
		throw malformed("rex block inspect --json");
	}
	const methods = Object.keys(record(record(root.api)?.methods) ?? {});
	return { blockId, session, block: blockObj, methods };
}

/** A session as the plugin resolves and lists it. */
export type SessionRow = { readonly session: string; readonly label: string };

/** A tab (window) as the plugin resolves it. */
export type NamedWindow = { readonly window: string; readonly label: string; readonly number: number };

/** A block (pane) as the plugin resolves it, with the tab it is placed in (none when detached). */
export type NamedBlock = { readonly block: string; readonly label: string; readonly window?: string };

/** The sessions of `rex ls --json`. */
export function sessionRows(answer: unknown): SessionRow[] {
	const root = record(answer);
	if (root === undefined) throw malformed("rex ls --json");
	const raw = root.sessions;
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) throw malformed("rex ls --json");
	const rows: SessionRow[] = [];
	for (const item of raw) {
		const row = record(item);
		const session = text(row?.session_id);
		if (session === undefined) throw malformed("a session in rex ls --json");
		rows.push({ session, label: text(row?.label) ?? "" });
	}
	return rows;
}

/** The raw blocks of `rex block ls --json`. */
export function rawBlocksOf(answer: unknown): Record<string, unknown>[] {
	const root = record(answer);
	if (root === undefined || !Array.isArray(root.blocks)) throw malformed("rex block ls --json");
	return root.blocks.map((item) => {
		const row = record(item);
		if (row === undefined || text(row.block_id) === undefined) throw malformed("a block in rex block ls --json");
		return row;
	});
}

/** A block as its summary lists it; a detached one has no `window`. */
export function blockSummary(raw: Record<string, unknown>, window?: string): RexBlockSummary {
	const block = text(raw.block_id);
	if (block === undefined) throw malformed("a block without an id");
	const creator = text(raw.creator_name);
	const placement = text(raw.placement);
	const placed = window ?? text(raw.window_id);
	const owner = text(raw.owner);
	return {
		block,
		label: text(raw.label) ?? "",
		flavor: text(raw.flavor) ?? "",
		...(creator === undefined ? {} : { creator }),
		...(placement === undefined ? {} : { placement }),
		...(placed === undefined ? {} : { window: placed }),
		...(owner === undefined ? {} : { owner }),
	};
}

/** The block ids `window` holds: its layers' blocks, else the leaves of its layouts. */
function windowBlockIds(window: Record<string, unknown>): string[] {
	const layers = Array.isArray(window.layers) ? window.layers.map(record).filter((l) => l !== undefined) : [];
	const ids: string[] = [];
	const add = (id: string) => {
		if (!ids.includes(id)) ids.push(id);
	};
	let listed = false;
	for (const layer of layers) {
		if (!Array.isArray(layer.blocks)) continue;
		for (const block of layer.blocks) {
			const id = text(record(block)?.block_id);
			if (id !== undefined) {
				add(id);
				listed = true;
			}
		}
	}
	if (!listed) {
		const leaves = (node: unknown): void => {
			const item = record(node);
			if (item === undefined) return;
			const id = text(item.block_id);
			if (id !== undefined) add(id);
			const split = record(item.split);
			if (split !== undefined) {
				leaves(split.before);
				leaves(split.after);
			}
		};
		for (const layer of layers) leaves(layer.layout);
	}
	return ids;
}

/** One layout node as text: a block's id, or a split's direction and shares with its two sides. */
function layoutNode(node: unknown): string {
	const item = record(node);
	if (item === undefined) return "?";
	const id = text(item.block_id);
	if (id !== undefined) return id;
	const split = record(item.split);
	if (split !== undefined) {
		const direction = text(split.direction) ?? "split";
		const ratio = typeof split.ratio === "number" ? Math.round(split.ratio * 100) : 50;
		return `${direction} ${ratio}% [${layoutNode(split.before)}, ${layoutNode(split.after)}]`;
	}
	return "?";
}

/** A window's layout as text: its tiled layout(s) and any other layers, e.g. `horizontal 50% [block:a, block:b]`. */
export function layoutText(window: Record<string, unknown>): string {
	const layers = Array.isArray(window.layers) ? window.layers.map(record).filter((l) => l !== undefined) : [];
	if (layers.length === 0) return "(no panes)";
	return layers
		.map((layer) => {
			const kind = text(layer.kind) ?? "layer";
			if (kind === "tiled" && layer.layout !== undefined) return layoutNode(layer.layout);
			const ids = Array.isArray(layer.blocks)
				? layer.blocks.map((block) => text(record(block)?.block_id)).filter((id): id is string => id !== undefined)
				: [];
			return ids.length === 0 ? kind : `${kind} [${ids.join(", ")}]`;
		})
		.join(" + ");
}

/**
 * What `rex_session` answers from `rex session inspect --json` (`answer`) and `rex block ls --json` (`blocks`, the
 * session's): tabs in order, each with its layout and blocks, and the session's blocks that are in no tab.
 */
export function sessionAnswer(
	host: string,
	answer: unknown,
	blocks: readonly Record<string, unknown>[],
): RexSessionAnswer {
	const root = record(answer);
	if (root === undefined) throw malformed("rex session inspect --json");
	const session = text(root.session_id);
	if (session === undefined) throw malformed("rex session inspect --json");
	const label = text(root.label) ?? "";
	const active = text(root.active_window_id);
	const listed = new Map<string, RexBlockSummary>();
	for (const raw of blocks) {
		const summary = blockSummary(raw);
		listed.set(summary.block, summary);
	}
	const rawWindows = Array.isArray(root.windows) ? root.windows : [];
	const seen = new Set<string>();
	const windows: RexWindowRow[] = rawWindows.map((item, index) => {
		const window = record(item);
		const id = text(window?.window_id);
		if (window === undefined || id === undefined) throw malformed("a window in rex session inspect --json");
		const ids = windowBlockIds(window);
		// A block of the block list whose window_id names this tab but that the layers didn't list is kept too.
		for (const summary of listed.values()) {
			if (summary.window === id && !ids.includes(summary.block)) ids.push(summary.block);
		}
		const summaries: RexBlockSummary[] = [];
		for (const blockId of ids) {
			seen.add(blockId);
			const known = listed.get(blockId);
			const summary = known ?? blockSummary({ block_id: blockId, label: "", flavor: "" }, id);
			summaries.push(known === undefined ? { ...summary, placement: summary.placement ?? "placed" } : summary);
		}
		const focused = text(window.focused_block_id);
		return {
			window: id,
			label: text(window.label) ?? "",
			number: index + 1,
			active: id === active,
			...(focused === undefined ? {} : { focused }),
			layout: layoutText(window),
			blocks: summaries,
		};
	});
	const detached = [...listed.values()].filter((summary) => !seen.has(summary.block));
	return {
		host,
		session,
		label,
		...(active === undefined ? {} : { activeWindow: active }),
		windows,
		detached,
	};
}

/** The error for a selector no row matches, naming what is there instead. */
function noMatch<T>(
	kind: string,
	selector: string,
	where: string,
	rows: readonly T[],
	named: (row: T) => { readonly label: string; readonly id: string },
	describe: (row: T) => string,
): ChordError {
	const shown =
		rows.length === 0
			? `there are no ${kind}s ${where}`
			: `${kind}s ${where}: ${rows.slice(0, 12).map(describe).join(", ")}${rows.length > 12 ? ", …" : ""}`;
	return invalid("args", `rex: no ${kind} matches "${selector}" ${where}; ${shown}`, {
		// The rows' key list trimmed to the same candidates.
		rows: rows.slice(0, 12).map(named),
	});
}

/** The error for a selector matching more than one row. */
function tooMany<T>(
	kind: string,
	selector: string,
	where: string,
	rows: readonly T[],
	named: (row: T) => { readonly label: string; readonly id: string },
	describe: (row: T) => string,
): ChordError {
	return invalid(
		"args",
		`rex: "${selector}" matches more than one ${kind} ${where}: ${rows.slice(0, 12).map(describe).join(", ")}; use a full id`,
		{ rows: rows.slice(0, 12).map(named) },
	);
}

/** Resolves session selector `selector` (id, label, or unique id suffix) among `rows`, on `where`. */
export function resolveSessionRow(rows: readonly SessionRow[], selector: string, where: string): SessionRow {
	const wanted = selector.trim();
	if (wanted === "") throw invalid("args", "rex: a session selector is required");
	const named = (row: SessionRow) => ({ label: row.label, id: row.session });
	const describe = (row: SessionRow) => `"${row.label}" (${row.session})`;
	const exact = rows.filter((row) => row.session === wanted || row.session === `session:${wanted}`);
	if (exact.length === 1) return exact[0]!;
	const labelled = rows.filter((row) => row.label === wanted);
	if (labelled.length === 1) return labelled[0]!;
	if (labelled.length > 1) throw tooMany("session", selector, where, labelled, named, describe);
	const suffixed = rows.filter((row) => row.session.endsWith(wanted));
	if (suffixed.length === 1) return suffixed[0]!;
	if (suffixed.length > 1) throw tooMany("session", selector, where, suffixed, named, describe);
	throw noMatch("session", selector, where, rows, named, describe);
}

/** Resolves tab selector `selector` (number, id, label, or unique id suffix) in `windows` of session `sessionLabel`. */
export function resolveWindowRow<T extends NamedWindow>(
	windows: readonly T[],
	selector: string,
	sessionLabel: string,
): T {
	const wanted = selector.trim();
	const where = `in session "${sessionLabel}"`;
	if (wanted === "") throw invalid("args", "rex: a tab selector is required");
	const named = (row: T) => ({ label: row.label, id: row.window });
	const describe = (row: T) => `${row.number}. "${row.label}" (${row.window})`;
	if (/^\d+$/.test(wanted)) {
		const number = Number(wanted);
		const found = windows.find((row) => row.number === number);
		if (found !== undefined) return found;
		throw noMatch("tab", selector, where, windows, named, describe);
	}
	const exact = windows.filter((row) => row.window === wanted || row.window === `window:${wanted}`);
	if (exact.length === 1) return exact[0]!;
	const labelled = windows.filter((row) => row.label === wanted);
	if (labelled.length === 1) return labelled[0]!;
	if (labelled.length > 1) throw tooMany("tab", selector, where, labelled, named, describe);
	const suffixed = windows.filter((row) => row.window.endsWith(wanted));
	if (suffixed.length === 1) return suffixed[0]!;
	if (suffixed.length > 1) throw tooMany("tab", selector, where, suffixed, named, describe);
	throw noMatch("tab", selector, where, windows, named, describe);
}

/**
 * Resolves block selector `selector` (id, label, or unique id suffix) among `blocks` `where`: finds a block by id,
 * else a unique label, else a unique id suffix.
 */
export function resolveBlockRow<T extends NamedBlock>(blocks: readonly T[], selector: string, where: string): T {
	const wanted = selector.trim();
	if (wanted === "") throw invalid("args", "rex: a block selector is required");
	const named = (row: T) => ({ label: row.label, id: row.block });
	const describe = (row: T) => `"${row.label}" (${row.block})`;
	const exact = blocks.filter((row) => row.block === wanted || row.block === `block:${wanted}`);
	if (exact.length === 1) return exact[0]!;
	const labelled = blocks.filter((row) => row.label === wanted);
	if (labelled.length === 1) return labelled[0]!;
	if (labelled.length > 1) throw tooMany("block", selector, where, labelled, named, describe);
	const suffixed = blocks.filter((row) => row.block.endsWith(wanted));
	if (suffixed.length === 1) return suffixed[0]!;
	if (suffixed.length > 1) throw tooMany("block", selector, where, suffixed, named, describe);
	throw noMatch("block", selector, where, blocks, named, describe);
}

/** The blocks of a session's block list as resolver rows, with their labels and tabs. */
export function blockRowsOf(
	blocks: readonly Record<string, unknown>[],
): (NamedBlock & { readonly raw: Record<string, unknown> })[] {
	return blocks.map((raw) => {
		const block = text(raw.block_id);
		if (block === undefined) throw malformed("a block without an id");
		const window = text(raw.window_id);
		return {
			block,
			label: text(raw.label) ?? "",
			...(window === undefined ? {} : { window }),
			raw,
		};
	});
}

/** The text of a host as the plugin's errors and prose name it (`""`: This machine's Rex). */
export function hostWords(host: string): string {
	return host === "" ? "Rex on this machine" : `Rex host "${host}"`;
}
