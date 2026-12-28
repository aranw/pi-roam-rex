## [0.6.0]

### Added

- **Persistent forwards and a `pi.ports` carrier for Rex machines** (port of the Pi CLI companion's `rex_forward` tool). Three new act tools in `aranw.rex.tools` (and Settings → Agent tools → Rex): `new_forward` (raw detached `rex forward new -L|-R …`), `open_forward` (a Rex-side target to a URL on This device with `rex forward open --url-only`), and `share_forward` (a local target exposed on the Rex server). All run detached with output in a log file and evidence-based outcomes: `status: "ready"` only when `rex forward ls --json` shows the new active forward(s), a `rex:` error with the log tail and cleanup when the child exits, and `status: "uncertain"` (ids seen, no address claimed) when the bounded wait runs out; matching active forwards are reused and binding all interfaces (`*`, `0.0.0.0`, `::`) needs `expose: true`. `forwards.ts` holds the shared detached run/listing/closing code, `rex-parse.ts` the pure forward parsers (rows, specs, target connects, log URLs/readiness). `machine-forwards.ts` contributes `ForwardCarriers` for `aranw.rex.host` and `aranw.rex.local` so the built-in `pi.ports` tools (`pi__ports__forwards__list/open/close`) and Settings work on Rex machines: ownership is kept in the persisted `forward-owners` document, only owned forwards are listed/closed, `open` waits for a ready `rex forward open`, `setPublic` is refused, `url` is `http://localhost:<port>` on This device (`publicUrl` null), and follow polls while watched. `plugin.json` requires `pi.ports`. Tools, docs, CHANGELOG and tests (`test/rex-parse.test.ts`, `test/rex-tools.test.ts`, `test/ports.test.ts`) cover it.

- **Subagent placement on Rex: documented limitation and agent awareness.** Native Pi Roam subagents are Durable conversations on the session's single worker; they get no Rex tabs of their own, and a subagent's `location` only chooses where its tools run. A subagent placement needs upstream Pi Roam conversation-hosting/worker-transport support, which `aranw.rex` alone cannot provide. The `rex` prompt section now states this to an agent on Rex, tells it not to start independent CLI processes or fake tabs to satisfy a tab-placement request, and to say the placement is unsupported; README, `docs/users.md` and `docs/how-it-works.md` record the limit and the upstream path.

- **Rex awareness, own-pane guard and program status** (port of the Pi CLI Rex companion's first-turn context and OSC 7501 reporting). `RexPlacementEntry` now carries the worker launcher's `rexSession`, `rexBlock`, labels and tab label; `RexTools.where` answers them to the session's own worker (`onRex: false` on This device). The worker facet contributes an always-installed extension (`rex-aware.ts`, through `HarnessPlugins`) whose tagged `rex` prompt section tells a worker on Rex its own block, session, tab and host and not to send to or close its worker launcher; on This device the section is absent. The same extension's generation hooks write OSC 7501 program status (`working` before requests, `done` on a run's answer or other non-aborted end, `idle` when aborted, `app=pi-roam`) to the worker's stdout, the Rex pane's terminal, only while the server's placement says the worker runs on Rex and stdout is a TTY; subagent conversations do not drive the status. `send` and `close` now refuse the calling session's own worker block, its tab and its `pi-roam-rex-<short>` session in `tools-object.ts`. Docs (`README.md`, `docs/users.md`, `docs/agent-tools.md`, `docs/how-it-works.md`, `docs/development.md`) and tests (`test/rex-aware.test.ts`; `test/runner.test.ts` checks the section reaches the model and Rex records the status) cover it.

### Changed

- **Documentation, made thorough for people and agents.** `README.md` is now a landing page with what the plugin adds, installing, a quick start for people and agents, a diagram of how the pieces fit, the tools at a glance, requirements, limits and links. New guides: `docs/users.md` (machines, installing, Settings, sessions on Rex, permissions, everyday workflows, data on disk, limits, troubleshooting); `docs/agent-tools.md` (all its tools with parameters, defaults, limits, answer shapes, selectors, the machine-rule gate, refusals, recipes); `docs/how-it-works.md` (facets, kinds, store, connector, relay and transport, runner, tunnel framing and launcher, remote runtime deployment, placement, reload and cleanup); `docs/development.md` (prerequisites, commands, every test suite's coverage and requirements, relay build, repository map, adding a tool, stored-data rules, release steps, debugging). `relay/README.md` gains how the plugin uses the relay.

### Fixed

- **The Rex tools' switches value is version 2** (`aranw.rex.switches`, `server.ts`): `new_forward`, `open_forward` and `share_forward` added their names to the value's schema, so a store holding a version 1 value (the 14 older switches) was refused on load with `the schema changed without a version bump (version 1)`. Version 2 migrates a version 1 value unchanged (its `disabled` list already fits the new schema; the three new tools start on). `test/switches-migration.test.ts` writes a version 1 value with the old declaration, reopens the store with `server.ts`'s and reads it back.

## [0.5.0]

### Changed

- A session whose location is a Rex machine now runs its worker in a fresh Rex session of its own, labelled `pi-roam-rex-<short>`, with one visible pane (tab `agent`, pane `pi-roam-rex-worker-<short>`) running `worker-host.mjs` (`short` is the session id's last 8 hex digits: the first 8 are shared by sessions made in the same instant), instead of a detached block in the plugin's shared `pi-roam-rex` session. The session shows in Pi Roam and its pane in Rex; when the worker exits, stops or is restarted the session is destroyed (`session.destroy`), and the next start makes a new one. The plugin's `pi-roam-rex` session on the machine keeps the relay, forward and runtime helper blocks. `rex-blocks.ts` gains `newRexSessionBlock` and `destroyRexSession`; `test/runner.test.ts` now checks the worker's own Rex session and that its pane is one a window shows; README covers it.
- The relay on a Rex machine now starts through the account's default login shell (`newRexBlock` gains a `login` flag): the relay, the `pi-env` daemons it starts and every worker's `bash` tool get the person's login PATH (node, npm, rex, ...) instead of Rex's bare server environment, where `node` was not found on the first try. `REX_BLOCK` is unset for the relay, so a `rex` command in a worker's bash starts without the relay block (in the plugin's session) as its context.

## [0.4.0]

### Added

- `rex_block` now also returns the terminal metadata official Rex and rexweb expose through block calls: `title` (what the program calls itself), `pwd` (the folder the program reports, distinct from `process.foreground.cwd`), `programStatus` (OSC 7501 records with state, app, kind, progress, message, owner and more), `size` (columns, rows and cell pixels) and `inputMode` (echo, canonical and signals). The reads are tolerant and parallel: an unavailable or failing optional method omits its field without failing the block read. `rex-parse.ts` gains pure normalizers (`titleAnswer`, `pwdAnswer`, `programStatusRecords`, `sizeAnswer`, `inputModeAnswer`) and the pure `rawBlockInspect` reader; answer shapes, text, tool description, README and tests cover the new state.
- `rex_block` works against rexweb's single-block inspect answer, which omits `session_id`: a known session from the block's location fills it in, while a bare block id on a server that omits it is still refused as malformed.

## [0.3.0]

### Added

- **Rex tools for agents** (`aranw.rex.tools`, behind code mode in the namespace `aranw__rex__tools`): a Rex tools kind seeded in Pi with one switch per tool (like Docs and Terminal tools), with its Settings page (Settings → Agent tools → Rex), its own make, config and switch while `manage` is on, and English and German texts.
- Look tools: `hosts` (the hosts this machine's rex knows, with reachability on `check: true`), `sessions` (with a label/id filter), `session` (a session's tabs in order with layout as text, blocks and detached blocks), `block` (one block's details and live state: foreground program and its cwd, child, home, last exit, screen, and set modes on request), `capture` (a terminal block's output, last 16,000 characters by default and at most 64,000; `text`, `html` or `vt`; `trim`/`unwrap` default true; `chars` and `truncated`), and `forwards`.
- Act tools: `run` (a command through `sh -c` in a new tab, or a split beside an anchor block; an interactive shell without `command`; `wait` up to 30 s returning `exitCode` and `timedOut`; `focus` default false; `keepOpen` default true with wait; `cwd` default the host account's home), `new_session` (label, first tab label, cwd, command, keepOpen), `send` (text exactly as given plus Rex key names), `close` (a block, a tab or a session), `rename` (a session, tab or block), `copy_to_host` and `copy_from_host` (`rex cp`, recursive, local paths on This device, the plugin's `pi-roam-rex` session unless a session is given), and `close_forward` (by ids, orphaned or all).
- The server's `RexTools` object (`aranw.rex.rex-tools`, admitted to a session's own worker): runs the server's `rex` command on This device (never through the relay or the worker, so no relay is needed), resolves sessions, tabs and blocks by id, label, unique id suffix or tab number (refusals list candidates), and gates every host-targeting call by Pi Roam's machine rule at the session's workspace — Work on Rex (this machine) for local Rex, or on a `aranw.rex.host` machine whose stored label is `host` for a remote host — with refusals naming the machine's Work.
- `rex-parse.ts` (pure reading of Rex's JSON: session answers, layout text, resolution), `tool-answers.ts` and `tool-text.ts` (the tools' structured answers and prose), `agent-tools.ts` (the worker's tool definitions), `tools-object.ts` (the server's gate, resolution and `rex` calls), `tool-names.ts`.
- Tests: `test/rex-parse.test.ts` (fixtures for session answers, layout, resolution and refusals); `test/tools.test.ts` (agent tools via `testHarness`: the namespace, an unknown host refused, and local Rex refused when Rex (this machine) is hidden from the session); `test/rex-tools.test.ts` (the tools end to end on a local Rex server, skipped without one: a tab's shell cwd, waiting, non-zero and named-tab commands, a split's long-running foreground, bounded capture, typing into a shell, renaming and closing blocks, tabs and sessions, listing hosts and forwards, and closing a forward).
- `test/rex-copy.test.ts`: copying to and from a Rex host through the tools on local Rex, with a `REX_BIN` wrapper stripping `-S test-rex-host` and a test Rex host machine thing.
- `plugin.json` requires `pi.environments`, `pi.harness` and `pi.sessions`; version 0.3.0 in `package.json`, `package-lock.json` and `plugin.json`.

### Changed

- `worker.ts` also installs the Rex tools (`switchedTools`/`switchesTools`) beside the Rex machine environments; `server.ts` serves the tools kind's switches and `RexTools`; `contract.ts` declares the kind and its switches.
- `web.tsx` and `messages.ts` gain the Rex tools Settings page and texts; the plugin description and README cover the Rex tools, their gate and limits.
- `test/runner.test.ts` uses a template literal for its escaped-newline check (no behaviour change).

## [0.2.0]

### Added

- **Sessions run on Rex**: a session located on a Rex machine (a Rex host, or Rex on this machine) has its worker started in a Rex session on that machine, through Pi Roam's `WorkerRunnerWraps`: a block in the plugin's `pi-roam-rex` session there runs `worker-host.mjs`, which forks Pi Roam's own worker entry and carries its link and control messages over a tunnel back to the server (direct TCP on This device, a reverse `rex forward` and Unix socket on a remote host). The agent's model calls, tools (`read`, `write`, `edit`, `bash`), worker store and uploads are then that machine's.
- `aranw.rex.local`, **Rex (this machine)**: the local Rex server as a machine, seeded once per Pi like This device, with its Settings part (what it is for, last problem, Try again).
- Remote worker runtime deployment: the worker entry, launcher, `ws`, `quickjs-wasi` and the sibling package manifests are copied once per Pi version into `~/.local/share/pi-roam-rex/worker` on the host (tar stream over `rex cp`), with a Node of the same version downloaded there from the Node project (the unofficial glibc-217 build on Linux x64, which needs no `libatomic`). A marker file names what is installed.
- Worker tunnel and framing (`worker-tunnel.ts`, `worker-host.mjs`), the reverse forward per remote host (`worker-forwards.ts`), and worker placement by session location (`placement.ts`), with session worker records under `<data dir>/rex/workers`.
- The worker's `MachineEnvs` entry now covers both Rex kinds, and `RexTargets` answers a worker running on the Rex machine itself its host's relay port instead of This device's forward.
- Tests: the launcher and tunnel framing (`test/tunnel.test.ts`), and the runner end to end on a real Pi Roam server and a local Rex server, with an optional remote host through `REX_TEST_REMOTE_HOST` (`test/runner.test.ts`).

### Changed

- `RelayManager` and the block helpers moved to `rex-blocks.ts`; a Rex target's host label may be empty for the local `rex` command (`rexOn` drops `-S`).
- A session whose worker data already exists on This device keeps its local worker; a session with worker data on one Rex machine is refused start on another (moving is not supported yet).
- README and version 0.2.0.

## [0.1.0]

### Added

- `aranw.rex.host`: a Rex host as a Pi Roam machine (implements `pi.environments.machine`), made from the host's label in `rex hosts`.
- Server relay manager: deploys `rex-relay` and the matching pi-env daemon to `~/.local/share/pi-roam-rex` on the host with `rex cp`, starts the relay in a detached block of a `pi-roam-rex` session there, keeps a `rex forward new` on This device and health-checks the relay.
- pi-env transport through the forward (server connector and per-worker `MachineEnvs` entry): tools, files, terminals, uploads and HTTP-from-host work on the host.
- Settings: label, status, last problem with details, Try again, and renaming the host.
- `rex-relay` Go helper with tests and static binaries for linux/darwin on amd64/arm64.
