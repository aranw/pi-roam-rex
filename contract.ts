// The Rex machine kinds: a Rex host (`aranw.rex.host`), reached through a Rex server (`rex -S <host>`), and Rex on
// this machine (`aranw.rex.local`), the local Rex server. Both implement the machine interface
// (`pi.environments.machine`). A session located on either runs its worker in a Rex session there (see runner.ts).
// People and agents at Editor make a Rex host where they may; Edit gives the host's label and the last problem
// connecting. Rex on this machine is seeded once per Pi, like This device. Also the agents' Rex tools kind
// (`aranw.rex.tools`, one switch per tool, seeded in Pi): whether a session's agents get the tools (`aranw__rex__tools__*`
// from `agent-tools.ts`). Data only: every facet imports it.

import { editor, type IdOf, method, nul, obj, Problem, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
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

/**
 * Rex on this machine: the local Rex server, as a machine. A session located here runs its worker in a Rex session
 * on this machine, as one located on a Rex host runs it on that host. Seeded once per Pi (like This device); Edit
 * gives the last problem connecting and Try again.
 */
export const RexLocal = rexPlugin.thing("local", {
	implements: Machine,
	version: 1,
	seed: { name: "Rex (this machine)", input: {} },
	input: obj({}),
	state: {
		problem: union([Problem, nul()]),
	},
	methods: {
		/** Connects again: drops the kept connection so the next use connects anew. */
		reconnect: method(obj({}), nul()),
	},
	ticks: {
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["problem", "reconnect"],
			atLeast: editor,
		},
	},
});

/** A Rex host's id. */
export type RexHostId = IdOf<typeof RexHost>;

/** Rex on this machine's id. */
export type RexLocalId = IdOf<typeof RexLocal>;

/** A Rex machine's id: a Rex host's, or Rex on this machine's. */
export type RexMachineId = RexHostId | RexLocalId;

/** A Rex host's id, at the wire. */
export const RexHostId = str<RexHostId>({ min: 1, max: 200 });

/**
 * The agents' Rex tools' switches, in the order Settings shows them (each the last part of its tool's name:
 * `aranw__rex__tools__hosts` is `hosts`). Read tools first, then the tools that act on Rex.
 */
export const REX_SWITCHES = [
	"hosts",
	"sessions",
	"session",
	"block",
	"capture",
	"forwards",
	"new_session",
	"run",
	"send",
	"close",
	"rename",
	"copy_to_host",
	"copy_from_host",
	"new_forward",
	"open_forward",
	"share_forward",
	"close_forward",
] as const;

/** A Rex tools switch (see `REX_SWITCHES`). */
export type RexSwitch = (typeof REX_SWITCHES)[number];

/**
 * The Rex tools (`aranw.rex.tools`): one switch per tool, seeded in Pi with every tool on; Use (the agents') gives the
 * agents the tools switched on, under the namespace `aranw__rex__tools`.
 */
export const RexToolsKind = rexPlugin.thing("tools", toolSwitches(REX_SWITCHES, "Rex"));

/** A Rex tools thing's id. */
export type RexToolsId = IdOf<typeof RexToolsKind>;
