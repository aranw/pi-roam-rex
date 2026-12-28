// The Rex tools' switches value (`aranw.rex.switches`) moved to version 2 when `new_forward`, `open_forward` and
// `share_forward` added their names to its schema (the forward tools, commit "Add persistent Rex forwards"). A store
// written at version 1 with the 14 older tools' names opens under the new declaration and reads back the switches the
// person had turned off: the test writes the old value with the version 1 declaration, closes the store and opens it
// with `server.ts`'s.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	arr,
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type Facet,
	type Host,
	oneOf,
	openStore,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import { MANAGE } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { RexToolsKind } from "../contract.ts";
import { rexPlugin } from "../plugin.ts";
import { RexSwitches } from "../server.ts";

/** The switches `REX_SWITCHES` held at version 1, before the three forward tools. */
const OLD_SWITCHES = [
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
	"close_forward",
] as const;

/** The switches value as version 1 declared it (kept only here, to write what a version 1 store holds). */
const OldSwitches = rexPlugin.thingValue(RexToolsKind, "switches", {
	version: 1,
	schema: arr(oneOf(...OLD_SWITCHES, MANAGE)),
	empty: [],
});

/** A thing's id as the value's key: any thing id (`aranw.rex.tools`' seeded thing in a real Pi). */
const THING = "01a2bcdd-b8ce-7260-9ce7-80522b0796a5" as ThingId;

/** The switches the person had turned off in the old store. */
const OFF = ["capture", "close_forward", MANAGE];

/** A stored document as the value's owner holds it: `{ value }` (`makeValues` in the runtime). */
type Stored = { value: string[] };

/** The keyed document handle `self.document` gives the owner. */
type Values = {
	get(key: ThingId, ctx: unknown): Promise<Stored | undefined>;
	retire(key: ThingId, ctx: unknown): Promise<unknown>;
};

/** The transaction `self.tx` hands its callback. */
type Tx = {
	draft(values: Values, key: ThingId): Promise<Stored>;
};

/** The Chord `Self` of the owner's object, as far as the test uses it. */
type OwnerSelf = {
	document(definition: unknown): Values;
	tx<R>(work: (tx: Tx) => Promise<R>, ctx: unknown): Promise<R>;
};

/**
 * A value's owner as `serveThingValue` (not exported from `/v1`) serves it: its keyed document, its first write and
 * its retirement. The contract comes from the declaration, so the host is told its implementation is one.
 */
function serveOwner(owner: (typeof RexSwitches)["~owner"]): Facet<PiRoamPrincipal> {
	return defineFacet((host) => {
		const { Store, Values: definition } = owner;
		const implementation = (_params: object, self: OwnerSelf) => {
			const values = self.document(definition);
			return {
				values,
				start: ({ thing, value }: { thing: ThingId; value: string[] }, ctx: unknown) =>
					self.tx(async (tx) => {
						const stored = await tx.draft(values, thing);
						stored.value = value;
						return null;
					}, ctx),
				retire: async ({ thing }: { thing: ThingId }, ctx: unknown) => {
					await values.retire(thing, ctx);
					return null;
				},
			};
		};
		host.serve(Store as never, implementation as never);
	});
}

/** Opens the store at `path` with `facet` loaded, for `work`; closed after it. */
async function on(
	path: string,
	facet: Facet<PiRoamPrincipal>,
	work: (host: Host<PiRoamPrincipal>) => Promise<void>,
): Promise<void> {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		await host.load([{ name: "aranw.rex.switches-test", facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

it("opens a version 1 switches value under the version 2 declaration, its off switches kept", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-roam-rex-switches-"));
	try {
		const path = join(dir, "store.db");
		const old = OldSwitches["~owner"];
		await on(path, serveOwner(old), async (host) => {
			const ref = await host.get(old.Store, {}, context);
			await ref.start({ thing: THING, value: OFF }, context);
		});
		const now = RexSwitches["~owner"];
		await on(path, serveOwner(now), async (host) => {
			const ref = await host.get(now.Store, {}, context);
			const stored = await ref.values.get(THING, context);
			assert.deepEqual(stored?.value, OFF);
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
