// 设置都放在“个人资料”那个弹窗里：左边多出“AI”和“更多”两组，点进某一项也留在弹窗里。
// 每一栏的内容都是上游现成的表单和列表，这里只决定放哪几样、怎么排。

import { Link } from "@earendil-works/elanor-react";
import { type FacetSelf, HOOTY_CLOUD, type KindName, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type McpServerId, McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { PortsKind } from "@earendil-works/pi-roam/v1/ports";
import { AgentsFilesKind, InstructionsKind, SkillsKind, TemplatesKind } from "@earendil-works/pi-roam/v1/prompt";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { RadiusAccount } from "@earendil-works/pi-roam/v1/radius";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	BuildIcon,
	CloudIcon,
	DescriptionIcon,
	DraftIcon,
	ErrorLine,
	FolderIcon,
	MenuIcon,
	NeurologyIcon,
	NotAvailable,
	PlugConnectIcon,
	RowHeading,
	RowNote,
	SettingsIcon,
	SmartToyIcon,
	useHeld,
	useManagedThings,
	useMessages,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { CodingRailActions } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { type PreferenceSectionProps, preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { WorkspaceSettingsPane } from "@earendil-works/pi-roam/v1/web/things";
import { type ReactNode, useMemo } from "react";
import { BotSettings } from "./bot-library.tsx";
import { InstructionsSection } from "./instructions-settings.tsx";
import { McpServers, McpToolsPreview } from "./mcp-settings.tsx";
import { messages } from "./messages.ts";
import { Projects } from "./project-settings.tsx";
import { PromptsSection } from "./prompt-settings.tsx";
import { PublishedPage } from "./publishing.ts";
import styles from "./settings.module.css";
import cards from "./settings-cards.module.css";
import { InEffect, InPlace, Things } from "./settings-parts.tsx";
import { SkillsSection } from "./skill-settings.tsx";

/** 上游没有公开 mcp.json 文件这一类，只能写它的名字。 */
const McpFiles = { kind: "thing", name: "pi.mcp.files" as KindName } as const;

/** 备份这一类上游也没有公开。没有云端备份时，它的开关怎么都打不开，整项先不显示。 */
const BACKUP = "pi.backup.backup" as KindName;

/** 左边多出来的栏目，按这个顺序排。 */
const SECTIONS = [
	{ name: "models", title: "models", group: "ai", icon: NeurologyIcon, component: Models },
	{ name: "bots", title: "botSettings", group: "ai", icon: SmartToyIcon, component: BotSettings },
	{ name: "instructions", title: "instructions", group: "ai", icon: DescriptionIcon, component: Instructions },
	{ name: "skills", title: "skills", group: "ai", icon: BuildIcon, component: Skills },
	{ name: "prompts", title: "prompts", group: "ai", icon: DraftIcon, component: Prompts },
	{ name: "external-tools", title: "externalTools", group: "ai", icon: PlugConnectIcon, component: ExternalTools },
	{ name: "projects", title: "projectSettings", group: "more", icon: FolderIcon, component: Projects },
	{ name: "cloud", title: "cloud", group: "more", icon: CloudIcon, component: Cloud },
	{ name: "advanced", title: "advanced", group: "more", icon: MenuIcon, component: Advanced },
] as const;

type SectionName = (typeof SECTIONS)[number]["name"];

/** 打开设置弹窗的某一栏；`inner` 是这一栏里更具体的位置（哪个项目）。 */
function openSettings(name: SectionName, ...inner: readonly string[]): void {
	openModalRoute(MeModalRoute, [...meRoute.format({ kind: "section", name }), ...inner]);
}

/** 打开设置：电脑上直接到“模型”，手机上先看有哪些栏目。 */
export function openSettingsHome(narrow: boolean): void {
	if (narrow) openModalRoute(MeModalRoute);
	else openSettings("models");
}

/** 登记各个栏目，并把项目“⋯”菜单里的“设置”换成打开弹窗。 */
export function settingsSections(self: FacetSelf): void {
	for (const { name, title, group, icon, component } of SECTIONS)
		preferenceSection(self, {
			name,
			title: messages.message(title),
			group: messages.message(group),
			icon,
			component,
		});
	self.contribute(CodingRailActions, [
		{
			id: "pi.coding.settings",
			title: messages.message("settings"),
			order: 90,
			icon: SettingsIcon,
			appliesTo: (row) => row.kind === "workspace" && row.workspaceKind === Project.name,
			run: async (row) => openSettings("projects", row.workspace),
		},
	]);
}

function Models(props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	return (
		<Global {...props} back={t("models")}>
			{(pi) => (
				<>
					<InEffect kind={SessionDefaultsKind} workspace={pi} />
					<RowHeading>{t("providers")}</RowHeading>
					<Things add={t("addProvider")} kind={ModelProvider} workspace={pi} />
				</>
			)}
		</Global>
	);
}

function Instructions(props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	return (
		<Global {...props} back={t("instructions")}>
			{(pi) => <InstructionsSection workspace={pi} />}
		</Global>
	);
}

function Skills(props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	return (
		<Global {...props} back={t("skills")}>
			{(pi) => <SkillsSection workspace={pi} />}
		</Global>
	);
}

function Prompts(props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	return (
		<Global {...props} back={t("prompts")}>
			{(pi) => <PromptsSection workspace={pi} />}
		</Global>
	);
}

function ExternalTools(props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	return (
		<Global
			{...props}
			afterThing={(pi, thing) => <McpToolsPreview thing={thing as McpServerId} workspace={pi} />}
			back={t("externalTools")}
		>
			{(pi) => (
				<div className={cards.pageStack}>
					<McpServers add={t("addTool")} showSearch workspace={pi} />
					<RowNote>{t("toolsTip")}</RowNote>
					<div className={cards.sourcesBar}>
						<div className={cards.sourcesHead}>
							<RowHeading>{t("mcpSourcesTitle")}</RowHeading>
						</div>
						<div className={cards.compactMcpSources}>
							<InEffect kind={McpFiles} workspace={pi} />
						</div>
					</div>
				</div>
			)}
		</Global>
	);
}

/** 登录 Hooty 云和远程访问。不登录也能用，所以放在“更多”里，不催人。 */
function Cloud(props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	return (
		<Global {...props} back={t("cloud")}>
			{(pi) => (
				<>
					<InEffect kind={RadiusAccount} workspace={pi} />
					<PublishedLinks />
				</>
			)}
		</Global>
	);
}

const PAGE = ["url"] as const;

/** 去账号站管理发布过的链接。 */
function PublishedLinks() {
	const { t } = useMessages(messages);
	const hold = useHeld(PublishedPage, {}, PAGE);
	const url = hold.kind === "ready" ? hold.held.data.url : "";
	if (url === "") return null;
	return (
		<ValueRow
			data={{ "data-hooty-published": "" }}
			label={t("publishedLinks")}
			value={
				<Link href={url} rel="noopener noreferrer" target="_blank">
					{t("publishedManage")}
				</Link>
			}
		/>
	);
}

/** 上面几栏已经有的，“高级”里不再重复；云端不能给端口网址时，端口也不放。 */
const ELSEWHERE: readonly KindName[] = [
	SessionDefaultsKind.name,
	InstructionsKind.name,
	AgentsFilesKind.name,
	SkillsKind.name,
	TemplatesKind.name,
	McpServerKind.name,
	McpFiles.name,
	RadiusAccount.name,
	...(HOOTY_CLOUD.has.ports ? [] : [PortsKind.name]),
	...(HOOTY_CLOUD.has.backup ? [] : [BACKUP]),
];

function Advanced(props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	return (
		<Global {...props} back={t("advanced")}>
			{(pi) => <Everything pi={pi} />}
		</Global>
	);
}

/** 上游完整的全局设置页，去掉已经单独成栏的。 */
function Everything({ pi }: { readonly pi: WorkspaceId }) {
	const providers = useManagedThings(pi, { kind: ModelProvider });
	const rows = providers.kind === "ready" ? providers.rows : undefined;
	const omit = useMemo(() => new Set([...ELSEWHERE, ...(rows ?? []).map(({ kind }) => kind)]), [rows]);
	return (
		<div className={styles.advanced}>
			<WorkspaceSettingsPane manage={PLACE_MANAGE} omitKinds={omit} workspace={pi} />
		</div>
	);
}

const PLACE_MANAGE = ["opensWith"] as const;

/** 全局的一栏：先找到全局这一层，再画内容。 */
function Global({
	children,
	afterThing,
	...props
}: PreferenceSectionProps & {
	readonly back: string;
	readonly afterThing?: (pi: WorkspaceId, thing: ThingId) => ReactNode;
	readonly children: (pi: WorkspaceId) => ReactNode;
}) {
	const hold = useWorkspace("" as WorkspaceId, INFO);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	const info = hold.kind === "ready" ? hold.held.data.info : undefined;
	if (info?.present !== true) return <NotAvailable />;
	return (
		<InPlace
			{...props}
			afterThing={afterThing === undefined ? undefined : (thing) => afterThing(info.workspace, thing)}
			at={TOP}
			workspace={info.workspace}
		>
			{children(info.workspace)}
		</InPlace>
	);
}

const TOP: readonly string[] = [];
const INFO = ["info"] as const;
