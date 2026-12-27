// Where a session's worker runs when it runs in a Rex session: the Rex machine thing it is on, and the relay port the
// worker on that machine reaches its own host's relay on. The runner records a worker when it starts and forgets it
// when the worker's link ends; workers' targets read it, so a worker on a Rex host is answered its host's own relay
// port instead of this server's local forward.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { RexHostId } from "./contract.ts";

/** One worker running on a Rex target. */
export type RexPlacementEntry = {
	/** The Rex machine thing it runs on (`aranw.rex.host` or `aranw.rex.local`). */
	readonly machine: RexHostId;
	/** The label in Rex, `""` for this machine's Rex. */
	readonly host: string;
	/** The port the relay listens on at that target's loopback. */
	readonly relayPort: number;
	/** The Rex session the worker's launcher runs in (`pi-roam-rex-<short>`). */
	readonly rexSession: string;
	/** The Rex block (pane) that runs the worker's launcher (`pi-roam-rex-worker-<short>`). */
	readonly rexBlock: string;
	/** The session's label in Rex. */
	readonly sessionLabel: string;
	/** The block's label in Rex. */
	readonly blockLabel: string;
	/** The tab's label in Rex. */
	readonly windowLabel: string;
};

/** The workers running on Rex targets now, by session. */
export class RexPlacement {
	readonly #running = new Map<SessionId, RexPlacementEntry>();

	/** Records that session `session`'s worker runs on `entry`. */
	set(session: SessionId, entry: RexPlacementEntry): void {
		this.#running.set(session, entry);
	}

	/** Forgets session `session`'s worker. */
	clear(session: SessionId): void {
		this.#running.delete(session);
	}

	/** Where session `session`'s worker runs, if on a Rex target. */
	of(session: SessionId): RexPlacementEntry | undefined {
		return this.#running.get(session);
	}

	/** Whether session `session`'s worker runs on Rex machine `machine`. */
	on(session: SessionId | undefined, machine: RexHostId): boolean {
		return session !== undefined && this.#running.get(session)?.machine === machine;
	}
}
