// The Rex host's make form, as the label under the make step's frame (`MakeProps`). One field, the host's label in
// Rex: the frame is told the trimmed label once there is one, or a line saying it is missing; disabled while the
// frame makes the host (`blocked`).

import { Field, Input, Stack } from "@earendil-works/elanor-react";
import { type MakeProps, useMakeState, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { RexHostInput } from "./contract.ts";
import { messages } from "./messages.ts";

/** The form: see the file's head. */
export function RexHostMake({ onState, prefill, blocked }: MakeProps<RexHostInput>) {
	const { t } = useMessages(messages);
	const [host, setHost] = useState(prefill?.host ?? "");
	const trimmed = host.trim();
	useMakeState(
		onState,
		() =>
			trimmed === ""
				? { kind: "missing", line: t("hostRequired"), name: trimmed }
				: { kind: "ready", input: { host: trimmed }, name: trimmed },
		[trimmed, t],
	);
	return (
		<Stack align="stretch" data-rex-make gap="small">
			<Field.Root>
				<Field.Label>{t("host")}</Field.Label>
				<Input
					autoComplete="off"
					data-rex-host-input
					disabled={blocked}
					onValueChange={(next: string) => setHost(next)}
					placeholder={t("hostPlaceholder")}
					value={host}
				/>
				<Field.Description>{t("hostHint")}</Field.Description>
			</Field.Root>
		</Stack>
	);
}
