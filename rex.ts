// The server's and the workers' way to the `rex` command on this device: run it, collect its answer, time it out.

import { spawn } from "node:child_process";

/** What a `rex` command answered. */
export type RexResult = {
	/** Exit code 0. */
	readonly ok: boolean;
	/** Its exit code, `null` when it was signalled or never started. */
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
	/** Why it never started or was stopped (none: it ran to its end). */
	readonly error?: string;
};

/** The rex program: `REX_BIN` of the server's environment, else `rex` on its PATH. */
export function rexBin(): string {
	return process.env.REX_BIN !== undefined && process.env.REX_BIN !== "" ? process.env.REX_BIN : "rex";
}

/** Runs `rex` with `args`; `timeoutMs` (default 20 s) and `signal` end it. */
export function rex(
	args: readonly string[],
	options: { timeoutMs?: number; signal?: AbortSignal; input?: string } = {},
): Promise<RexResult> {
	return new Promise((resolve) => {
		let stdout = "";
		let stderr = "";
		let settled = false;
		let timedOut = false;
		const finish = (result: RexResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			resolve(result);
		};
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(rexBin(), [...args], { stdio: ["pipe", "pipe", "pipe"] });
		} catch (error) {
			resolve({
				ok: false,
				code: null,
				stdout,
				stderr,
				error: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, options.timeoutMs ?? 20_000);
		const onAbort = () => child.kill("SIGKILL");
		options.signal?.addEventListener("abort", onAbort, { once: true });
		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr?.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", (error) => {
			finish({ ok: false, code: null, stdout, stderr, error: error.message });
		});
		child.on("close", (code, signal) => {
			const error = timedOut
				? `rex ${args.join(" ")} took longer than ${options.timeoutMs ?? 20_000} ms`
				: signal !== null
					? `rex ${args.join(" ")} was stopped (${signal})`
					: undefined;
			finish({ ok: code === 0 && !timedOut, code, stdout, stderr, ...(error === undefined ? {} : { error }) });
		});
		if (options.input !== undefined) child.stdin?.end(options.input);
		else child.stdin?.end();
	});
}

/** Runs `rex -S <host> ...` against the Rex host labelled `host`; `""` is the Rex server on this machine. */
export function rexOn(
	host: string,
	args: readonly string[],
	options: { timeoutMs?: number; signal?: AbortSignal; input?: string } = {},
): Promise<RexResult> {
	return rex(host === "" ? [...args] : ["-S", host, ...args], options);
}

/** Parses `rex`'s stdout as JSON; throws with `what` and the first of stderr. */
export function parseRexJson<T>(result: RexResult, what: string): T {
	if (!result.ok) {
		throw new Error(`${what}: ${result.error ?? (result.stderr.trim() || `rex exited with ${result.code}`)}`);
	}
	try {
		return JSON.parse(result.stdout) as T;
	} catch {
		throw new Error(`${what}: rex answered something that is not JSON: ${result.stdout.slice(0, 200)}`);
	}
}
