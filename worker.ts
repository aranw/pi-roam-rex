// The rex plugin on a session's worker: the Rex host kind and its `MachineEnvs` entry, for the agent's tools on a Rex
// host. Each environment, program and request asks the server for the host's forward port first (`RexTargets`, admitted
// while the session's agent has Work there), then runs on the worker's own pi-env connection through the server's
// forward and the relay on the host, which the entry's object owns and closes at its end.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import {
	Connection,
	chord,
	connectionFetch,
	openProcess,
	RemoteExecutionEnv,
	remoteUploadsDir,
} from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { RexHost, type RexHostId } from "./contract.ts";
import { RexTargets } from "./own.ts";
import { rexPlugin } from "./plugin.ts";
import { WorkerConnections } from "./worker-connections.ts";

export default defineFacet((host, self) => {
	thingHarness(self, RexHost);
	contribute(host, rexPlugin.id("envs"), (part) => {
		const connections = part.open(
			async () =>
				new WorkerConnections({
					lookup: (machine, workspace, context) =>
						chord(async (ctx) => (await ctx.get(RexTargets, { workspace, machine })).target(ctx), context),
					Connection,
					RemoteExecutionEnv,
					openProcess,
					connectionFetch,
				}),
			(opened) => opened.close(),
		);
		part.contribute(MachineEnvs, [
			{
				kind: RexHost.name,
				// The machine part asks a kind's entry only for machines of its kind.
				env: (machine, workspace, location, context) =>
					connections.value.env(machine as RexHostId, workspace, location, context),
				process: (machine, workspace, location, options, context) =>
					connections.value.process(machine as RexHostId, workspace, location, options, context),
				fetch: (machine, workspace, input, init, context) =>
					connections.value.fetch(machine as RexHostId, workspace, input, init, context),
				uploads: async (machine, workspace, context) =>
					remoteUploadsDir(await connections.value.info(machine as RexHostId, workspace, context)),
			},
		]);
	});
});
