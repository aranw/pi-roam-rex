// The rex plugin on a session's worker: the Rex host kind and its `MachineEnvs` entry, for the agent's tools on a Rex
// host (each environment, program and request asks the server for the host's forward port first, `RexTargets`,
// admitted while the session's agent has Work there, then runs on the worker's own pi-env connection through the
// server's forward and the relay on the host, which the entry's object owns and closes at its end), and the agents'
// Rex tools (`aranw__rex__tools__*`, `agent-tools.ts`) through the nearest Rex tools thing in effect, each while its
// switch is on (`switchedTools`), with the kind's own make, config and switch (`switchesTools`).

import type { KindName } from "@earendil-works/pi-roam/v1";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import {
	Connection,
	chord,
	connectionFetch,
	openProcess,
	RemoteExecutionEnv,
	remoteUploadsDir,
} from "@earendil-works/pi-roam/v1/worker";
import { type MachineEnvironment, MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import {
	HarnessPlugins,
	SessionSettings,
	switchedTools,
	switchesTools,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { REX_TOOLS_DESCRIPTION, REX_TOOLS_INSTRUCTIONS, rexTools } from "./agent-tools.ts";
import { REX_SWITCHES, RexHost, type RexHostId, RexLocal, RexToolsKind } from "./contract.ts";
import { RexTargets, RexTools } from "./own.ts";
import { rexPlugin } from "./plugin.ts";
import { cachedWhere, rexAwarenessExtension } from "./rex-aware.ts";
import { WorkerConnections } from "./worker-connections.ts";

export default defineFacet((host, self) => {
	thingHarness(self, RexHost);
	thingHarness(self, RexLocal);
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
		// Both Rex machine kinds reach their machine the same way: the Rex relay (this server's forward to it, or
		// the relay's own port when the worker itself runs on that machine).
		const entry = (kind: KindName): MachineEnvironment => ({
			kind,
			// The machine part asks a kind's entry only for machines of its kind.
			env: (machine, workspace, location, context) =>
				connections.value.env(machine as RexHostId, workspace, location, context),
			process: (machine, workspace, location, options, context) =>
				connections.value.process(machine as RexHostId, workspace, location, options, context),
			fetch: (machine, workspace, input, init, context) =>
				connections.value.fetch(machine as RexHostId, workspace, input, init, context),
			uploads: async (machine, workspace, context) =>
				remoteUploadsDir(await connections.value.info(machine as RexHostId, workspace, context)),
		});
		part.contribute(MachineEnvs, [entry(RexHost.name), entry(RexLocal.name)]);
	});
	// The awareness extension every conversation gets: the `rex` section naming its worker's own Rex pane (only while
	// the server's placement says the worker runs on Rex) and the OSC 7501 status reports the pane's terminal shows.
	contribute(host, rexPlugin.id("awareness"), (part) => {
		const settings = part.registry(SessionSettings);
		const where = cachedWhere((context) => chord(async (ctx) => (await ctx.get(RexTools, {})).where(ctx), context));
		part.contribute(HarnessPlugins, [rexAwarenessExtension({ settings, where })]);
	});
	// The agents' Rex tools, through the Rex tools thing in effect, each while its switch is on; the kind's own make,
	// config and switch while `manage` is.
	switchedTools(self, RexToolsKind, rexTools());
	switchesTools(self, RexToolsKind, {
		description: REX_TOOLS_DESCRIPTION,
		instructions: REX_TOOLS_INSTRUCTIONS,
		names: REX_SWITCHES,
		seed: "Rex",
	});
});
