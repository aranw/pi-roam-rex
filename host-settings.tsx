// The Rex host's Settings part, for Edit. One column, desktop and phone alike. The host's label as it is saved; the
// last problem connecting, its plain words and details; Try again (reconnect) and changing the label for an editor
// (never where the part is read only). Read only, or without Edit: values only, nothing to press.

import { Button, Form, Stack, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	InputRow,
	RowHeading,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMessages,
	useMessageText,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { RexHost } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads of the host: its label and the last problem. */
export const HOST_READ = ["host", "problem"] as const;

/** The Settings part: see the file's head. */
export function RexHostSettings({ held, readOnly }: ThingSettingsProps<typeof RexHost, typeof HOST_READ>) {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const edit = readOnly ? undefined : held.can.edit;
	// One per act, so each says its own: connecting again, saving a new label.
	const reconnecting = useAction(held);
	const saving = useAction(held);
	const { host, problem } = held.data;
	// The label being typed; none: the saved one, also as another editor changes it.
	const [draft, setDraft] = useState<string | undefined>(undefined);
	const typed = draft ?? host;
	const next = typed.trim();
	const canSave = edit !== undefined && next !== "" && next !== host && !saving.pending;
	const save = () => {
		if (edit === undefined || !canSave) return;
		void saving.run(async (ctx) => {
			await edit.setHost({ host: next }, ctx);
			// Saved: the field follows the saved label again.
			setDraft(undefined);
		});
	};
	return (
		<Stack align="stretch" data-rex-settings gap="small">
			<Stack align="stretch" gap="xxSmall">
				<RowHeading>{t("host")}</RowHeading>
				<Text data-rex-host-host>{host}</Text>
				{edit === undefined ? null : (
					<Form aria-label={t("host")} onFormSubmit={save}>
						<Stack align="stretch" gap="small">
							<RowList>
								<InputRow
									data={{ "data-rex-host-label": "" }}
									label={t("host")}
									onChange={setDraft}
									placeholder={t("hostPlaceholder")}
									value={typed}
								/>
							</RowList>
							<RowNote>{t("hostHint")}</RowNote>
							<ErrorLine text={saving.error} />
							<Stack align="end">
								<Button data-rex-host-save disabled={!canSave} pending={saving.pending} type="submit">
									{t("save")}
								</Button>
							</Stack>
						</Stack>
					</Form>
				)}
			</Stack>
			{problem === null ? null : (
				<Stack align="stretch" data-rex-host-problem-section gap="xxSmall">
					<RowHeading>{t("problemTitle")}</RowHeading>
					<Text data-rex-host-problem>{text(problem.message)}</Text>
					<RowNote data={{ "data-rex-host-problem-details": "" }}>{problem.details}</RowNote>
				</Stack>
			)}
			{edit === undefined ? null : (
				<Stack align="start" gap="xSmall">
					<Button
						data-rex-host-reconnect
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
