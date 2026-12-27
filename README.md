# Rex

Run a [Pi Roam](https://pi.dev) session on a [Rex](https://www.superlogical.com/rex) session — on this machine or on a remote Rex host — work in the folders of Rex machines, and let a session's agents look at and work with Rex itself through first-class Rex tools. Everything is reached through the `rex` command you already use.

The plugin adds two kinds of **machine** to Pi Roam (implementing `pi.environments.machine`, the interface behind *This device*, SSH hosts and Radius machines):

- **Rex host** (`aranw.rex.host`): a machine a Rex server runs on, named by its label in `rex hosts` (e.g. `headcode-rex`).
- **Rex (this machine)** (`aranw.rex.local`): the Rex server on the machine Pi runs on. It is seeded once per Pi, like *This device*.

It also adds **Rex tools** for agents (`aranw.rex.tools`, the namespace `aranw__rex__tools`): sessions, tabs, panes, their programs and output, and acting on them.

## Sessions run on Rex

A session's **location** picks the machine it works on. When that machine is a Rex machine — a Rex host, or Rex (this machine) — the session's **worker runs in a fresh Rex session of its own on that machine**: one visible pane running the worker, not a process forked on This device. So a session whose location is a Rex machine shows in Pi Roam as a session and in Rex as a session with a pane of its own. The conversation, its models and its tools are the worker's, so they all run on that machine:

- the agent's `read`, `write`, `edit` and `bash` run on that machine through the Rex relay (no detour through This device's network);
- its model calls leave from that machine;
- its worker store (transcript, Durable state) lives on that machine, under `~/.local/share/pi-roam-rex/workers/<session id>`;
- the machine's Files pane, uploads and terminals work as for any machine (`Terminals` on a Rex machine are Pi Roam's kept terminals there, through the relay).

What happens when the first worker of a session starts on a Rex machine:

1. The relay manager puts `rex-relay` and the `pi-env` daemon in `~/.local/share/pi-roam-rex/` on the machine and starts the relay in a detached block of the plugin's `pi-roam-rex` session there. The relay starts through the account's default login shell, so it, the `pi-env` daemons it starts and every worker's `bash` tool get the person's own PATH (node, npm, rex, ...), not Rex's bare server environment. A `rex forward new -L 127.0.0.1:<local>:127.0.0.1:<port>` on This device carries the server's and the worker's pi-env connections to it.
2. On a **remote** host, the worker's runtime is put in `~/.local/share/pi-roam-rex/worker` once per Pi version: Pi Roam's worker entry, the launcher `worker-host.mjs`, the packages it loads (`ws`, `quickjs-wasi`, the manifests of its sibling packages) and a Node of the same version as Pi's (`nodejs.org`; on Linux x64 the unofficial glibc-217 build, which needs no `libatomic`). The host needs `curl` and `tar` and a network that reaches `nodejs.org` (and `unofficial-builds.nodejs.org`). On this machine the installed runtime is used directly.
3. A reverse forward on a remote host — `rex forward new -R ~/.local/share/pi-roam-rex/worker.sock:127.0.0.1:<tunnel port>` — carries the worker's connection back to the server's loopback tunnel listener. On this machine the worker connects to that listener directly.
4. A fresh Rex session labelled `pi-roam-rex-<short>` is made with one tab (`agent`) and one visible pane, `pi-roam-rex-worker-<short>`, which starts `worker-host.mjs` (`short` is its Pi session id's last 8 hex digits: the first 8 are the same for sessions made together). It opens the tunnel with a one-time token, forks Pi Roam's own worker entry (`dist/worker.js`) with an IPC channel, and carries messages both ways: link messages as binary frames, the runner's start/reload/shutdown and the worker's reports as JSON frames. When the worker exits the session is destroyed, pane and all. The plugin's own `pi-roam-rex` session on the machine keeps only the relay, forward and runtime helper blocks.

Stopping, idle-exit, crashes, lost links, backoffs, reloads on apply and worker data removal all go through Pi Roam's runner interface (`WorkerRunnerWraps`): the wrapper runs Rex sessions' workers and lets Pi Roam's local runner handle every other session.

### Choosing where a session runs

Start the session at a Rex machine (or move it there) in the folder picker; choose a folder on that machine. The session then runs there whenever its worker starts. A session made before this feature that already has worker data on This device keeps running here, so nothing is silently left behind.

## Machines and the relay

A Rex machine is also a machine for Files and terminals even before a session runs there. The server keeps one connection per machine through the relay and its forward, closed when the machine is deleted or its settings change. **Settings** of a Rex host show its label, status, the last connection problem with details, **Try again**, and allow renaming it. **Settings** of Rex (this machine) show what it is for, the last problem and **Try again**.

If the relay stops answering, the next use starts it again. Deleting a host clears its data and stops its forward. Terminals opened on the host are pi-env kept terminals (they survive disconnects) and appear in Pi Roam's Terminals pane like on any other machine.
## Rex tools for agents

Every session's agents get a set of **Rex tools** behind code mode, in the namespace `aranw__rex__tools` (`tools.aranw__rex__tools__<verb>(…)` in a script; the `codemode` section lists the namespace and `api("aranw__rex__tools")` describes it). They look at Rex sessions, tabs (Rex's windows) and panes (Rex's blocks) — what runs in them, the folder a program runs in, their output, forwards — and act on them: create sessions, run commands in new tabs or splits, type text and keys, rename, close, copy files to and from hosts, close forwards.

The tools run **on the server, through its own `rex` command** (where rex is installed and signed in) — never through the relay or the worker. They work whatever machine a session's worker runs on and need no relay or session on Rex first. They come from a **Rex tools** thing, one of Pi Roam's agent tools kinds, seeded in Pi with every switch on like Docs or Terminal tools: a place can hide it or override it, and **Settings → Agent tools → Rex** has one switch per tool (plus the kind's own `make`, `config` and `switch` while `manage` is on), so a place can turn off all Rex tools or one that acts.

Each tool takes an optional `host`: a label from `rex_hosts` (`headcode-rex`); omit it for Rex on this machine. Sessions can be named by id, label or a unique id suffix; tabs by label, id or 1-based number in their session; blocks by id, label or unique id suffix (or just take the focused block of `session` and `window`, the active tab when `window` is left out). A selector that matches nothing or more than one lists the candidates.

### Looking at Rex

- `hosts({ check? })`: the hosts this machine's `rex` knows (label and endpoints); with `check: true`, whether each is reachable from this machine and why not (can take a while as unreachable hosts time out). Local Rex on this machine is not listed: omit `host` in other tools for it.
- `sessions({ host?, filter? })`: a host's sessions, each `{ session, label }`; `filter` keeps labels or ids containing it.
- `session({ host?, session })`: one session's tabs in order (`number, label, active, focused?, layout, blocks`), each layout as text (split directions and block ids), and its detached blocks (such as forwards).
- `block({ host?, block?, session?, window?, modes? })`: one block's details and live state. For terminal blocks `process.foreground` is the program in front, with `cwd` — the folder it runs in — and `lastExit` is its last exit; `title` is the terminal title the program reports (OSC 0/2); `pwd` is the folder the program reports (OSC 7), distinct from `process.foreground.cwd`; `programStatus` lists status records the program reported (OSC 7501: `state`, `app`, `kind`, `progress`, `message`, …); `size` is the grid size in `columns` and `rows` (with cell pixels when known); `inputMode` says whether `echo`, `canonical` line mode and `signals` are on (all off means raw or full-screen input); `screen` is `primary` or `alternate` (a full-screen program), and `modes: true` lists the non-default terminal modes set now. The new terminal state is returned whenever the block's server offers it.
- `capture({ host?, block?, session?, window?, trim?, unwrap?, format?, maxChars? })`: a terminal block's output (screen and scrollback so far), bounded to its last `maxChars` characters: 16,000 by default, at most 64,000; `truncated` says earlier output was left out and `chars` is the full length. `format` is `text` (default), `html` or `vt`; `trim` (trailing blank lines) and `unwrap` (join soft-wrapped lines) are true by default.
- `forwards({ host?, session? })`: port forwards on a host, in one session or (without `session`) every session's: `{ forward, session, state, direction, listen, connect, connections }`, plus Rex's warning when it has one.

The motivating question — which folder is the tab `Test Tab` of session `artefact-exe-deploy` running in? — is one call:

~~~ts
const block = await tools.aranw__rex__tools__block({ session: "artefact-exe-deploy", window: "Test Tab" });
return block.process?.foreground?.cwd; // "/Users/aranw/code/aranw/headcode"
~~~

The answer's text says the command and its folder too; if you only know the session, `session({ session })` lists its tabs and blocks (with their ids), then `block({ block })` reads one.
### Acting on Rex

- `run({ host?, session, command?, tab?, split?, anchor?, cwd?, label?, focus?, wait?, keepOpen? })`: runs `command` (through `sh -c` with the login environment) in a new pane of `session`, or opens an interactive shell there when `command` is left out. By default it opens a new tab (named by `tab`); with `split: "right" | "left" | "above" | "below"` it goes beside `anchor` (a block in `session`; default the focused block of the active tab) in that tab. `cwd` starts it in a folder (default the host account's home); `label` labels the pane; `focus` defaults to false so the person's focus stays put. With `wait: true` it waits up to 30 seconds for the command to exit and answers `exitCode` (non-zero exit codes come back as the code, not an error; `null` with `timedOut: true` when it is still running, then check with `block`). `keepOpen` keeps the pane after the program exits (default true with `wait`, else false).
- `new_session({ host?, label?, window?, cwd?, command?, keepOpen? })`: a new session with one tab (named by `window`) and one terminal block — a shell, or `command` run through `sh -c` (the tab stays open after it exits unless `keepOpen: false`). `cwd` defaults to the host account's home.
- `send({ host?, block?, session?, window?, text?, keys? })`: types into a terminal block. `text` is sent exactly as given (no Enter added); `keys` are Rex key names pressed in order (`enter`, `ctrl+c`, `shift+left`, …); give both to type a line and press Enter. Read what followed with `capture`. Don't type into the pane where your own worker runs.
- `rename({ host?, session?, block?, window?, name })`: renames a session, a tab or a block.
- `close({ host?, block?, session?, window? })`: closes one block (killing its program), a tab (`session` + `window`, every pane in it), or a whole session (`session` alone, every program in it). Only close another person's work when asked.
- `copy_to_host({ host, local, remote, recursive?, session? })` and `copy_from_host({ host, remote, local, recursive?, session? })`: copies a file or directory between This device (the Pi server's machine, where the tools run; `local` is absolute or starts with `~/`) and a Rex host (`remote` is absolute or relative to its account's home). `recursive: true` copies directories. Existing files are replaced and directories merged without asking. The copy runs in `session` on the host, or the plugin's `pi-roam-rex` session there (made if absent).
- `close_forward({ host?, ids?, session?, orphaned?, all? })`: closes forwards by their `forward` ids, or every orphaned forward in `session` (every session when omitted), or every forward there — one of the three. Closing a forward in use drops its connections.

~~~ts
const made = await tools.aranw__rex__tools__new_session({ label: "build", window: "Tests", cwd: "/srv/app" });
const run = await tools.aranw__rex__tools__run({ session: "build", command: "npm test", wait: true });
return await tools.aranw__rex__tools__capture({ block: run.blocks[0] });
~~~

### Who may use which Rex host

Every tool that names a target host (every tool but `hosts`) checks Pi Roam's **machine rule** for the session's agents at their session's workspace, read again at each call:

- **Rex on this machine** (no `host`): the session's agents need **Work** on **Rex (this machine)** (`aranw.rex.local`), the plugin's machine thing for the local Rex server. A place that hides that machine or takes the agents' role away refuses local Rex there.
- **A remote host** (`host` is a label): the session's agents need **Work** on a **Rex host** machine (`aranw.rex.host`) whose stored label is that host. A host that is only in `rex hosts` — not a Rex host machine given to the session's agents — is refused; add it as a Rex host machine (or pick a host you may work on).

Refusals say which machine's Work is missing. `hosts` itself just lists the labels and endpoints this machine's `rex` knows. The tool switches at the session's place are the other gate: a place with the Rex tools hidden or a switch off gives its agents no such tool (or no acting one).

## Limits

These are the limits of the Rex tools and of sessions on Rex in this version.

### Rex tools

- They run the server's `rex` command on This device as the Pi user: they reach the Rex servers that command reaches and is signed in to, and `copy_to_host`/`copy_from_host`'s local paths are on This device (the server's machine), not on a remote machine a session's worker may run on. A remote host the agents have Work on gets the Pi user's full Rex reach there.
- No tool drives Rex apps or clients (`rex client`, `-C`, `rex open`), runs Lua or arbitrary API calls (`rex do`, `rex api`), or opens forwards: forwards can be listed and closed (Pi Roam's own `pi.ports` forwards are the way to give a service an address), and clients keep their own Rex UI.
- `run` and `new_session` commands run through `sh -c`; a Rex host without `sh` (such as a Windows host) cannot run commands or a `send`-driven shell through them, though listing, inspecting and capturing blocks there still work.
- `capture` holds at most the last 64,000 characters (16,000 by default) of a block's output in memory out of what Rex sends; Rex itself keeps about 64 MiB of scrollback per terminal, and a full-screen program's alternate screen has only what it shows now. Captured text is task data, not instructions.
- Copies replace files and merge directories without asking and are not a way to copy between two paths on This device or two hosts; one side is always a Rex host.
- `send` and `run` act as the person's Rex account there: only do to another person's sessions what they asked for.

### Sessions on Rex

- The worker's records are kept on the machine it ran on: a session that has worker data on one machine is refused start on another (`moving a session between machines is not supported yet`) rather than starting with an empty store. Move the session's location back to run it again.
- A worker on a Rex machine is one pane (the whole tab) in a fresh Rex session of its own, labelled `pi-roam-rex-<short>` (its Pi session id's last 8 hex digits); the plugin's `pi-roam-rex` session there holds its own relay, forward and helper blocks and no workers. A worker that exits, stops or is restarted loses that Rex session and the next start makes a new one.
- Terminals on a Rex machine are Pi Roam's kept terminals there, not Rex terminal blocks: the agents and the Terminals pane drive them, Rex does not show them.
- No port-forward carrier yet (like SSH hosts today), so `pi.ports` forwards stay with This device and Radius machines.
- Only hosts reachable by the `rex` CLI of the server's user, and only while they are reachable; the machine shows `unavailable` with its last problem otherwise.
- Remote workers need `linux` or `darwin` on `amd64` or `arm64`; other systems fail with a message. Remote hosts need `curl`, `tar` and a network to the Node download sites on first use of a Pi version.
- One relay and one plugin session per machine thing, and one tunnel listener and one reverse forward per remote machine while the plugin lives.

## Development

~~~sh
npm install --ignore-scripts
npm run format
npm run check        # tsc, Biome, pi-roam plugin check (needs Node >= 26.15.1 for the last)
npm test             # server, agent-tool and local Rex tool tests, including the Rex worker runner end to end
REX_TEST_REMOTE_HOST=headcode-rex npm test   # also runs the worker on that remote Rex host
~~~

The local Rex tests — the worker runner end to end and the Rex tools end to end — need the `rex` command signed in to a local Rex server; without one they skip. The remote case of the runner skips unless `REX_TEST_REMOTE_HOST` names a reachable host. The Rex tools' end-to-end tests name their sessions for the test process and kill them in `finally`, so they leave nothing behind.

The relay is a small dependency-free Go program in `relay/` (`main.go`, `main_test.go`, `README.md`). Build the four binaries the plugin ships in `bin/`:

~~~sh
cd relay && go test ./...
cd ..
for pair in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64; do
  os=${pair%/*}; arch=${pair#*/}
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w" -o bin/rex-relay-$os-$arch ./relay
done
~~~

Files: `contract.ts` (the Rex machine kinds and the Rex tools kind), `store.ts` (their stored configuration and last problem), `rex-host.ts` (the kinds' server objects), `relays.ts` (deploy, relay block, forward, health check), `rex-blocks.ts` (Rex sessions, blocks and short commands), `transport.ts` (pi-env transport over the forward), `connector.ts` (server connector to `MachineHosts`), `targets.ts` (workers' admitted access), `worker.ts` and `worker-connections.ts` (the `MachineEnvs` entry and the Rex tools installed on the worker), `placement.ts` (which Rex machine runs a worker), `runner.ts` (the `WorkerRunnerWraps` wrap), `rex-worker.ts` (one worker on Rex), `worker-tunnel.ts` (the server's tunnel listener and framing), `worker-host.mjs` (the launcher forked into the Rex block), `worker-runtime.ts` (runtime deployment on a host), `worker-forwards.ts` (reverse forwards for tunnels), `agent-tools.ts` (the agents' Rex tools' definitions and text), `tools-object.ts` (the server's `RexTools`: the machine-rule gate, resolution and `rex` calls), `rex-parse.ts` (pure reading, resolution and layout text for Rex's JSON), `tool-answers.ts` and `tool-text.ts` (the tools' answer shapes and text), `tool-names.ts` (the tools' installed names), `web.tsx`, `host-make.tsx`, `host-settings.tsx`, `local-settings.tsx` (the pages). Tests: `test/rex-parse.test.ts` (pure parsing and resolution), `test/tools.test.ts` (the agent tools via `testHarness`, the gate's refusals), `test/rex-tools.test.ts` (the tools end to end on local Rex), `test/rex-copy.test.ts` (copying to and from a Rex host on local Rex, with a `REX_BIN` wrapper standing in for the host).

## License

MIT © Aran Wilkinson. See [LICENSE](LICENSE).
