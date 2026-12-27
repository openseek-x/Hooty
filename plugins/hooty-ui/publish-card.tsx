// 发布好的链接在对话里的样子：单独一张卡片，写着谁能看，点一下打开，旁边能复制。

import { CopyButton, FileCard, IconButton, Tooltip } from "@earendil-works/elanor-react";
import { checkValue, type FacetSelf, obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { OpenInNewIcon, PublicIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ItemCall, type Label, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";
import styles from "./publish-card.module.css";
import { fieldsOf, LIST, PUBLISH, Who } from "./publishing.ts";

export function publishCards(self: FacetSelf): void {
	toolCard(self, PUBLISH, {
		// 停着等人答复时也走这里，还没发出去，不能说“发布了”。
		describe: ({ status }) =>
			says(status === "done" ? "published" : OVER.has(status) ? "notPublished" : "publishing"),
		running: () => says("publishing"),
		standalone: true,
		item: LinkCard,
	});
	toolCard(self, LIST, { describe: () => says("listedLinks"), running: () => says("listingLinks") });
}

const OVER: ReadonlySet<string> = new Set(["error", "cancelled", "interrupted"]);

function says(words: "published" | "notPublished" | "publishing" | "listedLinks" | "listingLinks"): Label {
	return { kind: "tool", verb: messages.message(words) };
}

const Shown = obj({ url: str(), title: str(), who: Who, team: opt(str()) });

/** 这次发布的链接。脚本跑完只留下 `subject`，还在跑时看它的输出。 */
function linkIn({ status, subject, output }: ItemCall): Static<typeof Shown> | undefined {
	if (status !== "done") return undefined;
	const { url, title, who, team } = fieldsOf(subject ?? json(output));
	const link = { url, title, who, ...(team === undefined ? {} : { team }) };
	if (checkValue(Shown, link) !== undefined) return undefined;
	// 只认网址：别的开头点了可能会运行东西。
	return /^https?:$/.test(URL.parse(String(url))?.protocol ?? "") ? (link as Static<typeof Shown>) : undefined;
}

function json(text: string | undefined): unknown {
	try {
		return JSON.parse(text ?? "");
	} catch {
		return undefined;
	}
}

function LinkCard({ call }: { readonly call: ItemCall }) {
	const { t } = useMessages(messages);
	const link = linkIn(call);
	if (link === undefined) return null;
	const { url, title, who, team } = link;
	// biome-ignore lint/a11y/useAnchorContent: Elanor 在 render 中分别插入文件标题和带名称的打开按钮。
	const open = <a href={url} rel="noopener noreferrer" target="_blank" />;
	return (
		<FileCard.Root className={styles.card} data-hooty-link={url}>
			<FileCard.Icon>
				<PublicIcon />
			</FileCard.Icon>
			<FileCard.Title render={open}>{title}</FileCard.Title>
			<FileCard.Description>
				{who === "anyone" ? t("linkAnyone") : who === "team" ? t("linkTeam", team ?? "") : t("linkMe")}
			</FileCard.Description>
			<FileCard.Actions className={styles.actions}>
				<Tooltip.Root>
					<Tooltip.Trigger
						render={
							<IconButton aria-label={t("linkOpen")} hierarchy="tertiary" render={open}>
								<OpenInNewIcon />
							</IconButton>
						}
					/>
					<Tooltip.Portal>
						<Tooltip.Positioner>
							<Tooltip.Popup>{t("linkOpen")}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
				<CopyButton
					aria-label={t("linkCopy")}
					copiedLabel={t("linkCopied")}
					data-hooty-link-copy=""
					errorLabel={t("linkNotCopied")}
					value={url}
				/>
			</FileCard.Actions>
		</FileCard.Root>
	);
}
