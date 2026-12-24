// Hooty：端口的对外分享界面（`share-part.tsx`）：开分享先选谁能看、到什么时候，再确认端口、范围和截止时间才真的开；
// 默认密码分享、一小时、随机密码；密码只在刚设好时显示；自己选的时间超出范围、密码太短都不往下走；
// 换分享方式带着换掉的那个；改时间、换密码、停止各走各的；结束的原因、没连着、网站没启动都说出来；没有权限的什么都按不了。

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { constant, BACKGROUND_CONTEXT as context, PluginError } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandInAnswers, standIn } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor } from "@testing-library/dom";
import { type Forward, type ForwardLink, PortsKind, type PortsSwitch, type Share } from "../contract.ts";
import { ForwardSheet } from "../forward-sheet.tsx";
import { randomPassword } from "../share-part.tsx";

const pi = ids.workspace("pi");
const ports = ids.thing("ports", PortsKind);
const machine = "machine-1" as MachineId;
const ALL_ON: PortsSwitch[] = [];
const NO_READ = [] as const;

const ROW: Forward = {
	forward: "web" as Forward["forward"],
	port: 3000,
	name: "Shop",
	public: false,
	opened: null,
	url: "https://fwd--box--web.example",
	publicUrl: null,
	serving: true,
};
const ONLINE: ForwardLink = { state: "online", modes: ["password", "public"] };
const HOUR = 3_600_000;

function shareOf(more: Partial<Share> = {}): Share {
	return {
		id: "s1",
		url: "https://pub--abc.example",
		mode: "password",
		state: "live",
		version: 3,
		expiresAt: Date.now() + 2 * HOUR,
		...more,
	};
}

function Sheet({ row, link, can }: { readonly row: Forward; readonly link: ForwardLink; readonly can: boolean }) {
	const hold = useThing(PortsKind, pi, ports, NO_READ);
	const manage = hold.kind === "ready" ? hold.held.can.manage : undefined;
	if (manage === undefined) return null;
	return (
		<ForwardSheet
			link={link}
			machine={machine}
			manage={can ? manage : undefined}
			name="This computer"
			onClose={() => {}}
			row={row}
			section={{ current: null }}
		/>
	);
}

describe("对外分享", () => {
	let page: PageStandIns | undefined;

	afterEach(async () => {
		const opened = page;
		page = undefined;
		try {
			assert.deepEqual(opened?.errors ?? [], []);
		} finally {
			await opened?.close(context);
		}
	});

	async function opened(answers?: StandInAnswers): Promise<PageStandIns> {
		page = await pageStandIns(
			{
				as: { person: ids.person("olga"), name: "Olga", owner: true },
				builtIns: ["things", "environments", "transcript", "preferences", "ports", "radius"],
				tree: {
					workspace: pi,
					kind: ids.kind("pi.things.pi"),
					name: "Pi",
					things: [{ thing: ports, kind: PortsKind.name, name: "Port forwards", ticks: ["manage"] }],
				},
				serve: [
					standIn(PortsKind, ({ answer }) => ({
						open: (args, ctx) => answer("open", args, ctx),
						setPublic: (args, ctx) => answer("setPublic", args, ctx),
						share: (args, ctx) => answer("share", args, ctx),
						changeShare: (args, ctx) => answer("changeShare", args, ctx),
						stopShare: (args, ctx) => answer("stopShare", args, ctx),
						close: (args, ctx) => answer("close", args, ctx),
						forwardsOn: (args, ctx) => answer("forwardsOn", args, ctx),
						forwardPort: (args, ctx) => answer("forwardPort", args, ctx),
						closePort: (args, ctx) => answer("closePort", args, ctx),
						disabled: () => constant(ALL_ON),
						switchTool: (args, ctx) => answer("switchTool", args, ctx),
					})),
				],
				...(answers === undefined ? {} : { answers }),
			},
			context,
		);
		return page;
	}

	const show = (row: Forward, link = ONLINE, can = true) => page!.render(<Sheet can={can} link={link} row={row} />);
	const calls = () => page!.log.calls.map(({ method, args }) => ({ method, args }) as { method: string; args: never });
	const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
		waitFor(() => {
			const found = document.querySelector<T>(selector);
			assert.ok(found !== null, `${selector} there`);
			return found;
		});
	const press = async (selector: string) => page!.user.click(await find(selector));
	const text = () => document.body.textContent ?? "";
	const none = (selector: string) => assert.equal(document.querySelector(selector), null, selector);

	it("默认密码、一小时；确认了端口、范围和截止时间才开，密码显示一次", async () => {
		const made = shareOf({ expiresAt: Date.now() + HOUR });
		await opened(({ method }) => (method === "share" ? made : undefined));
		show(ROW);
		await find("[data-ports-share-start]");
		none("[data-ports-public-switch]");
		assert.ok(text().includes("Only you can open it"));
		await press("[data-ports-share-start]");
		const password = (await find<HTMLInputElement>("[data-ports-share-password-input]")).value;
		assert.match(password, /^[a-z2-9]{16}$/);
		await press('[data-ports-share-act="next"]');
		const confirm = await find('[data-ports-share-confirm="password"]');
		for (const part of ["3000 · Shop", "People with the password", "changing and deleting"])
			assert.ok(confirm.textContent!.includes(part), part);
		assert.deepEqual(calls(), [], "没确认之前什么都没开");
		await press('[data-ports-share-act="confirm"]');
		await waitFor(() => none("[data-ports-share-confirm]"));
		assert.deepEqual(calls(), [
			{
				method: "share",
				args: { machine, forward: "web", port: 3000, mode: "password", until: { seconds: 3600 }, password },
			},
		]);
		show({ ...ROW, share: made });
		assert.equal((await find("[data-ports-share-password]")).textContent, password);
		assert.equal((await find('[data-ports-open="public"]')).getAttribute("href"), made.url);
		await find('[data-ports-copy="password"]');
	});

	it("刚打开页面时已经在分享的，不显示密码；剩余时间和截止时间都有", async () => {
		await opened();
		show({ ...ROW, share: shareOf() });
		await find('[data-ports-share-mode="password"]');
		none("[data-ports-share-password]");
		assert.match(text(), /(?:2 hours|1 hour 59 minutes) left/);
		await find(`[data-ports-share-ends]`);
	});

	it("密码太短、自选时间超出范围都不往下走，改对了才行", async () => {
		await opened();
		show(ROW);
		await press("[data-ports-share-start]");
		const input = await find<HTMLInputElement>("[data-ports-share-password-input]");
		await page!.user.clear(input);
		await page!.user.type(input, "short");
		await press('[data-ports-share-act="next"]');
		await find("[data-ports-share-form] [data-error-line]");
		await press("[data-ports-share-generate]");
		await waitFor(() => none("[data-ports-share-form] [data-error-line]"));
		await press('[data-ports-share-term] [role="combobox"]');
		await page!.user.click(await page!.screen.findByRole("option", { name: "At a time you pick" }));
		const at = await find<HTMLInputElement>("[data-ports-share-at]");
		assert.equal(at.type, "datetime-local");
		fireEvent.change(at, { target: { value: "2020-01-01T10:00" } });
		await press('[data-ports-share-act="next"]');
		await find("[data-ports-share-form] [data-error-line]");
		none("[data-ports-share-confirm]");
		const soon = new Date(Date.now() + 5 * HOUR);
		soon.setSeconds(0, 0);
		const local = new Date(soon.getTime() - soon.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
		fireEvent.change(at, { target: { value: local } });
		await press('[data-ports-share-act="next"]');
		await press('[data-ports-share-act="confirm"]');
		await waitFor(() => assert.equal(calls().length, 1));
		assert.deepEqual((calls()[0]!.args as { until: unknown }).until, { at: soon.getTime() });
	});

	it("换成公开要再确认一次，带着换掉的那个；没成就说为什么", async () => {
		await opened(({ method }) => {
			if (method !== "share") return undefined;
			throw new PluginError("pi.radius.refused", "refused", {
				message: { namespace: "pi.radius", key: "shareStale", params: [] },
				details: "",
			});
		});
		show({ ...ROW, share: shareOf() });
		await press('[data-ports-share-switch="public"]');
		none("[data-ports-share-password-input]");
		await press('[data-ports-share-act="next"]');
		const confirm = await find('[data-ports-share-confirm="public"]');
		assert.ok(confirm.textContent!.includes("The link shared until now stops working"));
		await press('[data-ports-share-act="confirm"]');
		await waitFor(() => assert.ok(text().includes("This changed in the meantime")));
		assert.deepEqual(calls(), [
			{
				method: "share",
				args: { machine, forward: "web", port: 3000, mode: "public", until: { seconds: 3600 }, replaces: "s1" },
			},
		]);
	});

	it("改时间、换密码、停止，各带着看到的版本", async () => {
		const share = shareOf();
		await opened(({ method }) => (method === "changeShare" ? { ...share, version: 4 } : null));
		show({ ...ROW, share });
		await press("[data-ports-share-time]");
		await press('[data-ports-share-act="save"]');
		await press("[data-ports-share-reset]");
		const { value: password } = await find<HTMLInputElement>("[data-ports-share-password-input]");
		await press('[data-ports-share-act="save"]');
		assert.equal((await find("[data-ports-share-password]")).textContent, password);
		await press("[data-ports-share-stop]");
		const same = { machine, forward: "web", share: "s1" };
		await waitFor(() =>
			assert.deepEqual(calls(), [
				{ method: "changeShare", args: { ...same, version: 3, until: { seconds: 3600 } } },
				{ method: "changeShare", args: { ...same, version: 3, password } },
				{ method: "stopShare", args: same },
			]),
		);
	});

	it("结束的说为什么；没连着、网站没启动说清楚，也开不了；没有权限的什么都按不了", async () => {
		await opened();
		for (const [state, words] of [
			["expired", "Sharing expired"],
			["revoked", "Sharing stopped"],
			["used_up", "data allowance is used up"],
			["changed", "another program is on this port"],
		] as const) {
			show({ ...ROW, share: shareOf({ state }) });
			assert.ok((await find(`[data-ports-share-ended="${state}"]`)).textContent!.includes(words), state);
			none('[data-ports-open="public"]');
			await find("[data-ports-share-start]");
		}
		const states: readonly (readonly [ForwardLink, boolean, string])[] = [
			[{ state: "offline", modes: [] }, true, "This computer is offline"],
			[{ state: "connecting", modes: [] }, true, "Connecting…"],
			[{ state: "online", modes: [] }, true, "doesn't offer sharing"],
			[ONLINE, false, "Nothing is running on this port"],
		];
		for (const [link, serving, words] of states) {
			show({ ...ROW, serving }, link);
			await waitFor(() => assert.ok(text().includes(words), words));
			if (link.modes.length === 0) none("[data-ports-share-start]");
		}
		show({ ...ROW, share: shareOf({ url: null }) }, ONLINE, false);
		await waitFor(() => none("[data-ports-share-stop]"));
		none("[data-ports-share-time]");
		none('[data-ports-copy="public"]');
	});
});

describe("随机密码", () => {
	it("每次都不同，只用不容易看混的字", () => {
		const made = Array.from({ length: 200 }, randomPassword);
		assert.equal(new Set(made).size, made.length);
		for (const password of made) assert.match(password, /^[a-hjkmnp-z2-9]{16}$/);
	});
});
