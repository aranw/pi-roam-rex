// The pi.ports forward carrier for both Rex machine kinds (`ForwardCarriers`, from `@earendil-works/pi-roam/v1/server/ports`):
// a Rex machine's ports are forwarded with `rex [-S host] forward open --url-only 127.0.0.1:<port>`, detached on This
// device as a tunnel block in the plugin's `pi-roam-rex` session there. Its listener is on This device's loopback
// (`http://localhost:<listen port>`), so `url` is a loopback address usable only on the Pi's machine; there is no
// public link (`publicUrl` is always null and `setPublic` is refused). Only forwards this carrier opened are listed,
// mapped and closed: ownership is kept in the persisted `forward-owners` document by the ports plugin's `[a-z0-9]{1,24}`
// id, so relay, worker-tunnel and raw agent-tool forwards are never touched. Reading lists `rex forward ls --json`;
// following polls while someone follows and emits only changed values.

import { randomInt } from "node:crypto";
import {
	BACKGROUND_CONTEXT,
	ChordError,
	type Context,
	type FollowAttachment,
	type FollowObserver,
	int,
	invalid,
	type KeyedHandle,
	type KindName,
	nul,
	obj,
	type PiRoamPrincipal,
	type Reference,
	type Static,
	type StoreSelf,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type Forward, type ForwardId, type MachineForwards, Opened } from "@earendil-works/pi-roam/v1/ports";
import {
	type ForwardCarrier,
	ForwardCarriers,
	type ForwardOpen,
	type ForwardPublic,
} from "@earendil-works/pi-roam/v1/server/ports";
import { RexHost, type RexHostId, RexLocal } from "./contract.ts";
import { closeForwardRows, listForwards, runDetachedForward } from "./forwards.ts";
import { messages } from "./messages.ts";
import { rexPlugin } from "./plugin.ts";
import { rexOn } from "./rex.ts";
import { ensureRexSession, hostName } from "./rex-blocks.ts";
import { forwardListenPort, type RawForward } from "./rex-parse.ts";
import { RexStore } from "./store.ts";

/** How often a followed machine's forwards are read again (`follow`). */
const FOLLOW_POLL_MS = 4_000;

/** One forward this Pi opened through pi.ports on a Rex machine, by its ports-plugin id. */
const OwnedForward = obj({
	forward: str(),
	machine: str(),
	host: str(),
	session: str(),
	rexForward: str(),
	port: int(),
	name: str(),
	opened: union([Opened, nul()]),
	listener: str(),
	url: str(),
});

/** One owned forward (see `OwnedForward`). */
type OwnedForward = Static<typeof OwnedForward>;

/** The persisted ownership records: one per forward pi.ports opened on a Rex machine, keyed by its ForwardId. */
const OwnedForwards = rexPlugin.document("forward-owners", {
	schema: OwnedForward,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({
		forward: "",
		machine: "",
		host: "",
		session: "",
		rexForward: "",
		port: 0,
		name: "",
		opened: null,
		listener: "",
		url: "",
	}),
	checkpointWhen: () => true,
});

/** The id alphabet pi.ports requires: lowercase letters and digits. */
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const ID_LENGTH = 10;

/** A new ports ForwardId not among `taken`. */
function newForwardId(taken: ReadonlySet<string>): string {
	for (;;) {
		let id = "";
		for (let at = 0; at < ID_LENGTH; at++) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
		if (!taken.has(id)) return id;
	}
}

/** Every ownership record now. */
async function ownedRecords(owned: KeyedHandle<OwnedForward>, context: Context): Promise<OwnedForward[]> {
	const rows: OwnedForward[] = [];
	for await (const key of owned.keys(context)) {
		const row = await owned.get(key, context);
		if (row !== undefined && row.forward !== "") rows.push(row);
	}
	return rows;
}

/** A forward as the ports plugin sees it from its ownership record and Rex's row. */
function forwardOf(record: OwnedForward, row: RawForward): Forward {
	const listenPort = forwardListenPort(row.listen);
	const url = row.state === "active" ? (listenPort === undefined ? record.url : `http://localhost:${listenPort}`) : "";
	return {
		forward: record.forward as ForwardId,
		port: record.port,
		name: record.name,
		public: false,
		opened: record.opened,
		url: url === "" ? null : url,
		publicUrl: null,
	};
}

/** Whether two problems are the same. */
function sameProblem(
	a: { message: { namespace: string; key: string; params: readonly unknown[] }; details: string },
	b: typeof a,
): boolean {
	return (
		a.details === b.details &&
		a.message.namespace === b.message.namespace &&
		a.message.key === b.message.key &&
		a.message.params.length === b.message.params.length &&
		a.message.params.every((param, at) => param === b.message.params[at])
	);
}

/** Whether two statuses are the same. */
function sameStatus(a: MachineForwards["status"], b: MachineForwards["status"]): boolean {
	if (a.kind !== b.kind) return false;
	if (a.kind === "unavailable" && b.kind === "unavailable") return sameProblem(a.problem, b.problem);
	return true;
}

/** Whether two forward lists are the same, field for field. */
function sameForwards(a: readonly Forward[], b: readonly Forward[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((forward, at) => {
		const other = b[at]!;
		return JSON.stringify(forward) === JSON.stringify(other);
	});
}

/** A followed machine: its forwards now, its followers, and the poll timer while one follows. */
type Followed = {
	readonly kind: KindName;
	value: MachineForwards;
	readonly observers: Set<FollowObserver<unknown>>;
	context: Context;
	failed: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

/** The Rex machines' forward carriers and their followers. */
class RexMachineForwards {
	readonly #store: Reference<typeof RexStore>;
	readonly #owned: KeyedHandle<OwnedForward>;
	readonly #followed = new Map<MachineId, Followed>();
	readonly #starting = new Map<MachineId, Promise<Followed>>();

	constructor(store: Reference<typeof RexStore>, owned: KeyedHandle<OwnedForward>) {
		this.#store = store;
		this.#owned = owned;
	}

	/** The carrier for machine kind `kind`. */
	carrier(kind: KindName): ForwardCarrier {
		return {
			kind,
			follow: (machine, observer, context) => this.#follow(kind, machine, observer, context),
			read: (machine, context) => this.#readFor(kind, machine, context),
			open: (machine, request, context) => this.#openFor(kind, machine, request, context),
			setPublic: (machine, request, context) => this.#setPublicFor(kind, machine, request, context),
			close: (machine, forward, context) => this.#closeFor(kind, machine, forward, context),
		};
	}

	/** Reads machine `machine`'s forwards now; failures become an unavailable status, never a throw. */
	async #readFor(_kind: KindName, machine: MachineId, context: Context): Promise<MachineForwards> {
		try {
			const config = await this.#store.config({ thing: machine as unknown as RexHostId }, context);
			if (config.port <= 0) {
				return {
					status: {
						kind: "unavailable",
						problem: {
							message: messages.message("forwardsUnavailable"),
							details: "this Rex machine has no configuration",
						},
					},
					forwards: [],
				};
			}
			const listed = await listForwards(config.host);
			const rows = new Map(listed.forwards.map((row) => [row.forward, row]));
			const owned = (await ownedRecords(this.#owned, context)).filter((record) => record.machine === machine);
			owned.sort((a, b) =>
				a.port !== b.port ? a.port - b.port : a.forward < b.forward ? -1 : a.forward > b.forward ? 1 : 0,
			);
			const forwards: Forward[] = [];
			for (const record of owned) {
				const row = rows.get(record.rexForward);
				if (row !== undefined) forwards.push(forwardOf(record, row));
			}
			return { status: { kind: "ready" }, forwards };
		} catch (error) {
			const details = error instanceof Error ? error.message : String(error);
			return {
				status: { kind: "unavailable", problem: { message: messages.message("forwardsUnavailable"), details } },
				forwards: [],
			};
		}
	}

	/** Attaches `observer` to machine `machine`'s forwards, refreshed now and then polled while followed. */
	async #follow(
		kind: KindName,
		machine: MachineId,
		observer: FollowObserver<unknown>,
		context: Context,
	): Promise<FollowAttachment<MachineForwards>> {
		let entry = this.#followed.get(machine);
		if (entry === undefined) {
			let starting = this.#starting.get(machine);
			if (starting === undefined) {
				const made = this.#readFor(kind, machine, context).then((value) => {
					let current = this.#followed.get(machine);
					if (current === undefined) {
						current = { kind, value, observers: new Set(), context, failed: false };
						this.#followed.set(machine, current);
					}
					return current;
				});
				starting = made;
				this.#starting.set(machine, starting);
				void made.finally(() => {
					if (this.#starting.get(machine) === starting) this.#starting.delete(machine);
				});
			}
			entry = await starting;
		}
		const kept = entry;
		kept.observers.add(observer);
		kept.context = context;
		this.#schedule(machine, kept);
		return {
			value: kept.value,
			detach: () => {
				kept.observers.delete(observer);
				if (kept.observers.size === 0 && this.#followed.get(machine) === kept) {
					if (kept.timer !== undefined) clearTimeout(kept.timer);
					kept.timer = undefined;
					this.#followed.delete(machine);
				}
			},
		};
	}

	/** Schedules the next poll for `entry` while someone follows it. */
	#schedule(machine: MachineId, entry: Followed): void {
		if (entry.observers.size === 0 || entry.timer !== undefined) return;
		if (entry.context.abortSignal?.aborted === true) return;
		const timer = setTimeout(() => {
			entry.timer = undefined;
			void this.#poll(machine, entry);
		}, FOLLOW_POLL_MS);
		timer.unref?.();
		entry.timer = timer;
	}

	/** Polls `entry`'s machine and tells its followers only when the value changed. */
	async #poll(machine: MachineId, entry: Followed): Promise<void> {
		if (entry.observers.size === 0) return;
		if (entry.context.abortSignal?.aborted === true) return;
		const next = await this.#readFor(entry.kind, machine, entry.context);
		if (entry.observers.size === 0) return;
		const changed =
			entry.failed ||
			!sameStatus(entry.value.status, next.status) ||
			!sameForwards(entry.value.forwards, next.forwards);
		entry.failed = false;
		if (changed) {
			entry.value = next;
			for (const observer of entry.observers) {
				observer.advance({ kind: "value", value: next, ops: [["r", next]], retired: false }, BACKGROUND_CONTEXT);
			}
		}
		this.#schedule(machine, entry);
	}

	/** Re-reads machine `machine` and tells its followers now (after an open or close). */
	async #refresh(machine: MachineId, context: Context): Promise<void> {
		const entry = this.#followed.get(machine);
		if (entry === undefined) return;
		const next = await this.#readFor(entry.kind, machine, context);
		if (entry.observers.size === 0) return;
		const changed =
			entry.failed ||
			!sameStatus(entry.value.status, next.status) ||
			!sameForwards(entry.value.forwards, next.forwards);
		entry.failed = false;
		if (changed) {
			entry.value = next;
			for (const observer of entry.observers) {
				observer.advance({ kind: "value", value: next, ops: [["r", next]], retired: false }, BACKGROUND_CONTEXT);
			}
		}
	}

	/** Writes ownership record `record`. */
	async #write(record: OwnedForward, context: Context): Promise<void> {
		await this.#owned.change(
			record.forward,
			(draft) => {
				draft.forward = record.forward;
				draft.machine = record.machine;
				draft.host = record.host;
				draft.session = record.session;
				draft.rexForward = record.rexForward;
				draft.port = record.port;
				draft.name = record.name;
				draft.opened = record.opened;
				draft.listener = record.listener;
				draft.url = record.url;
			},
			context,
		);
	}

	/** Opens (or reopens) port `request.port` of machine `machine` through a detached `rex forward open`. */
	async #openFor(_kind: KindName, machine: MachineId, request: ForwardOpen, context: Context): Promise<Forward> {
		const config = await this.#store.config({ thing: machine as unknown as RexHostId }, context);
		if (config.port <= 0) {
			throw new ChordError({ code: "unavailable", message: "rex: this Rex machine has no configuration" });
		}
		if (request.public === true) {
			throw invalid("args", "rex: Rex forwards can't be made public: they listen only on this Pi's loopback", {
				message: messages.message("forwardsNotPublic"),
			});
		}
		const host = config.host;
		const mine = (await ownedRecords(this.#owned, context)).filter((record) => record.machine === machine);
		const found = mine.find((record) => record.port === request.port);
		const name = request.name === undefined ? (found?.name ?? "") : request.name;
		const forwardId = found?.forward ?? newForwardId(new Set(mine.map((record) => record.forward)));
		const opened = found?.opened ?? request.opened;
		if (found !== undefined) {
			let rows: RawForward[] | undefined;
			try {
				rows = (await listForwards(host)).forwards;
			} catch {
				rows = undefined;
			}
			const row = rows?.find((each) => each.forward === found.rexForward);
			if (row !== undefined && row.state === "active") {
				const kept: OwnedForward = { ...found, name, opened };
				if (kept.name !== found.name || kept.opened !== found.opened) await this.#write(kept, context);
				await this.#refresh(machine, context);
				const listenPort = forwardListenPort(row.listen);
				const url = listenPort === undefined ? kept.url : `http://localhost:${listenPort}`;
				return forwardOf({ ...kept, url }, row);
			}
			// A block left behind (orphaned or away) cannot be trusted: close it if still listed, then open fresh.
			if (row !== undefined) await closeForwardRows(host, [row]);
		}
		const sessionId = await ensureRexSession(host);
		const before = await listForwards(host, sessionId);
		const target = `127.0.0.1:${request.port}`;
		const result = await runDetachedForward({
			host,
			session: sessionId,
			args: ["forward", "open", "-s", sessionId, "--bind", "127.0.0.1", "--url-only", target],
			kind: "open",
			beforeIds: new Set(before.forwards.map((row) => row.forward)),
			expectedCount: 1,
			target,
			what: `opening a forward of port ${request.port} on ${hostName(host)}`,
			onTimeout: "cleanup",
			signal: context.abortSignal,
		});
		const rexForward = result.ids[0];
		const row = result.forwards.find((each) => each.forward === rexForward);
		if (result.status !== "ready" || rexForward === undefined || row === undefined) {
			throw new ChordError({ code: "unavailable", message: "rex: the forward did not become ready" });
		}
		const listenPort = forwardListenPort(row.listen);
		const url = result.urls[0] ?? (listenPort === undefined ? "" : `http://localhost:${listenPort}`);
		const record: OwnedForward = {
			forward: forwardId,
			machine,
			host,
			session: sessionId,
			rexForward,
			port: request.port,
			name,
			opened,
			listener: row.listen,
			url,
		};
		await this.#write(record, context);
		await this.#refresh(machine, context);
		return forwardOf(record, row);
	}

	/** Making a Rex forward public is refused: there is no public address layer for it. */
	async #setPublicFor(
		_kind: KindName,
		_machine: MachineId,
		_request: ForwardPublic,
		_context: Context,
	): Promise<Forward> {
		throw invalid("args", "rex: Rex forwards can't be made public: they listen only on this Pi's loopback", {
			message: messages.message("forwardsNotPublic"),
		});
	}

	/** Closes forward `forward` of machine `machine` if this Pi owns it; a forward already gone is no problem. */
	async #closeFor(_kind: KindName, machine: MachineId, forward: ForwardId, context: Context): Promise<void> {
		const record = await this.#owned.get(forward, context);
		if (record === undefined || record.forward === "" || record.machine !== machine) return;
		let rows: RawForward[] | undefined;
		try {
			rows = (await listForwards(record.host)).forwards;
		} catch {
			rows = undefined;
		}
		const row = rows?.find((each) => each.forward === record.rexForward);
		if (rows === undefined || row !== undefined) {
			const sessionId = row?.session ?? record.session;
			const result = await rexOn(record.host, ["forward", "close", "-s", sessionId, record.rexForward], {
				timeoutMs: 15_000,
			});
			if (!result.ok) {
				const detail =
					result.error ??
					(result.stderr.trim() || result.stdout.trim().slice(0, 300) || `rex exited with ${result.code}`);
				if (!/not found/i.test(detail)) {
					throw new ChordError({
						code: "unavailable",
						message: `rex: closing forward ${record.rexForward} on ${hostName(record.host)}: ${detail}`,
					});
				}
			}
		}
		await this.#owned.retire(forward, context);
		await this.#refresh(machine, context);
	}
}

/** Contributes the Rex machine kinds' forward carriers from `object` (its own, for the plugin's life). */
export function serveRexForwards(object: StoreSelf<PiRoamPrincipal>): void {
	const store = object.get(RexStore, {});
	const owned = object.document(OwnedForwards);
	const carriers = new RexMachineForwards(store, owned);
	object.contribute(ForwardCarriers, [carriers.carrier(RexHost.name), carriers.carrier(RexLocal.name)]);
}
