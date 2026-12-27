// The Rex worker runner end to end, on a real Pi Roam server (`testServer`) and a real Rex server, local or remote:
// a session located on a Rex machine has its worker started in a Rex session there, the model's tool call runs on
// that machine, and the answer comes back through the worker. The local case needs the `rex` command signed in to a
// local server; the remote case runs only when REX_TEST_REMOTE_HOST names a Rex host to use (and writes nothing there
// beyond the plugin's own folder and session).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type KindName, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";

const SOURCE = fileURLToPath(new URL("../", import.meta.url));
const REX_SESSION_LABEL = "pi-roam-rex";

/** Runs `rex` with `args`; whether it succeeded and its stdout. */
function rex(args: readonly string[], host?: string): { ok: boolean; stdout: string } {
	const result = spawnSync("rex", [...(host === undefined ? [] : ["-S", host]), ...args], {
		encoding: "utf8",
		timeout: 20_000,
	});
	return { ok: result.status === 0, stdout: result.stdout ?? "" };
}

/** Whether `rex` reaches the local Rex server. */
function hasLocalRex(): boolean {
	return rex(["ls", "--json"]).ok;
}

/** The id of the plugin's Rex session on `host` (`undefined` when it has none yet). */
function pluginRexSession(host: string | undefined): string | undefined {
	const listed = rex(["ls", "--json"], host);
	if (!listed.ok) return undefined;
	const parsed = JSON.parse(listed.stdout) as { sessions?: { session_id: string; label?: string }[] };
	return (parsed.sessions ?? []).find((session) => session.label === REX_SESSION_LABEL)?.session_id;
}

/** The Rex sessions on `host` whose label is `label`. */
function rexSessions(host: string | undefined, label: string): { session: string; label: string }[] {
	const listed = rex(["ls", "--json"], host);
	if (!listed.ok) return [];
	const parsed = JSON.parse(listed.stdout) as { sessions?: { session_id: string; label?: string }[] };
	return (parsed.sessions ?? [])
		.map((session) => ({ session: session.session_id, label: session.label ?? "" }))
		.filter((session) => session.label === label);
}

/** The worker's short name for Pi session `session`: its id's last 8 hex digits. */
function shortId(session: SessionId): string {
	return session.replaceAll("-", "").slice(-8);
}

/** The Rex sessions on `host` made for the worker of Pi session `session` (`pi-roam-rex-<short>`). */
function workerSessions(host: string | undefined, session: SessionId): { session: string; label: string }[] {
	return rexSessions(host, `pi-roam-rex-${shortId(session)}`);
}

/** The blocks a window shows in Rex session `session` on `host`, from its inspection. */
function windowBlocks(host: string | undefined, session: string): { block: string; label: string }[] {
	const inspected = rex(["session", "inspect", session, "--json"], host);
	if (!inspected.ok) return [];
	const parsed = JSON.parse(inspected.stdout) as {
		windows?: { layers?: { blocks?: { block_id?: string; label?: string }[] }[] }[];
	};
	return (parsed.windows ?? [])
		.flatMap((window) => (window.layers ?? []).flatMap((layer) => layer.blocks ?? []))
		.map((block) => ({ block: block.block_id ?? "", label: block.label ?? "" }));
}

/** A copy of this plugin without the checkout's node_modules and tests, as Pi copies a plugin to load it. */
async function pluginCopy(): Promise<string> {
	const root = join(await mkdtemp(join(tmpdir(), "pi-roam-rex-plugin-")), "plugin");
	await cp(SOURCE, root, {
		recursive: true,
		filter: (from) => !/[\\/](node_modules|\.git|\.jj|test|\.tmp[^\\/]*)$/.test(from),
	});
	return root;
}

/** Waits until `check` answers a value, or 30 s pass. */
async function waitFor<T>(check: () => Promise<T | undefined> | T | undefined): Promise<T | undefined> {
	const until = Date.now() + 30_000;
	while (Date.now() < until) {
		const value = await check();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	return undefined;
}

/**
 * The scenario both cases share: a session whose location is on `machine` (with `folder` there), a scripted model
 * that runs `hostname; pwd` through the agent's bash tool in code mode, and the answer after the tool result.
 */
async function sessionOnRex(
	options: { readonly kind: "local" } | { readonly kind: "remote"; readonly host: string },
): Promise<void> {
	const local = options.kind === "local";
	const host = local ? undefined : options.host;
	const hadRexSession = pluginRexSession(host) !== undefined;
	// This machine's copy of the relay and the worker's runtime, below the home of the account Pi runs as.
	const pluginDir = join(homedir(), ".local/share/pi-roam-rex");
	const hadPluginDir = existsSync(pluginDir);
	const root = await pluginCopy();
	const folder = local ? await realpath(await mkdtemp(join(tmpdir(), "rex-session-folder-"))) : "/tmp";
	const server: TestServer = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
	let made: SessionId | undefined;
	try {
		made = await sessionOn(server, { local, host, folder });
	} finally {
		// Each case closes its server (and with it the worker on Rex, its block and its tunnel) and removes what it made.
		await server.close(context);
		await rm(root, { recursive: true, force: true });
		if (local) {
			await rm(folder, { recursive: true, force: true });
			// The worker's store on This device, below the plugin's own home.
			if (made !== undefined) await rm(join(pluginDir, "workers", made), { recursive: true, force: true });
		}
		// A worker session still around (a case that failed before its server closed) is the case's to remove.
		if (made !== undefined) {
			for (const leftover of workerSessions(host, made)) rex(["kill", leftover.session], host);
		}
		if (!hadRexSession) {
			const session = pluginRexSession(host);
			if (session !== undefined) rex(["kill", session], host);
			// The relay, its session and the plugin's folder here all came from this case.
			if (local && !hadPluginDir) await rm(pluginDir, { recursive: true, force: true });
		}
	}
}

/** The case's own steps on `server`, with the session's folder `folder` on the Rex machine (`host` for a remote one). */
async function sessionOn(
	server: TestServer,
	options: { readonly local: boolean; readonly host: string | undefined; readonly folder: string },
): Promise<SessionId> {
	const { local, host, folder } = options;
	assert.deepEqual(server.errors, [], "the server started without errors");
	const things = await thingsStore(server.host, context);
	const owner = await machineOwner(server, context);
	// The machine the session is located on: the seeded Rex on this machine, or a Rex host thing made for the test.
	let machine: string;
	if (local) {
		const places = await things.placesIn(things.pi, context);
		const found = places.find((place) => place.kind === "aranw.rex.local");
		assert.ok(found !== undefined, "Rex (this machine) is seeded in Pi");
		machine = found.thing;
	} else {
		machine = await things.make(
			{
				workspace: things.pi,
				kind: "aranw.rex.host" as KindName,
				name: "Test Rex host",
				input: { host: host ?? "" },
				by: { kind: "person", person: owner.person },
			},
			context,
		);
	}
	const provider = await testModelProvider(
		server,
		{
			workspace: things.pi,
			by: owner,
			script: [
				callAnswer("codemode", { code: 'return await tools.bash({ command: "hostname; pwd" });' }),
				"Done on Rex.",
			],
		},
		context,
	);
	const made = await things.makeWorkspace(
		{
			workspace: things.pi,
			kind: "pi.sessions.session" as KindName,
			name: "Rex runner test",
			input: {
				model: { provider, model: ids.model("faux-1"), thinking: "off" },
				location: { kind: "folder", location: { machine, folder: ids.folder(folder) } },
			},
			by: { kind: "person", person: owner.person },
		},
		context,
	);
	const session = made as SessionId;
	// Holding a conversation on the session's worker starts it through the base's runner (the Rex wrap for this).
	const client = await server.client(owner, context);
	const conversation = await client.get(AgentConversation, { session, conversation: "1" as ConversationKey }, context);
	try {
		const running = await waitFor(async () => {
			const workers = await server?.workers(context);
			const state = workers?.[session];
			if (state?.status === "failed") throw new Error(`the worker failed: ${state.reason}`);
			return state?.status === "running" ? state : undefined;
		});
		assert.ok(running !== undefined, `the worker started (${JSON.stringify(await server.workers(context))})`);
		assert.ok(running.pid > 0, "the worker's launcher reported its pid");
		const rexWorker = workerSessions(host, session);
		assert.equal(rexWorker.length, 1, "the worker runs in a fresh Rex session of its own");
		const panes = windowBlocks(host, rexWorker[0].session);
		assert.equal(panes.length, 1, "its pane is one a window shows");
		assert.ok(
			panes[0].label === `pi-roam-rex-worker-${shortId(session)}`,
			`the pane is the worker's (${panes[0].label})`,
		);
		await conversation.submit!({ parts: ["Hi"], whenBusy: "steer", requestId: "rex-runner-test-1" }, context);
		let transcript = "";
		const answered = await waitFor(async () => {
			const page = await conversation.entries!({ limit: 50, order: "ascending" }, context);
			const text = JSON.stringify(page);
			transcript = text;
			if (!text.includes("Done on Rex.")) return undefined;
			// The codemode tool's own result: what the script printed (the bash result, as the script returned it).
			for (const item of page.items as {
				model?: { role?: string; toolName?: string; content?: { text?: string }[] }[];
			}[]) {
				for (const message of item.model ?? []) {
					if (message.role !== "toolResult" || message.toolName !== "codemode") continue;
					const output = (message.content ?? []).map((part) => part.text ?? "").join("");
					if (output.includes("exitCode")) return output;
				}
			}
			return undefined;
		});
		assert.ok(answered !== undefined, "the answer and the tool's output came through the worker");
		// The agent's prompt carried the `rex` section naming its own worker pane, session and host.
		assert.match(transcript, /Your worker runs inside a Rex terminal block/);
		assert.match(transcript, new RegExp(`pi-roam-rex-worker-${shortId(session)}`));
		// The worker's OSC 7501 reports reached Rex: the pane's program status has `done` (or later `idle` if a reader ran).
		const recorded = await waitFor(async () => {
			const called = rex(["block", "call", "-s", rexWorker[0].session, "-b", panes[0].block, "program_status"]);
			if (!called.ok) return undefined;
			return /"state":"(?:done|idle)"/.test(called.stdout) ? called.stdout : undefined;
		});
		assert.ok(recorded !== undefined, "the worker's program status was recorded in Rex");
		// The bash tool ran on the Rex machine: its output has that machine's name and the session's folder.
		assert.ok(answered.includes('"exitCode":0'), `bash exited 0 (${answered.slice(0, 400)})`);
		assert.ok(
			answered.includes(`\\n${folder}\\n`) || answered.includes(`\n${folder}\n`),
			"pwd named the session's folder on that machine",
		);
		assert.deepEqual(server.errors, [], "no server errors");
		return session;
	} finally {
		conversation.release();
	}
}

it("runs a session's worker in a Rex session on this machine, tools and all", async (t) => {
	if (!hasLocalRex()) {
		t.skip("no rex command signed in to a local Rex server");
		return;
	}
	await sessionOnRex({ kind: "local" });
});

it(
	"runs a session's worker in a Rex session on a remote Rex host, tools and all",
	{
		skip:
			process.env.REX_TEST_REMOTE_HOST === undefined ? "set REX_TEST_REMOTE_HOST to a Rex host to run this" : false,
	},
	async () => {
		const host = process.env.REX_TEST_REMOTE_HOST ?? "";
		// The host has to be reachable and signed in; a host that is not is a skip, not a failure of the feature.
		if (!rex(["ls", "--json"], host).ok) return;
		await sessionOnRex({ kind: "remote", host });
	},
);
