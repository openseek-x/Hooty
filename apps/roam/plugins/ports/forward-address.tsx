// An address's row, in a forward's details and its share.

import { CopyButton, Link, Stack } from "@earendil-works/elanor-react";
import { useMessages, ValueRow } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";

/** An address's row: Open and Copy link, or that it isn't known yet. */
export function Address({
	label,
	url,
	which,
}: {
	readonly label: string;
	readonly url: string | null;
	readonly which: "owner" | "public";
}) {
	const { t } = useMessages(messages);
	if (url === null) return <ValueRow data={{ "data-ports-no-address": which }} label={label} value={t("noAddress")} />;
	return (
		<ValueRow
			control={
				<Stack align="center" direction="row" gap="small">
					<Link data-ports-open={which} href={url} rel="noopener noreferrer" target="_blank">
						{t("open")}
					</Link>
					<CopyButton
						aria-label={t("copyLink")}
						copiedLabel={t("copied")}
						errorLabel={t("copyFailed")}
						data-ports-copy={which}
						value={url}
					>
						{t("copyLink")}
					</CopyButton>
				</Stack>
			}
			label={label}
		/>
	);
}
