// The Rex host kind on the server (`thingServer`): its object over the store, live under Edit, and its hooks. A make
// writes the host's configuration (its label and the port its relay listens on there, picked here). Edit changes the
// label; Try again drops the kept connection so the next use connects anew.

import { randomInt } from "node:crypto";
import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { machineGone, machineStatus, reconnectMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { RexHost, type RexHostId, RexLocal } from "./contract.ts";
import { RexStore } from "./store.ts";

/**
 * Serves Rex on this machine (`aranw.rex.local`) on `host`: seeded once per Pi like This device. Its configuration is
 * the same stored shape as a Rex host's, with an empty host label (the local `rex` command) and its own relay port.
 */
export function serveRexLocal(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, RexLocal, {
		implement: ({ thing, self }) => {
			const store = self.get(RexStore, {});
			const problem = store.problems.at(thing as unknown as RexHostId);
			return {
				status: machineStatus(self, thing),
				problem: () => self.derive([problem], ([last]) => last.problem),
				reconnect: async (_args, ctx) => {
					await reconnectMachine(thing, ctx);
					return null;
				},
			};
		},
		making: async ({ thing }, ctx) => {
			const store = await ctx.get(RexStore, {});
			// The store keys both Rex machine kinds by their thing's id.
			const id = thing as unknown as RexHostId;
			await store.set({ thing: id, config: { host: "", port: randomInt(42_000, 60_000) } }, ctx);
		},
		deleted: async (thing, ctx) => {
			await machineGone(thing, ctx);
			await (await ctx.get(RexStore, {})).clear({ thing: thing as unknown as RexHostId }, ctx);
		},
	});
}

/** Serves the Rex host kind on `host`. */
export function serveRexHost(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, RexHost, {
		implement: ({ thing, self }) => {
			const store = self.get(RexStore, {});
			// Pinned for this object: loaded before it goes live, kept while it lives.
			const config = store.configs.at(thing);
			const problem = store.problems.at(thing);
			return {
				status: machineStatus(self, thing),
				host: () => self.derive([config], ([stored]) => stored.host),
				problem: () => self.derive([problem], ([last]) => last.problem),
				setHost: async ({ host: label }, ctx) => {
					const port = config.value.port;
					await store.set({ thing, config: { host: label, port } }, ctx);
					await reconnectMachine(thing, ctx);
					return null;
				},
				reconnect: async (_args, ctx) => {
					await reconnectMachine(thing, ctx);
					return null;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			const store = await ctx.get(RexStore, {});
			// A relay port on the Rex host, in the range IANA leaves for dynamic use.
			await store.set({ thing, config: { host: input.host.trim(), port: randomInt(42_000, 60_000) } }, ctx);
		},
		deleted: async (thing, ctx) => {
			await machineGone(thing, ctx);
			await (await ctx.get(RexStore, {})).clear({ thing }, ctx);
		},
	});
}
