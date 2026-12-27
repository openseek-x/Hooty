import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { DownloadInfo, TabId } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import type { BrowserAccess } from "./stream.ts";

function size(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / 1048576).toFixed(1)} MiB`;
}
export function Downloads({
	browser,
	tab,
	items,
}: {
	browser: BrowserAccess;
	tab: TabId;
	items: DownloadInfo[];
}) {
	const { t } = useMessages(messages);
	const { run, error, pending } = useAction(browser);
	const [removing, confirm] = useState<string>();
	async function save(item: DownloadInfo) {
		const result = await run((ctx) =>
			browser.downloadUrl({ tab, id: item.id }, ctx),
		);
		if (result.kind !== "done") return;
		const a = document.createElement("a");
		a.href = result.value.url;
		a.download = item.filename;
		a.rel = "noreferrer";
		a.click();
	}
	return (
		<div data-download-list="" className={styles.downloads}>
			<p>{t("downloadNote")}</p>
			{error && <output role="alert">{error}</output>}
			{!items.length && <p>{t("noDownloads")}</p>}
			{items.map((item) => (
				<div
					key={item.id}
					data-download-state={item.state}
					className={styles.download}
				>
					<strong>
						<bdi>{item.filename}</bdi>
					</strong>
					<div>
						<bdi>{item.url || t("unknownSite")}</bdi>
					</div>
					<div>
						{t(
							item.blocked
								? "downloadBlocked"
								: item.state === "completed"
									? "downloadDone"
									: item.done
										? "downloadCanceled"
										: "downloadRunning",
						)}{" "}
						· {size(item.receivedBytes)}
						{!item.done && item.totalBytes > 0
							? ` / ${size(item.totalBytes)}`
							: null}
					</div>
					{!item.done && (
						<progress
							value={item.totalBytes ? item.receivedBytes : undefined}
							max={item.totalBytes || 1}
						/>
					)}
					{!item.done ? (
						<button
							type="button"
							disabled={pending}
							onClick={async () => {
								await run((ctx) =>
									browser.cancelDownload({ tab, id: item.id }, ctx),
								);
							}}
						>
							{t("downloadCancel")}
						</button>
					) : removing === item.id ? (
						<div>
							{t("downloadRemoveNote")}
							<br />
							<button type="button" onClick={() => confirm(undefined)}>
								{t("dialogCancel")}
							</button>
							<button
								type="button"
								data-confirm-remove=""
								className={styles.primary}
								disabled={pending}
								onClick={async () => {
									const result = await run((ctx) =>
										browser.removeDownload({ tab, id: item.id }, ctx),
									);
									if (result.kind === "done")
										confirm((current) =>
											current === item.id ? undefined : current,
										);
								}}
							>
								{t("downloadRemove")}
							</button>
						</div>
					) : (
						<div>
							{item.state === "completed" && (
								<button
									className={styles.primary}
									type="button"
									data-download-save=""
									disabled={pending}
									onClick={() => save(item)}
								>
									{t("downloadSave")}
								</button>
							)}
							<button
								type="button"
								data-download-remove=""
								onClick={() => confirm(item.id)}
							>
								{t("downloadRemove")}
							</button>
						</div>
					)}
				</div>
			))}
		</div>
	);
}
