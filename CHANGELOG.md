## [0.1.0]

### Added

- `aranw.rex.host`: a Rex host as a Pi Roam machine (implements `pi.environments.machine`), made from the host's label in `rex hosts`.
- Server relay manager: deploys `rex-relay` and the matching pi-env daemon to `~/.local/share/pi-roam-rex` on the host with `rex cp`, starts the relay in a detached block of a `pi-roam-rex` session there, keeps a `rex forward new` on This device and health-checks the relay.
- pi-env transport through the forward (server connector and per-worker `MachineEnvs` entry): tools, files, terminals, uploads and HTTP-from-host work on the host.
- Settings: label, status, last problem with details, Try again, and renaming the host.
- `rex-relay` Go helper with tests and static binaries for linux/darwin on amd64/arm64.
