# rex-relay

A tiny, dependency-free Go helper that runs on a remote Rex host (inside a
detached terminal block). It listens on `127.0.0.1:<port>` and, for every
incoming TCP connection, starts a fresh `pi-env serve --token <token>` child
and splices the connection to the child's stdin/stdout. A byte stream opened
from the Mac through the `rex` CLI therefore lands directly on a pi-env daemon
on the host.

## Build

```sh
cd relay
go build .
# or from the repo root, one static binary per platform:
cd relay && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o ../bin/rex-relay-linux-amd64 .
```

Prebuilt binaries live in `../bin/rex-relay-{linux,darwin}-{amd64,arm64}`.

## CLI

```
rex-relay --port <port> [--daemon <path>]
```

- `--port <port>` (required, 1..65535): TCP port to listen on. The relay binds
  `127.0.0.1:<port>` only.
- `--daemon <path>`: path to the pi-env daemon. Defaults to `pi-env` in the
  same directory as the `rex-relay` executable, falling back to `pi-env` on
  `PATH` if that file does not exist.
- `-h`, `--help`: print usage.

On success it prints to stderr:

```
rex-relay: listening on 127.0.0.1:<port>
```

If listening fails it prints the error to stderr and exits 1. On `SIGINT` or
`SIGTERM` it stops accepting and exits 0. Any number of connections are
relayed concurrently, each with its own child process.

## Protocol

The first bytes on each connection are a single line, read **one byte at a
time** so nothing past the newline is consumed, at most 256 bytes, ending at
`\n` (a trailing `\r` is stripped).

- `PING` — health check. The relay answers `PONG\n` and closes the connection.
  No child is started.
- anything else is the **token**: non-empty, at most 128 characters, only
  hexadecimal digits `0-9 a-f A-F`. Anything else is logged to stderr and the
  connection is closed without starting a child.

For a valid token the relay runs, with no shell involved:

```
<daemon> serve --token <token>
```

and then, until both sides are done:

- connection → child stdin; when the connection reaches EOF (or errors) the
  child's stdin is closed, which makes `pi-env serve` exit;
- child stdout → connection; when stdout ends the relay half-closes the
  connection for writing (`CloseWrite`);
- child stderr → the relay's stderr, each line prefixed with `[pi-env] `;
- after the child is reaped the connection is closed. If the child exits on
  its own the connection is closed too, so the peer notices immediately.

## How the plugin uses it

The Rex plugin ships this program as `bin/rex-relay-<os>-<arch>` and copies the binary matching a Rex host's platform to `~/.local/share/pi-roam-rex/rex-relay` there, next to the `pi-env` daemon as `~/.local/share/pi-roam-rex/pi-env`. It starts it in a detached terminal block of the plugin's `pi-roam-rex` Rex session, through the account's default login shell, as

```sh
unset REX_BLOCK; exec "$HOME/.local/share/pi-roam-rex/rex-relay" --port <port> --daemon "$HOME/.local/share/pi-roam-rex/pi-env"
```

where `<port>` is the relay port stored for that machine thing (42000–59999). Pi Roam's server reaches it through `rex forward new -L 127.0.0.1:<local>:127.0.0.1:<port>` and sends `PING` to check it is alive; a session worker's tools and Pi Roam's Files/terminals use it by connecting with their pi-env token. The login shell gives the relay, its `pi-env` children and the workers' `bash` tools the person's login `PATH`; `REX_BLOCK` is unset so a `rex` command in that environment does not inherit the relay block's session as its context. See [../docs/how-it-works.md](../docs/how-it-works.md#relays) for the full path.

## Tests

```sh
cd relay
go test ./...
go vet ./...
```

The tests build the real `rex-relay` binary into a temp dir and run it against
a fake `pi-env` shell daemon: `PING`/`PONG`, invalid tokens, echoing bytes through
the splice, simultaneous connections, child exit on client close, child exit on
its own, stderr prefixing, default daemon discovery, signals and CLI errors.

Note: run Go commands from inside `relay/` (or with `go test -C relay ./...`).
The repo root has no `go.mod` of its own, so a bare `go test ./relay/` from the
root is picked up by whatever `go.mod` lives in a parent directory instead of
this module.
