// The Rex hosts' store (`aranw.rex.store`): each host's own data, one document per host keyed by its id, and its last
// connection problem (in memory only). Read by key, never listed. It checks no caller: the host kind's hooks write and
// clear a host, the connector reports problems.

import {
	type FacetHost,
	keyed,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	Problem,
	type Static,
	union,
} from "@earendil-works/pi-roam/v1";
import { RexHostId } from "./contract.ts";
import { RexHostConfig } from "./own.ts";
import { rexPlugin } from "./plugin.ts";

/** A host's last connection problem: `null` when its last connection worked. */
const ProblemValue = obj({ problem: union([Problem, nul()]) });

/** Every Rex host's configuration, by its id; absent until made (`at` answers a blank host). */
const Configs = rexPlugin.document("configs", {
	schema: RexHostConfig,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ host: "", port: 0 }),
	// Each write replaces the whole value: only the latest is kept, and a load replays nothing.
	checkpointWhen: () => true,
});

/** Each host's last connection problem, in memory. */
const Problems = rexPlugin.document("problems", {
	schema: ProblemValue,
	version: 1,
	keyed: true,
	initial: () => ({ problem: null }),
});

/** The Rex hosts' data and its writes. */
export const RexStore = rexPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** Host `key`'s configuration: `at` answers a blank host until it is made. */
		configs: keyed(RexHostConfig),
		/** Host `key`'s last connection problem. */
		problems: keyed(ProblemValue),
		/** Host `thing`'s configuration now. */
		config: method(obj({ thing: RexHostId }), RexHostConfig),
		/** Writes host `thing`'s configuration. */
		set: method(obj({ thing: RexHostId, config: RexHostConfig })),
		/** Records host `thing`'s last connection problem (`null`: it worked). */
		report: method(obj({ thing: RexHostId, problem: union([Problem, nul()]) })),
		/** Removes host `thing`'s configuration and problem. Safe to repeat. */
		clear: method(obj({ thing: RexHostId })),
	},
});

/** Serves `RexStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(RexStore, (_params, self) => {
		const configs = self.document(Configs);
		const problems = self.document(Problems);
		return {
			configs,
			problems,
			config: async ({ thing }, ctx) =>
				(await configs.get(thing, ctx)) ?? ({ host: "", port: 0 } as Static<typeof RexHostConfig>),
			set: async ({ thing, config }, ctx) => {
				await configs.change(
					thing,
					(draft) => {
						draft.host = config.host;
						draft.port = config.port;
					},
					ctx,
				);
				return null;
			},
			report: async ({ thing, problem }, ctx) => {
				await problems.change(
					thing,
					(draft) => {
						draft.problem = problem;
					},
					ctx,
				);
				return null;
			},
			clear: async ({ thing }, ctx) => {
				await configs.retire(thing, ctx);
				await problems.retire(thing, ctx);
				return null;
			},
		};
	});
}
