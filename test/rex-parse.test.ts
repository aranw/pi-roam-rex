// The pure side of the Rex tools (`rex-parse.ts`): resolving sessions, tabs and blocks by id, label or id suffix,
// saying a tab's layout as text, and summarizing `rex session inspect` with `rex block ls` as `rex_session` answers.
// Fixtures in Rex's shapes from a real server; no rex command runs.

import assert from "node:assert/strict";
import { it } from "node:test";
import {
	bindRequiresExpose,
	blockRowsOf,
	blockSummary,
	forwardListenPort,
	forwardMatches,
	forwardOutputLines,
	forwardPollOutcome,
	forwardRowsOf,
	forwardSpecOf,
	forwardTargetConnect,
	forwardUrlFor,
	inputModeAnswer,
	layoutText,
	malformed,
	programStatusRecords,
	pwdAnswer,
	rawBlockInspect,
	rawBlocksOf,
	resolveBlockRow,
	resolveSessionRow,
	resolveWindowRow,
	sessionAnswer,
	sessionRows,
	sizeAnswer,
	titleAnswer,
} from "../rex-parse.ts";

const INSPECT = {
	revision: 12,
	session_id: "session:01a1e0c6-7bb3-7416-a357-ac46d14bd75b",
	label: "artefact-exe-deploy",
	active_window_id: "window:01a2b40b-d001-7829-8361-9cb249c4e67a",
	windows: [
		{
			window_id: "window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0",
			label: "Shell",
			focused_block_id: "block:01a21866-6f01-7566-8df5-4008cd351306",
			layers: [
				{
					layer_id: "layer:1",
					kind: "tiled",
					bounds: [0, 0, 1, 1],
					layout: {
						rect: [0, 0, 1, 1],
						split: {
							split_id: "split:1",
							direction: "horizontal",
							ratio: 0.3,
							before: { rect: [0, 0, 0.3, 1], block_id: "block:01a21866-6f01-7566-8df5-4008cd351306" },
							after: {
								rect: [0.3, 0, 0.7, 1],
								split: {
									split_id: "split:2",
									direction: "vertical",
									ratio: 0.5,
									before: { rect: [0.3, 0, 0.7, 0.5], block_id: "block:01a26c02-2d39-7af8-8902-2bc401a0bf0b" },
									after: {
										rect: [0.3, 0.5, 0.7, 0.5],
										block_id: "block:01a228b5-3b88-77fe-920f-c2dcf42504ca",
									},
								},
							},
						},
					},
					blocks: [
						{
							block_id: "block:01a21866-6f01-7566-8df5-4008cd351306",
							label: "shell",
							flavor: "com.superlogical.terminal.shell",
						},
						{
							block_id: "block:01a26c02-2d39-7af8-8902-2bc401a0bf0b",
							label: "shell",
							flavor: "com.superlogical.terminal.shell",
						},
						{
							block_id: "block:01a228b5-3b88-77fe-920f-c2dcf42504ca",
							label: "fwd",
							flavor: "com.superlogical.tunnel.dial",
						},
					],
				},
			],
		},
		{
			window_id: "window:01a2b40b-d001-7829-8361-9cb249c4e67a",
			label: "Test Tab",
			focused_block_id: "block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc",
			layers: [
				{
					layer_id: "layer:2",
					kind: "tiled",
					bounds: [0, 0, 1, 1],
					layout: { rect: [0, 0, 1, 1], block_id: "block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc" },
					blocks: [
						{
							block_id: "block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc",
							label: "shell",
							flavor: "com.superlogical.terminal.shell",
						},
					],
				},
			],
		},
	],
};

const BLOCKS = [
	{
		block_id: "block:01a21866-6f01-7566-8df5-4008cd351306",
		label: "shell",
		creator_name: "com.superlogical.terminal",
		flavor: "com.superlogical.terminal.shell",
		host_id: "host:1",
		placement: "placed",
		window_id: "window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0",
	},
	{
		block_id: "block:01a26c02-2d39-7af8-8902-2bc401a0bf0b",
		label: "shell",
		creator_name: "com.superlogical.terminal",
		flavor: "com.superlogical.terminal.shell",
		host_id: "host:1",
		placement: "placed",
		window_id: "window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0",
	},
	{
		block_id: "block:01a228b5-3b88-77fe-920f-c2dcf42504ca",
		label: "fwd -L 127.0.0.1:5173:localhost:5173",
		creator_name: "com.superlogical.tunnel",
		flavor: "com.superlogical.tunnel.dial",
		host_id: "host:1",
		placement: "placed",
		window_id: "window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0",
	},
	{
		block_id: "block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc",
		label: "shell",
		creator_name: "com.superlogical.terminal",
		flavor: "com.superlogical.terminal.shell",
		host_id: "host:1",
		placement: "placed",
		window_id: "window:01a2b40b-d001-7829-8361-9cb249c4e67a",
		owner: "client:01a2b3b9-3f2b-7f32-aa9c-5120ab29146d",
	},
	{
		block_id: "block:01a228b5-3b95-72a3-a531-e44fba125527",
		label: "fwd -L 127.0.0.1:8000:127.0.0.1:8000",
		creator_name: "com.superlogical.tunnel",
		flavor: "com.superlogical.tunnel.dial",
		host_id: "host:1",
		placement: "detached",
	},
];

it("summarizes a session's inspection with its tabs, layouts, blocks and detached blocks", () => {
	const answer = sessionAnswer("", INSPECT, BLOCKS);
	assert.equal(answer.host, "");
	assert.equal(answer.session, INSPECT.session_id);
	assert.equal(answer.label, "artefact-exe-deploy");
	assert.equal(answer.activeWindow, INSPECT.active_window_id);
	assert.equal(answer.windows.length, 2);
	const [first, second] = answer.windows;
	assert.deepEqual(
		{
			window: first!.window,
			label: first!.label,
			number: first!.number,
			active: first!.active,
			focused: first!.focused,
		},
		{
			window: "window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0",
			label: "Shell",
			number: 1,
			active: false,
			focused: "block:01a21866-6f01-7566-8df5-4008cd351306",
		},
	);
	assert.equal(
		first!.layout,
		"horizontal 30% [block:01a21866-6f01-7566-8df5-4008cd351306, vertical 50% [block:01a26c02-2d39-7af8-8902-2bc401a0bf0b, block:01a228b5-3b88-77fe-920f-c2dcf42504ca]]",
	);
	assert.deepEqual(
		first!.blocks.map((block) => [block.block, block.label, block.placement, block.window]),
		[
			[
				"block:01a21866-6f01-7566-8df5-4008cd351306",
				"shell",
				"placed",
				"window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0",
			],
			[
				"block:01a26c02-2d39-7af8-8902-2bc401a0bf0b",
				"shell",
				"placed",
				"window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0",
			],
			[
				"block:01a228b5-3b88-77fe-920f-c2dcf42504ca",
				"fwd -L 127.0.0.1:5173:localhost:5173",
				"placed",
				"window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0",
			],
		],
	);
	assert.equal(second!.label, "Test Tab");
	assert.equal(second!.number, 2);
	assert.equal(second!.active, true);
	assert.equal(second!.layout, "block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc");
	assert.equal(second!.blocks[0]!.owner, "client:01a2b3b9-3f2b-7f32-aa9c-5120ab29146d");
	assert.equal(answer.detached.length, 1);
	assert.deepEqual(
		{
			block: answer.detached[0]!.block,
			placement: answer.detached[0]!.placement,
			window: answer.detached[0]!.window,
		},
		{ block: "block:01a228b5-3b95-72a3-a531-e44fba125527", placement: "detached", window: undefined },
	);
});

it("says a window without blocks and a layout with no node as text", () => {
	assert.equal(layoutText({ layers: [] }), "(no panes)");
	assert.equal(layoutText({ layers: [{ kind: "tiled", layout: {} }] }), "?");
	assert.equal(
		layoutText({ layers: [{ kind: "floating", blocks: [{ block_id: "block:a" }, { block_id: "block:b" }] }] }),
		"floating [block:a, block:b]",
	);
	assert.equal(
		layoutText({
			layers: [
				{ kind: "tiled", layout: { block_id: "block:a" } },
				{ kind: "floating", blocks: [{ block_id: "block:b" }] },
			],
		}),
		"block:a + floating [block:b]",
	);
});

it("reads rex ls and block ls answers, and refuses answers in another shape", () => {
	assert.deepEqual(
		sessionRows({
			sessions: [{ session_id: "session:a", label: "work" }, { session_id: "session:b" }],
		}),
		[
			{ session: "session:a", label: "work" },
			{ session: "session:b", label: "" },
		],
	);
	assert.deepEqual(sessionRows({}), []);
	assert.throws(
		() => sessionRows(null),
		(error: unknown) => error === malformed("rex ls --json") || String(error).includes("rex ls --json"),
	);
	assert.equal(rawBlocksOf({ blocks: BLOCKS }).length, 5);
	assert.throws(() => rawBlocksOf({ blocks: [{}] }), /block in rex block ls/);
	assert.deepEqual(blockSummary(BLOCKS[3]!), {
		block: "block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc",
		label: "shell",
		flavor: "com.superlogical.terminal.shell",
		creator: "com.superlogical.terminal",
		placement: "placed",
		window: "window:01a2b40b-d001-7829-8361-9cb249c4e67a",
		owner: "client:01a2b3b9-3f2b-7f32-aa9c-5120ab29146d",
	});
});

it("resolves a session by label, id, id without its prefix, or unique id suffix", () => {
	const rows = sessionRows({
		sessions: [
			{ session_id: "session:01a1e0c6-7bb3-7416-a357-ac46d14bd75b", label: "artefact-exe-deploy" },
			{ session_id: "session:01a25b8b-ab56-7af4-bb47-b209200ea655", label: "humming-quarry" },
			{ session_id: "session:01a2b1ce-1861-7e15-8a0a-6a9a0ca4cab0", label: "brave-quarry" },
		],
	});
	const where = "on this machine";
	assert.equal(resolveSessionRow(rows, "artefact-exe-deploy", where).session, rows[0]!.session);
	assert.equal(resolveSessionRow(rows, rows[1]!.session, where).label, "humming-quarry");
	assert.equal(resolveSessionRow(rows, "01a1e0c6-7bb3-7416-a357-ac46d14bd75b", where).label, "artefact-exe-deploy");
	assert.equal(resolveSessionRow(rows, "200ea655", where).label, "humming-quarry");
	assert.throws(
		() => resolveSessionRow(rows, "quarry", where),
		(error: Error) => error.message.includes("no session") && error.message.includes('"humming-quarry"'),
	);
	const duplicated = [...rows, { session: "session:01a2b1ce-1861-7e15-8a0a-6a9a0ca4cab1", label: "humming-quarry" }];
	assert.throws(
		() => resolveSessionRow(duplicated, "humming-quarry", where),
		(error: Error) => error.message.includes("more than one session"),
	);
});

it("resolves a tab by number, label, id or unique id suffix", () => {
	const windows = [
		{ window: "window:01a21866-6f1f-7e8e-9ff7-f2919e3ca2e0", label: "Shell", number: 1 },
		{ window: "window:01a2b40b-d001-7829-8361-9cb249c4e67a", label: "Test Tab", number: 2 },
		{ window: "window:01a2b40b-d002-7829-8361-9cb249c4e999", label: "Test Tab", number: 3 },
	];
	assert.equal(resolveWindowRow(windows, "1", "s").label, "Shell");
	assert.equal(resolveWindowRow(windows, "2", "s").number, 2);
	assert.equal(resolveWindowRow(windows, "Shell", "s").number, 1);
	assert.equal(resolveWindowRow(windows, "window:01a2b40b-d002-7829-8361-9cb249c4e999", "s").number, 3);
	assert.equal(resolveWindowRow(windows, "ca2e0", "s").number, 1);
	assert.equal(resolveWindowRow(windows, "e999", "s").number, 3);
	assert.throws(() => resolveWindowRow(windows, "Test Tab", "s"), /more than one tab/);
	assert.throws(
		() => resolveWindowRow(windows, "9", "s"),
		(error: Error) => error.message.includes("no tab") && error.message.includes('2. "Test Tab"'),
	);
});

it("resolves a block by id, label or unique id suffix, and lists its candidates when refused", () => {
	const rows = blockRowsOf(BLOCKS);
	assert.equal(resolveBlockRow(rows, "block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc", "in session").label, "shell");
	assert.equal(
		resolveBlockRow(rows, "01a2b40b-cfdb-7718-b575-fb50cb90bbcc", "in session").block,
		"block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc",
	);
	assert.equal(resolveBlockRow(rows, "90bbcc", "in session").block, "block:01a2b40b-cfdb-7718-b575-fb50cb90bbcc");
	assert.equal(
		resolveBlockRow(rows, "fwd -L 127.0.0.1:8000:127.0.0.1:8000", "in session").block,
		"block:01a228b5-3b95-72a3-a531-e44fba125527",
	);
	assert.throws(() => resolveBlockRow(rows, "shell", "in session"), /more than one block in session/);
	assert.throws(
		() => resolveBlockRow(rows, "nope", "in session"),
		(error: Error) => error.message.includes("no block") && error.message.includes("fwd -L 127.0.0.1:5173"),
	);
});

it("reads terminal title and reported pwd answers, ignoring empty and odd shapes", () => {
	assert.equal(
		titleAnswer({ title: "~code/aranw/pi-roam-rex : agy", owner: { pid: 96588, name: "zsh" } }),
		"~code/aranw/pi-roam-rex : agy",
	);
	assert.equal(titleAnswer({ title: "" }), undefined);
	assert.equal(titleAnswer({ title: 3 }), undefined);
	assert.equal(titleAnswer({}), undefined);
	assert.equal(titleAnswer(null), undefined);
	assert.equal(titleAnswer([]), undefined);
	assert.equal(pwdAnswer({ pwd: "/Users/aranw/code" }), "/Users/aranw/code");
	assert.equal(pwdAnswer({}), undefined);
	assert.equal(pwdAnswer({ pwd: "" }), undefined);
	assert.equal(pwdAnswer({ pwd: 1 }), undefined);
	assert.equal(pwdAnswer(undefined), undefined);
});

it("reads program status records from official Rex and rexweb shapes tolerantly", () => {
	assert.deepEqual(
		programStatusRecords({
			records: [
				{
					state: "idle",
					app: "antigravity",
					effective_app: "antigravity",
					title: "Plan …",
					updated_at: "2026-12-26T11:20:31.932009Z",
					owner: { pid: 96886, name: "agy" },
					ignored: true,
				},
			],
		}),
		[
			{
				state: "idle",
				app: "antigravity",
				effectiveApp: "antigravity",
				title: "Plan …",
				updatedAt: "2026-12-26T11:20:31.932009Z",
				owner: { pid: 96886, name: "agy" },
			},
		],
	);
	// rexweb sends null kinds and progress, and drops unreported progress to null; both are omitted.
	assert.deepEqual(
		programStatusRecords({
			records: [
				{
					state: "working",
					kind: null,
					progress: null,
					id: "rec-1",
					app: "pi",
					title: "Build",
					message: "Compiling",
				},
			],
		}),
		[
			{
				state: "working",
				id: "rec-1",
				app: "pi",
				title: "Build",
				message: "Compiling",
			},
		],
	);
	// Order is kept, progress must be an integer 0–100, fields must be non-empty, and owners need a part.
	const many = programStatusRecords({
		records: [
			{ state: "first", progress: 0 },
			{ state: "second", progress: 100, owner: { pid: 42, name: "" } },
			{ state: "third", progress: -1, owner: { pid: 1.5, name: "agy" } },
			{ state: "fourth", progress: 101 },
			{ state: "fifth", progress: "50" },
			{ state: "sixth", progress: 40.5 },
			{ state: "", kind: null, progress: null, title: "", message: "", id: "", updated_at: "", owner: {} },
			{ unknown: true, progress: -1 },
			null,
			"not a record",
		],
	});
	assert.deepEqual(many, [
		{ state: "first", progress: 0 },
		{ state: "second", progress: 100, owner: { pid: 42 } },
		{ state: "third", owner: { name: "agy" } },
		{ state: "fourth" },
		{ state: "fifth" },
		{ state: "sixth" },
	]);
	assert.deepEqual(programStatusRecords({ records: [] }), []);
	assert.deepEqual(programStatusRecords({}), []);
	assert.deepEqual(programStatusRecords({ records: "nope" }), []);
	assert.deepEqual(programStatusRecords(null), []);
});

it("reads terminal size and input mode answers, dropping incomplete shapes", () => {
	assert.deepEqual(
		sizeAnswer({
			columns: 188,
			rows: 72,
			cell_width_px: 8,
			cell_height_px: 16,
			owner: "client:abc",
			desired: [{ columns: 200, rows: 50 }],
		}),
		{ columns: 188, rows: 72, cellWidthPx: 8, cellHeightPx: 16 },
	);
	assert.deepEqual(sizeAnswer({ columns: 80, rows: 24 }), { columns: 80, rows: 24 });
	assert.deepEqual(sizeAnswer({ columns: 80, rows: 24, cell_width_px: 0, cell_height_px: 16 }), {
		columns: 80,
		rows: 24,
		cellHeightPx: 16,
	});
	assert.equal(sizeAnswer({}), undefined);
	assert.equal(sizeAnswer({ columns: 0, rows: 24 }), undefined);
	assert.equal(sizeAnswer({ columns: -1, rows: 24 }), undefined);
	assert.equal(sizeAnswer({ columns: 80 }), undefined);
	assert.equal(sizeAnswer({ columns: 80.5, rows: 24 }), undefined);
	assert.equal(sizeAnswer({ columns: "80", rows: 24 }), undefined);
	assert.equal(sizeAnswer(null), undefined);
	assert.deepEqual(inputModeAnswer({ echo: false, canonical: false, signals: false }), {
		echo: false,
		canonical: false,
		signals: false,
	});
	assert.deepEqual(inputModeAnswer({ echo: true, canonical: true, signals: true }), {
		echo: true,
		canonical: true,
		signals: true,
	});
	assert.equal(inputModeAnswer({ echo: false, canonical: false }), undefined);
	assert.equal(inputModeAnswer({ echo: false, canonical: "no", signals: false }), undefined);
	assert.equal(inputModeAnswer({}), undefined);
	assert.equal(inputModeAnswer(null), undefined);
});

it("reads official and rexweb block inspections, filling a missing session from what the caller knows", () => {
	const block = {
		block_id: "block:01a2b5a0-2d87-7e63-88c9-97f1cad986e6",
		label: "shell",
		flavor: "com.superlogical.terminal.shell",
	};
	const official = {
		session_id: "session:reported",
		block,
		api: { methods: { process: {}, title: {}, pwd: {}, program_status: {}, size: {}, input_mode: {}, modes: {} } },
	};
	const officialInspected = rawBlockInspect(official, "session:known");
	assert.equal(officialInspected.session, "session:reported");
	assert.equal(officialInspected.blockId, block.block_id);
	assert.deepEqual(officialInspected.block, block);
	assert.deepEqual(officialInspected.methods, [
		"process",
		"title",
		"pwd",
		"program_status",
		"size",
		"input_mode",
		"modes",
	]);
	// rexweb's single-block answer has only block and api: the located session fills session_id in.
	const rexweb = {
		block,
		api: { methods: { title: {}, pwd: {}, program_status: {}, size: {}, input_mode: {}, process: {} } },
	};
	const rexwebInspected = rawBlockInspect(rexweb, "session:located");
	assert.equal(rexwebInspected.session, "session:located");
	assert.equal(rexwebInspected.blockId, block.block_id);
	assert.deepEqual(rexwebInspected.block, block);
	assert.deepEqual(rexwebInspected.methods, ["title", "pwd", "program_status", "size", "input_mode", "process"]);
	// No session in the answer and none known: still refused as malformed.
	assert.throws(
		() => rawBlockInspect(rexweb),
		(error: unknown) =>
			error === malformed("rex block inspect --json") || String(error).includes("rex block inspect"),
	);
	assert.throws(() => rawBlockInspect({ block, api: {} }), /rex block inspect/);
});

it("parses rex forward ls --json rows", () => {
	const rows = forwardRowsOf({
		forwards: [
			{
				session_id: "session:s",
				block_id: "block:f",
				state: "active",
				direction: "local",
				listen: "127.0.0.1:49418",
				connect: "127.0.0.1:9",
				connections: 2,
			},
		],
	});
	assert.deepEqual(rows, [
		{
			forward: "block:f",
			session: "session:s",
			state: "active",
			direction: "local",
			listen: "127.0.0.1:49418",
			connect: "127.0.0.1:9",
			connections: 2,
		},
	]);
	assert.throws(() => forwardRowsOf({}), /rex forward ls --json/);
});

it("parses raw forward specs, binds and target connects", () => {
	assert.deepEqual(forwardSpecOf("127.0.0.1:0:127.0.0.1:3000"), {
		bind: "127.0.0.1",
		port: 0,
		target: "127.0.0.1:3000",
	});
	assert.deepEqual(forwardSpecOf("8080:localhost:3000"), { port: 8080, target: "localhost:3000" });
	assert.deepEqual(forwardSpecOf("127.0.0.1:8080:/run/app.sock"), {
		bind: "127.0.0.1",
		port: 8080,
		target: "/run/app.sock",
	});
	assert.deepEqual(forwardSpecOf("/tmp/docker.sock:/var/run/docker.sock"), {
		listenSocket: "/tmp/docker.sock",
		target: "/var/run/docker.sock",
	});
	assert.equal(forwardSpecOf("bad:spec"), undefined);
	assert.equal(bindRequiresExpose("*"), true);
	assert.equal(bindRequiresExpose("0.0.0.0"), true);
	assert.equal(bindRequiresExpose("127.0.0.1"), false);
	assert.equal(forwardListenPort("127.0.0.1:49418"), 49418);
	assert.equal(forwardListenPort("[::]:49566"), 49566);
	assert.equal(forwardListenPort("/run/app.sock"), undefined);
	assert.equal(forwardTargetConnect("http://127.0.0.1:9/app?x=1"), "127.0.0.1:9");
	assert.equal(forwardTargetConnect("http://localhost/app"), "localhost:80");
	assert.equal(forwardTargetConnect("127.0.0.1:9"), "127.0.0.1:9");
	assert.equal(forwardTargetConnect("5173"), "127.0.0.1:5173");
	assert.equal(forwardTargetConnect("block:abc"), undefined);
	assert.deepEqual(forwardOutputLines("2026/12/27 16:04:25 DEBUG x\nhttp://localhost:49597/app?x=1\n"), [
		"http://localhost:49597/app?x=1",
	]);
	assert.equal(
		forwardUrlFor("open", "http://127.0.0.1:9/app?x=1", "127.0.0.1:49420"),
		"http://localhost:49420/app?x=1",
	);
	assert.equal(forwardUrlFor("share", "127.0.0.1:9", "127.0.0.1:49420"), "localhost:49420");
});

it("decides a detached forward's outcome from evidence", () => {
	const row = {
		forward: "block:new",
		session: "session:s",
		state: "active",
		direction: "local",
		listen: "127.0.0.1:4000",
		connect: "127.0.0.1:9",
		connections: 0,
	};
	const beforeIds = new Set(["block:old"]);
	assert.equal(
		forwardPollOutcome({
			exited: false,
			exitCode: null,
			exitSignal: null,
			rows: [],
			beforeIds,
			expectedCount: 1,
			timedOut: false,
		}).kind,
		"wait",
	);
	const ready = forwardPollOutcome({
		exited: false,
		exitCode: null,
		exitSignal: null,
		rows: [row],
		beforeIds,
		expectedCount: 1,
		timedOut: false,
	});
	assert.equal(ready.kind, "ready");
	if (ready.kind === "ready") assert.deepEqual(ready.rows, [row]);
	assert.equal(
		forwardPollOutcome({
			exited: true,
			exitCode: 2,
			exitSignal: null,
			rows: [],
			beforeIds,
			expectedCount: 1,
			timedOut: false,
		}).kind,
		"failed",
	);
	const uncertain = forwardPollOutcome({
		exited: false,
		exitCode: null,
		exitSignal: null,
		rows: [{ ...row, state: "orphaned" }],
		beforeIds,
		expectedCount: 1,
		timedOut: true,
	});
	assert.equal(uncertain.kind, "uncertain");
	if (uncertain.kind === "uncertain")
		assert.deepEqual(
			uncertain.newRows.map((r) => r.forward),
			["block:new"],
		);
	assert.equal(forwardMatches({ direction: "local", connect: "127.0.0.1:9" }, row), true);
	assert.equal(forwardMatches({ direction: "local", connect: "127.0.0.1:10" }, row), false);
	assert.equal(forwardMatches({ direction: "local", listenPort: 4001 }, row), false);
});
