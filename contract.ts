// The Rex host kind (`aranw.rex.host`): a machine reached through a Rex server (`rex -S <host>`), implementing the
// machine interface (`pi.environments.machine`). People and agents at Editor make one where they may; Edit gives the
// host's label and the last problem connecting. Data only: every facet imports it.

import { editor, type IdOf, method, nul, obj, Problem, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { messages } from "./messages.ts";
import { rexPlugin } from "./plugin.ts";

/** A Rex host's label: what `rex hosts` lists, such as `headcode-rex`. */
export const RexHostLabel = str({ min: 1, max: 256 });

/** What a make hands over: the Rex host's label. */
export const RexHostInput = obj({ host: RexHostLabel });

/** What a make hands over (see `RexHostInput`). */
export type RexHostInput = Static<typeof RexHostInput>;

/**
 * A Rex host: a machine on which a Rex server runs, reached from this Pi through the `rex` command (`-S <host>`).
 * Implements the machine interface, so it has the machines' See, Use and Work here and is picked like any other
 * machine. Edit gives the host's label and the last problem connecting.
 */
export const RexHost = rexPlugin.thing("host", {
	implements: Machine,
	version: 1,
	make: { atLeast: editor },
	state: {
		host: RexHostLabel,
		problem: union([Problem, nul()]),
	},
	methods: {
		/** Changes the host's label; the connection starts over. */
		setHost: method(obj({ host: RexHostLabel }), nul()),
		/** Connects again: drops the kept connection so the next use connects anew. */
		reconnect: method(obj({}), nul()),
	},
	ticks: {
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["host", "problem", "setHost", "reconnect"],
			atLeast: editor,
		},
	},
	input: RexHostInput,
});

/** A Rex host's id. */
export type RexHostId = IdOf<typeof RexHost>;

/** A Rex host's id, at the wire. */
export const RexHostId = str<RexHostId>({ min: 1, max: 200 });
