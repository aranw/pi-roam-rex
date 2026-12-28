// The rex plugin on the server: the Rex host kind (`aranw.rex.host`) over its store, the relay manager, workers'
// targets, the machine connector (`MachineHosts`), the Rex tools' switches (`aranw.rex.tools`) and the agents' Rex
// tools' object (`RexTools`, in `tools-object.ts`).

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { rexConnector } from "./connector.ts";
import { REX_SWITCHES, RexHost, RexLocal, RexToolsKind } from "./contract.ts";
import { serveRexForwards } from "./machine-forwards.ts";
import { RexRelays } from "./own.ts";
import { RexPlacement } from "./placement.ts";
import { rexPlugin } from "./plugin.ts";
import { serveRelays } from "./relays.ts";
import { serveRexHost, serveRexLocal } from "./rex-host.ts";
import { serveRexRunner } from "./runner.ts";
import { RexStore, serveStore } from "./store.ts";
import { serveTargets } from "./targets.ts";
import { serveRexTools } from "./tools-object.ts";

/**
 * The Rex tools' switches, a value per thing (`switchesValue`). Version 2: the three forward tools added their names to
 * the schema's literals; a version 1 value is already valid and migrates as it is.
 */
export const RexSwitches = rexPlugin.thingValue(RexToolsKind, "switches", {
	...switchesValue(REX_SWITCHES),
	version: 2,
	migrate: (old) => old as string[],
});

export default defineFacet((host) => {
	const placement = new RexPlacement();
	serveToolSwitches(host, RexToolsKind, REX_SWITCHES, RexSwitches);
	serveRexTools(host, placement);
	serveStore(host);
	serveRelays(host, placement);
	serveRexHost(host);
	serveRexLocal(host);
	serveTargets(host);
	serveRexRunner(host, placement);
	// The pi.ports carrier for both Rex machine kinds (its own ownership records and follower polling).
	contribute(host, rexPlugin.id("machine-forwards"), (object) => serveRexForwards(object));
	// One connector per object: the machines registry takes one contribution from each.
	for (const kind of [RexHost.name, RexLocal.name] as const) {
		contribute(host, rexPlugin.id(`connector-${kind.slice("aranw.rex.".length)}`), (object) => {
			object.contribute(MachineHosts, rexConnector(object.get(RexRelays, {}), object.get(RexStore, {}), kind));
		});
	}
});
