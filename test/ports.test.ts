// The pi.ports carrier for Rex (this machine), end to end: an agent working on the Rex (this machine) machine opens a
// port through `pi__ports__forwards__open`, lists it, gets the same forward on a repeat open, cannot make it public,
// and closes it; the forward really exists in Rex and is gone after. Needs the `rex` command signed in to a local Rex
// server; without one it skips.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import {
	ids,
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
/** The built-in Pi Roam ports plugin: its worker facet gives the agent the `pi__ports__forwards` tools, so the harness loads it beside this plugin. */
const PORTS_PLUGIN = resolve(
	dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-roam/v1"))),
	"../../../..",
	"plugins/ports",
);
assert.ok(existsSync(join(PORTS_PLUGIN, "plugin.json")), "the built-in ports plugin is found");

function rex(args: readonly string[]): { ok: boolean; stdout: string } {
	const result = spawnSync("rex", [...args], { encoding: "utf8", timeout: 20_000 });
	return { ok: result.status === 0, stdout: result.stdout ?? "" };
}

function hasLocalRex(): boolean {
	return rex(["ls", "--json"]).ok;
}

function pluginSessionId(): string | undefined {
	const listed = rex(["ls", "--json"]);
	if (!listed.ok) return undefined;
	const data = JSON.parse(listed.stdout) as { sessions?: { session_id: string; label?: string }[] };
	return data.sessions?.find((session) => session.label === "pi-roam-rex")?.session_id;
}

async function pluginCopy(): Promise<{ readonly parent: string; readonly root: string }> {
	const parent = await mkdtemp(join(tmpdir(), "pi-roam-rex-ports-"));
	const root = join(parent, "plugin");
	await cp(ROOT, root, {
		recursive: true,
		filter: (from) => !/[\\/](node_modules|\.git|\.jj|test|\.tmp[^\\/]*)$/.test(from),
	});
	return { parent, root };
}

it(
	"opens, lists, reuses and closes a Rex machine's port through the pi.ports carrier",
	{ skip: hasLocalRex() ? false : "no rex command signed in to a local Rex server" },
	async () => {
		const made = await pluginCopy();
		const folder = await realpath(await mkdtemp(join(tmpdir(), "rex-ports-folder-")));
		const server: TestServer = await testServer({ plugins: [made.root, TEST_MODEL_PROVIDER] }, context);
		const hadPluginSession = pluginSessionId();
		let h: TestHarness | undefined;
		let forwardId = "";
		let createdPluginSession = false;
		try {
			const things = await thingsStore(server.host, context);
			const places = await things.placesIn(things.pi, context);
			const local = places.find((place) => place.kind === "aranw.rex.local");
			assert.ok(local !== undefined, "Rex (this machine) is seeded in Pi");
			const location: Location = { machine: local.thing as Location["machine"], folder: ids.folder(folder) };
			h = await testHarness(server, { plugins: [made.root, PORTS_PLUGIN], location }, context);
			// Give the session's agents Use on the seeded Port forwards thing (a test server seeds no role rows).
			const ports = places.find((place) => place.kind === "pi.ports.forwards");
			assert.ok(ports !== undefined, "Port forwards is seeded in Pi");
			const owner = await machineOwner(server, context);
			const party = { kind: "agent" as const, session: h.session };
			const author = { kind: "person" as const, person: owner.person };
			await things.setRole({ workspace: things.pi, party, role: "viewer", source: author, by: author }, context);
			await things.setRole(
				{ workspace: h.workspace, party, role: "viewer", thing: ports.thing, source: author, by: author },
				context,
			);
			await h.held(ports.thing as never, () => true, context);
			const runScript = async (code: string): Promise<unknown> => {
				h!.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
					fauxAssistantMessage([fauxText("Done.")]),
				]);
				const settled = await h!.ask("Go.", context);
				assert.equal(settled.status, "done");
				const result = h!.results().at(-1);
				assert.ok(result !== undefined, "the script answered");
				assert.equal(result.tool, "codemode");
				assert.equal(result.isError, false, result.text.slice(0, 1200));
				const at = result.text.indexOf("Output:\n");
				assert.ok(at >= 0, result.text.slice(0, 400));
				return JSON.parse(result.text.slice(at + "Output:\n".length));
			};
			const listedBefore = (await runScript("return await tools.pi__ports__forwards__list({});")) as {
				status: { kind: string };
				forwards: unknown[];
			};
			assert.equal(listedBefore.status.kind, "ready");
			const answered = (await runScript(
				[
					`const opened = await tools.pi__ports__forwards__open({ port: 9, name: "Test port" });`,
					`const again = await tools.pi__ports__forwards__open({ port: 9, name: "Renamed" });`,
					`const listed = await tools.pi__ports__forwards__list({});`,
					"let publicError = '';",
					`try { await tools.pi__ports__forwards__open({ port: 10, public: true }); } catch (error) { publicError = String(error && error.message || error); }`,
					`const closed = await tools.pi__ports__forwards__close({ port: 9 });`,
					`const after = await tools.pi__ports__forwards__list({});`,
					"return { opened, again, listed, publicError, closed, after };",
				].join("\n"),
			)) as {
				opened: {
					forward: string;
					port: number;
					name: string;
					public: boolean;
					opened: { kind: string; session: string } | null;
					url: string | null;
					publicUrl: string | null;
				};
				again: { forward: string; name: string; opened: { kind: string; session: string } | null };
				listed: { forwards: { forward: string; name: string; url: string | null; publicUrl: string | null }[] };
				publicError: string;
				closed: { closed: { forward: string } | null };
				after: { forwards: unknown[] };
			};
			forwardId = answered.opened.forward;
			assert.match(forwardId, /^[a-z0-9]{1,24}$/);
			if (pluginSessionId() !== hadPluginSession) createdPluginSession = true;
			assert.equal(answered.opened.port, 9);
			assert.equal(answered.opened.name, "Test port");
			assert.equal(answered.opened.public, false);
			assert.equal(answered.opened.publicUrl, null);
			assert.match(answered.opened.url ?? "", /^http:\/\/localhost:\d+$/);
			assert.equal(answered.opened.opened?.kind, "agent");
			assert.equal(answered.opened.opened?.session, h.session);
			// One forward per port: reopening keeps the id and how it was opened, and updates the name.
			assert.equal(answered.again.forward, answered.opened.forward);
			assert.equal(answered.again.name, "Renamed");
			assert.deepEqual(answered.again.opened, answered.opened.opened);
			assert.equal(answered.listed.forwards.length, 1);
			assert.equal(answered.listed.forwards[0]?.forward, answered.opened.forward);
			assert.equal(answered.listed.forwards[0]?.name, "Renamed");
			assert.match(answered.publicError, /can't be made public/);
			// Closing the port closes our forward; Rex has no forward left and the plugin session is clean.
			assert.equal(answered.closed.closed?.forward, answered.opened.forward);
			assert.deepEqual(answered.after.forwards, []);
			forwardId = "";
			const listed = rex(["forward", "ls", "-A", "--json"]);
			if (listed.ok) {
				const data = JSON.parse(listed.stdout) as { forwards?: { block_id?: string }[] };
				assert.equal(
					(data.forwards ?? []).some((row) => row.block_id === answered.opened.forward),
					false,
					"the Rex forward block is gone",
				);
			}
			assert.deepEqual(server.errors, []);
		} finally {
			if (forwardId !== "") {
				const session = pluginSessionId();
				if (session !== undefined) rex(["forward", "close", "-s", session, forwardId]);
			}
			if (createdPluginSession) {
				const session = pluginSessionId();
				if (session !== undefined) {
					const listed = rex(["forward", "ls", "-s", session, "--json"]);
					const data = listed.ok ? (JSON.parse(listed.stdout) as { forwards?: unknown[] }) : undefined;
					if ((data?.forwards?.length ?? 0) === 0) rex(["kill", session]);
				}
			}
			try {
				await h?.close(context);
			} finally {
				try {
					await server.close(context);
				} finally {
					await rm(made.parent, { recursive: true, force: true });
					await rm(folder, { recursive: true, force: true });
				}
			}
		}
	},
);
