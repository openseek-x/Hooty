import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { ReviewInfo, TabId } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import type { BrowserAccess } from "./stream.ts";

export function Review({
	browser,
	tab,
	info,
	report,
}: {
	browser: BrowserAccess;
	tab: TabId;
	info: ReviewInfo;
	report: (message: string) => void;
}) {
	const { t } = useMessages(messages);
	const { run, pending } = useAction(browser);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(id);
	}, []);
	const seconds = Math.max(0, Math.ceil((info.expires - now) / 1000));
	const decide = async (approve: boolean) => {
		const result = await run((ctx) =>
			browser.decide({ tab, request: info.request, approve }, ctx),
		);
		if (result.kind === "failed") report(result.error);
		if (result.kind === "done")
			report(
				t(!approve ? "rejected" : info.manual ? "manualReady" : "approvalSent"),
			);
	};
	return (
		<div className={styles.review} data-browser-review="">
			<strong>
				{t("reviewTitle")} · {seconds}s
			</strong>
			<div>
				<bdi>{info.origin}</bdi> · <bdi>{info.label || t("manualAction")}</bdi>
			</div>
			<p>{t(info.manual ? "manualNote" : "approvalNote")}</p>
			<button
				type="button"
				data-reject=""
				disabled={pending}
				onClick={() => decide(false)}
			>
				{t("reject")}
			</button>
			<button
				type="button"
				data-approve=""
				className={styles.primary}
				disabled={pending || !seconds}
				onClick={() => decide(true)}
			>
				{t(info.manual ? "manualAction" : "approveOnce")}
			</button>
		</div>
	);
}
