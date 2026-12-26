# Rex

Run a [Pi Roam](https://pi.dev) session's tools, files and terminals on machines a [Rex](https://www.superlogical.com/rex) server runs on — your `rex hosts`, local or remote, reached through the `rex` command you already use.

A Rex host is a **machine** in Pi Roam (kind `aranw.rex.host`, implementing `pi.environments.machine`, the interface behind *This device*, SSH hosts and Radius machines). Pick it as a session's location and the agent's `read`, `write`, `edit` and `bash`, its terminals, Files, uploads and model "work on this machine" all run there — while the conversation, its worker and its models stay on This device.

## Install

Into a running Pi (Pi Roam 1.12 or newer): **Add plugin** on the Plugins page with this repository's address (`https://github.com/aranw/pi-roam-rex`), or from a terminal on the Pi's machine:

```sh
pi-roam plugin install git:github.com/aranw/pi-roam-rex
```

It has no runtime dependencies, and the prebuilt `rex-relay` binaries for linux and darwin on amd64 and arm64 are in `bin/`. To install it from `pi.json` instead:

```json
{
  "plugins": {
    "sources": ["git:github.com/aranw/pi-roam-rex"]
  }
}
```

## Requirements

- Pi Roam **1.12.0** or newer.
- The `rex` CLI on This device (the machine Pi's server runs on), signed in to the hosts you want to use: `rex hosts check` lists them.
- Each host runs a Rex server and is one of `linux` / `darwin` on `amd64` or `arm64` (the platforms Pi Roam ships pi-env daemons for). SSH-reached hosts (`ssh://…` in `rex hosts`) work the same as direct ones.

## Use

1. **Global → Settings → New → Rex host** (or any place's Settings), or ask an agent to make one where it may. Enter the host's label exactly as `rex hosts` lists it, e.g. `headcode-rex`.
2. Start a session there (choose the machine in the folder picker, or set the location) or move an existing session: the session header and the prompt's `machine` line say where it works.
3. Its **Settings** show the label, the last connection problem (with details), **Try again** (reconnect) and allow changing the label.

The first use of a host makes it ready by itself:

- it copies `rex-relay` (from this plugin's `bin/`) and the matching `pi-env` daemon to `~/.local/share/pi-roam-rex/` on the host with `rex cp`;
- it starts `rex-relay --port <port> --daemon …/pi-env` in a **detached terminal block** of a session labelled `pi-roam-rex` on the host (`rex api call session.new_block`, flavour `com.superlogical.terminal.shell`, no window);
- on This device it keeps one `rex -S <host> forward new -s <session> -L 127.0.0.1:<local>:127.0.0.1:<port>` running while the plugin lives, carrying loopback TCP to that relay.

Pi Roam then talks to a normal pi-env daemon on the host: every pi-env `Connection` here opens a TCP connection to the forward and writes `<token>\n` followed by pi-env's framed protocol; the relay starts `pi-env serve --token <token>` for it and splices the bytes both ways. The server keeps one such connection for Files, uploads and the machine's status; each session's worker opens its own for its agent's tools and terminals.

If the relay stops answering, the next use starts it again; changing the host's settings starts its connection over; deleting the host clears its data and stops its forward. Terminals opened on the host are pi-env kept terminals (they survive disconnects) and appear in Pi Roam's Terminals pane like on any other machine.

## Limits (first version)

- Terminals on a Rex host are Pi Roam's kept terminals there, not Rex terminal blocks: the agents and the Terminals pane drive them, Rex does not show them.
- No port-forward carrier yet (like SSH hosts today), so `pi.ports` forwards stay with This device and Radius machines.
- Only hosts reachable by the `rex` CLI of the server's user, and only while they are reachable; the machine shows `unavailable` with its last problem otherwise.
- One relay per host thing, one plugin session per host (destroying the host's `pi-roam-rex` session just makes the next use create another).

## Development

```sh
npm install --ignore-scripts
npm run format
npm run check        # tsc, Biome, pi-roam plugin check (needs Node >= 26.15.1 for the last)
npm test             # server tests
```

The relay is a small dependency-free Go program in `relay/` (`main.go`, `main_test.go`, `README.md`). Build the four binaries the plugin ships in `bin/`:

```sh
cd relay && go test ./...
cd ..
for pair in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64; do
  os=${pair%/*}; arch=${pair#*/}
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w" -o bin/rex-relay-$os-$arch ./relay
done
```

Files: `contract.ts` (the Rex host kind), `store.ts` (its stored config and last problem), `rex-host.ts` (the kind's server object), `relays.ts` (deploy, relay block, forward, health check), `transport.ts` (pi-env transport over the forward), `connector.ts` (server connector to `MachineHosts`), `targets.ts` (workers' admitted access), `worker.ts` and `worker-connections.ts` (the `MachineEnvs` entry), `web.tsx`, `host-make.tsx`, `host-settings.tsx` (the page).

## License

MIT © Aran Wilkinson. See [LICENSE](LICENSE).
