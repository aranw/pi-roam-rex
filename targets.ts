// `RexTargets { workspace, machine }` on the server: a session's worker's way to a Rex host it works on. Admitted for
// the session's agent only, live, while the machine rule lets it Work there. It answers the server's local forward
// port, never a secret.

import {
	type Admission,
	type AdmitSelf,
	allow,
	constant,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, givesTo } from "@earendil-works/pi-roam/v1/server";
import { machineAvailable } from "@earendil-works/pi-roam/v1/server/environments";
import { RexHost, type RexHostId, RexLocal } from "./contract.ts";
import { messages } from "./messages.ts";
import { RexRelays, RexTargets } from "./own.ts";

/** Serves `RexTargets` on `host`. */
export function serveTargets(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		RexTargets,
		({ machine }, principal, _admitted, self) => {
			const relays = self.get(RexRelays, {});
			const session = principal.kind === "worker" ? principal.session : undefined;
			return {
				target: (ctx) =>
					session === undefined ? relays.target({ machine }, ctx) : relays.workerTarget({ machine, session }, ctx),
			};
		},
		{ admit: admitWorking },
	);
}

/** The denial of a caller that is no agent with Work on the Rex host there. */
const NOT_WORKING: Admission<never> = deny(
	"aranw.rex: not an agent working on this Rex host here",
	messages.message("notAgent"),
);

/** An admitted agent's admission: one value, so an unchanged one re-admits nobody. */
const WORKING: Admission<Record<string, never>> = allow({});

/** `RexTargets`' admission: an agent whose answer on `machine` in `workspace` is a Rex host's with Work, live. */
function admitWorking(
	{ workspace, machine }: { readonly workspace: WorkspaceId; readonly machine: RexHostId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "agent") return constant(NOT_WORKING);
	const answers = givesTo(self, workspace, caller);
	return self.derive([answers], ([answers]) => {
		// `machine` is the caller's text: an inherited property of the answers object is no answer.
		const answer = Object.hasOwn(answers, machine) ? answers[machine] : undefined;
		const rex = answer?.kind === RexHost.name || answer?.kind === RexLocal.name;
		return rex && machineAvailable(caller, answer) ? WORKING : NOT_WORKING;
	});
}
