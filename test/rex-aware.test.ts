// The awareness extension's pure side: the OSC 7501 sequence, the `rex` section text, and the extension's gating
// (on Rex, TTY, main conversation, state dedupe) with a fake stdout and a fake `where`. No server or Rex command runs.

import assert from "node:assert/strict";
import { it } from "node:test";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { RexWhereAnswer } from "../own.ts";
import {
	cachedWhere,
	oscStatus,
	type RexWhereSource,
	rexAwarenessExtension,
	rexWhereText,
	type StatusStream,
} from "../rex-aware.ts";

const WHERE: RexWhereAnswer = {
	onRex: true,
	host: "",
	rexSession: "session:abc",
	rexBlock: "block:def",
	sessionLabel: "pi-roam-rex-12345678",
	blockLabel: "pi-roam-rex-worker-12345678",
	windowLabel: "agent",
};

function fakeStream(isTTY: boolean): StatusStream & { readonly written: string[] } {
	const written: string[] = [];
	return {
		isTTY,
		written,
		write(chunk: string) {
			written.push(chunk);
			return true;
		},
	};
}

function settingsWith(main: number): { value: SessionSettings | undefined | null } {
	return { value: { known: true, main: conversationKey(main as never) } as SessionSettings };
}

const INPUT = { conversationId: 1 } as never;
const CONTEXT = {} as never;

type Hooks = {
	beforeRequest?: (request: unknown, api: { conversationId: number }, context: never) => Promise<unknown>;
	onRunEnd?: (end: unknown, api: { conversationId: number }, context: never) => Promise<void>;
};
const hooksOf = (extension: ReturnType<typeof rexAwarenessExtension>): Hooks =>
	(extension.hooks?.[0]?.handlers ?? {}) as Hooks;

it("formats the OSC 7501 program-status sequence", () => {
	assert.equal(oscStatus("working"), "\x1b]7501;state=working:app=pi-roam\x1b\\");
	assert.equal(
		oscStatus("blocked", ["kind=question", "msg=SGk="]),
		"\x1b]7501;state=blocked:app=pi-roam:kind=question:msg=SGk=\x1b\\",
	);
});

it("names the worker's own block, session, tab and host in the section text", () => {
	const said = rexWhereText(WHERE);
	assert.match(said, /block block:def \(label "pi-roam-rex-worker-12345678"\)/);
	assert.match(said, /session session:abc \(label "pi-roam-rex-12345678"\)/);
	assert.match(said, /tab "agent"/);
	assert.match(said, /Rex on this machine/);
	assert.match(said, /never send text or keys to it \(block:def\)/);
	assert.match(said, /Native subagents \(pi__subagents__tools\) you launch share this worker process/);
	assert.match(said, /they get no Rex tabs of their own/);
	assert.match(said, /Do not start separate pi\/CLI processes or fake Rex tabs/);
	assert.match(rexWhereText({ onRex: true, host: "headcode-rex", rexBlock: "block:x" }), /Rex host "headcode-rex"/);
});

it("sections render only while the worker runs on Rex", async () => {
	let onRex = true;
	const stream = fakeStream(true);
	const extension = rexAwarenessExtension({
		settings: settingsWith(1),
		where: async () => (onRex ? WHERE : { onRex: false, host: "" }),
		stream,
	});
	const render = extension.sections?.[0]?.render;
	assert.ok(render !== undefined);
	const said = await render(INPUT, CONTEXT);
	assert.equal(said, rexWhereText(WHERE));
	assert.deepEqual(stream.written, [oscStatus("idle")]);
	onRex = false;
	assert.equal(await render(INPUT, CONTEXT), undefined);
});

it("reports working, done and aborted-idle for the main conversation only, once per state", async () => {
	const stream = fakeStream(true);
	const extension = rexAwarenessExtension({
		settings: settingsWith(1),
		where: async () => WHERE,
		stream,
	});
	const hooks = hooksOf(extension);
	await hooks.beforeRequest!({}, { conversationId: 1 }, CONTEXT);
	await hooks.beforeRequest!({}, { conversationId: 1 }, CONTEXT);
	await hooks.beforeRequest!({}, { conversationId: 2 }, CONTEXT); // a subagent's conversation
	await hooks.onRunEnd!({ kind: "answered" }, { conversationId: 1 }, CONTEXT);
	await hooks.onRunEnd!({ kind: "unanswered", reason: "model_error" }, { conversationId: 1 }, CONTEXT);
	await hooks.onRunEnd!({ kind: "unanswered", reason: "aborted" }, { conversationId: 1 }, CONTEXT);
	await hooks.onRunEnd!({ kind: "answered" }, { conversationId: 2 }, CONTEXT); // a subagent's run
	assert.deepEqual(stream.written, [oscStatus("working"), oscStatus("done"), oscStatus("idle")]);
});

it("writes nothing without a TTY or without Rex placement", async () => {
	for (const [isTTY, where] of [
		[false, WHERE],
		[true, { onRex: false, host: "" }],
	] as const) {
		const stream = fakeStream(isTTY);
		const extension = rexAwarenessExtension({ settings: settingsWith(1), where: async () => where, stream });
		const hooks = hooksOf(extension);
		await extension.sections?.[0]?.render(INPUT, CONTEXT);
		await hooks.beforeRequest!({}, { conversationId: 1 }, CONTEXT);
		await hooks.onRunEnd!({ kind: "answered" }, { conversationId: 1 }, CONTEXT);
		assert.deepEqual(stream.written, []);
	}
});

it("caches the server's where answer and retries after a failure", async () => {
	let calls = 0;
	let fail = true;
	const read: RexWhereSource = async () => {
		calls += 1;
		if (fail) throw new Error("server busy");
		return WHERE;
	};
	const cached = cachedWhere(read);
	assert.equal(await cached(CONTEXT), undefined);
	assert.equal(calls, 1);
	fail = false;
	assert.deepEqual(await cached(CONTEXT), WHERE);
	assert.equal(calls, 2);
	assert.deepEqual(await cached(CONTEXT), WHERE);
	assert.equal(calls, 2);
});
