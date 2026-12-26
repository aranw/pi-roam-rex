// The server's side of the tunnel a session's worker uses when it runs in a Rex session. A worker's launcher on the
// Rex target connects to this server's loopback listener (directly on this machine, through the reverse Rex forward
// for a remote host), names the one-time token the runner made for the start, and from then on carries framed
// messages: the worker's link messages as binary frames, the runner's control messages as JSON frames
// (`worker-host.mjs` on the other end). The token is a line of its own before the frames begin.

import { createServer, type Server, type Socket } from "node:net";

/** One frame from a launcher: `0` a control message (JSON), `1` a link message (bytes). */
export type TunnelFrame =
	| { readonly type: "control"; readonly message: unknown }
	| { readonly type: "binary"; readonly bytes: Uint8Array };

/** An accepted tunnel connection to one launcher. */
export class TunnelConnection {
	readonly #socket: Socket;
	#buffer: Buffer;
	#control: ((message: unknown) => void) | undefined;
	#binary: ((bytes: Uint8Array) => void) | undefined;
	readonly #closed: (() => void)[] = [];
	#done = false;

	/** `leftover` is what came after the token line, already bytes of the first frames. */
	constructor(socket: Socket, leftover: Buffer) {
		this.#socket = socket;
		this.#buffer = leftover;
		socket.on("data", (chunk: Buffer) => this.#receive(chunk));
		socket.on("error", () => this.#shut());
		socket.on("close", () => this.#shut());
		if (leftover.length > 0) queueMicrotask(() => this.#drain());
	}

	/** Whether the connection is closed. */
	get closed(): boolean {
		return this.#done;
	}

	/** Sets who takes control frames (one at a time: the worker's). */
	onControl(handler: (message: unknown) => void): void {
		this.#control = handler;
		this.#drain();
	}

	/** Sets who takes link bytes (one at a time: the link's). */
	onBinary(handler: (bytes: Uint8Array) => void): void {
		this.#binary = handler;
		this.#drain();
	}

	/** Runs `listener` once when the connection closed, by either end. */
	onClose(listener: () => void): void {
		if (this.#done) listener();
		else this.#closed.push(listener);
	}

	/** Sends one control message as a JSON frame. */
	sendControl(message: unknown): void {
		this.#send(0, Buffer.from(JSON.stringify(message), "utf8"));
	}

	/** Sends one link message as a binary frame. */
	sendBinary(bytes: Uint8Array): void {
		this.#send(1, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
	}

	/** Closes the connection now (the launcher lets its worker go when it sees that). */
	destroy(): void {
		this.#shut();
		this.#socket.destroy();
	}

	#send(type: 0 | 1, payload: Buffer): void {
		if (this.#done || this.#socket.destroyed) return;
		const header = Buffer.alloc(5);
		header[0] = type;
		header.writeUInt32BE(payload.length, 1);
		this.#socket.write(header);
		this.#socket.write(payload);
	}

	#receive(chunk: Buffer): void {
		this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
		this.#drain();
	}

	#drain(): void {
		while (!this.#done && this.#buffer.length >= 5) {
			const type = this.#buffer[0];
			if ((type === 0 && this.#control === undefined) || (type === 1 && this.#binary === undefined)) return;
			const length = this.#buffer.readUInt32BE(1);
			if (this.#buffer.length < 5 + length) return;
			const payload = this.#buffer.subarray(5, 5 + length);
			this.#buffer = this.#buffer.subarray(5 + length);
			if (type === 0) {
				let parsed: unknown;
				try {
					parsed = JSON.parse(payload.toString("utf8"));
				} catch {
					continue;
				}
				this.#control?.(parsed);
			} else if (type === 1) {
				this.#binary?.(new Uint8Array(payload));
			}
		}
	}

	#shut(): void {
		if (this.#done) return;
		this.#done = true;
		for (const listener of this.#closed.splice(0)) listener();
	}
}

/** One start waiting for its launcher to connect with its token. */
type Waiting = {
	readonly resolve: (connection: TunnelConnection) => void;
	readonly reject: (error: Error) => void;
	readonly timer: ReturnType<typeof setTimeout>;
	readonly onAbort: () => void;
	readonly signal: AbortSignal | undefined;
};

/**
 * The server's loopback listener for workers running in Rex sessions. Listening starts lazily at the first worker; one
 * port for every start, each told apart by its token in the connection's first line.
 */
export class WorkerTunnels {
	#server: Server | undefined;
	#listening: Promise<number> | undefined;
	#port = 0;
	readonly #waiting = new Map<string, Waiting>();
	#closed = false;

	/** The port the listener is on, listening first when it is not yet. */
	async port(): Promise<number> {
		if (this.#closed) throw new Error("aranw.rex: the worker tunnel listener closed");
		if (this.#listening === undefined) {
			this.#listening = new Promise<number>((resolve, reject) => {
				const server = createServer((socket) => this.#accept(socket));
				this.#server = server;
				server.once("error", reject);
				server.listen(0, "127.0.0.1", () => {
					const address = server.address();
					const port = typeof address === "object" && address !== null ? address.port : 0;
					this.#port = port;
					resolve(port);
				});
			});
		}
		return this.#listening;
	}

	/**
	 * Waits for the launcher holding `token` to connect: resolves with its connection, rejects when `timeoutMs` passes,
	 * `signal` aborts, or the listener closed.
	 */
	async expect(token: string, timeoutMs: number, signal?: AbortSignal): Promise<TunnelConnection> {
		await this.port();
		if (signal?.aborted === true) throw new Error("aranw.rex: the start was cancelled");
		return new Promise<TunnelConnection>((resolve, reject) => {
			const settle = () => {
				this.#waiting.delete(token);
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
			};
			const onAbort = () => {
				settle();
				reject(new Error("aranw.rex: the start was cancelled"));
			};
			const timer = setTimeout(() => {
				settle();
				reject(new Error(`aranw.rex: the worker did not connect within ${Math.round(timeoutMs / 1000)} s`));
			}, timeoutMs);
			signal?.addEventListener("abort", onAbort, { once: true });
			this.#waiting.set(token, {
				resolve: (connection) => {
					settle();
					resolve(connection);
				},
				reject: (error) => {
					settle();
					reject(error);
				},
				timer,
				onAbort,
				signal,
			});
		});
	}

	/** Closes the listener; any start waiting is refused. */
	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		for (const waiting of [...this.#waiting.values()]) {
			waiting.reject(new Error("aranw.rex: the worker tunnel listener closed"));
		}
		this.#waiting.clear();
		this.#server?.close();
		this.#server = undefined;
	}

	/** A launcher connected: its first line names the token it was given for the start. */
	#accept(socket: Socket): void {
		socket.setNoDelay(true);
		let raw: Buffer = Buffer.alloc(0);
		const onData = (chunk: Buffer) => {
			raw = raw.length === 0 ? chunk : Buffer.concat([raw, chunk]);
			const newline = raw.indexOf(0x0a);
			if (newline === -1) {
				if (raw.length > 256) refuse();
				return;
			}
			const token = raw.subarray(0, newline).toString("latin1").trim();
			const leftover = raw.subarray(newline + 1);
			socket.removeListener("data", onData);
			socket.removeListener("error", onError);
			const waiting = /^[0-9a-f]{16,128}$/.test(token) ? this.#waiting.get(token) : undefined;
			if (waiting === undefined) {
				socket.destroy();
				return;
			}
			waiting.resolve(new TunnelConnection(socket, leftover));
		};
		const onError = () => socket.destroy();
		socket.on("data", onData);
		socket.on("error", onError);
		const refuse = () => {
			socket.removeListener("data", onData);
			socket.destroy();
		};
	}
}

/** A `Link` over one tunnel connection's binary frames, for `TellingLink` to wrap. */
export function tunnelLink(connection: TunnelConnection): {
	send(message: Uint8Array): void;
	onMessage(listener: (message: Uint8Array) => void): void;
	close(): void;
	onClose(listener: () => void): void;
} {
	const messages: Uint8Array[] = [];
	let listener: ((message: Uint8Array) => void) | undefined;
	let closed = false;
	connection.onBinary((bytes) => {
		if (closed) return;
		if (listener === undefined) messages.push(bytes);
		else listener(bytes);
	});
	connection.onClose(() => {
		closed = true;
	});
	return {
		send: (message) => connection.sendBinary(message),
		onMessage: (onMessage) => {
			listener = onMessage;
			for (const message of messages.splice(0)) onMessage(message);
		},
		close: () => {
			if (closed) return;
			connection.destroy();
		},
		onClose: (onClose) => {
			if (closed) onClose();
			else connection.onClose(onClose);
		},
	};
}
