// The rex plugin's own names, which its facets share: not its public API (its contract files).

import { int, method, obj, Server, type Static, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { RexHostId } from "./contract.ts";
import { rexPlugin } from "./plugin.ts";

/** A Rex host's stored configuration: the host's label in Rex and the port its relay listens on there. */
export const RexHostConfig = obj({ host: str(), port: int() });

/** A Rex host's stored configuration (see `RexHostConfig`). */
export type RexHostConfig = Static<typeof RexHostConfig>;

/** What the server's relay manager gives a caller: the local port of the server's forward to the host. */
export const RexTarget = obj({ port: int() });

/** What the server's relay manager gives (see `RexTarget`). */
export type RexTarget = Static<typeof RexTarget>;

/**
 * A session's worker's way to a Rex host: for the session's agent with Work on `machine` in `workspace` (the machine
 * rule), `target` makes sure the relay and the server's forward are up and answers the forward's local port.
 */
export const RexTargets = rexPlugin.remote("targets", {
	version: 1,
	params: { workspace: WorkspaceId, machine: RexHostId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		target: method(undefined, RexTarget),
	},
});

/** The server's relay manager (`RelayManager`, in `relays.ts`): a Rex host's local forward port, made ready first. */
export const RexRelays = rexPlugin.local("relays", {
	version: 1,
	params: {},
	members: {
		/** Makes host `machine`'s relay and forward ready and answers the forward's local port. */
		target: method(obj({ machine: RexHostId }), RexTarget),
		/** Stops the forward kept for host `machine` (its thing is gone). */
		forget: method(obj({ machine: RexHostId })),
	},
});

/** The execution environment id of files on Rex host `machine` (`FileSystem.id`). */
export function filesOf(machine: RexHostId): string {
	return `aranw.rex:${machine}`;
}

/** The label of the one Rex session this plugin keeps its relay blocks and forwards in, on every Rex host. */
export const REX_SESSION_LABEL = "pi-roam-rex";

/** The folder, below a Rex host's home, where the plugin puts `rex-relay` and `pi-env`. */
export const HOST_DIR = ".local/share/pi-roam-rex";
