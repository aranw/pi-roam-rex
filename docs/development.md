# Developing the Rex plugin

Everything needed to change, test, build and release `pi-roam-rex` (`aranw.rex`). For what the plugin does for people and agents, see [users.md](users.md) and [agent-tools.md](agent-tools.md); for the architecture, [how-it-works.md](how-it-works.md).

## Prerequisites

- **Node** `>= 26.15.1` (the `engines` requirement; `pi-roam plugin check .` refuses older Node, e.g. 26.15.0). The tests run with Node's built-in test runner and Node's TypeScript stripping via Pi Roam's testing register; no compile step.
- **npm** (dependencies are installed with `npm install --ignore-scripts`; `scripts` are not needed).
- **`rex`** on `PATH` (or named by `REX_BIN`), signed in to a **local Rex server** for the end-to-end tests. Without one those tests skip.
- **Go** to build or test the relay (`relay/`). The prebuilt binaries in `bin/` are checked in.
- Optional: a reachable **remote Rex host** to exercise the remote worker path (`REX_TEST_REMOTE_HOST=<label>`).

## Setup and commands

```sh
npm install --ignore-scripts
npm run format        # biome check --write .  (writes Pi Roam's formatting)
npm run check         # tsc -p . && biome check --error-on-warnings . && pi-roam plugin check .
npm test              # all test/*.test.ts, 120 s timeout per test
npm run test:page     # test/*.test.tsx if any (none at present; the script is kept for page tests)
REX_TEST_REMOTE_HOST=headcode-rex npm test   # also runs the remote-worker case of runner.test.ts
```

- `tsconfig.json` extends `@earendil-works/pi-roam/tsconfig.plugin.json`; `biome.json` extends Pi Roam's Biome plugin config.
- `pi-roam plugin check .` reads the repository against Pi Roam's plugin rules (manifest, exported contracts, names, …) and requires Node ≥ 26.15.1.
- Tests resolve `@earendil-works/pi-roam` from `node_modules` (dev dependency `1.12.0`).

## Tests

`npm test` runs `node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 "test/*.test.ts"`. Node runs the test files in parallel processes.

| File | What it covers | Needs | Skips when |
| --- | --- | --- | --- |
| `test/rex-aware.test.ts` | The awareness extension: the OSC 7501 sequence format, the `rex` section text, and gating (only on Rex, only with a TTY, only the main conversation, state dedupe, baseline idle, retry of a failed `where`). No server or `rex` command runs. | nothing | never |
| `test/rex-parse.test.ts` | The pure side of the tools: reading `rex ls`, `rex session inspect` + `rex block ls` answers (tabs, layouts as text, blocks, detached blocks), reading the rich terminal state (`title`, `pwd`, `programStatus`, `size`, `inputMode`), reading official and rexweb block inspections (including a missing `session_id`), resolving sessions/tabs/blocks by id, label, suffix, tab number, and the refusals that list candidates; and the forward parsers (forward list rows, raw specs/binds/targets, log output lines, readiness outcomes). No `rex` command runs. | nothing | never |
| `test/server.test.ts` | The Rex host kind on the server: making one stores its label and a relay port picked for it; a Rex host without a label is refused. | Pi Roam test host helpers | never |
| `test/tunnel.test.ts` | `worker-tunnel.ts` + `worker-host.mjs`: a token line opens the tunnel, the launcher forks the entry it is given, control messages travel as JSON frames and link messages as binary frames both ways, the worker's exit reaches the server as an exit frame, connections without a waiting token are refused. Spawns real Node child processes. | nothing | never |
| `test/tools.test.ts` | The agents' tools on a real test server and worker (`testHarness`, faux model): the namespace `aranw__rex__tools` and its instructions reach the session's agent; the gate refuses a host that is not a Rex host machine given to the session's agents; and refuses Rex on this machine when the Rex (this machine) machine is hidden from the session. No `rex` command runs. | Pi Roam `testHarness` | never |
| `test/ports.test.ts` | The `pi.ports` carrier for Rex (this machine), end to end through `testHarness` (the built-in ports worker plugin loaded beside this plugin): an agent working on Rex (this machine) lists forwards through `pi__ports__forwards`, opens a port, gets the same forward and opener on a repeat open with a renamed name, sees it in Rex, is refused making it public, closes it, and Rex has no block left. Skips without local Rex; cleans up its session and forward in `finally`. | `rex` signed in to a local Rex server | no local Rex |
| `test/rex-tools.test.ts` | The tools end to end against the **local Rex server**: a session's agent creates a Rex session with a named tab, inspects a tab's block (cwd of the foreground process, screen, title, pwd, program status, size, input mode), runs quick and failing commands with `wait`, a named tab, a split beside an anchor block, a long-running command inspected with `modes: true`, captures and bounds output, types into a shell and a raw-mode pane, renames and closes blocks, tabs and sessions, lists and closes an orphaned forward, and opens raw (`new_forward`), local-target (`open_forward`) and server-side (`share_forward`) forwards with readiness, reuse and the `expose` opt-in. Everything is named for the test process and killed in `finally`. | `rex` signed in to a local Rex server | no local Rex |
| `test/rex-copy.test.ts` | `copy_to_host` / `copy_from_host` end to end on local Rex: a wrapper `rex` in `REX_BIN` strips `-S test-rex-host` so a Rex host machine with that label stands in for a real host; files and folders are copied between This device's temp folder and the host's (the same machine here). Everything is removed in `finally`. | `rex` signed in to a local Rex server | no local Rex |
| `test/runner.test.ts` | The Rex worker runner end to end on a real Pi Roam server (`testServer`) and a real Rex server: a session located on a Rex machine has its worker started in a Rex session there, the scripted model's code-mode tool call runs `hostname; pwd` through the agent's `bash` on that machine, and the answer comes back through the worker. Asserts the worker runs in **a fresh Rex session of its own** (`pi-roam-rex-<last 8 hex of session id>`), that its pane is one a window shows, that the transcript carried the `rex` section naming that pane, that Rex recorded the worker's OSC 7501 status, and that the folder is the session's folder. | `rex` signed in to a local Rex server (local case) | local case: no local Rex; remote case: `REX_TEST_REMOTE_HOST` unset or host not reachable |

### Test hygiene

- The end-to-end tests create real local Rex sessions and kill them in `finally`. The tools tests name their sessions for the test process (`pi-roam-rex-tools-<pid>-…`, `pi-roam-rex-copy-<pid>-…`), so parallel test files do not collide.
- `runner.test.ts` also uses the plugin's shared **`pi-roam-rex`** session on local Rex (created if absent; killed at the end only if the case created it) and a session of its own per worker. It removes its temp plugin copy, folder and the worker's store folder. The remote case writes nothing on the host beyond the plugin's own folder and session.
- **`REX_BLOCK`:** if you run tests from inside a Rex terminal block (or any environment that sets `REX_BLOCK` to another block), `rex` commands in the tests use that block's session as their context, and inspecting a block in a different session fails with `block target "block:…" not found`. Run tests with `REX_BLOCK` unset (workers on Rex now have it unset for this reason). This also applies to manual `rex` commands.
- The local-Rex tests create and close sessions on the real local Rex server while they run; avoid killing `pi-roam-rex` or `pi-roam-rex-<short>` sessions by hand during a run.

### Running one file

```sh
node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 test/rex-tools.test.ts
```

## Building the relay

The relay is a small dependency-free Go program in `relay/` (`main.go`, `main_test.go`, `README.md`). Run Go commands from inside `relay/` (there is no root `go.mod`):

```sh
cd relay && go test ./... && go vet ./...
cd ..
for pair in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64; do
  os=${pair%/*}; arch=${pair#*/}
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w" -o bin/rex-relay-$os-$arch ./relay
done
```

Commit the rebuilt `bin/rex-relay-*` when the relay changes; the server copies the binary for the host's platform during deploy. `relay/README.md` documents the protocol (first line `PING` or a hex token; `pi-env serve --token <token>` per connection; byte splice).

## Repository map

| File | Role |
| --- | --- |
| `plugin.json` | Manifest: name `aranw.rex`, version (must equal `package.json`'s), title, description, `requires` (`pi.environments`, `pi.harness`, `pi.ports`, `pi.sessions`). |
| `package.json` | Scripts, engines (Node ≥ 26.15.1), peer/dev dependency on `@earendil-works/pi-roam`, exports `./contract`. |
| `plugin.ts` | `rexPlugin = plugin("aranw.rex")`: maker of every name. |
| `contract.ts` | Public contracts: `RexHost`, `RexLocal` (machines), `RexToolsKind` + `REX_SWITCHES`. Data only. |
| `messages.ts` | English and German texts for people (titles, ticks, settings, tool labels, refusals). |
| `own.ts` | Internal names and schemas shared by facets: `RexHostConfig`, `RexTarget`, `RexTargets`, `RexRelays`, `RexTools`, `filesOf()`, `REX_SESSION_LABEL` (`pi-roam-rex`), `HOST_DIR` (`.local/share/pi-roam-rex`), parameter limits. |
| `store.ts` | `RexStore`: keyed documents `configs` (persisted) and `problems` (memory); `config`, `set`, `report`, `clear`. |
| `rex-host.ts` | `thingServer` for both machine kinds: make/delete hooks, state, methods (`setHost`, `reconnect`), status/problem. |
| `connector.ts` | `MachineHosts` connectors: one `pi-env` connection per machine giving env, host, terminals, uploads, fetch; reports problems. |
| `transport.ts` | TCP transport to a local forward port, token on the first line. |
| `relays.ts` | `RelayManager`: per machine forward + health (PING/PONG), deploy relay and `pi-env`, login-shell relay block, `target`/`workerTarget`/`forget`/`close`. |
| `rex.ts` | Spawn `rex` (`REX_BIN` or PATH), `rexOn(host, args)`, timeouts, `parseRexJson`. |
| `forwards.ts` | Detached `rex forward new|open|share` runs with log files and evidence-based ready/failed/uncertain outcomes; `listForwards`, `closeForwardRows`, `forwardLogTail`. |
| `machine-forwards.ts` | The `pi.ports` `ForwardCarriers` contribution for both Rex machine kinds: persisted `forward-owners` records, read/follow/open/setPublic(refused)/close, loopback `url` and null `publicUrl`. |
| `rex-blocks.ts` | Session/block helpers: `ensureRexSession`, `newRexBlock`, `closeRexBlock`, `exitInRexBlock`, `runInRexBlock`, `rexHome`, `newRexSessionBlock`, `destroyRexSession`, `blockProcess`, `sleep`, `hostName`. |
| `targets.ts` | Serves `RexTargets` with the live machine-rule admission for workers. |
| `placement.ts` | `RexPlacement`: which sessions' workers run on which Rex machine right now, with their Rex session/block ids, labels and relay port. |
| `runner.ts` | `RexRunState` (`WorkerRunnerWraps`): decides local vs Rex, records, fork steps, stop/retry/remove/state/reload/close, retry/recovery timers; records the worker's Rex session/block identity in placement. |
| `rex-aware.ts` | The always-installed worker extension: the `rex` prompt section naming the worker's own pane and the OSC 7501 status reporter (`working`/`done`/`idle`). |
| `rex-worker.ts` | `RexWorker`: one worker over the tunnel — start, reload, stop, exit classification, pid/outdated/locked. |
| `worker-tunnel.ts` | `WorkerTunnels` listener, token matching, `TunnelConnection` framing, `tunnelLink`. |
| `worker-host.mjs` | Launcher run in the worker's Rex pane: connect tunnel, hello, fork Pi's worker entry, carry frames/IPC, exit frame, stop child. |
| `worker-runtime.ts` | `WorkerRuntimes`: local runtime; remote runtime identity, archive, Node builds/download, deploy, `workerCommand`. |
| `worker-forwards.ts` | `WorkerForwards`: reverse `rex forward new -R` per remote host for worker tunnels. |
| `worker.ts` | Worker facet: `MachineEnvs` entry for both machine kinds (via `WorkerConnections`), the agents' tools and their switches/manage tools. |
| `worker-connections.ts` | `WorkerConnections`: one reused `pi-env` connection per Rex host on a worker; env, process, fetch, info; close latch. |
| `agent-tools.ts` | The 17 tools as the worker defines them: descriptions, parameters, `chord` call to `RexTools`, answer text. |
| `tool-names.ts` | Installed names (`aranw__rex__tools__*`). |
| `tool-answers.ts` | Structured answer schemas for every tool. |
| `tool-text.ts` | Plain-text rendering of each answer for the model. |
| `rex-parse.ts` | Pure parsing/resolution/layout text for Rex JSON: session/block rows, summaries, answers, resolvers, terminal-state normalizers. |
| `tools-object.ts` | `RexTools` server implementation: `serveRexTools`, `where`, the own-pane guard, machine-rule `gate`, resolution, `rex` calls, capture/run/send/close/rename/copy/new-forward/open-forward/share-forward/close-forward logic. |
| `server.ts` | Server facet: serves switches, `RexTools`, `RexStore`, relays, both machine kinds, targets, runner, machine connectors. |
| `web.tsx` | Web facet: `thingPage`s for the kinds, make form, Settings parts, Rex tools switches page, translations. |
| `host-make.tsx` | Make form for a Rex host (label field). |
| `host-settings.tsx` | Settings part for a Rex host (label edit/save, problem, Try again). |
| `local-settings.tsx` | Settings part for Rex (this machine) (note, problem, Try again). |
| `bin/rex-relay-*` | Prebuilt Go relay binaries: linux/darwin × amd64/arm64. |
| `relay/` | Go source, tests and README of `rex-relay`. |
| `test/` | Tests (see the table above). |
| `docs/` | This guide, `users.md`, `agent-tools.md`, `how-it-works.md`, `rich-rex-block-state.md`. |
| `CHANGELOG.md` | One `## [<version>]` section per release; the newest entries show as "What's new" in the Plugins page. |

## Adding or changing an agent tool

The tools are wired in several places that must agree:

1. **`contract.ts`**: add the switch name to `REX_SWITCHES` (order is the Settings order: look tools first, then act tools).
2. **`tool-names.ts`**: export `REX_<NAME> = agentTool(RexToolsKind.name, "<verb>")`.
3. **`own.ts`**: add a `method(parameters, AnswerSchema)` to `RexTools`' `methods` (parameter schemas use the shared limits) and name the method the same as in `tools-object.ts`.
4. **`tool-answers.ts`**: define the answer schema and exported type (fields `described(...)` for the model).
5. **`agent-tools.ts`**: write the tool function: name, long description ending with the `Answers { … }` shape, parameters, `structuredOutputSchema`, `replay: "safe"` only for reads, an `execute` that calls `chord(... (await ctx.get(RexTools, {})).<method>(args, ctx))` and returns `reply(answer, text.<tool>Text(answer))`; add it to `rexTools()` in `REX_SWITCHES` order.
6. **`tool-text.ts`**: add the rendering function used above.
7. **`tools-object.ts`**: implement the method in `serveRexTools` inside the object returned by the service: call `gate(hostArg, ctx)` first for host-targeting tools, resolve/validate with `rex-parse.ts` helpers, run `rex` via `ask`/`succeed`/`call`, shape the answer. Parse new Rex JSON shapes in pure functions in `rex-parse.ts` so they can be unit-tested.
8. **`messages.ts`**: add the Settings label (`tool<Name>`) in `en` and `de`, and any new refusal text; add the label in `web.tsx`'s `switchesPage` mapping (otherwise the Settings page has no row for it).
9. **`test/`**: add pure fixtures in `test/rex-parse.test.ts`; gate/namespace checks in `test/tools.test.ts` when relevant; an end-to-end path in `test/rex-tools.test.ts` if it acts on real Rex (with cleanup in `finally`).
10. **Docs**: update [agent-tools.md](agent-tools.md), the README tool table, and `CHANGELOG.md`.

Conventions: tool names are one word with underscores (`new_session`, `copy_to_host`); inputs come from `obj`/`opt`/`described` from `@earendil-works/pi-roam/v1`; every refusal is a `ChordError` with code `invalid`/`forbidden`/`unavailable` and a message starting `rex:`; a tool never lets raw `rex` stderr reach the model without the `rex: <what>: <detail>` wrapper in `failed()`.

## Changing stored data

- `configs` (`RexHostConfig`) and `problems` are versioned `rexPlugin.document`s in `store.ts`. Once released, a stored shape changes only with a bumped document version and a migration, per Pi Roam's `pi:data` rules; never edit stored data in place.
- The Rex tools' switches value (`aranw.rex.switches`, `RexSwitches` in `server.ts`, from `switchesValue(REX_SWITCHES)`) has the tool names in its schema, so adding a tool to `REX_SWITCHES` changes its fingerprint: bump its `version` and keep a `migrate` (it is at version 2 since the three forward tools; a version 1 `disabled` list migrates unchanged). `test/switches-migration.test.ts` opens a version 1 store with the new declaration.
- The worker record on disk (`<data dir>/rex/workers/<session>.json`) is plain JSON read tolerantly (`#recordOf` ignores malformed content). Adding fields is safe; `#recordOf` validates `machine`, `host` and `hostDir`.

## Release steps

1. Bump the version in **`package.json`**, **`package-lock.json`** (both the top-level `version` and `packages[""].version`) and **`plugin.json`** (the manifest must match `package.json`).
2. Move the `## [Unreleased]` section of `CHANGELOG.md` (or add a new `## [x.y.z]` section); the release body is that section.
3. `npm run format`, `npm run check`, `npm test`.
4. Commit (this repository uses Jujutsu alongside Git: `jj commit -m "<summary>" -m "<body>"`, then move the `main` bookmark to the new commit). If your signing key is unavailable to jj, pass `--config 'signing.behavior="drop"'` to the jj commands.
5. Push `main` to `github:aranw/pi-roam-rex`.
6. Tag `v<version>` (lightweight, as the earlier releases are) and push the tag.
7. `gh release create v<version> --title v<version> --notes-file <file with the changelog section> --verify-tag`. The Plugins page reads `CHANGELOG.md` for "What's new".
8. Double-check that the version appears in all three files (`package.json`, `package-lock.json` twice, `plugin.json`), that the tag points at the released commit, and that the release body matches the changelog section.

## Debugging

- **Apply and errors**: in Pi Roam, `pi__control__plugins__apply` (or the Plugins page) reloads the plugin; `pi__control__plugins__errors` lists page errors.
- **Rex side**: `rex ls --json`, `rex session inspect <id> --json`, `rex block ls -s <id> --json`, `rex block inspect <block> --json`, `rex block call -s <id> -b <block> process`, `rex capture -s <id> -b <block> --trim`. The plugin's session is `pi-roam-rex`; a worker's session is `pi-roam-rex-<short>`; the relay block is `pi-roam-rex-relay`.
- **Processes on This device**: relay forwards are `rex -S <host> forward new -L …` children of the server; a worker's tunnel is a TCP connection to the server's 127.0.0.1 listener. A remote worker's tunnel has an extra `rex -S <host> forward new -R ~/.local/share/pi-roam-rex/worker.sock:…` child.
- **Relay health**: send `PING\n` to the forward's local port and expect `PONG\n`; `relays.ts` does this with a 1.5 s timeout.
- **Worker logs**: a worker's launcher logs `rex-worker: …` lines to its pane (`rex capture -s pi-roam-rex-<short> -b pi-roam-rex-worker-<short>`).
- **Recovering a stuck session**: stop/retry the session in Pi Roam; if its Rex session or pane is stale, `rex session inspect` shows what is left; closing the worker's `pi-roam-rex-<short>` session kills its launcher (the runner sees a lost link and retries).
- **Cleanup on the local Rex server**: `rex ls --json` lists sessions; stale test sessions are named with their test prefix; the plugin's `pi-roam-rex` session can be killed when no workers or machines need it (it is recreated on next use).
