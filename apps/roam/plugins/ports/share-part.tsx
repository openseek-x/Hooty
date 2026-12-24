// Hooty：一个端口的对外分享，在端口详情里原地展开（手机上不再叠一层抽屉）。
// 没在分享：选谁能看、到什么时候，再看一遍端口、范围和截止时间，确认了才开。
// 正在分享：链接和密码分开复制，改截止时间、换密码、换分享方式、停止。
// 密码只在刚设好时显示一次，留在这个组件里，关掉就没有了。

import { Button, CopyButton, Stack } from "@earendil-works/elanor-react";
import { formatNumber, formatTime } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	ActionRow,
	ErrorLine,
	InputRow,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import {
	type Forward,
	type ForwardLink,
	PASSWORD_MAX,
	PASSWORD_MIN,
	type Share,
	type ShareMode,
	type ShareUntil,
} from "./contract.ts";
import { Address } from "./forward-address.tsx";
import type { Managed } from "./forwards-settings.tsx";
import { messages } from "./messages.ts";

type Props = {
	readonly row: Forward;
	readonly machine: MachineId;
	readonly link: ForwardLink;
	readonly manage: Managed | undefined;
};

/** 现在展开的是哪一步。 */
type Step =
	| { readonly kind: "details" }
	| { readonly kind: "form"; readonly mode: ShareMode; readonly replaces: string | undefined }
	| { readonly kind: "time"; readonly share: Share }
	| { readonly kind: "password"; readonly share: Share };

/** 分享什么时候结束，带上时区。 */
const MOMENT: Intl.DateTimeFormatOptions = {
	year: "numeric",
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	timeZoneName: "short",
};

const DETAILS: Step = { kind: "details" };

/** 见文件开头。 */
export function SharePart(props: Props) {
	const { t } = useMessages(messages);
	const { row, link, manage } = props;
	const [step, setStep] = useState<Step>(DETAILS);
	const [fresh, setFresh] = useState<{ readonly share: string; readonly password: string }>();
	const { share } = row;
	const live = share?.state === "live" ? share : undefined;
	// 正改着的那个分享结束了，或者连接断了，就回到详情，不留着一张交不上去的表。
	const usable = manage !== undefined && link.state !== "offline" && link.state !== "connecting";
	const stale = (step.kind === "time" || step.kind === "password") && step.share.id !== live?.id;
	if (step.kind !== "details" && (!usable || stale)) setStep(DETAILS);
	const back = () => setStep(DETAILS);
	const shared = (made: Share, password: string | undefined) => {
		setFresh(password === undefined ? undefined : { share: made.id, password });
		setStep(DETAILS);
	};
	return (
		<section data-ports-share={row.forward} data-ports-share-state={share?.state ?? "none"}>
			<RowHeading>{t("shareHeading")}</RowHeading>
			{step.kind === "form" && usable ? (
				<ShareForm
					{...props}
					manage={manage}
					onBack={back}
					onDone={shared}
					start={step.mode}
					replaces={step.replaces}
				/>
			) : step.kind === "time" && usable ? (
				<TimeForm {...props} manage={manage} onBack={back} share={step.share} />
			) : step.kind === "password" && usable ? (
				<PasswordForm {...props} manage={manage} onBack={back} onDone={shared} share={step.share} />
			) : live !== undefined ? (
				<Live
					{...props}
					manage={usable || link.state === "offline" ? manage : undefined}
					password={fresh?.share === live.id ? fresh.password : undefined}
					setStep={setStep}
					share={live}
				/>
			) : (
				<>
					{share === undefined ? null : (
						<RowNote data={{ "data-ports-share-ended": share.state }}>
							{t(ENDED[share.state === "live" ? "revoked" : share.state])}
						</RowNote>
					)}
					<RowNote>{link.state === "online" && link.modes.length === 0 ? t("shareNone") : t("shareHint")}</RowNote>
					{usable && link.modes.length > 0 ? (
						<RowList>
							<ActionRow
								data={{ "data-ports-share-start": row.forward }}
								label={t("shareStart")}
								onChoose={() => setStep({ kind: "form", mode: link.modes[0]!, replaces: undefined })}
							/>
						</RowList>
					) : null}
				</>
			)}
		</section>
	);
}

/** 分享结束的原因。 */
export const ENDED = {
	expired: "shareExpired",
	revoked: "shareRevoked",
	used_up: "shareUsedUp",
	changed: "shareChanged",
} as const satisfies Record<Exclude<Share["state"], "live">, string>;

/** 正在分享的：链接、密码（刚设的）、截止时间，和能做的事。 */
function Live({
	row,
	machine,
	link,
	manage,
	share,
	password,
	setStep,
}: Props & { readonly share: Share; readonly password: string | undefined; readonly setStep: (step: Step) => void }) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const left = useSecondsLeft(share.expiresAt);
	const other: ShareMode = share.mode === "password" ? "public" : "password";
	const { forward } = row;
	return (
		<Stack align="stretch" gap="xxSmall">
			<RowList>
				<ValueRow
					label={t("shareWho")}
					value={t(MODES[share.mode])}
					data={{ "data-ports-share-mode": share.mode }}
				/>
				<Address label={t("shareLink")} url={share.url} which="public" />
				{password === undefined ? null : (
					<ValueRow
						control={
							<CopyButton
								aria-label={t("copyPassword")}
								copiedLabel={t("copied")}
								data-ports-copy="password"
								errorLabel={t("copyFailed")}
								value={password}
							>
								{t("copyPassword")}
							</CopyButton>
						}
						// 密码自己占一行：手机上地方窄，放在按钮旁边会挤掉按钮或拆成好几行。
						description={
							<>
								<code data-ports-share-password="" style={{ overflowWrap: "anywhere" }}>
									{password}
								</code>
								<br />
								{t("passwordOnce")}
							</>
						}
						label={t("password")}
					/>
				)}
				<ValueRow
					data={{ "data-ports-share-ends": String(share.expiresAt) }}
					description={t("timeLeft", duration(left))}
					label={t("shareEnds")}
					value={formatTime(share.expiresAt, MOMENT)}
				/>
				{manage === undefined ? null : (
					<>
						{link.state !== "offline" ? (
							<>
								<ActionRow
									data={{ "data-ports-share-time": forward }}
									label={t("changeTime")}
									onChoose={() => setStep({ kind: "time", share })}
								/>
								{share.mode === "password" ? (
									<ActionRow
										data={{ "data-ports-share-reset": forward }}
										label={t("resetPassword")}
										onChoose={() => setStep({ kind: "password", share })}
									/>
								) : null}
								{link.modes.includes(other) ? (
									<ActionRow
										data={{ "data-ports-share-switch": other }}
										label={other === "public" ? t("toPublic") : t("toPassword")}
										onChoose={() => setStep({ kind: "form", mode: other, replaces: share.id })}
									/>
								) : null}
							</>
						) : null}
						<ActionRow
							danger
							data={{ "data-ports-share-stop": forward }}
							disabled={action.pending}
							label={t("stopShare")}
							onChoose={() => action.run((ctx) => manage.stopShare({ machine, forward, share: share.id }, ctx))}
						/>
					</>
				)}
			</RowList>
			<ErrorLine text={action.error} />
			{manage === undefined ? null : <RowNote>{t("stopShareHint")}</RowNote>}
		</Stack>
	);
}

const MODES = { password: "sharePassword", public: "publicLabel" } as const satisfies Record<ShareMode, string>;

/** 几种现成的期限，和自己选时间。 */
const TERMS = {
	"900": "minutes15",
	"3600": "hour1",
	"86400": "hours24",
	"604800": "days7",
	custom: "customTime",
} as const;
type Term = keyof typeof TERMS;

/** 选好的期限：选了哪一种，自己选的时间（`datetime-local` 的字，是看这个页面的人的当地时间）。 */
type When = { readonly term: Term; readonly at: string };

const AN_HOUR: When = { term: "3600", at: "" };

/** 最短 1 分钟，最长 30 天。 */
const SHORTEST_MS = 60_000;
const LONGEST_MS = 30 * 86_400_000;

/** `when` 是什么时候，`undefined`：没选好，或者超出范围。 */
function untilOf(when: When): { readonly until: ShareUntil; readonly at: number } | undefined {
	if (when.term !== "custom") {
		const seconds = Number(when.term);
		return { until: { seconds }, at: Date.now() + seconds * 1000 };
	}
	const at = new Date(when.at).getTime();
	const from = at - Date.now();
	return from >= SHORTEST_MS && from <= LONGEST_MS ? { until: { at }, at } : undefined;
}

/** 时间 `at` 写成 `datetime-local` 要的当地时间。 */
function localText(at: number): string {
	const date = new Date(at);
	return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function WhenRows({
	when,
	onChange,
	wrong,
}: {
	readonly when: When;
	readonly onChange: (when: When) => void;
	readonly wrong: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<PickRow
				data={{ "data-ports-share-term": when.term }}
				label={t("shareEnds")}
				onPick={(term) =>
					onChange({ term, at: term === "custom" && when.at === "" ? localText(Date.now() + 3_600_000) : when.at })
				}
				options={(Object.keys(TERMS) as Term[]).map((value) => ({ value, label: t(TERMS[value]) }))}
				presentation="dropdown"
				value={when.term}
			/>
			{when.term === "custom" ? (
				<InputRow
					data={{ "data-ports-share-at": "" }}
					description={t("timeZone", Intl.DateTimeFormat().resolvedOptions().timeZone)}
					label={t("endTime")}
					onChange={(at) => onChange({ ...when, at })}
					time
					value={when.at}
				/>
			) : null}
			{wrong ? (
				<li>
					<ErrorLine text={t("badTime")} />
				</li>
			) : null}
		</>
	);
}

/** 不容易看混的字母和数字，共 31 个。 */
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";

/** 随机密码：16 个字，约 79 位。 */
export function randomPassword(): string {
	let password = "";
	while (password.length < 16) {
		// 31 个字除不尽 256，超出的扔掉，每个字才一样常见。
		for (const byte of crypto.getRandomValues(new Uint8Array(32)))
			if (byte < 248 && password.length < 16) password += LETTERS[byte % 31];
	}
	return password;
}

/** 密码能不能用：云端按 UTF-8 字节数限制长度。 */
function goodPassword(password: string): boolean {
	const bytes = new TextEncoder().encode(password).length;
	return bytes >= PASSWORD_MIN && bytes <= PASSWORD_MAX;
}

function PasswordRows({
	password,
	onChange,
	onSubmit,
	wrong,
}: {
	readonly password: string;
	readonly onChange: (password: string) => void;
	readonly onSubmit: () => void;
	readonly wrong: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<InputRow
				data={{ "data-ports-share-password-input": "" }}
				end={
					<Button data-ports-share-generate="" hierarchy="tertiary" onClick={() => onChange(randomPassword())}>
						{t("generate")}
					</Button>
				}
				label={t("password")}
				onChange={onChange}
				onSubmit={onSubmit}
				value={password}
			/>
			{wrong ? (
				<li>
					<ErrorLine text={t("badPassword", PASSWORD_MIN, PASSWORD_MAX)} />
				</li>
			) : null}
		</>
	);
}

type FormProps = Props & { readonly manage: Managed; readonly onBack: () => void };

/** 一张表下面的按钮：返回，和往下走。 */
function Buttons({
	act,
	name,
	pending = false,
	onAct,
	onBack,
}: {
	readonly act: string;
	readonly name: string;
	readonly pending?: boolean;
	readonly onAct: () => void;
	readonly onBack: () => void;
}) {
	const { t } = useMessages(messages);
	return (
		<Stack align="center" direction="row" gap="small" style={{ justifyContent: "flex-end" }}>
			<Button data-ports-share-back="" disabled={pending} hierarchy="secondary" onClick={onBack}>
				{t("back")}
			</Button>
			<Button data-ports-share-act={name} onClick={onAct} pending={pending}>
				{act}
			</Button>
		</Stack>
	);
}

/** 开一个分享（`replaces`：换掉正开着的那个），确认了才开。 */
function ShareForm({
	row,
	machine,
	link,
	manage,
	start,
	replaces,
	onBack,
	onDone,
}: FormProps & {
	readonly start: ShareMode;
	readonly replaces: string | undefined;
	readonly onDone: (share: Share, password: string | undefined) => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const [mode, setMode] = useState(start);
	const [when, setWhen] = useState(AN_HOUR);
	const [password, setPassword] = useState(randomPassword);
	const [tried, setTried] = useState(false);
	const [asked, setAsked] = useState<{ readonly until: ShareUntil; readonly at: number }>();
	const { forward, port } = row;
	if (asked !== undefined) {
		const confirm = async () => {
			const made = await action.run((ctx) =>
				manage.share(
					{
						machine,
						forward,
						port,
						mode,
						until: asked.until,
						...(mode === "password" ? { password } : {}),
						...(replaces === undefined ? {} : { replaces }),
					},
					ctx,
				),
			);
			if (made.kind === "done") onDone(made.value, mode === "password" ? password : undefined);
		};
		return (
			<Stack align="stretch" data-ports-share-confirm={mode} gap="medium">
				<RowList>
					<ValueRow label={t("port")} value={row.name === "" ? String(port) : `${port} · ${row.name}`} />
					<ValueRow label={t("shareWho")} value={t(MODES[mode])} />
					<ValueRow label={t("shareEnds")} value={formatTime(asked.at, MOMENT)} />
				</RowList>
				<RowNote>{t("shareRisk")}</RowNote>
				{replaces === undefined ? null : <RowNote>{t("switchHint")}</RowNote>}
				<ErrorLine text={action.error} />
				<Buttons
					act={t("shareConfirm")}
					name="confirm"
					onAct={confirm}
					onBack={() => setAsked(undefined)}
					pending={action.pending}
				/>
			</Stack>
		);
	}
	const until = untilOf(when);
	const next = () => {
		setTried(true);
		if (until !== undefined && (mode === "public" || goodPassword(password))) setAsked(until);
	};
	return (
		<Stack align="stretch" data-ports-share-form="" gap="medium">
			<RowList>
				<PickRow
					data={{ "data-ports-share-who": mode }}
					label={t("shareWho")}
					onPick={setMode}
					options={link.modes.map((value) => ({ value, label: t(MODES[value]) }))}
					presentation="dropdown"
					value={mode}
				/>
				{mode === "password" ? (
					<PasswordRows
						onChange={setPassword}
						onSubmit={next}
						password={password}
						wrong={tried && !goodPassword(password)}
					/>
				) : null}
				<WhenRows onChange={setWhen} when={when} wrong={tried && until === undefined} />
			</RowList>
			<RowNote>{mode === "password" ? t("sharePasswordHint") : t("sharePublicHint")}</RowNote>
			<Buttons act={t("continue")} name="next" onAct={next} onBack={onBack} />
		</Stack>
	);
}

/** 改截止时间，从现在算起。 */
function TimeForm({ row, machine, manage, share, onBack }: FormProps & { readonly share: Share }) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const [when, setWhen] = useState(AN_HOUR);
	const [tried, setTried] = useState(false);
	const save = async () => {
		setTried(true);
		const until = untilOf(when);
		if (until === undefined) return;
		const saved = await action.run((ctx) =>
			manage.changeShare(
				{ machine, forward: row.forward, share: share.id, version: share.version, until: until.until },
				ctx,
			),
		);
		if (saved.kind === "done") onBack();
	};
	return (
		<Stack align="stretch" data-ports-share-time-form="" gap="medium">
			<RowList>
				<WhenRows onChange={setWhen} when={when} wrong={tried && untilOf(when) === undefined} />
			</RowList>
			<RowNote>{t("timeHint")}</RowNote>
			<ErrorLine text={action.error} />
			<Buttons act={t("save")} name="save" onAct={save} onBack={onBack} pending={action.pending} />
		</Stack>
	);
}

/** 换密码。 */
function PasswordForm({
	row,
	machine,
	manage,
	share,
	onBack,
	onDone,
}: FormProps & { readonly share: Share; readonly onDone: (share: Share, password: string) => void }) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const [password, setPassword] = useState(randomPassword);
	const [tried, setTried] = useState(false);
	const save = async () => {
		setTried(true);
		if (!goodPassword(password) || action.pending) return;
		const saved = await action.run((ctx) =>
			manage.changeShare({ machine, forward: row.forward, share: share.id, version: share.version, password }, ctx),
		);
		if (saved.kind === "done") onDone(saved.value, password);
	};
	return (
		<Stack align="stretch" data-ports-share-password-form="" gap="medium">
			<RowList>
				<PasswordRows
					onChange={setPassword}
					onSubmit={save}
					password={password}
					wrong={tried && !goodPassword(password)}
				/>
			</RowList>
			<RowNote>{t("resetHint")}</RowNote>
			<ErrorLine text={action.error} />
			<Buttons act={t("save")} name="save" onAct={save} onBack={onBack} pending={action.pending} />
		</Stack>
	);
}

/** 到 `at` 还剩几秒，一直更新；快到时每秒一次，平时半分钟一次。 */
function useSecondsLeft(at: number): number {
	const [now, setNow] = useState(Date.now);
	const left = Math.max(0, Math.ceil((at - now) / 1000));
	const often = left <= 120;
	useEffect(() => {
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), often ? 1_000 : 30_000);
		return () => clearInterval(timer);
	}, [often]);
	return left;
}

const UNITS = [
	["day", 86_400],
	["hour", 3_600],
	["minute", 60],
	["second", 1],
] as const;

/** `seconds` 秒写成天、小时、分钟，只留最大的两样，不到一分钟才说秒。 */
function duration(seconds: number): string {
	const first = UNITS.findIndex(([, size]) => seconds >= size);
	const shown = first < 0 || first === 3 ? UNITS.slice(3) : UNITS.slice(first, Math.min(first + 2, 3));
	let rest = seconds;
	const parts: string[] = [];
	for (const [unit, size] of shown) {
		const count = Math.floor(rest / size);
		rest -= count * size;
		if (count > 0 || parts.length === 0)
			parts.push(formatNumber(count, { style: "unit", unit, unitDisplay: "long" }));
	}
	return parts.join(" ");
}
