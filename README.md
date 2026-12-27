# Rex

Run a [Pi Roam](https://pi.dev) session on a [Rex](https://www.superlogical.com/rex) session — on this machine or on a remote Rex host — work in the folders of Rex machines, and let a session's agents look at and work with Rex itself through first-class Rex tools. Everything is reached through the `rex` command you already use.

New here? Read [docs/users.md](docs/users.md). Writing a prompt for an agent? [docs/agent-tools.md](docs/agent-tools.md) is the full tool reference. Want the machinery? [docs/how-it-works.md](docs/how-it-works.md). Contributing? [docs/development.md](docs/development.md).

## What you can do

- **Add Rex hosts as machines.** A **Rex host** (`aranw.rex.host`) is a machine a Rex server runs on, named by its label in `rex hosts` (such as `headcode-rex`). **Rex (this machine)** (`aranw.rex.local`) is the Rex server on the machine Pi runs on; it is seeded once per Pi, like *This device*. Both implement `pi.environments.machine`, so they are picked, shared and permitted like any other machine.
- **Run a Pi Roam session on Rex.** A session whose location is a Rex machine runs its worker *on that machine*, inside a fresh Rex session of its own. The conversation, models, tools (`read`, `write`, `edit`, `bash`), worker store and uploads live there, and the agent is visible in Pi Roam as a session and in Rex as a session with its own pane. Its agents are told which Rex block, session and host they run in (the injected `rex` prompt section), `send`/`close` refuse their own worker pane or session, and the worker reports its state to the Rex pane with OSC 7501 (`working`, `done`, `idle`), which Rex shows in tab headers and `block` reads as `programStatus`.
- **Use a Rex machine's files and terminals.** Files pane, uploads, terminals and HTTP requests go through the plugin's relay on that machine, even before a session runs there. Terminals are Pi Roam's kept terminals on the machine (they survive disconnects).
- **Let agents look at and work with Rex.** Every session's agents get the **Rex tools** (`aranw.rex.tools`, namespace `aranw__rex__tools`): 17 tools behind code mode to list hosts and sessions, inspect a tab or a pane, read a pane's output, list, open and close forwards, create sessions, run commands in new tabs or splits, type text and keys, rename, close, and copy files to and from hosts. See [docs/agent-tools.md](docs/agent-tools.md).
- **Control what agents may do.** Settings → Agent tools → Rex has one switch per tool; places can hide or override the kind; and every host-targeting call checks Pi Roam's machine rule: Work on the Rex machine concerned.

## Install

1. **Pi Roam** with `@earendil-works/pi-roam` `^1.12.0` (peer dependency) and Node `>= 26.15.1` for the tooling.
2. **The `rex` command** on the machine that runs the Pi server, installed and signed in (`rex whoami`). Local Rex tools and local workers call it there; remote hosts are reached with `rex -S <label>`. The plugin finds `rex` on `PATH`, or uses the program named in `REX_BIN`.
3. **The plugin.** On the Plugins page add this folder (or its Git repository) as a plugin source, or run `pi-roam plugin install <folder-or-repository>` where the Pi runs; apply if the page says there are pending changes. The source is loaded as the plugin `aranw.rex`; there is no build step.

On first load the plugin seeds:

- the machine **Rex (this machine)** once per Pi;
- the **Rex** agent-tools kind (`aranw.rex.tools`) with all 17 switches on (Settings → Agent tools → Rex).

You add **Rex host** machines yourself; the plugin does not guess which of your `rex hosts` you want in Pi Roam. Remote workers need the host to be Linux or macOS on amd64 or arm64, with `curl`, `tar` and a network that reaches `nodejs.org` (and `unofficial-builds.nodejs.org` for Linux x64). The plugin copies and starts what it needs there — nothing to install by hand.

## Quick start

### For a person

1. **Add a Rex host (optional).** Run `rex hosts` to see the labels. In Pi Roam make a thing of kind **Rex host** with one of those labels (for example `headcode-rex`). Its Settings then show the label and the last connection problem, with **Try again**; changing the label and **Save** reconnects.
2. **Start a session on the machine.** In a new session's folder picker choose *Rex (this machine)* or your Rex host, and a folder on it. Sessions already on *This device* keep running locally; moving a session between machines is not supported yet (see [Limits](#limits)).
3. **Watch it in Rex.** When the session's worker starts, Rex gets a fresh session `pi-roam-rex-<short>` with one tab `agent` and one pane `pi-roam-rex-worker-<short>` running the worker. `<short>` is the last 8 hex digits of the Pi session id. The pane closes and the session is destroyed when the worker exits or stops; the next start makes a new one. The plugin's own `pi-roam-rex` session on that Rex server keeps the relay and helper blocks.
4. **Let its agents at Rex.** In a prompt or a code-mode script the agent can use `tools.aranw__rex__tools__*`; for example:

   ~~~ts
   // Which folder is the tab "Test Tab" of session "artefact-exe-deploy" running in?
   const block = await tools.aranw__rex__tools__block({ session: "artefact-exe-deploy", window: "Test Tab" });
   return block.process?.foreground?.cwd; // "/Users/aranw/code/aranw/headcode"
   ~~~

5. **Choose its switches.** Unless you say otherwise every Rex tool is on for every place. Turn individual tools off in **Settings → Agent tools → Rex**, or hide the whole kind at a place.

### For an agent

The namespace's description in your code-mode section is `aranw__rex__tools`: *"Rex: sessions, tabs and panes on this machine's Rex and the Rex hosts your session may work on."* Every tool takes an optional `host` (a label from `hosts`; omit it for Rex on this machine); omit it and pass a session, tab or block selector. Start with `api("aranw__rex__tools")` for the full signatures and descriptions. The short version:

~~~ts
const { sessions } = await tools.aranw__rex__tools__sessions({});
const info = await tools.aranw__rex__tools__session({ session: "build" });
const ran = await tools.aranw__rex__tools__run({ session: "build", command: "npm test", wait: true });
const out = await tools.aranw__rex__tools__capture({ block: ran.blocks[0] });
~~~

Read [docs/agent-tools.md](docs/agent-tools.md) for parameters, defaults, answer shapes, selectors, refusals and recipes.

## How it fits together

```text
  Pi Roam server (This device)                                   Rex host (or This device)
 ┌──────────────────────────────────────┐                      ┌──────────────────────────────────────────┐
 │  aranw.rex server facet              │   rex api / CLI      │  plugin's "pi-roam-rex" Rex session       │
 │   RexStore  RexRelays  RexTargets    │ ───────────────────▶ │   detached "pi-roam-rex-relay" block      │
 │   RexRunState (WorkerRunner wrap)    │   rex forward -L     │     rex-relay :<port> ──▶ pi-env serve    │
 │   RexTools (agents' tools, rex CLI)  │ ◀─────────────────── │                                          │
 └──────────────┬───────────────────────┘   TCP 127.0.0.1      └───────────────▲──────────────────────────┘
                │ tunnel (TCP local, unix socket via -R remote)                 │ pi-env connection
                ▼                                                              │
 ┌──────────────────────────────────────┐                      ┌───────────────┴──────────────────────────┐
 │  session worker (Pi's worker entry)   │ ◀──── same tunnel ── │  fresh Rex session "pi-roam-rex-<short>"  │
 │   models, read/write/edit/bash        │                      │   tab "agent" ▸ pane "pi-roam-rex-worker" │
 └──────────────────────────────────────┘                      └──────────────────────────────────────────┘
```

- **Rex tools run on the server.** Each tool call runs the server's own `rex` command on This device as the Pi user. They work wherever the session's worker runs and need no relay. Every host-targeting call first checks that the session's agents may Work on the Rex machine concerned.
- **A session's worker runs on the Rex machine.** Its worker is started in a fresh Rex session of its own through a terminal pane that runs `worker-host.mjs`; it connects back over a one-time-token tunnel and speaks Pi Roam's worker protocol. Its tool calls, model calls and files are the machine's; its store is under `~/.local/share/pi-roam-rex/workers/<session id>` there.
- **The relay carries pi-env.** `rex-relay` (a dependency-free Go binary shipped in `bin/`) listens on the machine's loopback and starts a `pi-env serve` per connection. Pi Roam's server finds it behind a `rex forward new -L 127.0.0.1:<local>:127.0.0.1:<port>`; workers reach it through the server's forward or, when the worker itself runs on that machine, through the relay's own port. A remote worker's tunnel uses a reverse forward `-R ~/.local/share/pi-roam-rex/worker.sock:127.0.0.1:<port>`.

[docs/how-it-works.md](docs/how-it-works.md) explains every piece: kinds, store, relay, transport, runner, tunnel framing, remote runtime deployment and reload/cleanup behaviour.

## Tools at a glance

All tools live in the namespace `aranw__rex__tools`; in code mode call `tools.aranw__rex__tools__<verb>(args)`. **Look** tools replay safely; **act** tools change Rex.

| Tool | What it does |
| --- | --- |
| `hosts({ check? })` | List the hosts this machine's `rex` knows; `check: true` adds reachability. |
| `sessions({ host?, filter? })` | List a host's sessions (`{ session, label }`), optionally filtered. |
| `session({ host?, session })` | One session's tabs in order (number, label, active, focused, layout text, blocks) and detached blocks. |
| `block({ host?, block?, session?, window?, modes? })` | One block's details and live state: foreground program and its cwd, child, home, last exit, title, reported pwd, program status, size, input mode, screen, modes. |
| `capture({ host?, block?, session?, window?, trim?, unwrap?, format?, maxChars? })` | A terminal block's output: text, HTML or VT; last 16,000 chars by default, at most 64,000. |
| `forwards({ host?, session? })` | Port forwards on a host, in one session or all. |
| `new_session({ host?, label?, window?, cwd?, command?, keepOpen? })` | Create a Rex session with one tab and one terminal (a shell or a command). |
| `run({ host?, session, command?, tab?, split?, anchor?, cwd?, label?, focus?, wait?, keepOpen? })` | Run a command in a new tab (default) or a split beside an anchor block, or open a shell; `wait: true` waits up to 30 s for its exit. |
| `send({ host?, block?, session?, window?, text?, keys? })` | Type text exactly as given and press Rex key names (`enter`, `ctrl+c`, …). |
| `close({ host?, block?, session?, window? })` | Close a block (killing its program), a tab, or a whole session. |
| `rename({ host?, session?, block?, window?, name })` | Rename a session, tab or block. |
| `copy_to_host({ host, local, remote, recursive?, session? })` | Copy files or folders from This device to a Rex host. |
| `copy_from_host({ host, remote, local, recursive?, session? })` | Copy files or folders from a Rex host to This device. |
| `new_forward({ host?, session?, forwards, expose? })` | Open persistent detached `-L`/`-R` forwards; ready only when Rex lists the active forward(s). |
| `open_forward({ host?, session?, target, bind?, port?, expose? })` | Forward a Rex-side target to a local URL on This device (`--url-only`). |
| `share_forward({ host?, session?, target, bind?, port?, expose? })` | Expose a target on This device on the Rex server's side. |
| `close_forward({ host?, ids?, session?, orphaned?, all? })` | Close forwards by id, or the orphaned or all forwards (in a session or everywhere). |

## Documentation

| Document | What is in it |
| --- | --- |
| [docs/users.md](docs/users.md) | The people's guide: installing and enabling, machines, permissions, settings, sessions on Rex, everyday workflows, troubleshooting. |
| [docs/agent-tools.md](docs/agent-tools.md) | The agents' reference: every tool's parameters, defaults, answer shape and behaviour, selectors, the machine-rule gate, limits, recipes, typical errors. |
| [docs/how-it-works.md](docs/how-it-works.md) | Internals: facets and kinds, store, machine connector, relay and transport, worker runner, tunnel framing and launcher, remote runtime deployment, placement, data on disk, reload and failure handling. |
| [docs/development.md](docs/development.md) | Repository map, build and test commands, the test suites and what they need, release steps, checklists for new tools. |
| [docs/rich-rex-block-state.md](docs/rich-rex-block-state.md) | Design note for the rich block state (title, pwd, program status, size, input mode) added in 0.4.0. |
| [relay/README.md](relay/README.md) | The `rex-relay` Go helper: CLI, protocol, tests, build. |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version. |

## Requirements and supported systems

- **Pi Roam** with the `pi.environments`, `pi.harness` and `pi.sessions` plugins (all built in); the plugin also needs code mode for the agents' tools.
- **The `rex` command** on the Pi server's machine, signed in. `REX_BIN` overrides which program is run.
- **Rex servers** the command reaches: the local one for *Rex (this machine)* (`rex whoami`), and hosts listed by `rex hosts` for Rex host machines.
- **Remote workers:** Linux or macOS on amd64 or arm64. The first worker on a Pi version uploads the runtime and downloads the matching Node there; the host needs `curl`, `tar` and a network reaching `nodejs.org` (and `unofficial-builds.nodejs.org` for the Linux x64 glibc-217 build). Other systems fail with a message.
- **Local workers:** the machine running Pi needs nothing beyond what Pi already uses (`process.execPath` and Pi's installed worker entry).

## Limits

The short list; details in [docs/users.md](docs/users.md#limits) and [docs/agent-tools.md](docs/agent-tools.md#limits-and-behaviour-notes).

- **Sessions cannot move between machines yet.** Worker data lives on the machine that ran it. A session with worker data on This device stays local; one with data on a Rex machine must run there (`moving a session between machines is not supported yet`).
- **One pane per worker, one session per worker.** A worker on a Rex machine is the whole tab `agent` of `pi-roam-rex-<short>`; it is not an interactive shell you can type into. When it exits, the session is destroyed. The plugin's `pi-roam-rex` session holds the relay and helper blocks.
- **Subagents share their session's worker.** Pi Roam's native subagents are conversations inside the session's one worker, so they share that worker's Rex pane and budget; they do not get Rex tabs of their own, and a subagent's `location` only chooses where its tools run. Placing a subagent in its own Rex tab needs conversation-hosting/worker-transport support in Pi Roam core that this plugin alone cannot provide; the agents' `rex` prompt section says so and tells them not to fake it with separate CLI processes.
- **Terminals on a Rex machine are Pi Roam's kept terminals, not Rex blocks.** Agents and the Terminals pane use them; Rex does not show them.
- **Rex forwards listen on This device.** The plugin's `rex` runs on the Pi server's machine even with `host: "<label>"`: `open_forward`/`-L` forwards listen on This device's loopback, `share_forward`/`-R` on the Rex server. The `pi.ports` carrier for Rex machines lists and opens those forwards for agents (`pi__ports__forwards__list/open/close`), but they have no public or owner link: `url` is a loopback address usable only on This device (`publicUrl` is `null` and making a forward public is refused).
- **Rex tools run the server's `rex` as the Pi user.** They reach whatever that command can reach (a remote host the agents have Work on inherits the Pi user's full Rex reach there). `copy_to_host`/`copy_from_host` local paths are on This device. They do not drive Rex apps or clients, or run Lua or arbitrary API calls.
- **Output is bounded.** `capture` keeps at most the last 64,000 characters (16,000 by default) in the answer; Rex itself keeps about 64 MiB of scrollback per terminal, and a full-screen program's alternate screen has only its current screen.
- **Commands need a POSIX shell.** `run` and `new_session` commands run through `sh -c`; a Windows Rex host can be listed, inspected and captured but cannot run commands or a `send`-driven shell through the tools.
- **One relay per machine thing**, one tunnel listener for the plugin's life, and one reverse forward per remote machine. If the relay stops answering, the next use starts it again.

## Development

```sh
npm install --ignore-scripts
npm run format       # Biome writes Pi Roam's formatting
npm run check        # tsc, Biome, pi-roam plugin check (the last needs Node >= 26.15.1)
npm test             # all test/*.test.ts; local-Rex end-to-end tests skip without a signed-in local Rex
REX_TEST_REMOTE_HOST=headcode-rex npm test   # also runs the worker on that remote Rex host
```

The local Rex tests — the worker runner end to end, the Rex tools end to end and copying — need the `rex` command signed in to a local Rex server; without one they skip. The remote case of the runner skips unless `REX_TEST_REMOTE_HOST` names a reachable host. [docs/development.md](docs/development.md) maps every file, lists every test and its requirements, and covers building the relay binaries and making a release.

## License

MIT © Aran Wilkinson. See [LICENSE](LICENSE).
