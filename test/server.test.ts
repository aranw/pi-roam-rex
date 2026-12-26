// The Rex host kind on the server: making one takes its label and stores it with a relay port picked for it. Holding
// the object needs the environments plugin's registries, which the kind's own test host doesn't serve; the machine end
// to end is tried against a real Rex host.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { RexHost } from "../contract.ts";
import { rexPlugin } from "../plugin.ts";
import rexServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof RexHost>;
beforeEach(async () => {
	k = await kindServer({ name: rexPlugin.name, root: ROOT, server: rexServer }, RexHost, context);
});
afterEach(() => k.close());

it("makes a Rex host from its label", async () => {
	const host = await k.thingIn(k.pi, "panther", { host: "panther-piccolo.example" });
	assert.equal(typeof host, "string");
	assert.ok(host.length > 0);
});

it("refuses a Rex host without a label", async () => {
	await assert.rejects(k.thingIn(k.pi, "nameless", { host: "" }));
});
