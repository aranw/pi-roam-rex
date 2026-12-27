// The Rex host on the page: the kind's title and icon (a machine), its Make step and Settings part, the Rex tools
// kind's page (`switchesPage`: one switch per agent tool, in Settings), and the plugin's texts. A machine has no view
// of its own.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, ComputerIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { REX_SWITCHES, RexHost, RexLocal, RexToolsKind } from "./contract.ts";
import { RexHostMake } from "./host-make.tsx";
import { HOST_READ, RexHostSettings } from "./host-settings.tsx";
import { LOCAL_READ, RexLocalSettings } from "./local-settings.tsx";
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
	thingPage(self, RexLocal, {
		title: messages.message("localTitle"),
		icon: ComputerIcon,
		views: [],
		configuration: true,
		settings: { component: RexLocalSettings, read: LOCAL_READ },
	});
	switchesPage(self, RexToolsKind, {
		makeRow: CheckRow,
		title: messages.message("toolsKindTitle"),
		icon: ComputerIcon,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		switches: REX_SWITCHES,
		labels: {
			hosts: { label: messages.message("toolHosts"), heading: messages.message("toolsLookHeading") },
			sessions: { label: messages.message("toolSessions") },
			session: { label: messages.message("toolSession") },
			block: { label: messages.message("toolBlock") },
			capture: { label: messages.message("toolCapture") },
			forwards: { label: messages.message("toolForwards") },
			new_session: { label: messages.message("toolNewSession"), heading: messages.message("toolsActHeading") },
			run: { label: messages.message("toolRun") },
			send: { label: messages.message("toolSend") },
			close: { label: messages.message("toolClose") },
			rename: { label: messages.message("toolRename") },
			copy_to_host: { label: messages.message("toolCopyToHost") },
			copy_from_host: { label: messages.message("toolCopyFromHost") },
			new_forward: { label: messages.message("toolNewForward") },
			open_forward: { label: messages.message("toolOpenForward") },
			share_forward: { label: messages.message("toolShareForward") },
			close_forward: { label: messages.message("toolCloseForward") },
		},
	});
	self.contribute(Translations, messages.translations);
});
