# How the Rex plugin works

This is the internals guide: the pieces the **Rex** plugin (`aranw.rex`) adds to Pi Roam, how they fit together, what runs where, and what happens on start, stop, failure, reload and cleanup. It describes the code as it is in this repository (version 0.5.0). For what people do with it, see [users.md](users.md); for the tools' interface, see [agent-tools.md](agent-tools.md).

## The pieces at a glance

The plugin is one folder loaded by Pi Roam as **`aranw.rex`**. It has three facets:

| Facet | File | Runs in |
| --- | --- | --- |
| server | `server.ts` | Pi Roam's server process (This device) |
| worker | `worker.ts` | each session's worker process (wherever it runs) |
| web | `web.tsx` | the Pi Roam page (browser) |

and declares three things through its contract (`contract.ts`, messages in `messages.ts`):

| Kind / name | What it is |
| --- | --- |
| `aranw.rex.host` — **Rex host** | A machine a Rex server runs on, named by its label in `rex hosts`. Implements `pi.environments.machine`. |
| `aranw.rex.local` — **Rex (this machine)** | The local Rex server as a machine. Seeded once per Pi. |
| `aranw.rex.tools` — **Rex tools** | The agents' tool switches (17 tools). Seeded in Pi with all on. |

A fourth thing kind, `aranw.rex.rex-tools`, is the remote object the agents' tools call; it is declared in `own.ts` as `RexTools` with `rexPlugin.remote`.

```text
pi-roam-rex/
  contract.ts      kinds: RexHost, RexLocal (machines), RexToolsKind + REX_SWITCHES
  messages.ts      English and German texts: titles, ticks, Settings, tool labels, refusals
  plugin.ts        rexPlugin = plugin("aranw.rex") — maker of every name
  own.ts           own names shared by facets: RexStore/RexRelays/RexTargets/RexTools, schemas, constants
  store.ts         persisted host configs + in-memory problems
  rex-host.ts      thingServer for both machine kinds (make/edit/delete hooks, object methods)
  connector.ts     MachineHosts connector: a pi-env Connection per machine
  transport.ts     byte transport over TCP 127.0.0.1:<forward port>, first line the token
  relays.ts        RelayManager: forward per machine, deploy relay + pi-env, PING health, targets
  forwards.ts      detached `rex forward new|open|share` runs, evidence-based readiness, listing/closing
  machine-forwards.ts  pi.ports ForwardCarriers for both Rex machine kinds (owned records, loopback URLs)
  rex.ts           run the `rex` command (REX_BIN or PATH), timeouts, JSON parsing
  rex-blocks.ts    ensureRexSession, newRexBlock, newRexSessionBlock, destroyRexSession, runInRexBlock, rexHome
  targets.ts       RexTargets admission (the machine rule for a worker) and target lookup
  placement.ts     in-memory map: which sessions' workers run on which Rex machine right now, with their Rex session/block ids
  worker.ts        worker facet: MachineEnvs entry for both Rex machine kinds; agents' tools; the awareness extension
  rex-aware.ts     the always-installed `rex` prompt section and OSC 7501 status reporter (working / done / idle)
  worker-connections.ts  a worker's pi-env connections per Rex host (env, process, fetch, uploads)
  worker-host.mjs  the launcher a worker's Rex pane runs: connects the tunnel, forks Pi's worker
  worker-tunnel.ts server side of the tunnel: listener, token, frames, TunnelConnection, tunnelLink
  rex-worker.ts    one worker over the tunnel as the runner sees it (start, reload, stop, exit kinds)
  worker-runtime.ts  what the target needs: local runtime or remote deploy (Node + worker archive)
  worker-forwards.ts reverse `rex forward new -R` per remote host for worker tunnels
  runner.ts        RexRunState: the WorkerRunnerWraps wrap (where a session's worker runs, lifecycle)
  agent-tools.ts   the 17 agent tools as the worker defines them (descriptions, params, answer text)
  tool-names.ts    installed tool names
  tool-answers.ts  structured answer shapes
  tool-text.ts     plain-text rendering of answers for the model
  rex-parse.ts     pure parsing/resolution/layout text of Rex JSON
  tools-object.ts  RexTools server implementation: gate, resolution, rex calls, parsing
  server.ts        server facet: wires all server pieces
  worker.ts        worker facet implementation (see above)
  web.tsx, host-make.tsx, host-settings.tsx, local-settings.tsx  pages (kind pages, make form, Settings parts)
  bin/rex-relay-*  prebuilt Go relay binaries (linux/darwin × amd64/arm64)
  relay/           the Go source of rex-relay and its README/tests
  docs/            these guides
  test/            test suites (see development.md)
```

## Server facet: kinds, store and machines

### The machine kinds (`contract.ts`, `rex-host.ts`)

Both **Rex host** and **Rex (this machine)** implement `Machine` (`pi.environments.machine`), so Pi Roam's environments plugin treats them like This device or SSH machines: they have the machines' permissions (**See**, **Use**, **Work**) and appear wherever machines are picked.

- **Rex host** state: `{ host: string, problem: Problem | null }`. `host` is the stored Rex label (trimmed at make), `problem` the last connection failure.
  - `make` is allowed at **Edit** and above, with input `{ host }`. Making it writes `{ host, port: randomInt(42_000, 60_000) }` to the store — the port its relay will listen on at the host.
  - Methods: `setHost({ host })` changes the stored label and calls `reconnectMachine` (drops the kept connection so the next use connects anew; the relay port is kept); `reconnect({})` does the same without changing the label.
  - Tick `edit` (people, at least **Edit**) gives `host`, `problem`, `setHost`, `reconnect`.
  - Deleting the thing calls `machineGone` and clears the stored config and problem.
- **Rex (this machine)** is `seed`ed once per Pi by the base's policy with name **Rex (this machine)** and empty input. State: `{ problem: Problem | null }`. Its store entry uses the same shape with `host: ""` (the plugin's marker for the local `rex` command) and its own random relay port. Methods: `reconnect({})`. Tick `edit` gives `problem`, `reconnect`.
  - There is no `host` to edit: the local machine always means `rex` with no `-S`.

The web facet (`web.tsx`) registers a `thingPage` for each kind with `configuration: true` (so they are configuration things, made from a place's configuration list, shown in Settings), the make form for Rex host (`host-make.tsx`: one required label field), and the Settings parts (`host-settings.tsx`, `local-settings.tsx`: values read-only without Edit; with Edit, Save / Try again buttons). Labels and texts come from `messages.ts` (`en` and `de`).

### The store (`store.ts`)

`RexStore` is a plugin-local object (`rexPlugin.local("store")`) over two keyed documents:

| Document | Persisted? | Shape | Purpose |
| --- | --- | --- | --- |
| `configs` | yes | `{ host: string, port: number }` per host thing id | The Rex label and the relay port. `checkpointWhen: () => true` (each write replaces the value). Blank `{ host: "", port: 0 }` for absent entries. |
| `problems` | no (memory) | `{ problem: Problem \| null }` per host thing id | The last connection problem shown in Settings. |

Methods: `config({ thing })`, `set({ thing, config })`, `report({ thing, problem })`, `clear({ thing })` (retires both entries). The store checks no caller itself; only the kinds' hooks write it.

Both Rex machine kinds are keyed by their thing id (`RexHostId` is also used for the local machine's store key).

### Machine connector (`connector.ts`, `transport.ts`)

`server.ts` contributes one `MachineHosts` connector per machine kind: `rexConnector(relays, store, kind)` — `connect(machine)` → `connectHost`:

1. `relays.target({ machine })` makes the machine's relay and this server's forward ready and returns the local forward port. (The relay manager is described below.)
2. A pi-env `Connection` is opened with `rexTransport(port)`: a plain TCP socket to `127.0.0.1:<port>` whose first line is the pi-env session token; then frames flow as pi-env's protocol.
3. `connection.info()` waits for the daemon's `hello`, giving the account's home, OS and other info.
4. `RemoteExecutionEnv` is made with `id = filesOf(machine) = "aranw.rex:<machine id>"`, `cwd = "/"` (the whole machine; Files places every path itself). The home folder is `placedFolder(env, info.home)` (how the host spells it, through links).
5. The `MachineHost` gets: `env`, `hidden: []` (nothing of Pi's is on the host to hide), `platform` (`windows` or `posix`), `home`, `uploads` (`remoteUploadsDir(info)`), `terminals: keptTerminals(connection)` (pi-env kept terminals that survive disconnects), and `fetch: connectionFetch(connection).fetch` (HTTP requests sent from the machine via `pi-env http`).
6. On success the machine's problem is reported `null`. On any failure the connection is closed, the problem is reported as `{ message: "Could not connect to this Rex host.", details: error.message }` and the error is rethrown. Settings reads that problem.

The connector's `close()` closes the fetch program first, then the connection. When the host thing is deleted, `forget` stops the kept forward and `machineGone` + store clear run.

Because the connector exists for both kinds, **Files, uploads, terminals and fetches work on a Rex machine even before any session runs there**.

### Relays

`RelayManager` (`RexRelays`) keeps, per Rex machine thing (`machine: RexHostId`), at most one entry:

```ts
{ host: string,      // Rex label ("" local)
  remote: number,    // stored relay port on the host (config.port)
  local: number,     // free loopback port on This device the forward listens on
  forward: ChildProcess, log: string }
```

`ensure(machine)` / `target({ machine })` works, serialized per machine while starting:

1. If a kept entry exists, it is alive and `ping(local)` answers `PONG` on its forward: reuse it.
2. Otherwise pick a free local port and spawn
   `rex -S <host> forward new -s <pi-roam-rex session> -L 127.0.0.1:<local>:127.0.0.1:<remote> -v`
   (without `-S` for the local host). Wait up to 10 s until the forward accepts TCP.
3. `ping(local)` sends `PING\n` over the forward; if the relay does not answer `PONG` within 15 s after deploying, the start fails with the forward's last log lines.
4. Deploying (`#deploy`) happens when the relay does not answer:
   - ask the server for its platform (`rex api call server.version`, `linux_amd64`-style); only `linux|darwin` on `amd64|arm64` are supported;
   - pick the matching `pi-env` daemon for the platform (from Pi's bundled `pi-env` binaries);
   - make `$HOME/.local/share/pi-roam-rex` with a short helper block;
   - `rex cp -s <session>` the plugin's `bin/rex-relay-<os>-<arch>` as `rex-relay` and the daemon as `pi-env` into `~/.local/share/pi-roam-rex/` on the host (120 s);
   - start the relay in the plugin's session as a detached terminal block labelled `pi-roam-rex-relay`, running through the account's **default login shell**:
     `/bin/sh -c 'unset REX_BLOCK; exec "$HOME/.local/share/pi-roam-rex/rex-relay" --port <remote> --daemon "$HOME/.local/share/pi-roam-rex/pi-env"'`
     with `exit.on_completion: true`, so the block closes when the relay exits.
   - Why the login shell: the relay and the `pi-env serve` children it starts inherit their environment, and a worker's `bash` tool runs inside those children. A login shell gives them the person's login `PATH` (node, npm, rex, ...) instead of Rex's bare server environment. `REX_BLOCK` is unset there: inherited from the relay's own block it would make any `rex` command in a worker's bash take the plugin's session as its context, so `rex block inspect` of a block in another session would answer "not found".
5. The entry is kept in memory. `close()` stops all forwards (SIGINT, then SIGKILL after 1.5 s). `forget(machine)` stops one and deletes it.

The **plugin's Rex session** is `ensureRexSession(host)` in `rex-blocks.ts`: it runs `rex ls --json`, finds a session labelled **`pi-roam-rex`**, and if there is none creates one with `rex api call session.create '{"label":"pi-roam-rex"}'`. Every relay, forward and helper block the plugin runs lives there. It is one per Rex server per plugin, shared by all machines that point at that server.

### `rex-blocks.ts` helpers

| Function | What it does |
| --- | --- |
| `ensureRexSession(host)` | Finds or creates the `pi-roam-rex` session on a Rex target (`host` is the label, `""` local). |
| `newRexBlock(host, session, label, command, closes, login?)` | A **detached** terminal block in `session` via `rex api call -s <session> session.new_block` with the terminal shell flavor, `options: { shell: "none", command, exit: { on_completion: closes } }` — except with `login: true`, where `shell` is left out so Rex runs the command through the account's default login shell (its startup files are read). Returns the block id. |
| `newRexSessionBlock(host, sessionLabel, windowLabel, blockLabel, command)` | A **fresh Rex session** with one visible tab and one visible terminal block via `rex api call session.create` with `label` and `initial_windows: [{ window_label, layout: { block: { flavor, label, options } } }]` (same shell options as above, `shell: "none"`, `exit.on_completion: true`). Returns `{ session, block }`. |
| `destroyRexSession(host, session)` | `rex api call session.destroy '{"session_id": ...}'`, quietly (a session already gone is no problem). |
| `exitInRexBlock(host, session, label, command, timeoutMs)` | Runs `command` in a detached block, polls `rex block call … process` every 150 ms for `last_exit.exit_code` up to the timeout, closes the block in `finally`, returns `{ code, home }`. |
| `runInRexBlock(...)` | `exitInRexBlock` that throws unless the exit code is 0; returns `{ home }`. |
| `rexHome(host)` | Reads the account's home folder from the `process` call of a one-shot helper block (must start with `/`). |
| `closeRexBlock(host, session, block)` | `rex api call -s <session> block.close`, quietly (used by the block helpers above). |

All of these run the `rex` command from `rex.ts`: `rexBin()` is `REX_BIN` when set and non-empty, else `rex` on the server's `PATH`; `rexOn(host, args)` prefixes `-S <host>` unless `host` is `""`; each call has a timeout and a fatal timeout kills the child. `parseRexJson(result, what)` throws `"<what>: <error or stderr or exit code>"` or `"… rex answered something that is not JSON: …"`.

## Machines' connections inside a worker (`worker.ts`, `worker-connections.ts`, `targets.ts`, `placement.ts`)

### The worker's `MachineEnvs` entry

The worker facet contributes a `MachineEnvs` entry for both `aranw.rex.host` and `aranw.rex.local` kinds. When an agent's tool needs an execution environment, a process, an HTTP fetch or an uploads folder on a Rex machine, the entry asks the server for the machine's target port (remote call **`RexTargets { workspace, machine }`**, admitted live while the session's agent has Work there) and opens a `Connection` with `rexTransport(target.port)`:

- `env(machine, workspace, location)` → `RemoteExecutionEnv` with `id = "aranw.rex:<machine>"` and `cwd = location.folder`;
- `process(...)` → `openProcess(connection, { ...options, cwd: location.folder })` (the agent's `bash` tool);
- `fetch(...)` → `connectionFetch(connection)` (requests sent from the machine);
- `uploads(...)` → `remoteUploadsDir(await info())`.

`WorkerConnections` keeps **one pi-env connection per machine** for the life of the entry and reuses it while the server answers the same port; when the port changes, it closes the old connection (fetch first) and opens a new one. `close()` latches first, so a lookup still in flight opens nothing.

`targets.ts` serves `RexTargets` with admission `admitWorking`: the caller must be an agent principal (`callerOfPrincipal`), and among the answers given to that agent at `workspace` (`givesTo`) there must be an answer whose kind is `aranw.rex.host` or `aranw.rex.local` for `machine` and which is available to the caller (`machineAvailable` — i.e. Work). Refusals are `not an agent working on this Rex host here` / `aranw.rex: not an agent working on this Rex host here`. The answer is the server's local forward port — never a secret.

### Which port a worker is told to use (`placement.ts`, `RexRelays.workerTarget`)

The relay listens on two faces: the server's forward on This device (`local`) and, on the Rex machine itself, the relay's own port (`remote`, the stored `config.port`). `workerTarget({ machine, session })` answers:

- `placement.of(session).relayPort` if the runner has recorded that session's worker as running on **that same machine** (the worker can reach the relay directly at `127.0.0.1:<relayPort>` there);
- otherwise the server's local forward port (`ensure(machine)`).

`RexPlacement` is an in-memory map `session → { machine, host, relayPort, rexSession, rexBlock, sessionLabel, blockLabel, windowLabel }`, set when a worker starts on Rex and cleared when it ends. The worker's own `where` question, its `rex` prompt section, its status reports and the own-pane guard all read it.

## Sessions on Rex: the worker runner

### What a session's location means

A session's location is a machine and a folder. `RexRunState` wraps Pi Roam's `WorkerRunner` (`WorkerRunnerWraps`, with the local runner as `inner`). For `start(session)` it reads the session's location through the server's `SessionAccess` and the session's `AgentKind` contract, and asks the store for that machine's configuration:

- if the machine is not a Rex machine (no config, `port <= 0`): the local runner starts the worker (unless a Rex record exists for the session — then startup is refused: *worker data is on <host>; move its location back there to run it again*);
- if it is: the Rex path below, unless the session has a record for a different machine/host (*moving a session between machines is not supported yet*), or the session has **worker data on This device** and no Rex record (a session that ran locally before the feature keeps running locally).

### Records on This device

`<Pi data dir>/rex/workers/<session id>.json` holds `{ machine, host, hostDir }`: the Rex machine thing id, the Rex label (`""` local), and the absolute `~/.local/share/pi-roam-rex`-style folder on the target. It is written after a successful start and read on every start/remove. `stored()` includes these sessions. `remove(session)` stops our worker, deletes the worker folder on the Rex machine (`rm -rf <hostDir>/workers/<session>` directly for the local host, via a helper block on the plugin session for a remote), removes the record and then calls the inner runner's remove.

`state()` reports our workers from each queue: `failed` with the reason when a queue is failed, else `running`/`starting` (with `waiting: "lock"` while the worker said it is waiting for the session lock) with the worker's pid (the launcher's pid, reported in its `hello`). `pids()` returns only the inner (local) pids: workers on Rex hosts are not processes of This machine, so `pi-roam stop` has nothing to kill here. `retry(session)` clears a failure and tells the runtime's sessions to retry.

### Starting a worker: `#fork`

Runs serialized per session through a per-session queue (`#enqueue`, `#queueOf`). Steps:

1. **Relay**: `RexRelays.target({ machine })` — deploy/ensure the relay and the server forward (above).
2. **Plugin session**: `ensureRexSession(host)` — `pi-roam-rex` on that Rex target.
3. **Runtime**: `WorkerRuntimes.ensure(host, rexSession)` — for the local target, the server's own `process.execPath` and Pi's worker entry; for a remote host, the deployed runtime and Node (below).
4. **Tunnel listener**: `WorkerTunnels.port()` (lazily starts one loopback listener for the plugin's life) and, for a remote host only, `WorkerForwards.ensure(host, rexSession, port)` (reverse forward, below). A 24-byte random token becomes hex (48 chars).
5. **Start message**: collect `workerScripts(context)` (the current plugin scripts), `excluded()` plugin names, and build the `start` control message: `{ kind: "start", session, dir: "<hostDir>/workers/<session>", lock: "pi-roam-session:<dir>", idleMs, codeCache: "<hostDir>/cache/v8", scripts, excluded, contracts }`.
6. **Fresh Rex session and pane**: `newRexSessionBlock(host, "pi-roam-rex-<short>", "agent", "pi-roam-rex-worker-<short>", workerCommand(...))`.
   - `<short>` = the last 8 hex digits of `session` with hyphens removed (`session.replaceAll("-", "").slice(-8)`). It must not be the first 8: Pi session ids are UUIDv7 and sessions made together share their first 8 digits.
   - The window (tab) is labelled `agent`; the visible terminal block (pane) is labelled `pi-roam-rex-worker-<short>`; `workerCommand` is the Node program (target's), `worker-host.mjs` (`--entry`, `--tcp 127.0.0.1:<port>` on This device or `--unix <hostDir>/worker.sock` on a remote host, `--token <hex>`, and `--exec-arg=…` for each Pi worker execArgv, with `=` because the value starts with `-`).
7. **Launcher connection**: `this.#tunnels.expect(token, START_MS = 60_000, context.abortSignal)` waits for the launcher holding the token. If it fails, the fresh Rex session is destroyed and the start throws (message includes the remote forward log tail when there is one).
8. **RexWorker**: constructed over the `TunnelConnection`, sends the `start` message, and resolves when the worker reports `ready`.

After a successful construction: `placement.set(session, { machine, host, relayPort })`, remember the record `{ machine, host, hostDir }`, store the worker in the queue. `worker.gone` clears `queue.worker` and the placement entry; a `crash` exit fails the queue, a `lost` exit goes through `#lost`, and `#forget` removes an idle queue.

### The tunnel (`worker-tunnel.ts`, `worker-host.mjs`)

**Server side.** `WorkerTunnels` has one loopback TCP listener, created lazily at the first worker, on an ephemeral port on `127.0.0.1`. `expect(token, timeoutMs, signal)` registers a pending start; an incoming connection must send its token as the first line (at most 5 s, 1024 bytes; `/^[0-9a-f]{16,128}$/`) and is matched to the waiting start, or refused and closed. Each accepted connection is a `TunnelConnection` carrying frames:

| Frame | Layout |
| --- | --- |
| control (JSON) | 1 byte `0` + 4-byte big-endian length + UTF-8 JSON |
| link (binary, pi-env's link messages) | 1 byte `1` + 4-byte big-endian length + bytes |

`tunnelLink(connection)` adapts the binary frames to pi-env's `Link` message interface (`onMessage`, `onClose`, …) for Pi's `TellingLink`. `sendControl`/`onControl` carry Pi Roam's worker control protocol on the same socket.

**Worker side: `worker-host.mjs`.** The pane's program is Node running the launcher with the arguments above. It tries to connect (`--tcp host:port` or `--unix path`) every 200 ms for up to 20 s (the server may still be setting up the forward). On connect: `setNoDelay`, sends `<token>\n` as the first line, then `{"rex":{"kind":"hello","pid":<launcher pid>}}` as a control frame. It forks Pi Roam's own worker entry (`--entry`, i.e. `dist/worker.js` on a remote host or Pi's installed entry locally) with `execArgv` from `--exec-arg`, `stdio: ["ignore","inherit","inherit","ipc"]` and `serialization: "advanced"`, then:

- child message `Uint8Array` → binary frame; any other message → JSON control frame;
- inbound binary frame → `child.send(Uint8Array)`; inbound control JSON → `child.send(message)`; frames with a top-level `rex` key are the launcher's own and consumed by it;
- child exit → send `{"rex":{"kind":"exit","code":…,"signal":…}}` then close after a moment;
- socket close (the server let go) → ask the child to stop (`SIGTERM`, then `SIGKILL` after 3 s), and exit; `SIGTERM`/`SIGINT` to the launcher do the same;
- errors are logged to stderr as `rex-worker: …` in the Rex pane.

So the launcher's frames and the worker's own control messages share the tunnel: the runner tells the worker what to run; the worker's `link` messages (pi-env/tool protocol) travel as binary frames; around them sit Pi Roam's worker control messages (`ready`, `reloaded`, `reload_failed`, `closed`, `outdated`, `locked`, …) and the launcher's `hello`/`exit`.

**RexWorker (`rex-worker.ts`).** The server's counterpart of Pi's local `WorkerProcess`, with the same protocol and exit concepts:

- status `starting` → `running` on the worker's `ready`; `stopping` after `stop()`.
- `stop()` sends a `shutdown` control message and kills the connection/block after `GRACE_MS = 5_000`; the exit then counts as `clean`.
- `reload(scripts, excluded)` tells the worker the excluded plugin names when they changed and sends a `reload` with the new scripts; it resolves with the worker's `reloaded` report, `reload_failed` error, `ending` (stopped) or `exited`. Reloads are serialized per worker.
- Start timer `START_MS = 60_000`: if the worker has not reported `ready`, it is killed; the reason says it did not start within 60 s, and mentions the session's previous worker still holding the lock when `locked` was reported.
- Exit classification (`#exitOf` / `#socketClosed`):
  - **clean** when it was stopping, or exited 0/signal after being asked;
  - **lost** when a running worker's link closed (server or worker side) or its launcher reported exit code 0 while it was not stopping;
  - **crash** otherwise (non-zero exit, signal, link lost while starting, outdated code, …), with the cause (`can't run: Pi's code on disk changed…`, `exited (code N)`, …).
- `#finish` reports the exit to the runtime (`workerReported { kind: "exited", incarnation }`), calls `closeBlock` — for our runner, **`destroyRexSession(host, workerSession)`**, destroying the fresh Rex session — and resolves `gone`.

### Failing, retrying and recovering (`runner.ts`)

- A **crash** exit calls `#fail(queue, reason)`: the queue is marked failed, the error is reported to the server, and the failure count is bumped (reset if the previous failure was more than `FAILURES_MS = 60 min` ago). Recovery is scheduled after `min(RETRY_MS * 2^(count-1), RETRY_MAX_MS)` = 1 s, 2 s, 4 s … up to 10 min. When the timer fires (and the runner is not closing) the failure is cleared, `#recovered` marks it and `runtime.sessions.recover(session)` asks Pi to start the session's worker again. A start while failed is refused with the failure reason.
- A **lost** link calls `#lost`: if the queue already recovered within `RECOVERY_MS = 60 s`, it fails the session with *… again within 60 s of the last* (no tight restart loop); otherwise it reports and marks recovery, and the next start starts a new worker (and a new Rex session).
- `retry(session)` clears the failure state and asks the runtime's sessions to retry.
- `reload(context)` (a Pi apply) clears failures, recovers failed sessions, and sends the current scripts and excluded plugins to every live Rex worker (`#reloadOf`), collecting each worker's `RolloutHost` report. Stopped workers report `stopped`/`failed` as appropriate.
- `close()` (plugin reload or server close) sets closing, clears timers, recovers the sessions of all queues, stops their workers, closes the tunnel listener and the reverse forwards. After a plugin reload the old Rex sessions of workers are gone; the next start makes fresh ones.

### Removing a session's worker data (`RexRunState.remove`)

Stops our worker, then deletes the worker's folder on the target: locally `rm(wait)`; on a remote host a helper block in the plugin session runs `/bin/sh -c "rm -rf '<hostDir>/workers/<session>'"` (60 s). Then removes the record file and delegates to the inner runner's `remove`.

### Remote worker runtime (`worker-runtime.ts`)

For the local target, `ensure` returns the server's own runtime: `node: process.execPath`, `entry: runtime.worker.entry` (Pi's installed worker entry), `launcher: <plugin>/worker-host.mjs`, `hostDir: $HOME/.local/share/pi-roam-rex`, `home: homedir()`. Nothing is copied.

For a **remote** `host`, once per host and plugin life (cached in `#ready`; home cached in `#homes` via `rexHome`):

- **Identity**: `runtimeId` = first 20 hex of sha256 over `"rex-worker-runtime"`, `ARCHIVE_REVISION` (`"3"`), Pi's worker package version, build commit if present, `process.versions.node`, the worker entry's size and mtime, the launcher's bytes and the worker `execArgv` JSON.
- **Check**: a helper block on the plugin session runs `test "$(cat <hostDir>/worker/RUNTIME_ID)" = <id>`. Non-zero → deploy.
- **Deploy**:
  1. platform from `rex api call server.version`; must match `(linux|darwin)_(amd64|arm64)`.
  2. pick the Node build for it (table below).
  3. `archiveOf`: build a tar.gz once per identity in `<Pi cache>/rex-worker/<id>.tgz` (staged under the cache folder): `worker-host.mjs`, the worker package's `package.json`, `dist/worker.js`, `dist/codemode-worker.js`, `dist/chunks/`, `node_modules/ws`, `node_modules/quickjs-wasi` (for code mode), and the `package.json` manifests of `@earendil-works/{chord,pi-durable,pi-ai}` when the layout has them; tar with `COPYFILE_DISABLE=1` so macOS attributes do not leak into a GNU tar on Linux.
  4. `rex cp -s <session> <archive> :.local/share/pi-roam-rex/worker-runtime.tgz` (180 s).
  5. one helper block runs a `/bin/sh -c` script (300 s): `mkdir` `worker/`, `workers/`, `cache/v8`; `tar -xzf` into `worker/`; remove the archive; if `worker/node-<version>/bin/node --version` fails, download it:
     `curl -fsSL <origin>/v<version>/<archive> | tar -x<J|z> --strip-components=2 -C worker/node-<version>/bin <folder>/bin/node`;
     finally write `RUNTIME_ID`.
  6. the Node path used in commands is `<hostDir>/worker/node-<version>/bin/node`.
- **Node builds** (`nodeBuild`):

  | System / arch | Folder and origin |
  | --- | --- |
  | linux x64 (`linux_amd64`) | `node-v<v>-linux-x64-glibc-217.tar.xz` from `https://unofficial-builds.nodejs.org/download/release` (glibc-217 build, needs no `libatomic`) |
  | linux arm64 | `node-v<v>-linux-arm64.tar.xz` from `https://nodejs.org/dist` |
  | darwin x64 / arm64 | `node-v<v>-darwin-x64.tar.gz` / `-darwin-arm64` from `https://nodejs.org/dist` |

  Other systems throw *this Rex host runs <platform>: only linux and macOS on amd64 or arm64 are supported so far* or *…unsupported system*. A deploy failure says *putting the worker runtime on <host> failed … needs curl and tar there, and a network that reaches nodejs.org*.

- **Reverse forward for the tunnel (`worker-forwards.ts`)**: for a remote host the worker's launcher dials `~/.local/share/pi-roam-rex/worker.sock` on the host. `WorkerForwards.ensure(host, rexSession, port)` first closes orphaned forwards of the plugin session (best effort `rex forward close --orphaned -s <session>`), then spawns

  `rex -S <host> forward new -s <pi-roam-rex session> -R ~/.local/share/pi-roam-rex/worker.sock:127.0.0.1:<port> -v`

  where `<port>` is the server's tunnel listener port. One forward per host is kept while the plugin lives; its stderr tail is used in failed-start messages (`#forwards.logOf(host)`). `close()` interrupts them. The local Rex target needs no reverse forward: its workers connect to `127.0.0.1:<port>` directly (`--tcp`).

## Port forwards (Rex tools and the `pi.ports` carrier)

Two layers share `forwards.ts`:

- **Detached `rex forward` runs.** `runDetachedForward` spawns `rex [-S host] forward new|open|share` in its own process group with output in a log under the system temp folder, and polls `rex forward ls --json` up to 15 s. An outcome is evidence-based: `ready` when the new active forward(s) appear in the list, `failed` when the child exits (the new blocks are closed and the tool throws a `rex:` error with the log tail), `uncertain` when the wait runs out (the ids that appeared are reported and no address is claimed). Forward ids present before the call are remembered so cleanup and reuse touch only the run's own blocks. `new_forward` validates each spec, requires `expose: true` for a bind of `*`/`0.0.0.0`/`::`, and reuses matching active forwards; `open_forward` uses `--url-only`; `share_forward` uses `rex forward share`. The plugin's `rex` runs on This device even for a remote `host`, so `-L`/`open_forward` listens on This device and `-R`/`share_forward` on the Rex server side.
- **The `pi.ports` carrier (`machine-forwards.ts`).** `serveRexForwards` contributes `ForwardCarriers` for both `aranw.rex.host` and `aranw.rex.local`, so `pi__ports__forwards__list/open/close` and Settings → Agent tools → Port forwards work on Rex machines. Ownership is a persisted keyed document `forward-owners` (`{ forward (ports id [a-z0-9]{1,24}), machine, host, session, rexForward, port, name, opened, listener, url }`); reads list Rex forwards and join them to owned records, so relay, worker-tunnel and raw agent-tool forwards are never listed or closed by the carrier. `open` runs `rex forward open -s <plugin session> --bind 127.0.0.1 --url-only 127.0.0.1:<port>` detached (reusing an active owned forward for the same port, closing a stale one first) with `onTimeout: "cleanup"`; `close` runs `rex forward close` for the recorded block and retires the record. `setPublic` is refused (`forwardsNotPublic`): the carrier has no address layer, so `url` is `http://localhost:<listen port>` on This device (only while the forward is `active`) and `publicUrl` is always `null`. `follow` polls every 4 s while someone follows and emits only changed values; `read` maps failures to an `unavailable` status rather than throwing.

## Awareness, own-pane guard and program status

While a session's worker runs on a Rex machine, three things tie the agent back to the pane it lives in. All of them use the **server's placement record**, never `REX_*` variables or a TTY: a local worker inherits the Pi Roam server's terminal (which may itself be a Rex pane), and inherited ids can be partial or stale.

- **Where the worker runs (`RexTools.where`).** `RexPlacementEntry` (`placement.ts`) carries, beside `machine`, `host` and `relayPort`, the worker launcher's `rexSession`, `rexBlock`, `sessionLabel`, `blockLabel` and `windowLabel`. `RexRunState#fork` records them right after `newRexSessionBlock` creates `pi-roam-rex-<short>` / `pi-roam-rex-worker-<short>` and clears them when the worker goes or its start fails. `RexTools.where` (not an agent tool; admitted to the session's own worker) answers `{ onRex, host, rexSession?, rexBlock?, sessionLabel?, blockLabel?, windowLabel? }`; on This device it answers `onRex: false`.
- **The `rex` prompt section (`rex-aware.ts`).** The worker facet contributes one always-installed extension through `HarnessPlugins` with a tagged `section("rex", …)` and generation hooks. The section renders only when `where` says the worker runs on Rex, so sessions on This device get nothing. Its text names the agent's own block, session, tab and host (the server's machine label, or *this machine's Rex*), says the pane is the worker launcher and must not be sent to or closed, points at `aranw__rex__tools`, and says native subagents share this worker/pane with no Rex tabs of their own (unsupported, not to be faked with separate CLI processes). The worker caches `where` for its life (a new worker makes a new Rex session).
- **Program status (OSC 7501).** The same extension's `GenerationTask` hooks write the OSC 7501 sequence (`state=working`, `state=done` or `state=idle`, `app=pi-roam`) to the worker's stdout — which `worker-host.mjs` made the pane's pty with `stdio: ["ignore","inherit","inherit","ipc"]` — only while `where.onRex` and `stdout.isTTY`. The main conversation's `beforeRequest` reports `working`; its `onRunEnd` reports `done` for an answered run (or any non-aborted end) and `idle` when aborted; the first `rex` section render establishes `idle` as the baseline. Consecutive identical states are skipped. Subagent conversations share the worker process and do not drive the pane's status. Rex records these and `block` returns them as `programStatus`. There is no `blocked` report: Pi Roam's worker has no interactive permission prompt, and its `ask`/`request` tools return at once while the run continues.
- **Own-pane guard (`tools-object.ts`).** `serveRexTools` gets the placement map. `send` refuses the calling session's own `rexBlock`; `close` refuses that block, the tab that holds it and its `rexSession` (closing any would kill or cut off the agent's own worker). `block` and `capture` on it stay allowed. The refusal applies to the session's own worker only: another session's pane or a person's is unaffected.

## The agents' tools (`worker.ts`, `agent-tools.ts`, `tools-object.ts`, `rex-parse.ts`, `tool-*.ts`)

### On the worker

`worker.ts` calls `switchedTools(self, RexToolsKind, rexTools())` and `switchesTools(...)` so the 17 tools in `REX_SWITCHES` reach the agent's tool list under the namespace `aranw__rex__tools`, each only while its switch is on for the nearest Rex tools thing. A tool's handler shapes the call from its parameters and calls the **server's** `RexTools` object through `chord(...)`: the object is admitted to session workers only (`admit: workerOnly` with `{ session }`), so the server knows the session the call belongs to. The result is `reply(answer, text)` — structured value for scripts and a plain-text rendering from `tool-text.ts` for the model.

Read tools are `replay: "safe"`; writes keep Durable's default. Parameter limits are in `own.ts` (hosts/sessions/blocks etc. ≤ 256 chars, paths/cwd ≤ 4,096, commands/text ≤ 65,536, keys 1–64 names of ≤ 64 chars, `maxChars` 100–64,000, ids 1–64 of ≤ 200 chars).

### On the server (`tools-object.ts`)

`serveRexTools` serves `RexTools`. For each admitted call (`session` from the admission):

- **The gate** (`gate(hostArg, ctx)`) reads the session's agents' current answers (`givesTo(self, session, { kind: "agent", session })`):
  - `host` omitted or empty label → needs a `aranw.rex.local` answer with Work; returns `""`;
  - `host: "<label>"` → scans `aranw.rex.host` answers, reads each one's stored config (`RexStore.config`) for its label; needs one whose label equals `<label>` and whose ticks include Work; returns the label. Otherwise the refusals described in [agent-tools.md](agent-tools.md#who-may-use-which-host-the-machine-rule-gate).
  - `hosts` does not call the gate.
- **Rex calls**: all through `rexOn(target, args)` on the server (never through the relay): `ask` throws `failed` with the command's stderr/stdout tail; `succeed` requires exit 0; `call` returns the raw result (used where a non-zero exit still prints JSON, like `run --wait`).
- **Resolution and reading** use `rex-parse.ts` (pure, unit-tested): `sessionRows` from `rex ls --json`, `sessionAnswer` from `rex session inspect` + `rex block ls`, `rawBlocksOf`, `blockSummary`, `layoutText`, `resolveSessionRow` / `resolveWindowRow` / `resolveBlockRow` (exact id or bare uuid, exact label, unique suffix; refusals list up to 12 candidates), `rawBlockInspect` (fills `session_id` from the known session on rexweb-style answers), and the tolerant terminal-state readers (`titleAnswer`, `pwdAnswer`, `programStatusRecords`, `sizeAnswer`, `inputModeAnswer`).
- **Tool behaviour** is specified in [agent-tools.md](agent-tools.md) and implemented per method: `hosts`, `sessions`, `session`, `block`, `capture`, `forwards`, `newSession`, `run`, `send`, `close`, `rename`, `copyToHost`, `copyFromHost`, `closeForward`. Timings: ordinary calls 20 s, waits 30 s (`WAIT_MS`), copy 300 s, check 60 s, block metadata parallel reads 8 s, capture 60 s, process polling for `window new` every 150 ms up to 30 s.
- **Errors** are `ChordError`s: `invalid` for bad arguments/selectors (with candidate rows), `forbidden` for the gate (with a message from `messages.ts` for the UI), `unavailable` for a failed `rex` command or timeout.

### The tools' texts and shapes

- `agent-tools.ts`: descriptions and parameter descriptions the model sees; each returns `reply(answer, text)`.
- `tool-answers.ts`: the schemas (`RexBlockAnswer`, run/capture/session/... shapes) used by both sides and by tests.
- `tool-text.ts`: how each answer is written in prose for the model (e.g. block lines for foreground, title, pwd, program status, size, input, screen, modes).
- `tool-names.ts`: installed names.
- `docs/rich-rex-block-state.md`: the design note for the rich terminal state of `block` (title, pwd, program status, size, input mode) and its official-Rex/rexweb compatibility.

## Reload, apply and cleanup

- **Apply** reloads changed plugins in the server, web and every worker. On the server the old `RexRunState` is closed (workers stopped → their fresh Rex sessions destroyed; tunnel listener closed; reverse forwards interrupted; relay forwards stopped). The new runner starts workers again on demand, with fresh Rex sessions and new records. Relay processes started in a previous plugin life are blocks in `pi-roam-rex`; a new `RelayManager` reuses a relay that still answers `PONG` on the configured port, and deploys a new one otherwise. Old relay blocks from an earlier plugin life or test run can linger in the `pi-roam-rex` session; close stale `pi-roam-rex-relay` blocks (or the whole plugin session when no workers are running) to tidy up.
- **Web** facet reload republishes the page's plugin scripts; the page picks them up after the apply answers.
- **Deleting a Rex host thing**: `machineGone` runs and its stored configuration and problem are cleared. A kept forward is stopped when the relay manager is told to forget that machine (`RexRelays.forget`) or when the plugin closes; the relay block it started on the Rex host is not killed by Pi Roam (the plugin session may stay).
- **Closing the server** runs the runner's close, the relay manager's close and the connector cleanups.

## Data on disk

On This device:

| Path | Content |
| --- | --- |
| Pi data dir `/rex/workers/<session id>.json` | `{ machine, host, hostDir }` for sessions whose worker ran on a Rex target. |
| Pi cache dir `/rex-worker/<id>.tgz` | the worker runtime archive built for remote hosts (one per identity). |
| Pi's plugin documents | `configs` (host label + relay port) and the machines' normal plugin data; `problems` is memory only. |

On a Rex target (`~` = the account `rex` runs as there):

| Path | Content |
| --- | --- |
| `~/.local/share/pi-roam-rex/rex-relay` | the copied Go relay binary |
| `~/.local/share/pi-roam-rex/pi-env` | the copied `pi-env` daemon |
| `~/.local/share/pi-roam-rex/worker/` | remote only: `worker-host.mjs`, `dist/worker.js` (+ codemode worker, chunks), `package.json`, `node_modules/{ws,quickjs-wasi,@earendil-works/…}`, `node-<version>/bin/node`, `RUNTIME_ID` |
| `~/.local/share/pi-roam-rex/workers/<session id>/` | worker store, lock (`pi-roam-session:<dir>`), whatever Pi's worker keeps there |
| `~/.local/share/pi-roam-rex/cache/v8` | worker V8 code cache |
| `~/.local/share/pi-roam-rex/worker.sock` | remote only: Unix socket the reverse forward listens on |

In Rex: the plugin session **`pi-roam-rex`** on each target (relay block, reverse forwards, short helper blocks); per running worker a fresh session **`pi-roam-rex-<short>`**, tab `agent`, pane `pi-roam-rex-worker-<short>`.

## Compatibility and limits of the mechanisms

- **Official Rex 1.0.x** is the primary target. The plugin uses `rex` CLI subcommands (`ls`, `new`, `run`, `split`, `window new/close/rename`, `kill`, `send`, `send-key`, `block ls/inspect/call/close/rename`, `session inspect/rename`, `forward ls/close/new`, `cp`, `hosts`, `api call`) and server methods (`session.create` with `initial_windows`, `session.new_block`, `session.destroy`, `block.close`, `block.method` via the CLI).
- **rexweb** answers the read shapes tolerantly (missing `session_id` in single-block inspect, `modes` absent, program-status field spellings); the tools' `run`/`new_session` need the official CLI options.
- **One worker per Rex session.** A worker on a Rex machine is the whole `agent` tab of its fresh Rex session; it is not an interactive shell. Panes are not reused across starts.
- **Subagents share the session's worker.** Pi Roam's subagents are Durable conversations in that one worker's store with task ownership, agent-thing rows and carriers all local to it (`plugins/subagents`); they get no separate worker, process or Rex tab. A subagent's `location` only picks where its tools' environments are. Real Rex-tab placement needs upstream conversation-hosting/routing (worker identity, remote conversation transport, transcript routing, report fencing and lifecycle); the `rex` section tells agents it is unsupported and not to fake it with separate CLI processes.
- **No moving sessions between machines.** Records pin a session's worker data to one machine; there is no migration yet.
- **Relays are single-purpose per machine thing.** `RelayManager` picks a new free local port for each forward; the relay's port on the host is fixed in the store at make time. If the relay dies, `ping` fails and the next use starts a new relay/forward.
- **Tunnels carry one worker each.** The server has one listener; each connection is matched to its start by a one-time token. A worker's launcher retries connecting for 20 s, the server waits 60 s for it.
- **Not carried:** Rex clients, Lua, arbitrary API calls, Windows workers. Forwards are carried, with limits: a detached `rex forward new|open|share` runs on This device (its listener for `-L`/`open_forward` is This device's loopback even with a remote `host`), a ready answer is evidence from `rex forward ls`, and a timeout is `uncertain` rather than success. The `pi.ports` carrier for Rex machines lists, opens and closes only forwards it owns (persisted `forward-owners` records), gives `url: http://localhost:<port>` on This device, `publicUrl: null`, and refuses `setPublic`.
