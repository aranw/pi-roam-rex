// The rex plugin on the server: the Rex host kind (`aranw.rex.host`) over its store, the relay manager, workers'
// targets, and the machine connector (`MachineHosts`).

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { rexConnector } from "./connector.ts";
import { RexRelays } from "./own.ts";
import { rexPlugin } from "./plugin.ts";
import { serveRelays } from "./relays.ts";
import { serveRexHost } from "./rex-host.ts";
import { RexStore, serveStore } from "./store.ts";
import { serveTargets } from "./targets.ts";

export default defineFacet((host) => {
	serveStore(host);
	serveRelays(host);
	serveRexHost(host);
	serveTargets(host);
	contribute(host, rexPlugin.id("connector"), (object) => {
		object.contribute(MachineHosts, rexConnector(object.get(RexRelays, {}), object.get(RexStore, {})));
	});
});
