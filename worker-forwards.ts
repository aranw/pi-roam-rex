// The reverse Rex forwards that carry remote workers' tunnel connections home. A worker on a remote Rex host dials a
// Unix socket in its own `~/.local/share/pi-roam-rex/worker.sock`; one `rex forward new -R` per host, alive while the
// plugin lives, listens there and carries each connection to the server's tunnel listener on this machine. This
// machine's own Rex needs none: its workers reach the listener directly.

import { type ChildProcess, spawn } from "node:child_process";
import { HOST_DIR } from "./own.ts";
import { rexBin, rexOn } from "./rex.ts";

/** One host's forward: the process, and its last diagnostic lines. */
type Forward = { readonly child: ChildProcess; log: string };

/** Stops a forward: interrupted, so it closes its blocks; killed if it lingers. */
function stopForward(child: ChildProcess): void {
	if (child.exitCode !== null || child.signalCode !== null) return;
	child.kill("SIGINT");
	const timer = setTimeout(() => {
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
	}, 1500);
	timer.unref?.();
}

/** The reverse forwards of the workers' tunnels, one per remote Rex host. */
export class WorkerForwards {
	readonly #forwards = new Map<string, Forward>();
	#closed = false;

	/**
	 * Makes sure a forward from `host`'s `~/.local/share/pi-roam-rex/worker.sock` to this machine's `port` runs.
	 * An orphaned forward of the plugin's session (one an earlier plugin life left behind, still holding the socket)
	 * is closed first, or the new one cannot listen there.
	 */
	async ensure(host: string, session: string, port: number): Promise<void> {
		if (this.#closed || host === "") return;
		const existing = this.#forwards.get(host);
		if (existing !== undefined && existing.child.exitCode === null && existing.child.signalCode === null) return;
		if (existing !== undefined) stopForward(existing.child);
		// Best effort: there is nothing to close when the plugin never left one behind.
		await rexOn(host, ["forward", "close", "--orphaned", "-s", session], { timeoutMs: 10_000 });
		const child = spawn(
			rexBin(),
			["-S", host, "forward", "new", "-s", session, "-R", `~/${HOST_DIR}/worker.sock:127.0.0.1:${port}`, "-v"],
			{ stdio: ["ignore", "ignore", "pipe"] },
		);
		const entry: Forward = { child, log: "" };
		this.#forwards.set(host, entry);
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk: string) => {
			entry.log = (entry.log + chunk).slice(-4000);
		});
		child.on("error", (error) => {
			entry.log = `${entry.log}\n${error.message}`.slice(-4000);
		});
	}

	/** The last diagnostic lines of `host`'s forward, for a failed start's message. */
	logOf(host: string): string {
		return this.#forwards.get(host)?.log.trim() ?? "";
	}

	/** Ends every forward. */
	close(): void {
		this.#closed = true;
		for (const entry of this.#forwards.values()) stopForward(entry.child);
		this.#forwards.clear();
	}
}
