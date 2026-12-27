// The Rex tools end to end on local Rex: a session's agent creates a Rex session, inspects a tab's process (the folder
// it runs in), runs quick and split commands, captures and bounds a block's output, types into a shell, renames and
// closes blocks, tabs and sessions, and lists and closes an orphaned forward. Needs the `rex` command signed in to a
// local Rex server; without one it skips. Everything it makes is named for this process and killed in `finally`.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import type {
	RexBlockAnswer,
	RexCaptureAnswer,
	RexCloseAnswer,
	RexCloseForwardAnswer,
	RexForwardsAnswer,
	RexHostsAnswer,
	RexNewSessionAnswer,
	RexRenameAnswer,
	RexRunAnswer,
	RexSendAnswer,
	RexSessionAnswer,
	RexSessionsAnswer,
} from "../tool-answers.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PREFIX = `pi-roam-rex-tools-${process.pid}-`;

/** Runs `rex` directly (the test's own checks and cleanup). */
function rex(args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
	const result = spawnSync("rex", [...args], { encoding: "utf8", timeout: 20_000 });
	return { ok: result.status === 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Whether `rex` reaches a local Rex server. */
function hasLocalRex(): boolean {
	return rex(["ls", "--json"]).ok;
}

/** A copy of this plugin without the checkout's node_modules and tests, as Pi loads it. */
async function pluginCopy(): Promise<{ readonly parent: string; readonly root: string }> {
	const parent = await mkdtemp(join(tmpdir(), "pi-roam-rex-tools-"));
	const root = join(parent, "plugin");
	await cp(ROOT, root, {
		recursive: true,
		filter: (from) => !/[\\/](node_modules|\.git|\.jj|test|\.tmp[^\\/]*)$/.test(from),
	});
	return { parent, root };
}

type Setup = {
	readonly parent: string;
	readonly folder: string;
	readonly server: TestServer;
	readonly h: TestHarness;
};

async function setup(): Promise<Setup> {
	const made = await pluginCopy();
	const folder = await realpath(await mkdtemp(join(tmpdir(), "rex-tools-folder-")));
	const server = await testServer({ plugins: [made.root, TEST_MODEL_PROVIDER] }, context);
	const h = await testHarness(server, { plugins: [made.root] }, context);
	return { parent: made.parent, folder, server, h };
}

/** Kills every local Rex session whose label starts with `PREFIX` and removes the setup's folders. */
async function teardown(setup: Setup): Promise<void> {
	try {
		await setup.h.close(context);
	} finally {
		try {
			await setup.server.close(context);
		} finally {
			try {
				await rm(setup.parent, { recursive: true, force: true });
				await rm(setup.folder, { recursive: true, force: true });
			} finally {
				const listed = rex(["ls", "--json"]);
				if (listed.ok) {
					const data = JSON.parse(listed.stdout) as { sessions?: { session_id: string; label?: string }[] };
					for (const session of data.sessions ?? []) {
						if ((session.label ?? "").startsWith(PREFIX)) rex(["kill", session.session_id]);
					}
				}
			}
		}
	}
}

/** Builds a script from lines. */
function script(...lines: readonly string[]): string {
	return lines.join("\n");
}

/** Runs one script as the session's agent and parses its returned JSON. */
async function runScript(h: TestHarness, code: string): Promise<unknown> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const settled = await h.ask("Go.", context);
	assert.equal(settled.status, "done");
	const result = h.results().at(-1);
	assert.ok(result !== undefined, "the script answered");
	assert.equal(result.tool, "codemode");
	assert.equal(result.isError, false, result.text.slice(0, 1200));
	const at = result.text.indexOf("Output:\n");
	assert.ok(at >= 0, result.text.slice(0, 400));
	return JSON.parse(result.text.slice(at + "Output:\n".length));
}

it(
	"looks at and works with Rex sessions, tabs and blocks from the agent's Rex tools",
	{ skip: hasLocalRex() ? false : "no rex command signed in to a local Rex server" },
	async () => {
		const made = await setup();
		const { h, folder, server } = made;
		const label = `${PREFIX}main`;
		const renamed = `${PREFIX}renamed`;
		const metaCommand =
			"printf '\\033]0;meta-title\\007'; printf '\\033]7;file://host/meta-folder\\007'; printf '\\033]7501;state=working\\033\\\\'; sleep 20";
		let shellBlockId = "";
		let longBlockId = "";
		let sessionId = "";
		try {
			// 1. create a session with a named tab in our temp folder, inspect it (the folder its shell runs in), run a
			// quick command in a new tab and wait for its exit, split a long command beside the first tab's block, open
			// a shell tab and type into it.
			const code1 = script(
				`const base = ${JSON.stringify(label)};`,
				`const folder = ${JSON.stringify(folder)};`,
				`const made = await tools.aranw__rex__tools__new_session({ label: base, window: "Test Tab", cwd: folder });`,
				"const hosts = await tools.aranw__rex__tools__hosts({});",
				`const tabBlock = await tools.aranw__rex__tools__block({ session: base, window: "Test Tab" });`,
				`const quick = await tools.aranw__rex__tools__run({ session: base, command: "for i in $(seq 1 30); do echo padding-$i; done; pwd; echo runner-$((6*7))", wait: true, cwd: folder, label: "quick" });`,
				"const quickBlock = await tools.aranw__rex__tools__block({ session: base, block: quick.blocks[0] });",
				"const quickOut = await tools.aranw__rex__tools__capture({ session: base, block: quick.blocks[0] });",
				`const failing = await tools.aranw__rex__tools__run({ session: base, command: "echo failing; exit 3", wait: true, cwd: folder, label: "failing" });`,
				"const failingOut = await tools.aranw__rex__tools__capture({ session: base, block: failing.blocks[0] });",
				`const tabbed = await tools.aranw__rex__tools__run({ session: base, tab: "Quick Tab", command: "echo tabbed; exit 4", wait: true, cwd: folder, label: "tabbed" });`,
				"const tabbedOut = await tools.aranw__rex__tools__capture({ session: base, block: tabbed.blocks[0] });",
				`const long = await tools.aranw__rex__tools__run({ session: base, command: "sleep 20", split: "right", anchor: tabBlock.block.block, cwd: folder, label: "sleepy" });`,
				"const longBlock = await tools.aranw__rex__tools__block({ session: base, block: long.blocks[0], modes: true });",
				`const metaCommand = ${JSON.stringify(metaCommand)};`,
				`const meta = await tools.aranw__rex__tools__run({ session: base, tab: "Meta Tab", command: metaCommand, cwd: folder, label: "meta" });`,
				`const raw = await tools.aranw__rex__tools__run({ session: base, tab: "Raw Tab", command: "stty raw -echo -isig; sleep 20", cwd: folder, label: "raw" });`,
				`const shell = await tools.aranw__rex__tools__run({ session: base, tab: "Typed Tab", cwd: folder });`,
				"const shellBlock = await tools.aranw__rex__tools__block({ session: base, block: shell.blocks[0] });",
				`const sent = await tools.aranw__rex__tools__send({ block: shell.blocks[0], text: "echo typed-$((40+2))", keys: ["enter"] });`,
				"const sessions = await tools.aranw__rex__tools__sessions({ filter: base });",
				"const inspected = await tools.aranw__rex__tools__session({ session: base });",
				"return { made, hosts, tabBlock, quick, quickBlock, quickOut, failing, failingOut, tabbed, tabbedOut, long, longBlock, meta, raw, shell, shellBlock, sent, sessions, inspected };",
			);
			const first = (await runScript(h, code1)) as {
				made: RexNewSessionAnswer;
				hosts: RexHostsAnswer;
				tabBlock: RexBlockAnswer;
				quick: RexRunAnswer;
				quickBlock: RexBlockAnswer;
				quickOut: RexCaptureAnswer;
				failing: RexRunAnswer;
				failingOut: RexCaptureAnswer;
				tabbed: RexRunAnswer;
				tabbedOut: RexCaptureAnswer;
				long: RexRunAnswer;
				longBlock: RexBlockAnswer;
				meta: RexRunAnswer;
				raw: RexRunAnswer;
				shell: RexRunAnswer;
				shellBlock: RexBlockAnswer;
				sent: RexSendAnswer;
				sessions: RexSessionsAnswer;
				inspected: RexSessionAnswer;
			};
			sessionId = first.made.session;
			longBlockId = first.long.blocks[0]!;
			shellBlockId = first.shell.blocks[0]!;
			assert.equal(first.made.host, "");
			assert.ok(sessionId.startsWith("session:"), sessionId);
			assert.equal(first.made.blocks.length, 1);
			// The hosts this machine's rex knows list without checking reachability.
			assert.equal(first.hosts.checked, false);
			assert.ok(Array.isArray(first.hosts.hosts), "hosts is a list");
			// The motivating look: which folder is the tab's shell running in?
			assert.equal(first.tabBlock.windowLabel, "Test Tab");
			assert.equal(first.tabBlock.windowNumber, 1);
			assert.equal(first.tabBlock.block.flavor, "com.superlogical.terminal.shell");
			assert.equal(first.tabBlock.process?.foreground?.cwd, folder);
			assert.equal(first.tabBlock.screen, "primary");
			// A quick command waits for its exit, its output is its own and its pane stays open to read.
			assert.equal(first.quick.exitCode, 0);
			assert.equal(first.quick.timedOut, undefined);
			assert.notEqual(first.quick.window, first.made.window);
			assert.match(first.quickOut.output, /runner-42/);
			assert.ok(first.quickOut.output.includes(folder), first.quickOut.output);
			assert.equal(first.quickOut.truncated, false);
			assert.equal(first.quickBlock.process?.lastExit?.exitCode, 0);
			assert.equal(first.quickBlock.process?.foreground, undefined);
			// A non-zero exit comes back as its exit code (not as a tool failure), and a named tab with a command
			// waits by polling its process.
			assert.equal(first.failing.exitCode, 3);
			assert.equal(first.failing.timedOut, undefined);
			assert.match(first.failingOut.output, /failing/);
			assert.equal(first.tabbed.exitCode, 4);
			assert.equal(first.tabbed.timedOut, undefined);
			assert.match(first.tabbedOut.output, /tabbed/);
			assert.equal(first.tabbedOut.label, "tabbed");
			assert.notEqual(first.tabbed.window, first.quick.window);
			// The split beside the first tab's block lives in the same tab, and its long command's foreground is sleep in
			// our folder (the split returns at once: no wait).
			assert.equal(first.long.window, first.tabBlock.window);
			assert.notEqual(longBlockId, first.tabBlock.block.block);
			assert.equal(first.longBlock.windowLabel, "Test Tab");
			assert.equal(first.longBlock.process?.foreground?.cwd, folder);
			assert.ok(
				(first.longBlock.process?.foreground?.name ?? "").length > 0,
				"the running command is the foreground",
			);
			assert.equal(first.longBlock.screen, "primary");
			assert.ok(Array.isArray(first.longBlock.modes), "modes: true lists the set modes");
			// A shell tab runs a shell in our folder; typing goes into it.
			assert.equal(first.shellBlock.windowLabel, "Typed Tab");
			assert.equal(first.shellBlock.process?.foreground?.cwd, folder);
			// Terminal metadata on a fresh shell: grid size, input mode, screen and optional status records.
			assert.ok(Number.isInteger(first.shellBlock.size?.columns), "size columns is an integer");
			assert.ok((first.shellBlock.size?.columns ?? 0) > 0, "size columns is positive");
			assert.ok(Number.isInteger(first.shellBlock.size?.rows), "size rows is an integer");
			assert.ok((first.shellBlock.size?.rows ?? 0) > 0, "size rows is positive");
			assert.deepEqual(first.shellBlock.inputMode, { echo: true, canonical: true, signals: true });
			assert.equal(first.shellBlock.screen, "primary");
			assert.ok(
				first.shellBlock.programStatus === undefined || Array.isArray(first.shellBlock.programStatus),
				"programStatus is absent or a list",
			);
			assert.equal(first.sent.textSent, true);
			assert.deepEqual(first.sent.keys, ["enter"]);
			assert.equal(first.sent.block, shellBlockId);
			// Listings show the session and its real tabs.
			assert.deepEqual(first.sessions.sessions, [{ session: sessionId, label }]);
			assert.equal(first.inspected.label, label);
			assert.equal(
				first.inspected.windows.some((window) => window.label === "Typed Tab"),
				true,
			);
			assert.equal(
				first.inspected.windows.some((window) => window.label === "Quick Tab"),
				true,
			);
			const testTab = first.inspected.windows.find((window) => window.label === "Test Tab");
			assert.ok(testTab !== undefined);
			assert.equal(testTab.blocks.length, 2);

			// The metadata command's OSC title, reported pwd and program status appear through the block tool, and
			// stty raw turns all three input-mode booleans off. Poll rather than sleeping a fixed time.
			let metaBlock: RexBlockAnswer | undefined;
			let rawBlock: RexBlockAnswer | undefined;
			for (let attempt = 0; attempt < 40; attempt++) {
				const codeMeta = script(
					`const base = ${JSON.stringify(label)};`,
					`const meta = ${JSON.stringify(first.meta.blocks[0]!)};`,
					`const raw = ${JSON.stringify(first.raw.blocks[0]!)};`,
					`const metaBlock = await tools.aranw__rex__tools__block({ session: base, block: meta });`,
					`const rawBlock = await tools.aranw__rex__tools__block({ session: base, block: raw });`,
					"return { metaBlock, rawBlock };",
				);
				const polled = (await runScript(h, codeMeta)) as {
					metaBlock: RexBlockAnswer;
					rawBlock: RexBlockAnswer;
				};
				metaBlock = polled.metaBlock;
				rawBlock = polled.rawBlock;
				const metaReady =
					metaBlock.title === "meta-title" &&
					(metaBlock.pwd ?? "").includes("meta-folder") &&
					(metaBlock.programStatus ?? []).some((record) => record.state === "working");
				const rawReady =
					rawBlock.inputMode?.echo === false &&
					rawBlock.inputMode.canonical === false &&
					rawBlock.inputMode.signals === false;
				if (metaReady && rawReady) break;
				await new Promise((resolve) => setTimeout(resolve, 150));
			}
			assert.equal(metaBlock?.title, "meta-title");
			assert.ok((metaBlock?.pwd ?? "").includes("meta-folder"), `reported pwd: ${metaBlock?.pwd}`);
			assert.ok(
				(metaBlock?.programStatus ?? []).some((record) => record.state === "working"),
				`program status: ${JSON.stringify(metaBlock?.programStatus)}`,
			);
			assert.deepEqual(rawBlock?.inputMode, { echo: false, canonical: false, signals: false });

			// 2. The typed command prints in the shell; capture bounds output to its last maxChars characters.
			let captured: { capture: RexCaptureAnswer; shortened: RexCaptureAnswer } | undefined;
			for (let attempt = 0; attempt < 25 && captured?.capture.output.includes("typed-42") !== true; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 150));
				const code2 = script(
					`const block = ${JSON.stringify(shellBlockId)};`,
					`const capture = await tools.aranw__rex__tools__capture({ block, maxChars: 4000 });`,
					`const quick = ${JSON.stringify(first.quick.blocks[0]!)};`,
					`const shortened = await tools.aranw__rex__tools__capture({ block: quick, maxChars: 100 });`,
					"return { capture, shortened };",
				);
				captured = (await runScript(h, code2)) as { capture: RexCaptureAnswer; shortened: RexCaptureAnswer };
			}
			assert.ok(captured !== undefined, "a capture answered");
			const { capture, shortened } = captured;
			assert.ok(capture.output.includes("typed-42"), "the shell printed typed-42");
			assert.equal(capture.truncated, false);
			assert.equal(shortened.truncated, true);
			assert.equal(shortened.output.length, 100);
			assert.ok(shortened.chars > 100);
			assert.ok(shortened.output.endsWith("runner-42\n"), shortened.output);

			// 3. Rename the session, a tab and a block; close the sleep split, the tab and finally the whole session.
			const code3 = script(
				`const base = ${JSON.stringify(label)};`,
				`const renamed = ${JSON.stringify(renamed)};`,
				`const session = await tools.aranw__rex__tools__rename({ session: base, name: renamed });`,
				`const tab = await tools.aranw__rex__tools__rename({ session: renamed, window: "Typed Tab", name: "Typed Tab 2" });`,
				`const block = ${JSON.stringify(shellBlockId)};`,
				`const pane = await tools.aranw__rex__tools__rename({ block, name: "typed-shell" });`,
				`const long = ${JSON.stringify(longBlockId)};`,
				`const closedBlock = await tools.aranw__rex__tools__close({ block: long });`,
				`const closedWindow = await tools.aranw__rex__tools__close({ session: renamed, window: "Typed Tab 2" });`,
				"const after = await tools.aranw__rex__tools__session({ session: renamed });",
				`const forwards = await tools.aranw__rex__tools__forwards({ session: renamed });`,
				`const orphaned = await tools.aranw__rex__tools__close_forward({ session: renamed, orphaned: true });`,
				"return { session, tab, pane, closedBlock, closedWindow, after, forwards, orphaned };",
			);
			const third = (await runScript(h, code3)) as {
				session: RexRenameAnswer;
				tab: RexRenameAnswer;
				pane: RexRenameAnswer;
				closedBlock: RexCloseAnswer;
				closedWindow: RexCloseAnswer;
				after: RexSessionAnswer;
				forwards: RexForwardsAnswer;
				orphaned: RexCloseForwardAnswer;
			};
			assert.deepEqual(
				{ renamed: third.session.renamed, target: third.session.target, name: third.session.name },
				{ renamed: "session", target: sessionId, name: renamed },
			);
			assert.equal(third.tab.renamed, "window");
			assert.equal(third.tab.name, "Typed Tab 2");
			assert.equal(third.pane.renamed, "block");
			assert.equal(third.pane.target, shellBlockId);
			assert.equal(third.pane.name, "typed-shell");
			assert.deepEqual(
				{ closed: third.closedBlock.closed, target: third.closedBlock.target },
				{ closed: "block", target: longBlockId },
			);
			assert.equal(third.closedWindow.closed, "window");
			assert.equal(third.closedWindow.target, third.tab.target);
			assert.equal(third.after.label, renamed);
			assert.equal(
				third.after.windows.some((window) => window.label === "Typed Tab 2"),
				false,
			);
			assert.equal(
				third.after.windows.some((window) => window.blocks.some((block) => block.label === "typed-shell")),
				false,
			);
			assert.deepEqual(third.forwards.forwards, []);
			assert.deepEqual(third.orphaned.closed, []);

			// 4. Close the session: it is gone from the host's sessions.
			const code4 = script(
				`const renamed = ${JSON.stringify(renamed)};`,
				`const closed = await tools.aranw__rex__tools__close({ session: renamed });`,
				`const left = await tools.aranw__rex__tools__sessions({ filter: ${JSON.stringify(PREFIX)} });`,
				"return { closed, left };",
			);
			const fourth = (await runScript(h, code4)) as { closed: RexCloseAnswer; left: RexSessionsAnswer };
			assert.deepEqual(
				{ closed: fourth.closed.closed, target: fourth.closed.target },
				{ closed: "session", target: sessionId },
			);
			assert.deepEqual(fourth.left.sessions, []);
			assert.deepEqual(
				h.errors.filter((error) => error.kind !== "registry_undeclared"),
				[],
			);
			assert.deepEqual(server.errors, []);
		} finally {
			if (longBlockId !== "") rex(["block", "close", "-s", sessionId, longBlockId]);
			await teardown(made);
		}
	},
);

it(
	"lists and closes a forward through the Rex tools",
	{ skip: hasLocalRex() ? false : "no rex command signed in to a local Rex server" },
	async () => {
		const made = await setup();
		const { h, server } = made;
		const label = `${PREFIX}fwd`;
		let sessionId = "";
		let child: ReturnType<typeof spawn> | undefined;
		try {
			const code1 = script(
				`const made = await tools.aranw__rex__tools__new_session({ label: ${JSON.stringify(label)} });`,
				"return made;",
			);
			const created = (await runScript(h, code1)) as RexNewSessionAnswer;
			sessionId = created.session;
			child = spawn("rex", ["forward", "new", "-s", sessionId, "-L", "127.0.0.1:0:127.0.0.1:9"], {
				stdio: "ignore",
			});
			let forward = "";
			for (let attempt = 0; attempt < 50 && forward === ""; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 100));
				const listed = rex(["forward", "ls", "-s", sessionId, "--json"]);
				if (!listed.ok) continue;
				const data = JSON.parse(listed.stdout) as { forwards?: { block_id?: string }[] };
				forward = data.forwards?.[0]?.block_id ?? "";
			}
			assert.notEqual(forward, "", "rex forward new made a forward block");
			const code2 = script(
				`const forwards = await tools.aranw__rex__tools__forwards({ session: ${JSON.stringify(label)} });`,
				"const all = await tools.aranw__rex__tools__forwards({});",
				"return { forwards, all };",
			);
			const listed = (await runScript(h, code2)) as { forwards: RexForwardsAnswer; all: RexForwardsAnswer };
			assert.equal(listed.forwards.host, "");
			assert.equal(listed.forwards.forwards.length, 1);
			assert.equal(listed.forwards.forwards[0]!.forward, forward);
			assert.equal(listed.forwards.forwards[0]!.session, sessionId);
			// Without a session, every session's forwards list.
			assert.ok(
				listed.all.forwards.some((row) => row.forward === forward),
				"the forward is in every session's list",
			);
			// close_forward with the forward's id closes it: its block goes and the forward new client exits.
			const exited = new Promise<void>((resolve) => child?.once("close", () => resolve()));
			const code3 = script(
				`const closed = await tools.aranw__rex__tools__close_forward({ session: ${JSON.stringify(label)}, ids: [${JSON.stringify(forward)}] });`,
				`const after = await tools.aranw__rex__tools__forwards({ session: ${JSON.stringify(label)} });`,
				`const orphaned = await tools.aranw__rex__tools__close_forward({ session: ${JSON.stringify(label)}, orphaned: true });`,
				"return { closed, after, orphaned };",
			);
			const closed = (await runScript(h, code3)) as {
				closed: RexCloseForwardAnswer;
				after: RexForwardsAnswer;
				orphaned: RexCloseForwardAnswer;
			};
			assert.deepEqual(closed.closed.closed, [forward]);
			assert.deepEqual(closed.after.forwards, []);
			assert.deepEqual(closed.orphaned.closed, []);
			await exited;
			const code4 = script(
				`const closed = await tools.aranw__rex__tools__close({ session: ${JSON.stringify(label)} });`,
				"return closed;",
			);
			const done = (await runScript(h, code4)) as RexCloseAnswer;
			assert.equal(done.closed, "session");
			assert.deepEqual(server.errors, []);
		} finally {
			child?.kill("SIGKILL");
			await teardown(made);
		}
	},
);
