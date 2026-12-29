// MCP 设置页：双列服务器卡片展示实时连接状态、传输方式与可用工具预览，底部对齐展示 mcp.json 来源开关。

import { Button } from "@earendil-works/elanor-react";
import type { ManagedRow, MessagesOf, ThingId, Translator, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type McpServerId, McpServerKind, type McpStatus, type McpTransport } from "@earendil-works/pi-roam/v1/mcp";
import {
	AddIcon,
	AddThing,
	ChevronRightIcon,
	ErrorLine,
	PlugConnectIcon,
	PublicIcon,
	RowHeading,
	RowNote,
	SearchIcon,
	TerminalIcon,
	useLinks,
	useManagedThings,
	useMessages,
	useNames,
	useThing,
	useWatch,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { messages } from "./messages.ts";
import cards from "./settings-cards.module.css";

const SETTINGS = { kind: "settings" } as const;
const MAKES = ["makes"] as const;
const EMPTY_FIELDS = [] as const;

/** 展示 `workspace` 下的 MCP 服务器卡片网格，并提供添加与搜索。 */
export function McpServers({
	workspace,
	add,
	project = false,
	showSearch = false,
}: {
	readonly workspace: WorkspaceId;
	readonly add: string;
	readonly project?: boolean;
	readonly showSearch?: boolean;
}) {
	const { t } = useMessages(messages);
	const names = useNames();
	const links = useLinks();
	const hold = useManagedThings(workspace, { kind: McpServerKind, from: "here" });
	const place = useWorkspace(workspace, MAKES);
	const [adding, setAdding] = useState(false);
	const [query, setQuery] = useState("");
	const makes = place.kind === "ready" ? place.held.data.makes : undefined;
	const offered = makes?.includes(McpServerKind.name) === true;
	const rows = hold.kind === "ready" ? hold.rows : [];
	const needle = query.trim().toLowerCase();
	const visible =
		needle === "" ? rows : rows.filter((row) => names.thing(row.kind, row.name).toLowerCase().includes(needle));
	const open = (thing: ThingId) => links.open({ kind: "thing", workspace, thing }, SETTINGS);

	return (
		<div className={cards.pageStack} data-hooty-things={McpServerKind.name}>
			<div className={cards.heroBar}>
				<p className={cards.heroCopy}>{project ? t("mcpProjectSummary") : t("mcpSummary")}</p>
				{offered ? (
					<Button
						data-hooty-add={McpServerKind.name}
						density="compact"
						hierarchy="secondary"
						iconStart={<AddIcon />}
						onClick={() => setAdding(true)}
					>
						{add}
					</Button>
				) : null}
			</div>

			{showSearch && rows.length > 0 ? (
				<div className={cards.toolbar}>
					<span className={cards.sourcesNote}>{t("mcpHint")}</span>
					<div className={cards.inlineSearch}>
						<SearchIcon />
						<input
							aria-label={t("mcpSearchPlaceholder")}
							onChange={(event) => setQuery(event.currentTarget.value)}
							placeholder={t("mcpSearchPlaceholder")}
							type="search"
							value={query}
						/>
					</div>
				</div>
			) : null}

			{visible.length > 0 ? (
				<div className={cards.mcpGrid}>
					{visible.map((row) => (
						<McpServerCard key={row.thing} onOpen={() => open(row.thing)} row={row} workspace={workspace} />
					))}
				</div>
			) : hold.kind === "ready" ? (
				project && needle === "" ? (
					<RowNote>{t("mcpEmptyProject")}</RowNote>
				) : (
					<div className={cards.emptyBox}>
						<PlugConnectIcon />
						<span>{needle !== "" ? t("mcpEmptySearch") : t("mcpEmpty")}</span>
					</div>
				)
			) : null}

			<ErrorLine text={hold.kind === "failed" ? hold.error : undefined} />

			{adding ? (
				<AddThing
					onAdded={(added) => {
						setAdding(false);
						if (added.kind === "thing") open(added.thing);
					}}
					onClose={() => setAdding(false)}
					start={{ kind: McpServerKind.name }}
					title={add}
					workspace={workspace}
				/>
			) : null}
		</div>
	);
}

/** 单个 MCP 服务器卡片：读取实时连接状态、工具清单与传输地址。 */
function McpServerCard({
	workspace,
	row,
	onOpen,
}: {
	readonly workspace: WorkspaceId;
	readonly row: ManagedRow;
	readonly onOpen: () => void;
}) {
	const { t } = useMessages(messages);
	const names = useNames();
	const hold = useThing(McpServerKind, workspace, row.thing as McpServerId, EMPTY_FIELDS);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const status = useWatch(held?.can.read?.status);
	const tools = useWatch(held?.can.read?.tools);
	const transport = useWatch((held?.can.configure ?? held?.can.edit)?.transport);

	const title = names.thing(row.kind, row.name);
	const connected = status?.kind === "connected";
	const failed = status?.kind === "failed";
	const signIn = status?.kind === "signIn";
	const endpoint = formatEndpoint(transport);
	const previewTools = (tools ?? []).slice(0, 3);
	const remaining = (tools ?? []).length - previewTools.length;
	const Icon = transport?.kind === "http" ? PublicIcon : transport?.kind === "stdio" ? TerminalIcon : PlugConnectIcon;

	return (
		<button
			aria-label={t("mcpConfigure", title)}
			className={`${cards.tile} ${cards.tileButton}`}
			data-hooty-thing={row.thing}
			onClick={onOpen}
			type="button"
		>
			<div className={cards.tileTop}>
				<span
					className={cards.tileIcon}
					data-tone={connected ? "live" : failed ? "danger" : signIn ? "warm" : undefined}
				>
					<Icon />
				</span>
				<div className={cards.tileTitleWrap}>
					<span className={cards.tileTitle} title={title}>
						{title}
					</span>
					<div className={cards.tagRow}>
						{status === undefined ? null : (
							<span className={cards.tag} data-tone={statusTone(status.kind)}>
								{statusLabel(status.kind, t)}
							</span>
						)}
						{transport === undefined || transport === null ? null : (
							<span className={cards.tag}>{transport.kind === "http" ? "HTTP" : "stdio"}</span>
						)}
						{tools !== undefined && tools.length > 0 ? (
							<span className={cards.tag}>{t("mcpToolsBadge", tools.length)}</span>
						) : null}
					</div>
				</div>
				<span className={cards.tileChevron}>
					<ChevronRightIcon />
				</span>
			</div>

			{endpoint === "" ? null : (
				<code className={cards.cardCode} title={endpoint}>
					{endpoint}
				</code>
			)}

			{previewTools.length > 0 ? (
				<div className={cards.capChips}>
					{previewTools.map((tool) => (
						<code className={cards.capChip} key={tool.name}>
							{tool.name}
						</code>
					))}
					{remaining > 0 ? <span className={cards.capMore}>+{remaining}</span> : null}
				</div>
			) : null}
		</button>
	);
}

/** MCP 详情子页下方的双列可用工具直览，无需每次点开工具弹窗即可核对能力清单。 */
export function McpToolsPreview({
	workspace,
	thing,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: McpServerId;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(McpServerKind, workspace, thing, EMPTY_FIELDS);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const tools = useWatch(held?.can.read?.tools);
	const alias = useWatch(held?.can.read?.alias);
	if (tools === undefined) return null;
	const prefix = alias && alias.trim() !== "" ? alias.trim() : undefined;
	return (
		<div className={cards.pageStack} data-hooty-mcp-tools-preview="">
			<RowHeading>{t("mcpAvailableTools", tools.length)}</RowHeading>
			{tools.length === 0 ? (
				<RowNote>{t("mcpNoToolsYet")}</RowNote>
			) : (
				<div className={cards.capGrid}>
					{tools.map((tool) => (
						<div className={cards.capItem} key={tool.name}>
							<code>{prefix ? `mcp__${prefix}__${tool.name}` : tool.name}</code>
							{tool.description === "" ? null : <span>{tool.description}</span>}
						</div>
					))}
				</div>
			)}
		</div>
	);
}

function formatEndpoint(transport: McpTransport | null | undefined): string {
	if (transport === undefined || transport === null) return "";
	if (transport.kind === "http") return transport.url;
	return [transport.command, ...transport.args].join(" ");
}

function statusTone(kind: McpStatus["kind"]): "live" | "warn" | "danger" | undefined {
	if (kind === "connected") return "live";
	if (kind === "signIn") return "warn";
	if (kind === "failed") return "danger";
	return undefined;
}

type Words = Translator<(typeof messages)["namespace"], MessagesOf<typeof messages>>;

function statusLabel(kind: McpStatus["kind"], t: Words): string {
	switch (kind) {
		case "connected":
			return t("mcpStatusConnected");
		case "connecting":
			return t("mcpStatusConnecting");
		case "signIn":
			return t("mcpStatusSignIn");
		case "failed":
			return t("mcpStatusFailed");
	}
}
