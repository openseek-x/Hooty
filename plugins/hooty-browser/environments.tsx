import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { Environment } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import type { BrowserAccess } from "./stream.ts";

export function useEnvironments(
	browser: BrowserAccess | undefined,
	revision: number,
	refresh: string,
) {
	const { overlap } = useAction(browser);
	const [items, set] = useState<Environment[]>([]);
	useEffect(() => {
		if (!browser) return;
		let active = true;
		void overlap((ctx) => browser.environments({}, ctx)).then((result) => {
			if (active && result.kind === "done") set(result.value.items);
		});
		return () => {
			active = false;
		};
	}, [browser, overlap, revision, refresh]);
	return items;
}
export type EnvironmentProps = {
	browser: BrowserAccess;
	items: Environment[];
	active?: string;
	choose: (id?: string) => void;
	refresh: () => void;
};
type Intent =
	| { kind: "new" }
	| { kind: "rename" | "remove" | "stop"; item: Environment };
export function Environments({
	browser,
	items,
	active,
	choose,
	refresh,
}: EnvironmentProps) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction(browser);
	const [intent, show] = useState<Intent>();
	const [label, edit] = useState("");
	function begin(next?: Intent) {
		edit(next?.kind === "rename" ? next.item.label : "");
		show(next);
	}
	async function apply() {
		if (!intent || pending) return;
		if (intent.kind === "new" || intent.kind === "rename") {
			const result = await run((ctx) =>
				browser.saveEnvironment(
					{ label, id: intent.kind === "rename" ? intent.item.id : undefined },
					ctx,
				),
			);
			if (result.kind === "done") {
				begin();
				refresh();
			}
		} else {
			if (intent.kind === "remove" && label !== intent.item.label) return;
			const result = await run((ctx) =>
				browser.stopEnvironment(
					{
						id: intent.item.id,
						label: intent.item.label,
						remove: intent.kind === "remove",
					},
					ctx,
				),
			);
			if (result.kind === "done") {
				begin();
				refresh();
			}
		}
	}
	const action =
		intent?.kind === "remove"
			? "envRemove"
			: intent?.kind === "stop"
				? "envStop"
				: intent?.kind === "rename"
					? "envRename"
					: "envNew";
	return (
		<section data-env-list="">
			<strong>{t("environments")}</strong>
			<p>{t("envNote")}</p>
			{intent ? (
				<form
					onSubmit={(e) => {
						e.preventDefault();
						void apply();
					}}
				>
					<strong>
						{t(action)} {intent.kind !== "new" && intent.item.label}
					</strong>
					{intent.kind === "remove" && <p>{t("envDeleteNote")}</p>}
					{intent.kind === "stop" && <p>{t("envStopNote")}</p>}
					{intent.kind !== "stop" && (
						<input
							data-env-name=""
							autoComplete="off"
							aria-label={t("envName")}
							placeholder={t("envName")}
							maxLength={32}
							value={label}
							onChange={(e) => edit(e.target.value)}
						/>
					)}
					<button type="button" disabled={pending} onClick={() => begin()}>
						{t("dialogCancel")}
					</button>
					<button
						type="submit"
						data-env-confirm=""
						className={styles.primary}
						disabled={
							pending ||
							(intent.kind === "remove"
								? label !== intent.item.label
								: intent.kind !== "stop" && !label.trim())
						}
					>
						{t(action)}
					</button>
				</form>
			) : (
				<>
					<div className={styles.environment}>
						<button
							type="button"
							data-env-open="personal"
							onClick={() => choose()}
						>
							{t("personal")}
						</button>
						{active === "personal" && t("envCurrent")}
					</div>
					{items.map((item) => (
						<div
							key={item.id}
							className={styles.environment}
							data-env-row={item.id}
						>
							<div>
								<button
									type="button"
									data-env-open={item.id}
									onClick={() => choose(item.id)}
								>
									<bdi>{item.label}</bdi>
								</button>
								{active === item.id && t("envCurrent")}
							</div>
							<small>
								{t(item.running ? "profileOn" : "profileOff")} ·{" "}
								{t("activeTabs")} {item.tabs}
							</small>
							<div>
								<button
									type="button"
									data-env-rename=""
									onClick={() => begin({ kind: "rename", item })}
								>
									{t("envRename")}
								</button>
								<button
									type="button"
									data-env-stop=""
									disabled={!item.running || item.other}
									onClick={() => begin({ kind: "stop", item })}
								>
									{t("envStop")}
								</button>
								<button
									type="button"
									data-env-remove=""
									disabled={item.other}
									onClick={() => begin({ kind: "remove", item })}
								>
									{t("envRemove")}
								</button>
							</div>
							{item.other && <small>{t("envBusy")}</small>}
						</div>
					))}
					<button
						type="button"
						data-env-new=""
						disabled={items.length >= 12}
						onClick={() => begin({ kind: "new" })}
					>
						{t("envNew")}
					</button>
				</>
			)}
			{error && <output role="alert">{error}</output>}
		</section>
	);
}
