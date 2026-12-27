# Using Rex with Pi Roam

This guide is for people using the **Rex** plugin (`aranw.rex`) in Pi Roam: what it adds, how to set it up, what you see in Pi Roam and in Rex, and what to do when something goes wrong. For the agents' tools, see [agent-tools.md](agent-tools.md). For the machinery underneath, see [how-it-works.md](how-it-works.md).

## What the plugin adds

| Thing | Kind | What it is |
| --- | --- | --- |
| **Rex host** | `aranw.rex.host` | A machine a Rex server runs on, named by its label in `rex hosts` (e.g. `headcode-rex`). A machine implementing `pi.environments.machine`, so it can be picked for a session's location and used for Files, uploads and terminals. |
| **Rex (this machine)** | `aranw.rex.local` | The local Rex server as a machine. Seeded once per Pi, like *This device*. It exists even before you add any hosts. |
| **Rex tools** | `aranw.rex.tools` | The agents' tool kind: one switch per Rex tool, seeded in Pi with everything on. Described in [agent-tools.md](agent-tools.md). |

Both machine kinds are **configuration** things: making one is done from a place's **+ New** / configuration list, they appear in **Settings**, and permissions are the usual place roles. The Rex tools kind is seeded in Pi; places below can hide or override it, or turn individual tools off.

There are no pages of the plugin's own. Everything shows up where Pi Roam already has it: the machines in the folder picker, **Settings** for each machine, and **Settings → Agent tools → Rex** for the switches.

## Installing and enabling

1. **Pi Roam** with `@earendil-works/pi-roam` `^1.12.0` and Node `>= 26.15.1` for `pi-roam plugin check`.
2. **The `rex` command** on the machine that runs the Pi server, installed and signed in to the Rex server(s) you want to use. The plugin runs it as the Pi user:
   - `rex whoami` must work for **Rex (this machine)**;
   - `rex hosts` lists the labels a **Rex host** can name, and `rex -S <label> ls` must answer for it.
   - `REX_BIN` names a different `rex` program when the server's `PATH` would find the wrong one.
3. **The plugin source**: add this folder (or its Git repository) on the **Plugins** page, or run `pi-roam plugin install <folder-or-repository>`. If the Plugins page reports pending changes, **Apply**. There is no build step: the plugin is TypeScript loaded by Pi Roam, and `bin/` already holds the compiled relay binaries for Linux and macOS on amd64 and arm64.

When the server facet loads, it seeds **Rex (this machine)** once per Pi (you do not make it) and the **Rex** tools kind with all switches on. After a plugin change, **Apply** reloads it: the old runner stops its workers, and sessions start again with fresh Rex sessions when next used.

No `npm install` happens during Apply: the plugin has no runtime dependencies beyond Pi Roam's own packages and its Go relay binaries.

## Adding and running a Rex host

### Make it

Make a thing of kind **Rex host** where you have **Edit** (at a place or the Pi), and give it the host's label as `rex hosts` lists it, such as `headcode-rex`.

What making it does:

- stores `{ host: <trimmed label>, port: <random 42000–59999> }` for that thing — the port is where its relay listens on the host;
- the host is now a machine for this Pi. Its status is driven by whether a connection through the relay can be made, and the last connection problem is kept for Settings.

### Settings and what the buttons do

**Settings** of a Rex host show:

- its **label** in Rex (`host`), editable by someone with Edit; **Save** stores the new label and starts the connection over (the relay port stays the same);
- **Last problem** when the last connection failed: a plain sentence (*Could not connect to this Rex host.*) and the failing command's own details;
- **Try again** (`reconnect`): drops the kept machine connection so the next use connects anew.

**Settings** of **Rex (this machine)** show what it is for, the last problem, and **Try again** too. It has no label to edit: it always means the local `rex` command.

Deleting a Rex host (its thing) clears its stored configuration and last problem; the relay blocks it started on the Rex host stay where they were until closed or the host's plugin session is killed.

### What the machine gives you

Once a Rex host exists, it behaves like any other Pi Roam machine wherever a machine is chosen:

- **Folder picker** for a new session (or changing a session's location): pick the host and a folder on it. A session on a Rex machine runs there (see below).
- **Files pane** and uploads: the host's whole filesystem from `/`; its home is read from the host's `pi-env` daemon.
- **Terminals** opened on the host (the Terminals pane): `pi-env` kept terminals on that machine — they survive disconnects but are not Rex blocks, and Rex does not show them.
- **HTTP requests** sent from the machine (for tools and pages that fetch from a machine's address): carried through `pi-env http` on the same connection.

You do not need a session on the host for Files or terminals to work: the first use starts its relay and forward. If the relay stops answering (machine restarted, block closed, forward gone), the next use starts it again — which may mean copying the relay and `pi-env` there again if they are missing.

## Sessions on Rex

### Choosing where a session runs

A session's **location** is a machine and a folder. Choose **Rex (this machine)** or a **Rex host** in the folder picker and the session runs its worker on that machine whenever the worker starts. A session whose worker data is already on This device keeps running locally, so nothing is silently left behind; moving a session between machines is not supported yet.

### What you see in Pi Roam

The session is a normal Pi Roam session: its conversation appears in the session's place, with the same transcript, model settings and tools. Under the hood the work is done by a worker process on the Rex machine: `read`, `write`, `edit` and `bash` execute there through the relay, model calls leave from there, and the worker's store (transcript, Durable state) lives on that machine.

### What you see in Rex

When a session's worker starts on a Rex machine:

1. A **fresh Rex session** appears, labelled `pi-roam-rex-<short>`.
   - `<short>` is the **last 8 hex digits of the Pi session id without its hyphens**. (Not the first 8: Pi session ids are time-ordered UUIDv7, so sessions created together share their first 8 digits.)
2. It has one tab (Rex window), labelled **`agent`**.
3. That tab has one visible pane (Rex block) labelled **`pi-roam-rex-worker-<short>`**, running the worker launcher (`worker-host.mjs`).
4. When the worker exits, crashes, is stopped or is restarted by an apply, that Rex session is destroyed (pane and all). The next start creates a new one.

So in Rex's session list, one Pi Roam session on Rex shows up as one session of its own, with one pane. You can click into that pane like any other terminal: it is where the worker's process and its output live. Do not type into a worker's pane: it runs the launcher, not a shell. While a run is active the pane reports `working` to Rex (OSC 7501), then `done` or `idle`; the agent itself is told its own block and session and refused if it tries to send to or close them.

There is also the plugin's own session **`pi-roam-rex`** on every Rex machine it works with. It holds the plugin's helper blocks — the relay (detached, labelled `pi-roam-rex-relay`) and, on remote hosts, the reverse forward for worker tunnels — plus short-lived detached blocks used to copy runtime files and run small commands. You will normally not interact with it. Do not kill it while workers on that machine are running.

### How the worker gets there

1. Pi's runner (the plugin's `WorkerRunnerWraps` wrapper) sees the session's location is a Rex machine.
2. It makes sure the machine's relay is up (deploying `rex-relay` and `pi-env` into `~/.local/share/pi-roam-rex/` there on first use).
3. On a remote host it makes sure the worker runtime is deployed into `~/.local/share/pi-roam-rex/worker` (once per Pi version; see [Remote hosts](#remote-hosts)).
4. It creates the fresh Rex session and pane described above, with a one-time token in the launcher's arguments.
5. The launcher connects back to the server over a tunnel (TCP on This device, or through a reverse forward and Unix socket on a remote host), forks Pi Roam's own worker entry, and carries messages both ways until the worker exits.

The [how it works](how-it-works.md#sessions-on-rex-the-worker-runner) guide has the exact steps, timings and failure handling.

### Files and folders on the worker's machine

- The worker's own store on the machine: `~/.local/share/pi-roam-rex/workers/<session id>/` (transcript, Durable state, loop lock).
- Runtime files on a remote host: `~/.local/share/pi-roam-rex/worker/`.
- The worker's `bash` tool runs through the relay, in the worker's environment. The relay is started through the account's default **login shell**, so commands see your login `PATH` (`node`, `npm`, `rex`, …) and `REX_SERVER`, but **not** `REX_BLOCK` (see [Troubleshooting](#troubleshooting)).
- Deleting the session's worker data (Pi's remove) stops the worker, removes its worker folder on the Rex machine and forgets its record on This device.

## Settings → Agent tools → Rex

The seeded Rex tools thing lives in Pi (`aranw.rex.tools`) with one switch per tool. Settings → Agent tools → Rex lists them in this order, under two headings:

**Looking at Rex**

| Switch | Tool | Default |
| --- | --- | --- |
| List Rex hosts | `hosts` | on |
| List Rex sessions | `sessions` | on |
| Inspect a session and its tabs | `session` | on |
| Inspect a block: program, folder, modes | `block` | on |
| Capture a block's output | `capture` | on |
| List port forwards | `forwards` | on |

**Acting on Rex**

| Switch | Tool | Default |
| --- | --- | --- |
| Create a session | `new_session` | on |
| Run a command in a new tab or split | `run` | on |
| Type text or keys into a block | `send` | on |
| Close a block, tab or session | `close` | on |
| Rename a session, tab or block | `rename` | on |
| Copy files to a Rex host | `copy_to_host` | on |
| Copy files from a Rex host | `copy_from_host` | on |
| Open raw -L/-R port forwards | `new_forward` | on |
| Forward a Rex-side target to This device | `open_forward` | on |
| Expose a local target on the Rex server | `share_forward` | on |
| Close port forwards | `close_forward` | on |

A place can hide the whole kind (*Disabled here: agents here and below get no Rex tools.*), or keep the switches for its subtree. The kind also has its own `make`, `config` and `switch` tools while `manage` is on, the same as Docs or Terminal tools. A tool that is off is simply absent from the agent's tool list; its neighbours stay. On the worker, the namespace is `aranw__rex__tools` (see [agent-tools.md](agent-tools.md) for what each tool does and how the host gate works).

## Permissions

Pi Roam's ordinary roles decide who may do what; the plugin adds two machine things and a tools kind, nothing special.

- **People**: making a Rex host needs **Edit** where the kind may be made (the kind's make is `atLeast: editor`). Editing its label or reconnecting needs the kind's `edit` tick, which is **Edit** for people.
- **Agents**: giving a session's agents a Rex machine is how a place grants them **Work** on it. The Rex tools' gate at each tool call reads the session's agents' answers at the session's workspace:
  - for **Rex on this machine** (no `host`): the agents need **Work** on the **Rex (this machine)** thing. Hide that machine from a place or take the agents' role away and local Rex is refused there;
  - for a **remote host** (`host: "headcode-rex"`): the agents need **Work** on a **Rex host** machine whose stored label is that host. A label that is only in `rex hosts`, not a Rex host machine visible to the agents, is refused — add it as a Rex host machine.
  - Refusals name the missing machine's Work (e.g. *agents here may not use Rex on this machine: this session's agents need Work on the Rex (this machine) machine here*).
- The tools themselves are only ever admitted to a session's own worker, and only through the nearest Rex tools thing: a place that hides the kind or switches a tool off gives its agents no such tool.

## Everyday workflows

### Look at what is running in Rex

In a session, ask the agent to list Rex sessions and inspect one, or do it yourself in a code-mode script:

~~~ts
const { sessions } = await tools.aranw__rex__tools__sessions({});
const info = await tools.aranw__rex__tools__session({ session: "build" });
const block = await tools.aranw__rex__tools__block({ session: "build", window: "Tests" });
return block.process?.foreground?.cwd;
~~~

`block` tells you the foreground program and the folder it runs in (`process.foreground.cwd`), what the program calls itself (`title`), the folder it reports (`pwd`), what it reports doing (`programStatus`), the grid size (`size`) and whether the terminal is in line or raw/full-screen input (`inputMode`, `screen`). `capture` gives you its output (last 16,000 characters by default).

### Run something in a Rex pane

~~~ts
const made = await tools.aranw__rex__tools__new_session({ label: "build", window: "Tests", cwd: "/srv/app" });
const ran = await tools.aranw__rex__tools__run({ session: "build", command: "npm test", wait: true });
const out = await tools.aranw__rex__tools__capture({ block: ran.blocks[0] });
return { exitCode: ran.exitCode, tail: out.output.slice(-500) };
~~~

`run` opens a new tab by default, or a split beside `anchor` with `split: "right" | "left" | "above" | "below"`. With `wait: true` you get the exit code (up to 30 s; after that `exitCode: null, timedOut: true` and you can check again with `block`). For a long job, omit `wait`, save `run.blocks[0]`, poll with `block`, read with `capture`.

### Watch a long job

Start it without `wait` and keep the pane (`keepOpen: true` keeps it after exit):

~~~ts
const job = await tools.aranw__rex__tools__run({ session: "build", command: "make -j8", label: "build", keepOpen: true });
// later
const state = await tools.aranw__rex__tools__block({ block: job.blocks[0] });
const log = await tools.aranw__rex__tools__capture({ block: job.blocks[0], maxChars: 4000 });
return { running: state.process?.foreground?.name, exit: state.process?.lastExit, tail: log.output };
~~~

### Type into an interactive program

~~~ts
await tools.aranw__rex__tools__send({ block: shellBlock, text: "echo hello", keys: ["enter"] });
await tools.aranw__rex__tools__send({ block: repl, keys: ["ctrl+c"] });
~~~

`send` adds no Enter: put `"enter"` in `keys` (or send a bare newline). Key names are Rex's (`enter`, `ctrl+c`, `shift+left`, …).

### Copy files to or from a Rex host

~~~ts
await tools.aranw__rex__tools__copy_to_host({ host: "buildbox", local: "~/release.tgz", remote: "releases/release.tgz" });
await tools.aranw__rex__tools__copy_from_host({ host: "buildbox", remote: "/srv/app/test.log", local: "~/Downloads/test.log" });
~~~

`local` is a path on **This device** (absolute, or `~`/`~/…`); `remote` is on the host (absolute, or relative to the account's home). Add `recursive: true` for directories. Existing files are replaced and directories merged without asking. One side is always a Rex host: you cannot copy between two hosts, or two paths on This device, with these tools.

### Tidy up

- `close({ block })` closes one pane (killing its program); `close({ session, window })` closes a tab; `close({ session })` closes the whole session. Only close another person's work when asked.
- `close_forward({ orphaned: true, session? })` closes forwards nobody carries any more; `ids: […]` closes named ones; `all: true` closes every forward (in that session, or everywhere without `session`). Closing a forward in use drops its connections.
- `rename({ session, window?, block?, name })` renames a session, a tab or a block.

### Use the Rex machine for a session's work

Choose the Rex machine in the new session's folder picker and give the session a task as usual. The agent's `bash` commands, file tools, model calls and uploads then run on that machine. This is the way to give an agent a shell on another machine with your login environment, without a separate agent CLI installed there: Pi Roam's worker is what runs.

## Remote hosts

A **remote** Rex host is any label in `rex hosts` that answers `rex -S <host> …`. The plugin sends everything through the `rex` command on This device:

- `rex -S <host> cp -s <session> …` to copy files;
- `rex -S <host> api call …` and `rex -S <host> forward new …` to run helpers;
- a reverse forward `rex -S <host> forward new -s pi-roam-rex -R ~/.local/share/pi-roam-rex/worker.sock:127.0.0.1:<port>` while a worker from that host runs.

On first use for a Pi version, the plugin deploys the worker runtime to `~/.local/share/pi-roam-rex/worker` on the host and downloads a Node of the same version Pi runs:

| Host system | Node build |
| --- | --- |
| Linux x64 (`linux_amd64`) | `node-v<Node>-linux-x64-glibc-217` from `unofficial-builds.nodejs.org` (needs no `libatomic`) |
| Linux arm64 | `node-v<Node>-linux-arm64` from `nodejs.org` |
| macOS x64 / arm64 | `node-v<Node>-darwin-x64` / `-darwin-arm64` from `nodejs.org` |

Requirements on a remote host:

- Linux or macOS on `amd64` or `arm64` (Rex's `linux_amd64`, `darwin_arm64`, …). Anything else fails with *this Rex host runs &lt;platform&gt;: only linux and macOS on amd64 or arm64 are supported so far*.
- `curl` and `tar`, and a network that reaches the Node download sites, for the first worker after a Pi or plugin version change.
- A POSIX shell: the plugin runs small `/bin/sh -c` helper blocks and deploys through `sh`.
- The account `rex` reaches on that host must be able to write `~/.local/share/pi-roam-rex` there.

The same `pi-env` daemon that gives Files and terminals their connection on the host is what a remote worker's tools use. Nothing is installed system-wide, and the plugin's own folder on the host is the only place it writes (besides the usual home files a session's work creates).

## Data on disk

On **This device** (the Pi server):

- the plugin's stored host configurations and problems (Pi's normal plugin documents: `configs` persisted per host, `problems` in memory);
- records of sessions whose workers ran on Rex: `<Pi data dir>/rex/workers/<session id>.json` with `{ machine, host, hostDir }`;
- local workers' data under Pi's normal worker store; worker runtime cache for remote deployment under the Pi cache (`rex-worker/<id>.tgz`).

On a **Rex machine** (local or remote), below the home of the account Rex runs as:

| Path | What |
| --- | --- |
| `~/.local/share/pi-roam-rex/rex-relay` | the Go relay binary copied for that machine |
| `~/.local/share/pi-roam-rex/pi-env` | the `pi-env` daemon matching that machine's platform |
| `~/.local/share/pi-roam-rex/worker/` | remote only: launcher, worker entry, packages, `node-<version>/`, `RUNTIME_ID` |
| `~/.local/share/pi-roam-rex/workers/<session id>/` | a session worker's store and lock |
| `~/.local/share/pi-roam-rex/cache/v8` | worker code cache |
| `~/.local/share/pi-roam-rex/worker.sock` | remote only: Unix socket the reverse forward listens on |

In Rex, the plugin's own session is labelled `pi-roam-rex`; each running worker additionally has its own session `pi-roam-rex-<short>`.

## Limits

- **Moving sessions between machines is not supported yet.** A session with worker data on one machine is refused start on another (*moving a session between machines is not supported yet*), and a session whose record says Rex when its location no longer is Rex refuses with *worker data is on …; move its location back there to run it again*. A session that ran locally before this feature keeps running locally.
- **A worker is the whole `agent` tab of its fresh Rex session.** There is one per worker; Rex's pane is not an interactive shell. When the worker exits, the session is destroyed and the next start makes a new one. The plugin's `pi-roam-rex` session holds relay and helper blocks, not workers.
- **Terminals on a Rex machine are Pi Roam's kept terminals**, not Rex blocks. Agents and the Terminals pane drive them; Rex does not show them.
- **Subagents do not get their own Rex tabs.** A session's native subagents are conversations in its one worker, so they share its `pi-roam-rex-worker-<short>` pane; their `location` only chooses where their tools run. Use Pi Roam's Subagents bar and tabs to watch them. Real per-subagent Rex tabs need upstream Pi Roam changes to host a conversation in a separate worker; the agent's `rex` prompt section tells it this is unsupported and not to substitute separate CLI processes.
- **Rex forwards are loopback on This device.** The plugin's `rex` runs on This device even for a Rex host label: `new_forward`/`open_forward` (`-L`) listen on This device, `share_forward` (`-R`) on the Rex server. Agents can open them with the Rex tools, and the `pi.ports` carrier for Rex machines lets agents open, list and close them through `pi__ports__forwards__list/open/close`. A Rex forward has no owner or public link: its `url` is `http://localhost:<port>` on This device, `publicUrl` is `null`, and making one public is refused. Relay, worker-tunnel and raw agent-tool forwards are separate; the carrier lists and closes only the forwards it opened (its ownership records are in the plugin's `forward-owners` document).
- **One relay and one plugin session per machine thing**, one tunnel listener for the plugin's life, one reverse forward per remote machine while it lives. Relays and forwards restart on demand; a plugin reload stops forwards and workers.
- **Only hosts the server's `rex` reaches**, and only while they are reachable; a Rex machine shows unavailable with its last problem otherwise.
- **Remote workers need Linux or macOS on amd64/arm64**, `curl`, `tar` and a network to the Node download sites.
- **Rex tools limitations** (server-side `rex`, no clients/Lua/API calls, bounded capture, POSIX shell for commands, copies not between two local paths, forwards loopback on This device) are listed in [agent-tools.md](agent-tools.md#limits-and-behaviour-notes); the fuller product limits are in the sections above.

## Troubleshooting

| What you see | Likely cause and what to do |
| --- | --- |
| A Rex host shows unavailable, or *Could not connect to this Rex host.* | Open its **Settings** for the details. Check the label with `rex hosts` and try `rex -S <label> ls` in a terminal on the Pi's machine. Fix reachability or sign-in; **Try again** drops the kept connection so the next use connects anew. |
| `rex` cannot be found or fails | The server runs `rex` from `PATH` (or `REX_BIN`) as the Pi user. On macOS a GUI-launched app may have a short `PATH`; the plugin's relay and tools run `rex` from the server's environment. Set `REX_BIN` to the full path if needed and apply/restart. |
| In a worker's `bash`, `node`/`npm`/`rex` are not found | The relay is started through your login shell, so commands normally get your login `PATH`. If you changed your shell profile after the relay started, close the `pi-roam-rex-relay` block in the plugin's `pi-roam-rex` session on that machine (`rex block close <id>`) and try again: the next use starts a new relay with the new environment. |
| A `rex` command run inside a worker's `bash` says `block target "block:…" not found` although the block exists | The command inherited `REX_BLOCK` pointing at another block (for example a relay's). Worker commands no longer get it, but if you export it yourself, pass `-s <session>` or `unset REX_BLOCK`. `rex` uses `REX_BLOCK` as its context, and a block in a different session is then searched in the wrong session. |
| A remote worker fails to start; the message mentions `curl`/`tar` or nodejs.org | The host must have `curl` and `tar` and reach `nodejs.org` (`unofficial-builds.nodejs.org` for Linux x64). Fix the network/tools and retry. A failed deploy leaves no marker; the next start retries. |
| *the worker did not start within 60 s* or *the session's previous worker still holds the session's lock* | A previous worker of the session is still exiting or stuck. Pi retries with backoff (1 s, 2 s, 4 s … up to 10 minutes); look at the session's Rex pane or process list on the machine, stop the stale process if needed, or recover/retry the session. |
| The session says its worker is *failed* | The reason is in the session's worker state and the error text (e.g. *lost its link*, *exited (code …)*). Pi recovers it after a backoff; the next start creates a fresh Rex session and pane. |
| *moving a session between machines is not supported yet* | The session's worker data lives on the machine shown. Put its location back to that machine to run it there again, or create a new session on the machine you want. |
| An agent has no Rex tools | Check **Settings → Agent tools → Rex**: the place may hide the kind or the tool's switch may be off. Check the machine rule: the session's agents need **Work** on **Rex (this machine)** for local calls, or on a **Rex host** machine with the label you pass as `host`. |
| `capture` output looks cut off | It returns the last `maxChars` characters (default 16,000, most 64,000); `chars` is the full length and `truncated: true` says earlier output was left out. The pane's scrollback in Rex itself is far larger (~64 MiB); raise `maxChars`, or ask for a smaller tail if you only need the end. |
| Extra `pi-roam-rex-<short>` sessions appear in Rex | Those are Pi Roam sessions whose location is a Rex machine. Each worker has its own; they go away when the worker exits or the plugin reloads. |
| `pi-roam plugin check .` says *needs Node 26.15.1 or newer* | That check requires Node ≥ 26.15.1; upgrade Node on the machine doing the check. It is unrelated to running the plugin in Pi Roam. |
| Old `pi-roam-rex-relay` blocks accumulate in the plugin session | Relays are restarted when their machine is reconnected or after a plugin reload; old relay blocks may remain running if their port is no longer the stored one. Close the stale blocks in the `pi-roam-rex` session with `rex block close <block id>`, keeping the one that answers. |

## See also

- [agent-tools.md](agent-tools.md) — tools, answer shapes, selectors, gate.
- [how-it-works.md](how-it-works.md) — internals and failure handling.
- [development.md](development.md) — tests, repo map, releases.
- [../CHANGELOG.md](../CHANGELOG.md) — what changed in each version.
