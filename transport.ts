// A pi-env connection's byte stream to a Rex host, through the server's local forward: plain TCP to 127.0.0.1:`port`,
// opened with the pi-env session `token` on its first line. Only Node and types, so the server's connector and a
// session's worker alike use it.

import { connect } from "node:net";
import type { Transport, TransportEvents } from "@earendil-works/pi-roam/v1/worker";

/** A byte stream to the pi-env daemon behind the forward on `port`, for the pi-env session `token`. */
export function rexTransport(
	port: number,
): (token: string, events: TransportEvents, signal: AbortSignal) => Promise<Transport> {
	return (token, events, signal) =>
		new Promise((resolve, reject) => {
			const socket = connect(port, "127.0.0.1");
			let open = false;
			let ended = false;
			const end = (reason: string) => {
				if (ended) return;
				ended = true;
				events.end(reason);
			};
			const transport: Transport = {
				write: (data) => {
					socket.write(data);
				},
				close: () => {
					socket.end();
				},
			};
			socket.setNoDelay(true);
			socket.on("connect", () => {
				socket.write(`${token}\n`);
				open = true;
				resolve(transport);
			});
			socket.on("data", (chunk: Buffer) => {
				if (open) events.data(chunk);
			});
			socket.on("error", (error) => {
				if (open) end(`The connection to the Rex host's relay failed: ${error.message}`);
				else reject(new Error(`aranw.rex: the local forward is not reachable: ${error.message}`));
			});
			socket.on("close", () => {
				if (open) end("The connection to the Rex host's relay closed");
				else reject(new Error("aranw.rex: the local forward closed the connection"));
			});
			signal.addEventListener("abort", () => {
				socket.destroy();
			});
		});
}
