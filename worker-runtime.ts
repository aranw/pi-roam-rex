// What a Rex target needs to run a session's worker: Pi Roam's own worker entry, the launcher that carries its link
// (`worker-host.mjs`), and a Node of the same version on a remote host. On this machine all three are here already
// (the server's own Node and Pi's runtime folder). On a remote host the plugin keeps a copy in
// `~/.local/share/pi-roam-rex/worker`, put there once per runtime: a tarball of the worker entry with the launcher is
// copied with `rex cp`, and Node is fetched from nodejs.org there when that version is not there yet. A marker file
// names what is installed, so a later Pi version puts its own.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { pluginFile } from "@earendil-works/chord/plugins";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { HOST_DIR } from "./own.ts";
import { parseRexJson, rexOn } from "./rex.ts";
import { exitInRexBlock, hostName, rexHome } from "./rex-blocks.ts";

const execFileAsync = promisify(execFile);

/** Where the worker's things are on a Rex target, and what runs it. */
export type WorkerRuntime = {
	/** The home folder on the target (`~` there), absolute. */
	readonly home: string;
	/** The Node program that runs the launcher and the worker. */
	readonly node: string;
	/** Pi Roam's worker entry (`dist/worker.js`) on the target. */
	readonly entry: string;
	/** The launcher (`worker-host.mjs`) on the target. */
	readonly launcher: string;
	/** The folder below the target's home where the plugin keeps its things. */
	readonly hostDir: string;
};

/** How a worker reaches the server's tunnel listener from its target. */
export type TunnelDial =
	| { readonly kind: "tcp"; readonly port: number }
	| { readonly kind: "unix"; readonly path: string };

/**
 * How a Node release is named for a target, where its archive comes from and how it is compressed. Linux x64 takes
 * the unofficial glibc-217 build: official linux-x64 binaries want `libatomic.so.1`, which server distros such as
 * Rocky do not always have, and this one carries what it needs.
 */
type NodeBuild = {
	readonly platform: string;
	readonly folder: string;
	readonly archive: string;
	readonly origin: string;
	readonly tarFlag: string;
};

/** The Node build `system`/`arch` (Rex's `linux_amd64` spelling) takes, when there is one. */
function nodeBuild(system: string, arch: "amd64" | "arm64", version: string): NodeBuild | undefined {
	const cpu = arch === "amd64" ? "x64" : "arm64";
	const official = "https://nodejs.org/dist";
	const unofficial = "https://unofficial-builds.nodejs.org/download/release";
	if (system === "linux" && cpu === "x64") {
		const folder = `node-v${version}-linux-x64-glibc-217`;
		return { platform: "linux-x64", folder, archive: `${folder}.tar.xz`, origin: unofficial, tarFlag: "xJ" };
	}
	if (system === "linux") {
		const folder = `node-v${version}-linux-${cpu}`;
		return { platform: `linux-${cpu}`, folder, archive: `${folder}.tar.xz`, origin: official, tarFlag: "xJ" };
	}
	if (system === "darwin") {
		const folder = `node-v${version}-darwin-${cpu}`;
		return { platform: `darwin-${cpu}`, folder, archive: `${folder}.tar.gz`, origin: official, tarFlag: "xz" };
	}
	return undefined;
}

/** A Rex target's platform as Rex names it (`linux_amd64`). */
async function rexPlatform(host: string): Promise<string> {
	const version = await rexOn(host, ["api", "call", "server.version"], { timeoutMs: 15_000 });
	const { platform } = parseRexJson<{ platform?: string }>(version, `reading ${hostName(host)}'s platform`);
	return platform ?? "";
}

/** Bumped when the archive's shape changes, so hosts take a fresh copy. */
const ARCHIVE_REVISION = "3";

/** The identity of the worker runtime the server runs now: anything that would make an old copy on a host wrong. */
async function runtimeId(runtime: ServerRuntime, launcher: Buffer): Promise<string> {
	const entry = runtime.worker.entry;
	let version = "";
	let commit = "";
	let entrySize = 0;
	let entryTime = 0;
	try {
		version =
			(JSON.parse(await readFile(join(dirname(entry), "..", "package.json"), "utf8")) as { version?: string })
				.version ?? "";
	} catch {
		// no package.json beside it: its own bytes will have to do
	}
	try {
		const build = JSON.parse(await readFile(join(dirname(entry), "..", "build.json"), "utf8")) as { commit?: string };
		commit = build.commit ?? "";
	} catch {
		// a checkout's install has no build.json
	}
	try {
		const info = await stat(entry);
		entrySize = info.size;
		entryTime = Math.floor(info.mtimeMs);
	} catch {
		// missing: the start's own error will say so
	}
	const hash = createHash("sha256");
	hash.update(
		["rex-worker-runtime", ARCHIVE_REVISION, version, commit, process.versions.node, entrySize, entryTime].join("\n"),
	);
	hash.update(launcher);
	hash.update(JSON.stringify(runtime.worker.execArgv));
	return hash.digest("hex").slice(0, 20);
}

/** The tar archive of the worker runtime, made once per identity in the server's cache. */
async function archiveOf(runtime: ServerRuntime, id: string, launcher: Buffer): Promise<string> {
	const cache = join(runtime.cacheDir, "rex-worker");
	const destination = join(cache, `${id}.tgz`);
	try {
		await stat(destination);
		return destination;
	} catch {
		// not made yet
	}
	const staging = join(cache, `stage-${id}`);
	const pkg = join(dirname(runtime.worker.entry), "..");
	// Pi Roam's node_modules beside the package: the manifests of the packages it names by path at load.
	const modules = join(pkg, "..", "..");
	await rm(staging, { recursive: true, force: true });
	await mkdir(join(staging, "dist"), { recursive: true });
	await writeFile(join(staging, "worker-host.mjs"), launcher);
	await cp(join(pkg, "package.json"), join(staging, "package.json"));
	await cp(runtime.worker.entry, join(staging, "dist", "worker.js"));
	for (const extra of ["codemode-worker.js", "chunks"]) {
		await cp(join(dirname(runtime.worker.entry), extra), join(staging, "dist", extra), { recursive: true });
	}
	// The worker's only outside package, where this Pi's runtime has it.
	try {
		await cp(join(pkg, "node_modules", "ws"), join(staging, "node_modules", "ws"), { recursive: true });
	} catch {
		// none: the worker's build needs none
	}
	// Code mode runs scripts in QuickJS (its worker thread loads this package's wasm by name).
	for (const extra of ["quickjs-wasi"]) {
		try {
			await cp(join(modules, extra), join(staging, "node_modules", extra), { recursive: true });
		} catch {
			// this install keeps it elsewhere: code mode on the target will say so
		}
	}
	// At load Pi Roam's worker names the paths of its sibling packages (docs, types): their manifests must be found.
	for (const name of ["chord", "pi-durable", "pi-ai"]) {
		try {
			const from = join(modules, "@earendil-works", name, "package.json");
			await mkdir(join(staging, "node_modules", "@earendil-works", name), { recursive: true });
			await cp(from, join(staging, "node_modules", "@earendil-works", name, "package.json"));
		} catch {
			// not laid out as a runtime install (a checkout's node_modules): the worker's own load will say if it needs it
		}
	}
	await mkdir(cache, { recursive: true });
	// No macOS extended attributes or AppleDouble files in an archive another machine unpacks with GNU tar.
	await execFileAsync("tar", ["-czf", destination, "-C", staging, "."], {
		env: { ...process.env, COPYFILE_DISABLE: "1" },
	});
	await rm(staging, { recursive: true, force: true });
	return destination;
}

/**
 * The worker runtimes of the Rex targets, by host (`""` this machine): where Node, Pi Roam's worker entry and the
 * launcher are there, ready to run a worker.
 */
export class WorkerRuntimes {
	readonly #runtime: () => ServerRuntime;
	readonly #launcherFile: string;
	readonly #homes = new Map<string, string>();
	readonly #ready = new Map<string, WorkerRuntime>();

	/** `launcherFile` is this plugin's `worker-host.mjs` (given, so a test can name the file too). */
	constructor(runtime: () => ServerRuntime, launcherFile: string = pluginFile("worker-host.mjs")) {
		this.#runtime = runtime;
		this.#launcherFile = launcherFile;
	}

	/** The runtime on Rex target `host` (`""`: this machine), put there first when it is remote and not there yet. */
	async ensure(host: string, session: string): Promise<WorkerRuntime> {
		const runtime = this.#runtime();
		if (host === "") return this.#local(runtime);
		const known = this.#ready.get(host);
		if (known !== undefined) return known;
		const launcher = await readFile(this.#launcherFile);
		const id = await runtimeId(runtime, launcher);
		const home = await this.#home(host);
		const worker = `${home}/${HOST_DIR}/worker`;
		const marker = `${worker}/RUNTIME_ID`;
		const check = await exitInRexBlock(host, session, "pi-roam-rex-worker-check", [
			"/bin/sh",
			"-c",
			`test "$(cat '${marker}' 2>/dev/null)" = '${id}'`,
		]);
		if (check.code !== 0) await this.#deploy(host, session, runtime, id, launcher, home);
		const node = `${worker}/node-${process.versions.node}/bin/node`;
		const result: WorkerRuntime = {
			home,
			node,
			entry: `${worker}/dist/worker.js`,
			launcher: `${worker}/worker-host.mjs`,
			hostDir: `${home}/${HOST_DIR}`,
		};
		this.#ready.set(host, result);
		return result;
	}

	/** This machine's runtime: the server's own Node and Pi's installed worker entry. */
	#local(runtime: ServerRuntime): WorkerRuntime {
		const home = homedir();
		return {
			home,
			node: process.execPath,
			entry: runtime.worker.entry,
			launcher: this.#launcherFile,
			hostDir: `${home}/${HOST_DIR}`,
		};
	}

	/** The target's home folder, asked once for the plugin's life. */
	async #home(host: string): Promise<string> {
		const known = this.#homes.get(host);
		if (known !== undefined) return known;
		const home = await rexHome(host);
		this.#homes.set(host, home);
		return home;
	}

	/** Puts the runtime and a Node of the right version on `host`, in `~/.local/share/pi-roam-rex/worker`. */
	async #deploy(
		host: string,
		session: string,
		runtime: ServerRuntime,
		id: string,
		launcher: Buffer,
		home: string,
	): Promise<void> {
		const platform = await rexPlatform(host);
		const match = /^(linux|darwin)_(amd64|arm64)$/.exec(platform);
		if (match === null) {
			throw new Error(
				`this Rex host runs ${platform || "an unknown system"}: only linux and macOS on amd64 or arm64 are supported so far`,
			);
		}
		const build = nodeBuild(match[1] ?? "", (match[2] as "amd64" | "arm64") ?? "amd64", process.versions.node);
		if (build === undefined) throw new Error(`this Rex host runs an unsupported system (${platform})`);
		const archive = await archiveOf(runtime, id, launcher);
		const copied = await rexOn(host, ["cp", "-s", session, archive, `:${HOST_DIR}/worker-runtime.tgz`], {
			timeoutMs: 180_000,
		});
		if (!copied.ok) {
			throw new Error(
				`copying the worker runtime to ${hostName(host)} failed: ${copied.error ?? (copied.stderr.trim() || `rex exited with ${copied.code}`)}`,
			);
		}
		const version = process.versions.node;
		const dest = `${home}/${HOST_DIR}`;
		const script = [
			"set -e",
			`W="${dest}/worker"`,
			`mkdir -p "$W" "${dest}/workers" "${dest}/cache/v8"`,
			`tar -xzf "${dest}/worker-runtime.tgz" -C "$W"`,
			`rm -f "${dest}/worker-runtime.tgz"`,
			`if ! "$W/node-${version}/bin/node" --version >/dev/null 2>&1; then`,
			`  rm -rf "$W/node-${version}"; mkdir -p "$W/node-${version}/bin"`,
			`  curl -fsSL "${build.origin}/v${version}/${build.archive}" | tar -x${build.tarFlag} --strip-components=2 -C "$W/node-${version}/bin" "${build.folder}/bin/node"`,
			"fi",
			`printf "%s" "${id}" > "$W/RUNTIME_ID"`,
		].join("\n");
		const ran = await exitInRexBlock(host, session, "pi-roam-rex-worker-deploy", ["/bin/sh", "-c", script], 300_000);
		if (ran.code !== 0) {
			throw new Error(
				`putting the worker runtime on ${hostName(host)} failed (exit ${ran.code ?? "unknown"}): needs curl and tar there, and a network that reaches nodejs.org`,
			);
		}
	}
}

/** The command a Rex block runs to start a worker: the target's Node and launcher, the tunnel to dial and the token. */
export function workerCommand(
	target: WorkerRuntime,
	runtime: ServerRuntime,
	dial: TunnelDial,
	token: string,
	execArgv: readonly string[] = runtime.worker.execArgv,
): string[] {
	const command = [
		target.node,
		target.launcher,
		"--entry",
		target.entry,
		...(dial.kind === "tcp" ? ["--tcp", `127.0.0.1:${dial.port}`] : ["--unix", dial.path]),
		"--token",
		token,
	];
	// The flag's value starts with a dash, so it is given with `=` (parseArgs would take it for an option).
	for (const arg of execArgv) command.push(`--exec-arg=${arg}`);
	return command;
}
