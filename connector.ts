// The Rex host kind's connector on the server (`MachineHosts`): asks the relay manager for the host's local forward
// port, opens a pi-env connection through it (`transport.ts`) and waits for the daemon's `hello`. Then the host is the
// whole remote machine from `/`: nothing of Pi's is on it to hide. Its HTTP requests go through `pi-env http` on the
// same connection (`connectionFetch`). The keeper closes what a connect opened; the problem is kept for Settings.

import type { KindName } from "@earendil-works/pi-roam/v1";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type FolderPath,
	type Problem,
	type Reference,
} from "@earendil-works/pi-roam/v1";
import {
	Connection,
	connectionFetch,
	placedFolder,
	RemoteExecutionEnv,
	remoteUploadsDir,
} from "@earendil-works/pi-roam/v1/server";
import {
	keptTerminals,
	type MachineConnection,
	type MachineConnector,
	type MachineHost,
	type MachinePlatform,
} from "@earendil-works/pi-roam/v1/server/environments";
import { RexHost, type RexHostId } from "./contract.ts";
import { messages } from "./messages.ts";
import { filesOf, type RexRelays } from "./own.ts";
import type { RexStore } from "./store.ts";
import { rexTransport } from "./transport.ts";

/** Where a Rex host's machine starts: the whole machine (Files places every path itself). */
const ROOT = "/";

/**
 * A Rex machine kind's connector (`kind`: `RexHost`'s or `RexLocal`'s), with the server's relay manager (`RexRelays`)
 * and store (`RexStore`). Both kinds are served by the same relay on the machine they name.
 */
export function rexConnector(
	relays: Reference<typeof RexRelays>,
	store: Reference<typeof RexStore>,
	kind: KindName = RexHost.name,
): MachineConnector {
	return {
		kind,
		// The keeper calls a kind's connector only for things of its kind.
		connect: (machine, context) => connectHost(relays, store, machine as RexHostId, context),
	};
}

/** Rex host `machine`'s connection: its host, ready to use, and its end. */
async function connectHost(
	relays: Reference<typeof RexRelays>,
	store: Reference<typeof RexStore>,
	machine: RexHostId,
	context: Context,
): Promise<MachineConnection> {
	let connection: Connection | undefined;
	try {
		const target = await relays.target({ machine }, BACKGROUND_CONTEXT);
		connection = new Connection({ transport: rexTransport(target.port) });
		const info = await connection.info(context.abortSignal);
		const platform: MachinePlatform = info.os === "windows" ? "windows" : "posix";
		const uploads = remoteUploadsDir(info);
		const env = new RemoteExecutionEnv({ connection, id: filesOf(machine), cwd: ROOT });
		// The account's home as the host spells it (`$HOME` can name it through a link), once per connect.
		const placed = await placedFolder(env, info.home, context);
		if (!placed.ok) throw placed.error;
		const home: FolderPath = placed.value;
		const http = connectionFetch(connection);
		const host: MachineHost = {
			env,
			hidden: [],
			platform,
			home,
			uploads,
			terminals: keptTerminals(connection),
			fetch: http.fetch,
		};
		const opened = connection;
		await store.report({ thing: machine, problem: null }, context);
		return {
			host,
			close: () => {
				http.close();
				opened.close();
			},
		};
	} catch (error) {
		connection?.close();
		await Promise.resolve(store.report({ thing: machine, problem: problemOf(error) }, context)).catch(() => {});
		throw error;
	}
}

/** What went wrong, in the plugin's plain words and the failing command's own. */
function problemOf(error: unknown): Problem {
	const details = error instanceof Error ? error.message : String(error);
	return { message: messages.message("connectFailed"), details };
}
