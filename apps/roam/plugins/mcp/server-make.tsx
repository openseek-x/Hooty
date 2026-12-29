// The MCP server's make form, as rows under the make step's frame (`MakeProps`). One column, desktop and phone alike.

import { type MakeProps, useMakeState, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import type { McpServerInput } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./server-make.module.css";
import { checkedTransport, draftOf, NO_DRAFT, nameOf, type TransportDraft } from "./transport-draft.ts";
import { TransportFields } from "./transport-fields.tsx";

/** Common MCP server starting points people pick from when creating a server from scratch. */
type Preset = {
	readonly id: string;
	readonly label: string;
	readonly draft: TransportDraft;
	readonly name?: string;
};

const PRESETS: readonly Preset[] = [
	{
		id: "github",
		label: "GitHub",
		name: "GitHub",
		draft: { kind: "http", url: "https://api.githubcopilot.com/mcp/", command: "", folder: "" },
	},
	{
		id: "linear",
		label: "Linear",
		name: "Linear",
		draft: { kind: "http", url: "https://mcp.linear.app/sse", command: "", folder: "" },
	},
	{
		id: "postgres",
		label: "PostgreSQL",
		name: "PostgreSQL",
		draft: {
			kind: "stdio",
			url: "",
			command: "npx -y @modelcontextprotocol/server-postgres postgresql://localhost/app",
			folder: "",
		},
	},
];

/** The form: see the file's head. */
export function McpServerMake({ onState, prefill }: MakeProps<McpServerInput>) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState(() => (prefill?.transport ? draftOf(prefill.transport) : NO_DRAFT));
	const [presetId, setPresetId] = useState<string>("custom");
	const activePreset = PRESETS.find((preset) => preset.id === presetId);
	// One object per draft: the frame is told again only when it changes.
	const checked = useMemo(() => checkedTransport(draft), [draft]);
	useMakeState(
		onState,
		() =>
			checked.kind === "ready"
				? {
						kind: "ready",
						input: { transport: checked.transport },
						name: activePreset?.name ?? nameOf(checked.transport),
					}
				: { kind: "missing", line: t(checked.key) },
		[checked, activePreset, t],
	);
	const pickPreset = (nextId: string) => {
		setPresetId(nextId);
		const picked = PRESETS.find((preset) => preset.id === nextId);
		setDraft(picked ? { ...picked.draft } : NO_DRAFT);
	};
	const editDraft = (next: TransportDraft) => {
		setDraft(next);
		if (activePreset && next.kind !== activePreset.draft.kind) setPresetId("custom");
	};
	return (
		<div data-mcp-make="">
			{prefill === undefined ? (
				<div className={styles.presets} data-mcp-presets="">
					<span className={styles.presetLabel}>{t("presets")}</span>
					<fieldset aria-label={t("presets")} className={styles.presetList}>
						{PRESETS.map((preset) => (
							<button
								aria-pressed={presetId === preset.id}
								className={styles.presetButton}
								data-mcp-preset={preset.id}
								key={preset.id}
								onClick={() => pickPreset(preset.id)}
								type="button"
							>
								{preset.label}
							</button>
						))}
						<button
							aria-pressed={presetId === "custom"}
							className={styles.presetButton}
							data-mcp-preset="custom"
							onClick={() => pickPreset("custom")}
							type="button"
						>
							{t("customPreset")}
						</button>
					</fieldset>
				</div>
			) : null}
			<TransportFields onChange={editDraft} value={draft} />
		</div>
	);
}
