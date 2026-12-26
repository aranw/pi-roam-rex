// Copying files to and from a Rex host through the agent's Rex tools, on local Rex: a wrapper `rex` in `REX_BIN` strips
// `-S test-rex-host` so a Rex host machine with that label stands in for a real host, and the server's `rex cp` copies
// between This device's temporary folder and the host's (the same machine here). Needs the real `rex` signed in to a
// local Rex server; without one it skips. Everything it makes is removed in `finally`.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type KindName } from "@earendil-works/pi-roam/v1";
import {
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import type { RexCloseAnswer, RexCopyAnswer, RexNewSessionAnswer } from "../tool-answers.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PREFIX = `pi-roam-rex-copy-${process.pid}-`;
const TEST_HOST = "test-rex-host";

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
	const parent = await mkdtemp(join(tmpdir(), "pi-roam-rex-copy-"));
	const root = join(parent, "plugin");
	await cp(ROOT, root, {
		recursive: true,
		filter: (from) => !/[\\/](node_modules|\.git|\.jj|test|\.tmp[^\\/]*)$/.test(from),
	});
	return { parent, root };
}

it(
	"copies files to and from a Rex host through the agent's Rex tools",
	{ skip: hasLocalRex() ? false : "no rex command signed in to a local Rex server" },
	async () => {
		const made = await pluginCopy();
		const folder = await realpath(await mkdtemp(join(tmpdir(), "rex-copy-folder-")));
		const server: TestServer = await testServer({ plugins: [made.root, TEST_MODEL_PROVIDER] }, context);
		const h: TestHarness = await testHarness(server, { plugins: [made.root] }, context);
		const label = `${PREFIX}copy`;
		const previousRexBin = process.env.REX_BIN;
		let sessionId = "";
		try {
			// A stand-in for a Rex host: `rex -S test-rex-host ...` runs the real rex against local Rex.
			const real = spawnSync("sh", ["-c", "command -v rex"], { encoding: "utf8" }).stdout.trim();
			assert.notEqual(real, "", "the rex command is on PATH");
			const wrapper = join(made.parent, "rex-wrapper.sh");
			await writeFile(
				wrapper,
				'#!/bin/sh\nif [ "$1" = "-S" ] && [ "$2" = "' +
					TEST_HOST +
					"\" ]; then\n\tshift 2\nfi\nexec '" +
					real.replaceAll("'", "'\\''") +
					'\' "$@"\n',
				{ mode: 0o755 },
			);
			process.env.REX_BIN = wrapper;
			// The Rex host machine thing whose stored label is the host name the tools take.
			const things = await thingsStore(server.host, context);
			const owner = await machineOwner(server, context);
			await things.make(
				{
					workspace: things.pi,
					kind: "aranw.rex.host" as KindName,
					name: "Test Rex host",
					input: { host: TEST_HOST },
					by: { kind: "person", person: owner.person },
				},
				context,
			);
			// Files: one to copy up from This device, a folder to copy down from the host.
			const source = join(folder, "upload.txt");
			await writeFile(source, "copied up to the host\n");
			const uploaded = join(folder, "on-host.txt");
			const hostDir = join(folder, "host-dir");
			await mkdir(join(hostDir, "sub"), { recursive: true });
			await writeFile(join(hostDir, "sub", "nested.txt"), "copied down from the host\n");
			const back = join(folder, "back");

			const runScript = async (code: string): Promise<unknown> => {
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
			};

			const code = (lines: readonly string[]) => lines.join("\n");
			const created = (await runScript(
				code([
					`const made = await tools.aranw__rex__tools__new_session({ host: ${JSON.stringify(TEST_HOST)}, label: ${JSON.stringify(label)}, window: "Copy Tab", cwd: ${JSON.stringify(folder)} });`,
					"return made;",
				]),
			)) as RexNewSessionAnswer;
			sessionId = created.session;
			assert.equal(created.host, TEST_HOST);
			assert.ok(sessionId.startsWith("session:"), sessionId);
			const copied = (await runScript(
				code([
					`const to = await tools.aranw__rex__tools__copy_to_host({ host: ${JSON.stringify(TEST_HOST)}, local: ${JSON.stringify(source)}, remote: ${JSON.stringify(uploaded)}, session: ${JSON.stringify(label)} });`,
					`const from = await tools.aranw__rex__tools__copy_from_host({ host: ${JSON.stringify(TEST_HOST)}, remote: ${JSON.stringify(hostDir)}, local: ${JSON.stringify(back)}, recursive: true, session: ${JSON.stringify(label)} });`,
					"return { to, from };",
				]),
			)) as { to: RexCopyAnswer; from: RexCopyAnswer };
			assert.deepEqual(
				{
					host: copied.to.host,
					toHost: copied.to.toHost,
					local: copied.to.local,
					remote: copied.to.remote,
					recursive: copied.to.recursive,
					session: copied.to.session,
				},
				{ host: TEST_HOST, toHost: true, local: source, remote: uploaded, recursive: false, session: sessionId },
			);
			assert.deepEqual(
				{
					host: copied.from.host,
					toHost: copied.from.toHost,
					local: copied.from.local,
					remote: copied.from.remote,
					recursive: copied.from.recursive,
					session: copied.from.session,
				},
				{ host: TEST_HOST, toHost: false, local: back, remote: hostDir, recursive: true, session: sessionId },
			);
			assert.equal(await readFile(uploaded, "utf8"), "copied up to the host\n");
			assert.equal(await readFile(join(back, "sub", "nested.txt"), "utf8"), "copied down from the host\n");
			const closed = (await runScript(
				code([
					`const closed = await tools.aranw__rex__tools__close({ session: ${JSON.stringify(label)} });`,
					"return closed;",
				]),
			)) as RexCloseAnswer;
			assert.deepEqual({ closed: closed.closed, target: closed.target }, { closed: "session", target: sessionId });
			assert.deepEqual(server.errors, []);
		} finally {
			if (previousRexBin === undefined) delete process.env.REX_BIN;
			else process.env.REX_BIN = previousRexBin;
			try {
				await h.close(context);
			} finally {
				try {
					await server.close(context);
				} finally {
					try {
						await rm(made.parent, { recursive: true, force: true });
						await rm(folder, { recursive: true, force: true });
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
	},
);
