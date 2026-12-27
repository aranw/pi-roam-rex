// The Rex tools' text for the model (the tools' `output` when called outside a script): compact readings of their
// answer shapes (`tool-answers.ts`), saying plainly where a program runs (its cwd) and what ids name what.

import type {
	RexBlockAnswer,
	RexBlockSummary,
	RexCaptureAnswer,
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

/** A host as prose names it: This machine's Rex, or the host's label. */
export function hostWords(host: string): string {
	return host === "" ? "Rex on this machine" : host;
}

/** One block's line in a session's text. */
function blockLine(block: RexBlockSummary, indent = "  "): string {
	const where =
		block.placement === undefined
			? ""
			: ` (${block.placement}${block.window === undefined ? "" : ` in ${block.window}`})`;
	const creator = block.creator === undefined ? "" : ` [${block.creator}]`;
	return `${indent}- "${block.label}" ${block.block} — ${block.flavor}${creator}${where}`;
}

/** `rex_hosts`'s text. */
export function hostsText(answer: RexHostsAnswer): string {
	if (answer.hosts.length === 0)
		return "No Rex hosts are configured for this machine's rex (omit host for this machine's Rex).";
	const lines = [
		`Rex hosts (${answer.checked ? "checked from here" : "not checked"}; omit host for Rex on this machine):`,
	];
	for (const row of answer.hosts) {
		const status =
			row.status === undefined ? "" : ` — ${row.status}${row.detail === undefined ? "" : ` (${row.detail})`}`;
		const endpoints = row.endpoints.length === 0 ? "" : ` ${row.endpoints.join(", ")}`;
		lines.push(`- ${row.host}${status}${endpoints}`);
	}
	return lines.join("\n");
}

/** `rex_sessions`'s text. */
export function sessionsText(answer: RexSessionsAnswer): string {
	if (answer.sessions.length === 0) return `No Rex sessions on ${hostWords(answer.host)}.`;
	const lines = [`Rex sessions on ${hostWords(answer.host)} (${answer.sessions.length}):`];
	for (const row of answer.sessions) lines.push(`- "${row.label}" — ${row.session}`);
	return lines.join("\n");
}

/** `rex_session`'s text. */
export function sessionText(answer: RexSessionAnswer): string {
	const lines = [
		`Session "${answer.label}" (${answer.session}) on ${hostWords(answer.host)} — ${answer.windows.length} tab(s)${answer.activeWindow === undefined ? "" : `, active ${answer.activeWindow}`}`,
	];
	for (const window of answer.windows) {
		lines.push(
			`${window.number}. "${window.label}" (${window.window})${window.active ? " [active]" : ""}${window.focused === undefined ? "" : `, focused ${window.focused}`}`,
		);
		lines.push(`   layout: ${window.layout}`);
		for (const block of window.blocks) lines.push(blockLine(block, "   "));
		if (window.blocks.length === 0) lines.push("   (no blocks)");
	}
	if (answer.detached.length > 0) {
		lines.push("Detached blocks (in no tab):");
		for (const block of answer.detached) lines.push(blockLine(block));
	}
	return lines.join("\n");
}

/** `rex_block`'s text. */
export function blockText(answer: RexBlockAnswer): string {
	const lines = [
		`Block "${answer.block.label}" (${answer.block.block}) in session "${answer.sessionLabel}" (${answer.session})${answer.window === undefined ? "" : `${answer.windowLabel === undefined ? "" : `, tab "${answer.windowLabel}"`}${answer.windowNumber === undefined ? "" : ` (tab ${answer.windowNumber})`} ${answer.window}`}`,
		`  flavor: ${answer.block.flavor}${answer.block.placement === undefined ? "" : `, placement: ${answer.block.placement}`}`,
	];
	const proc = answer.process;
	if (proc?.foreground !== undefined) {
		const fg = proc.foreground;
		const details: string[] = [];
		if (fg.pid !== undefined) details.push(`pid ${fg.pid}`);
		if (fg.user !== undefined) details.push(`user ${fg.user}`);
		if (fg.path !== undefined) details.push(fg.path);
		if (fg.argv0 !== undefined) details.push(`argv0 ${fg.argv0}`);
		lines.push(
			`  foreground: ${fg.name}${details.length === 0 ? "" : ` (${details.join(", ")})`} — cwd: ${fg.cwd ?? "(unknown)"}`,
		);
	} else if (proc !== undefined) {
		lines.push("  foreground: (none running)");
	}
	if (proc?.child !== undefined) {
		lines.push(`  child: ${proc.child.name}${proc.child.pid === undefined ? "" : ` (pid ${proc.child.pid})`}`);
	}
	if (proc?.home !== undefined) lines.push(`  home: ${proc.home}`);
	if (proc?.lastExit !== undefined) {
		lines.push(
			`  last exit: ${proc.lastExit.exitCode === null ? "none" : String(proc.lastExit.exitCode)}${proc.lastExit.error === undefined ? "" : ` (${proc.lastExit.error})`}`,
		);
	}
	if (answer.title !== undefined) lines.push(`  title: ${answer.title}`);
	if (answer.pwd !== undefined) lines.push(`  reported pwd: ${answer.pwd}`);
	if (answer.programStatus !== undefined && answer.programStatus.length > 0) {
		lines.push("  program status:");
		for (const record of answer.programStatus) {
			const details: string[] = [];
			if (record.app !== undefined) details.push(`app ${record.app}`);
			if (record.effectiveApp !== undefined && record.effectiveApp !== record.app) {
				details.push(`effective app ${record.effectiveApp}`);
			}
			if (record.kind !== undefined) details.push(`kind ${record.kind}`);
			if (record.progress !== undefined) details.push(`progress ${record.progress}%`);
			if (record.id !== undefined) details.push(`id ${record.id}`);
			if (record.updatedAt !== undefined) details.push(`updated ${record.updatedAt}`);
			if (record.owner !== undefined) {
				const who: string[] = [];
				if (record.owner.name !== undefined) who.push(record.owner.name);
				if (record.owner.pid !== undefined) who.push(`pid ${record.owner.pid}`);
				if (who.length > 0) details.push(`owner ${who.join(" ")}`);
			}
			let line = "    - ";
			if (record.state !== undefined) line += record.state;
			if (record.title !== undefined) line += record.state === undefined ? record.title : `: ${record.title}`;
			if (details.length > 0) line += ` (${details.join(", ")})`;
			if (record.message !== undefined) {
				line +=
					record.state === undefined && record.title === undefined && details.length === 0
						? record.message
						: `: ${record.message}`;
			}
			lines.push(line);
		}
	}
	if (answer.size !== undefined) {
		const width = answer.size.cellWidthPx;
		const height = answer.size.cellHeightPx;
		const cell =
			width !== undefined && height !== undefined
				? ` (cell ${width}×${height} px)`
				: width !== undefined
					? ` (cell width ${width} px)`
					: height !== undefined
						? ` (cell height ${height} px)`
						: "";
		lines.push(`  size: ${answer.size.columns} columns × ${answer.size.rows} rows${cell}`);
	}
	if (answer.inputMode !== undefined) {
		const onOff = (value: boolean) => (value ? "on" : "off");
		lines.push(
			`  input: echo ${onOff(answer.inputMode.echo)}, canonical ${onOff(answer.inputMode.canonical)}, signals ${onOff(answer.inputMode.signals)}`,
		);
	}
	if (answer.screen !== undefined) lines.push(`  screen: ${answer.screen}`);
	if (answer.modes !== undefined) {
		lines.push(`  modes set: ${answer.modes.length === 0 ? "none beyond defaults" : answer.modes.join(", ")}`);
	}
	return lines.join("\n");
}

/** `rex_capture`'s text. */
export function captureText(answer: RexCaptureAnswer): string {
	const note = answer.truncated ? `[showing the last ${answer.output.length} of ${answer.chars} characters]\n` : "";
	const body = answer.output === "" ? (answer.truncated ? "" : "(no output)") : answer.output;
	return `${note}${body}`;
}

/** `rex_forwards`'s text. */
export function forwardsText(answer: RexForwardsAnswer): string {
	const lines: string[] = [];
	if (answer.forwards.length === 0) lines.push(`No Rex forwards on ${hostWords(answer.host)}.`);
	else {
		lines.push(`Rex forwards on ${hostWords(answer.host)} (${answer.forwards.length}):`);
		for (const row of answer.forwards) {
			lines.push(
				`- ${row.forward} in ${row.session}: ${row.state} — ${row.direction} ${row.listen} → ${row.connect} (${row.connections} connection(s))`,
			);
		}
	}
	if (answer.warning !== undefined) lines.push(`warning: ${answer.warning}`);
	return lines.join("\n");
}

/** `rex_new_session`'s text. */
export function newSessionText(answer: RexNewSessionAnswer): string {
	return `Created Rex session ${answer.session} on ${hostWords(answer.host)}: tab ${answer.window}, block(s) ${answer.blocks.join(", ") || "(none)"}.`;
}

/** `rex_run`'s text. */
export function runText(answer: RexRunAnswer): string {
	const blocks = answer.blocks.length === 0 ? "(no blocks)" : answer.blocks.join(", ");
	let result = `Started in session ${answer.session} on ${hostWords(answer.host)}: tab ${answer.window}, block ${blocks}`;
	if (answer.exitCode !== undefined) {
		if (answer.timedOut === true) result += "; still running after 30 s (check it with rex_block or rex_capture)";
		else result += `; exited with ${answer.exitCode === null ? "no code" : String(answer.exitCode)}`;
	}
	return `${result}.`;
}

/** `rex_send`'s text. */
export function sendText(answer: RexSendAnswer): string {
	const what: string[] = [];
	if (answer.textSent) what.push("text");
	if (answer.keys.length > 0) what.push(`keys [${answer.keys.join(" ")}]`);
	return `Sent ${what.join(" then ")} to block ${answer.block} on ${hostWords(answer.host)}.`;
}

/** `rex_close`'s text. */
export function closeText(answer: RexCloseAnswer): string {
	if (answer.closed === "session") return `Closed session ${answer.target} on ${hostWords(answer.host)}.`;
	if (answer.closed === "window") {
		return `Closed tab ${answer.target}${answer.session === undefined ? "" : ` of session ${answer.session}`} on ${hostWords(answer.host)}.`;
	}
	return `Closed block ${answer.target}${answer.session === undefined ? "" : ` of session ${answer.session}`} on ${hostWords(answer.host)}.`;
}

/** `rex_rename`'s text. */
export function renameText(answer: RexRenameAnswer): string {
	return `Renamed ${answer.renamed} ${answer.target} to "${answer.name}"${answer.session === undefined ? "" : ` in session ${answer.session}`} on ${hostWords(answer.host)}.`;
}

/** `rex_copy_to_host` and `rex_copy_from_host`'s text. */
export function copyText(answer: RexCopyAnswer): string {
	const remote = `${hostWords(answer.host)}:${answer.remote}`;
	const what = answer.recursive ? "Copied (recursively)" : "Copied";
	return answer.toHost
		? `${what} ${answer.local} → ${remote} (session ${answer.session}).`
		: `${what} ${remote} → ${answer.local} (session ${answer.session}).`;
}

/** `rex_close_forward`'s text. */
export function closeForwardText(answer: RexCloseForwardAnswer): string {
	if (answer.closed.length === 0) return `No forwards to close on ${hostWords(answer.host)}.`;
	return `Closed ${answer.closed.length} forward(s) on ${hostWords(answer.host)}: ${answer.closed.join(", ")}.`;
}

/** `rex_new_forward`, `rex_open_forward` and `rex_share_forward`'s text. */
export function forwardActionText(answer: RexForwardActionAnswer): string {
	const where = hostWords(answer.host);
	const verb =
		answer.action === "new"
			? "Raw forward"
			: answer.action === "open"
				? "Forward (listening on This device)"
				: `Share (listening on ${where})`;
	if (answer.status === "uncertain") {
		const ids =
			answer.ids.length === 0 ? "no forward id appeared" : `forward ids that appeared: ${answer.ids.join(", ")}`;
		const lines = [
			`UNCERTAIN: ${verb} on ${where} (session ${answer.session}) was not confirmed listening. ${answer.detail ?? "The wait ran out."}`,
			`${ids}; no listening address is confirmed. Check aranw__rex__tools__forwards (a retry may reuse a forward that appeared), or close the ids with aranw__rex__tools__close_forward.`,
		];
		if (answer.log !== undefined) lines.push(`log: ${answer.log}`);
		return lines.join("\n");
	}
	const lines: string[] = [];
	const reused = answer.reused ? " (reused existing)" : "";
	for (let index = 0; index < answer.ids.length; index++) {
		const address = answer.addresses[index];
		const url = answer.urls[index];
		lines.push(
			`${verb} ready${reused}: ${answer.ids[index]}${address === undefined ? "" : ` listening on ${address}`}${url === undefined ? "" : ` — ${url}`}`,
		);
	}
	if (lines.length === 0) lines.push(`${verb} ready on ${where}.`);
	lines.push(`Session ${answer.session}; forwards there now (${answer.forwards.length}):`);
	for (const row of answer.forwards) {
		lines.push(
			`- ${row.forward} in ${row.session}: ${row.state} — ${row.direction} ${row.listen} → ${row.connect} (${row.connections} connection(s))`,
		);
	}
	return lines.join("\n");
}
