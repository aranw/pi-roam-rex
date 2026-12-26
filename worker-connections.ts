// A session's worker's Rex host connections (its `MachineEnvs` entry): one pi-env connection per host, through the
// server's forward and the relay on the host, for its environments, its programs and the requests sent from it
// (`pi-env http`, `connectionFetch`), kept while the forward port the server answers stays the same and replaced when
// it changes. Closing latches first: a lookup still waiting when the entry's object ends opens nothing.

import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type {
	Connection,
	ConnectionFetch,
	connectionFetch,
	ExecutionEnv,
	openProcess,
	RemoteExecutionEnv,
	RemoteInfo,
} from "@earendil-works/pi-roam/v1/worker";
import type { MachineProcess, MachineProcessOptions } from "@earendil-works/pi-roam/v1/worker/environments";
import type { HarnessLocation } from "@earendil-works/pi-roam/v1/worker/harness";
import type { RexHostId } from "./contract.ts";
import { filesOf, type RexTarget } from "./own.ts";
import { rexTransport } from "./transport.ts";

/** How a host's target is found (the server's `RexTargets`), and what connections, environments and programs are made with. */
export type WorkerConnecting = {
	readonly lookup: (machine: RexHostId, workspace: WorkspaceId, context: Context) => Promise<RexTarget>;
	readonly Connection: typeof Connection;
	readonly RemoteExecutionEnv: typeof RemoteExecutionEnv;
	readonly openProcess: typeof openProcess;
	/** pi-env's `connectionFetch`, for the requests sent from the machine. */
	readonly connectionFetch: typeof connectionFetch;
};

/** A host's connection on this worker, the target it was made for, and its fetch. */
type Kept = { readonly target: RexTarget; readonly connection: Connection; readonly http: ConnectionFetch };

/** The worker's Rex host connections, one per host, for the entry's object's life. */
export class WorkerConnections {
	readonly #connecting: WorkerConnecting;
	readonly #kept = new Map<RexHostId, Kept>();
	#closed = false;

	constructor(connecting: WorkerConnecting) {
		this.#connecting = connecting;
	}

	/** The environment at `location` on host `machine`, held in `workspace`, on the host's current connection. */
	async env(
		machine: RexHostId,
		workspace: WorkspaceId,
		location: HarnessLocation,
		context: Context,
	): Promise<ExecutionEnv> {
		const { connection } = await this.#connected(machine, workspace, context);
		return new this.#connecting.RemoteExecutionEnv({ connection, id: filesOf(machine), cwd: location.folder });
	}

	/** A program started at `location` on host `machine`, held in `workspace`, on the host's current connection. */
	async process(
		machine: RexHostId,
		workspace: WorkspaceId,
		location: HarnessLocation,
		options: MachineProcessOptions,
		context: Context,
	): Promise<MachineProcess> {
		const { connection } = await this.#connected(machine, workspace, context);
		return this.#connecting.openProcess(connection, { ...options, cwd: location.folder });
	}

	/** An HTTP request sent from host `machine`, held in `workspace`, over the host's current connection. */
	async fetch(
		machine: RexHostId,
		workspace: WorkspaceId,
		input: string | URL | Request,
		init: RequestInit | undefined,
		context: Context,
	): Promise<Response> {
		const { http } = await this.#connected(machine, workspace, context);
		return http.fetch(input, init);
	}

	/** What host `machine`'s daemon, held in `workspace`, said in its `hello`, on its current connection. */
	async info(machine: RexHostId, workspace: WorkspaceId, context: Context): Promise<RemoteInfo> {
		const { connection } = await this.#connected(machine, workspace, context);
		return connection.info(context.abortSignal);
	}

	/** Every connection closed, latched first: an environment on one fails from then on, and none is made after. */
	close(): void {
		this.#closed = true;
		for (const kept of this.#kept.values()) closeKept(kept);
		this.#kept.clear();
	}

	/** Host `machine`'s connection for the target the server answers now. */
	async #connected(machine: RexHostId, workspace: WorkspaceId, context: Context): Promise<Kept> {
		const target = await this.#connecting.lookup(machine, workspace, context);
		// Closed while the lookup waited: a connection made now would outlive its owner.
		if (this.#closed) throw new Error("aranw.rex: the worker's Rex host connections closed");
		return this.#connectionFor(machine, target);
	}

	/** Host `machine`'s kept connection while made for `target`, else a new one replacing it. */
	#connectionFor(machine: RexHostId, target: RexTarget): Kept {
		const kept = this.#kept.get(machine);
		if (kept !== undefined && kept.target.port === target.port) return kept;
		if (kept !== undefined) closeKept(kept);
		const connection = new this.#connecting.Connection({
			transport: (token, events, signal) => rexTransport(target.port)(token, events, signal),
		});
		const next = { target, connection, http: this.#connecting.connectionFetch(connection) };
		this.#kept.set(machine, next);
		return next;
	}
}

/** Closes a kept connection, its fetch's program first. */
function closeKept({ connection, http }: Kept): void {
	http.close();
	connection.close();
}
