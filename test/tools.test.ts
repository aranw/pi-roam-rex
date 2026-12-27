// The agents' Rex tools on a session's worker (`testHarness`, a real server and worker, no rex command): the session's
// agent is given the `aranw__rex__tools` namespace, and the server's gate refuses a host that is no Rex host machine
// given to its agents, and Rex on this machine when its Rex (this machine) machine is hidden from the session.

import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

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

let parent: string;
let server: TestServer;
let h: TestHarness;

beforeEach(async () => {
	const made = await pluginCopy();
	parent = made.parent;
	server = await testServer({ plugins: [made.root, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(server, { plugins: [made.root] }, context);
});

afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		try {
			await server?.close(context);
		} finally {
			await rm(parent, { recursive: true, force: true });
		}
	}
});

/** Runs one script as the session's agent: the codemode tool's result text. */
async function runScript(code: string): Promise<string> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const settled = await h.ask("Run it.", context);
	assert.equal(settled.status, "done");
	const results = h.results();
	const result = results.at(-1);
	assert.ok(result !== undefined, "the script answered");
	assert.equal(result.tool, "codemode");
	assert.equal(result.isError, false, result.text.slice(0, 600));
	return result.text;
}

it("gives the session's agent the Rex tools namespace and its instructions", async () => {
	const said = await runScript('return await api("aranw__rex__tools");');
	assert.match(said, /A Rex server holds sessions; a session holds tabs/);
	const codemode = h.sections().get("codemode") ?? "";
	assert.match(codemode, /aranw__rex__tools: Rex: sessions, tabs and panes/);
	// The awareness section is for workers on Rex; this session runs on This device.
	assert.equal(h.sections().has("rex"), false);
	assert.deepEqual(
		h.errors.filter((error) => error.kind === "registry_undeclared"),
		[{ kind: "registry_undeclared", registry: "pi.environments.envs", plugins: ["plugin"] }],
	);
});

it("refuses a host that is no Rex host machine given to the session's agents", async () => {
	const said = await runScript(
		`let said = "allowed";
` +
			`try { await tools.aranw__rex__tools__sessions({ host: "no-such-rex-host" }); } catch (error) { said = String(error && error.message || error); }
` +
			"return said;",
	);
	assert.match(said, /not one of the Rex host machines given to this session's agents/);
	assert.match(said, /no-such-rex-host/);
	assert.deepEqual(server.errors, []);
});

it("refuses Rex on this machine when its Rex (this machine) machine is hidden from the session", async () => {
	const things = await thingsStore(server.host, context);
	const places = await things.placesIn(things.pi, context);
	const local = places.find((place) => place.kind === "aranw.rex.local");
	assert.ok(local !== undefined, "Rex (this machine) is seeded in Pi");
	await things.setSwitch(
		{ workspace: h.workspace, item: { kind: "thing", thing: local.thing }, shown: false },
		context,
	);
	const said = await runScript(
		`let said = "allowed";
` +
			`try { await tools.aranw__rex__tools__sessions({}); } catch (error) { said = String(error && error.message || error); }
` +
			"return said;",
	);
	assert.match(said, /may not use Rex on this machine/);
	assert.match(said, /Work on the Rex \(this machine\) machine/);
});
