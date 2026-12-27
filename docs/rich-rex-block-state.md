# Rich Rex block state for `rex_block`

Status: implemented 2026-12-27 (v0.4.0). Scope: the `aranw__rex__tools__block` tool (`RexTools.block` in `tools-object.ts`, the
`RexBlockAnswer` contract in `tool-answers.ts`, its text in `tool-text.ts`, the tool description in `agent-tools.ts`).

## Why

An agent looking at a Rex pane somewhere needs to know what is going on in it without capturing its whole screen:
what program is in front (already there), what the program calls itself (terminal title), what folder it says it is
working in, what it reports it is doing (program status: state, app, progress, message), how big the pane is, and
whether the terminal is in line mode or a raw/full-screen input mode.

Official Rex 1.0.1 and rexweb 0.7.2 both expose this through the same terminal methods (`rex block call <method>`);
our `block` tool currently calls only `process` and, on request, `modes` (for `screen` and the set modes).

## Non-goals

- No rexweb-specific features beyond reading these methods: no viewer blocks, no `rex_view`, no move/swap/zoom tool,
  no rexweb transport or machine kind. Those are separate decisions.
- No new `rex_block` parameters: the new state is returned whenever the block's server offers it. `modes: true`
  stays the only opt-in (the mode list is long).
- No change to `rex_session` / listings and no change to `rex_capture`.

## What Rex answers (verified)

Real answers from official Rex 1.0.1 (`rex block call -s <session> -b <block> <method>`), and the corresponding
rexweb 0.7.2 source behaviour (`/tmp/rexweb-review`, `internal/workspace/rex_terminal.go`):

| method | official Rex 1.0.1 (abridged) | rexweb 0.7.2 |
| --- | --- | --- |
| `title` | `{"title":"~code/… : agy","owner":{"pid":96588,"name":"zsh"}}` | `{"title": <OSC title>}`, `""` when none |
| `pwd` | `{}` when nothing reported; `{"pwd":"/path"}` when reported (OSC 7) | `{"pwd": <reported or workspace root>}` |
| `program_status` | `{"records":[{"state":"idle","app":"antigravity","effective_app":"antigravity","title":"Plan …","updated_at":"2026-12-26T11:20:31.932009Z","owner":{"pid":96886,"name":"agy"}}]}` | `{"records":[{"state":…,"kind":…,"progress":…,"id":…,"app":…,"title":…,"message":…}]}`; `kind`/`progress` may be `null`; `progress` is `-1` internally when unreported |
| `size` | `{"columns":188,"rows":72,"cell_width_px":8,"cell_height_px":16,"owner":"client:…","desired":[…]}` | same core fields (`columns`, `rows`, `cell_width_px`, `cell_height_px`, `desired`) |
| `input_mode` | `{"echo":false,"canonical":false,"signals":false}` (termios ECHO/ICANON/ISIG) | same three booleans |

How we know a block offers a method: `rex block inspect <id> --json` returns `api.methods` keyed by method name;
`inspectRawBlock` already computes this as `inspected.methods`. Official Rex 1.0.1's terminal block lists all of
`title`, `pwd`, `program_status`, `size`, `input_mode`, `modes`, `process` (plus write/resize/format/blob_read/…).
rexweb's terminal block lists `title`, `pwd`, `program_status`, `size`, `input_mode`, `process`, `format`,
`blob_read`, `write`, `resize`, `set_theme` — **no `modes`**, so on rexweb `screen`/`modes` simply stay omitted and
the rest must not depend on them.

rexweb notes for tolerance: its `program_status` records use `kind`/`progress`/`id`/`app`/`title`/`message` and nulls;
official uses `effective_app`, `updated_at`, `owner`. Its single-block inspect answer omits `session_id` (official
includes it) — `inspectRawBlock` currently requires it; see "Compatibility" below.

## Contract (`tool-answers.ts`)

Add three small shapes and extend `RexBlockAnswer`; all new fields are optional so existing answers stay valid.

```ts
/** A program's reported status (an OSC 7501 record). */
export const RexProgramStatusRecord = obj({
	state: opt(described(str(), "Its state, such as working, idle, blocked, error or done.")),
	kind: opt(described(str(), "The kind of work it reports, when Rex says.")),
	app: opt(described(str(), "The program that reported it.")),
	effectiveApp: opt(described(str(), "The app Rex attributes the record to, when it differs.")),
	title: opt(described(str(), "A short title for the work.")),
	message: opt(described(str(), "What it says it is doing, or why it stopped.")),
	progress: opt(described(int({ min: 0, max: 100 }), "Progress percentage 0–100, when reported.")),
	id: opt(described(str(), "The record's id, when it has one.")),
	updatedAt: opt(described(str(), "When it last updated, as Rex spells the time.")),
	owner: opt(described(obj({ pid: opt(int()), name: opt(str()) }), "The process that reported it, when known.")),
});
export const RexBlockSize = obj({
	columns: described(int(), "Columns (cells) across."),
	rows: described(int(), "Rows (cells) down."),
	cellWidthPx: opt(described(int(), "Cell width in pixels, when known.")),
	cellHeightPx: opt(described(int(), "Cell height in pixels, when known.")),
});
export const RexBlockInputMode = obj({
	echo: described(bool(), "Whether typed input is echoed by the terminal."),
	canonical: described(bool(), "Whether input is line-buffered (canonical) rather than delivered per keystroke."),
	signals: described(bool(), "Whether keys such as Ctrl+C deliver signals."),
});
```

Extend `RexBlockAnswer` with:

- `title?: string` — the terminal title reported by the program (OSC 0/2), when non-empty.
- `pwd?: string` — the working folder the program reported (OSC 7), when non-empty. Keep `process.foreground.cwd`
  as the live process's folder; the description must make the difference clear.
- `programStatus?: RexProgramStatusRecord[]` — the records, when non-empty (omit the field when there are none).
- `size?: RexBlockSize` — columns/rows (+ cell pixels), when the server answers with positive columns and rows.
- `inputMode?: RexBlockInputMode` — the three booleans, when all three are booleans.

Each gets a `described(...)` string aimed at an agent (what it tells you). Export the new type aliases like the
existing ones. Add a short note in the file header if the existing style has one (follow `tool-answers.ts`).

## Normalizers (`rex-parse.ts`, pure, tested without I/O)

Add exported functions next to the other answer readers (follow the existing helpers `record`/`text`/`whole`):

- `titleAnswer(raw: unknown): string | undefined` — non-empty `.title` string, else `undefined`.
- `pwdAnswer(raw: unknown): string | undefined` — non-empty `.pwd` string, else `undefined` (`{}` → `undefined`).
- `programStatusRecords(raw: unknown): RexProgramStatusRecord[]` — read `.records` if it is an array; for each object:
  - strings `state`, `kind`, `app`, `effective_app` → `effectiveApp`, `title`, `message`, `id`, `updated_at` →
    `updatedAt`: include only non-empty strings;
  - `progress`: include only an integer `0 <= p <= 100` (drop `null`, negatives such as `-1`, floats, strings);
  - `owner`: keep `{ pid?, name? }` only from a whole-number `pid` and/or non-empty `name`; omit `owner` if empty;
  - drop a record that ends up with no fields; ignore unknown keys. Never throw for odd shapes — return only what is
    readable (these are optional metadata, not required shapes; do not use `malformed`).
- `sizeAnswer(raw: unknown): RexBlockSize | undefined` — require positive integer `columns` and `rows`; include
  `cellWidthPx`/`cellHeightPx` when positive integers (`cell_width_px`/`cell_height_px`); ignore `owner`, `desired`.
- `inputModeAnswer(raw: unknown): RexBlockInputMode | undefined` — require booleans `echo`, `canonical`, `signals`;
  else `undefined`.

(Existing `processAnswer`/`modeNames` live in `tools-object.ts`; leave them there, or move only if trivial and
covered by tests — not required.)

## Reading in `tools-object.ts` (`RexTools.block`)

Today the `block` method locates the block, calls `inspectRawBlock`, then `process` if advertised and `modes` if
advertised (taking `screen` from it and `modes: true` names from it).

Add a small tolerant reader local to the block method (or a helper just above it):

```ts
const optional = async (method: string): Promise<unknown> => {
	if (!has(method)) return undefined;
	try {
		return await ask<unknown>(
			target,
			["block", "call", "-s", located.session.session, "-b", located.block.block, method],
			`reading ${method} of block ${located.block.block} on ${hostName(target)}`,
			{ timeoutMs: 8000 },
		);
	} catch {
		return undefined; // optional metadata: a refusal/timeout omits the field, it never fails the block read
	}
};
```

- Run the five optional reads `title`, `pwd`, `program_status`, `size`, `input_mode` in parallel with `Promise.all`
  (they are independent read-only `rex` calls), normalize each through `rex-parse.ts`, and spread the defined fields
  into the answer. Include `programStatus` only when the array is non-empty.
- Keep `process` and `modes` behaviour as it is (still called only when advertised; `screen` from `modes`; set
  `modes` only with `modes: true`). Note official and rexweb both advertise the five new methods, so a healthy block
  normally gets them; a viewer block or older server without them just returns the fields it has.
- `RexTools.block` parameters and `own.ts` stay unchanged (`host`, `block?`, `session?`, `window?`, `modes?`).
- Do not log or expose anything not already part of the answer.

### Compatibility with rexweb's inspect answer (small, in scope)

`inspectRawBlock` insists on `root.session_id`. rexweb's single-block answer has only `block` and `api`. Make the
session id optional in `RawBlockInspect` when the caller already knows the session from `locateBlock` (the
`session`/`window` path passes it, and the `block:…` path can fall back to the located block's session): if
`root.session_id` is missing, fill it from the located session; if none is known (a bare block id/suffix on a server
that omits it), keep today's `malformed(...)` refusal or resolve through `rex ls` + `block ls` — implementer's
choice, documented, with a test fixture. This is what lets the block tool work against rexweb at all; treat it as a
small companion fix, not a refactor.

## Text (`tool-text.ts` `blockText`)

Render the new state in the same plain style, after the foreground/process lines and before `screen`/`modes`:

- `  title: <title>` when `title` is present.
- `  reported pwd: <pwd>` when `pwd` is present.
- `  program status:` when `programStatus` has records, then one indented line per record, e.g.
  `    - working: Building docs (app pi, kind task, progress 40%, id …, updated …): <message>` — include only the
  parts present, state first, then title/message, then the parenthetical details.
- `  size: 188 columns × 72 rows (cell 8×16 px)` — omit the cell part unless at least one cell dimension is known.
- `  input: echo off, canonical off, signals off` (`on`/`off` from the booleans) so raw/full-screen mode is obvious.
- Keep the existing lines and order otherwise (`foreground`, `child`, `home`, `last exit`, `screen`, `modes`).

## Agent-facing description (`agent-tools.ts` `blockTool`)

Update the description and the `Answers { … }` shape paragraph to mention `title`, `pwd`, `programStatus`, `size`,
`inputMode` and what each means (title the program reports; folder the program reports vs the live process cwd;
program status records with state/app/progress; grid size; input mode: echo/canonical/signals, all off = raw or
full-screen). Keep the tool name, parameters and `replay: "safe"` unchanged. Check whether `REX_TOOLS_INSTRUCTIONS`
or any other text repeats the `block` answer shape and update it there too if so. Update the README sentence about
the `block` tool and the CHANGELOG (an `## [Unreleased]` entry or the next section — do not bump the version).

## Tests

- `test/rex-parse.test.ts`: fixtures from the real answers above and rexweb shapes for each new normalizer:
  - `titleAnswer`: official shape → title; `""`/missing/odd → undefined.
  - `pwdAnswer`: `{}` → undefined; `{"pwd":"/x"}` → `/x`.
  - `programStatusRecords`: official record (`effective_app`, `updated_at`, `owner`) → mapped; rexweb record with
    `kind: null`, `progress: null` → omitted; multiple records kept in order; `progress` bounds (0 and 100 kept,
    -1/101/"50" dropped); records with no readable fields dropped; `records` missing or not an array → `[]`.
  - `sizeAnswer`: official answer → `{columns: 188, rows: 72, cellWidthPx: 8, cellHeightPx: 16}`; missing/zero/negative
    dims → undefined; missing cell dims → columns/rows only.
  - `inputModeAnswer`: `{echo:false, canonical:false, signals:false}` → same; missing/partial → undefined.
- `test/rex-tools.test.ts` (end to end on local Rex, which is present here): extend the existing `block` assertions on
  the test session's blocks:
  - fresh shell block: `size.columns`/`size.rows` positive integers; `inputMode` is `{echo:true, canonical:true,
    signals:true}`; `screen` present; `programStatus` either absent or an array (do not require OSC records);
  - a deterministic metadata check for title and/or program status: e.g. run a short-lived command in a split that
    prints an OSC 0/2 title sequence (and/or an OSC 7 pwd report, and/or an OSC 7501 status) and sleeps, then poll
    `block` until the expected `title`/`pwd`/`programStatus` appears. If a sequence turns out not to be honoured by
    official Rex 1.0.1, keep that field's coverage to the parser fixtures and note it in the test — do not leave a
    flaky sleep-based assertion. `stty raw -echo -isig` in a split before polling `inputMode` is a good deterministic
    raw-mode check if it is stable; optional.
  - keep the existing `modes: true`/`screen` assertions working.
- If you add the rexweb `session_id`-less inspect tolerance, cover it with a pure test or a small fixture in
  `test/rex-parse.test.ts` / `test/tools.test.ts`.

## Verification

From the repo root: `npm run format`, `npm run check` (tsc + Biome + `pi-roam plugin check`), `npm test` (the local
Rex end-to-end tests run here because a local Rex server is up; note any skips). Report what was run, what passed,
and any shape surprises versus this plan. Do not commit or bump versions unless asked.
