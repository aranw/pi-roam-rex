// Rex on this machine's Settings part, for Edit: what it is for, the last problem connecting and Try again. One
// column, desktop and phone alike. Read only, or without Edit: the note and the problem only.

import { Button, Stack, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	RowHeading,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMessages,
	useMessageText,
} from "@earendil-works/pi-roam/v1/web";
import type { RexLocal } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads of Rex on this machine: the last problem. */
export const LOCAL_READ = ["problem"] as const;

/** The Settings part: see the file's head. */
export function RexLocalSettings({ held, readOnly }: ThingSettingsProps<typeof RexLocal, typeof LOCAL_READ>) {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const edit = readOnly ? undefined : held.can.edit;
	const reconnecting = useAction(held);
	const { problem } = held.data;
	return (
		<Stack align="stretch" data-rex-local-settings gap="small">
			<Stack align="stretch" gap="xxSmall">
				<RowHeading>{t("localTitle")}</RowHeading>
				<Text>{t("localNote")}</Text>
			</Stack>
			{problem === null ? null : (
				<Stack align="stretch" data-rex-local-problem-section gap="xxSmall">
					<RowHeading>{t("problemTitle")}</RowHeading>
					<Text data-rex-local-problem>{text(problem.message)}</Text>
					<RowNote data={{ "data-rex-local-problem-details": "" }}>{problem.details}</RowNote>
				</Stack>
			)}
			{edit === undefined ? null : (
				<Stack align="start" gap="xSmall">
					<Button
						data-rex-local-reconnect
						hierarchy="secondary"
						onClick={() => void reconnecting.run((ctx) => edit.reconnect({}, ctx))}
						pending={reconnecting.pending}
					>
						{t("reconnect")}
					</Button>
					<ErrorLine text={reconnecting.error} />
				</Stack>
			)}
		</Stack>
	);
}
