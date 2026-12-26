// The Rex host on the page: the kind's title and icon (a machine), its Make step and Settings part, and the plugin's
// texts. A machine has no view of its own.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { RexHost } from "./contract.ts";
import { RexHostMake } from "./host-make.tsx";
import { HOST_READ, RexHostSettings } from "./host-settings.tsx";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, RexHost, {
		title: messages.message("kindTitle"),
		icon: ComputerIcon,
		views: [],
		configuration: true,
		make: { component: RexHostMake },
		settings: { component: RexHostSettings, read: HOST_READ },
	});
	self.contribute(Translations, messages.translations);
});
