// The ports plugin's contract (`@earendil-works/pi-roam/v1/ports`): port forwards, a program listening on a machine's port
// (a dev server on 5173) reached at an address of its own through whatever carries the machine's forwards (a relay).
// The plugin knows no carrier: a forward's id and addresses are its carrier's. Data only: every facet imports it.

import {
	admin,
	arr,
	type Brand,
	bool,
	editor,
	type IdOf,
	int,
	KindName,
	listOf,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	Problem,
	Server,
	SessionId,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { AgentTools, ConversationKey, MANAGE } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { portsPlugin } from "./plugin.ts";

// The plugin's message catalog, for translations (`translations`).
export { messages } from "./messages.ts";

/** A forward's id, its carrier's: lowercase letters and digits, 1 to 24 (Radius puts it in a DNS label). */
export type ForwardId = Brand<string, "pi.ports.forward">;
export const ForwardId = str<ForwardId>({ pattern: "^[a-z0-9]{1,24}$" });

/** A port of a machine. */
export const Port = int({ min: 1, max: 65535 });

/** The most characters a forward's name has (pi-env's limit, so every carrier takes it). */
export const NAME_MAX = 40;

/** A forward's name: at most `NAME_MAX` characters, no control characters; `""` clears it. */
export const ForwardName = str({ max: NAME_MAX, pattern: "^[^\\u0000-\\u001f\\u007f]*$" });

/**
 * How a forward was opened, kept with it by its carrier: by an agent's tool in a session (its conversation), or by a
 * person in Settings. What a later cleanup reads to know what it may close.
 */
export const Opened = union([
	obj({ kind: lit("agent"), session: SessionId, conversation: ConversationKey }),
	obj({ kind: lit("person"), person: PersonId }),
]);

/** How a forward was opened (see `Opened`). */
export type Opened = Static<typeof Opened>;

// Hooty：对外分享。谁能看、到什么时候由云端说了算，这里只是它现在的样子。

/** 对外分享的两种方式：输对密码才能看，或者有链接就能看。 */
export const ShareMode = oneOf("password", "public");
export type ShareMode = Static<typeof ShareMode>;

/** 分享现在怎样：能用、到期了、停掉了、流量用完了，或者端口上换了别的程序而自动停掉。 */
export const ShareState = oneOf("live", "expired", "revoked", "used_up", "changed");
export type ShareState = Static<typeof ShareState>;

/**
 * 一个对外分享。停掉、到期的不会再活过来，再分享就是新的编号和新的网址。`version` 改一次加一，改的时候要带上看到的那一版；
 * `expiresAt` 是云端的时间（毫秒）；`url` 只有主人看得到，别人看到的是 `null`。密码从来不在这里。
 */
export const Share = obj({
	id: str({ max: 64 }),
	url: union([str(), nul()]),
	mode: ShareMode,
	state: ShareState,
	version: int(),
	expiresAt: int(),
});
export type Share = Static<typeof Share>;

/** 密码的长度，按 UTF-8 字节算（云端的哈希只看前 72 个字节）。 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 72;

/** 期限：从现在起多少秒，或者到什么时候（毫秒）。最短 1 分钟，最长 30 天，以云端的时钟为准。 */
export const ShareUntil = union([obj({ seconds: int({ min: 60, max: 30 * 86_400 }) }), obj({ at: int({ min: 1 }) })]);
export type ShareUntil = Static<typeof ShareUntil>;

/** 这台电脑和云端连得怎样，能用哪几种方式分享（云端没明说的一律不能）。`failed`：连上了，但名单没报上去。 */
export const ForwardLink = obj({
	state: oneOf("connecting", "online", "offline", "failed"),
	modes: arr(ShareMode),
});
export type ForwardLink = Static<typeof ForwardLink>;

/**
 * A forward as everyone sees it: its id, the port it reaches, its name (`""`: none), whether anyone may open it
 * without signing in (`public`), how this Pi opened it (`null`: this Pi didn't, as one made on a machine by hand), its
 * address (`null` while its carrier doesn't know it yet) and its public address (`null` unless public and known).
 * Hooty：`share` 是最近一次对外分享（没分享过就没有），`serving` 是端口上现在有没有程序在听（不知道就没有）。
 */
export const Forward = obj({
	forward: ForwardId,
	port: Port,
	name: str(),
	public: bool(),
	opened: union([Opened, nul()]),
	url: union([str(), nul()]),
	publicUrl: union([str(), nul()]),
	share: opt(Share),
	serving: opt(bool()),
});

/** A forward (see `Forward`). */
export type Forward = Static<typeof Forward>;

/** 给主人以外的人看的样子：分享的网址拿到就能打开，不能跟着“能看端口列表”一起给出去。 */
export function withoutShareUrl(forward: Forward): Forward {
	const { share } = forward;
	return share === undefined || share.url === null ? forward : { ...forward, share: { ...share, url: null } };
}

/**
 * Whether a machine can forward now: ready, unavailable and why (signed out, remote access off, the machine offline),
 * or never: its kind carries no forwards (an SSH host).
 * Hooty：有 `link` 的走限时分享；没有的还是上游那种一直公开的开关。
 */
export const ForwardStatus = union([
	obj({ kind: lit("ready"), link: opt(ForwardLink) }),
	obj({ kind: lit("unavailable"), problem: Problem, link: opt(ForwardLink) }),
	obj({ kind: lit("none") }),
]);

/** Whether a machine can forward now (see `ForwardStatus`). */
export type ForwardStatus = Static<typeof ForwardStatus>;

/** A machine's forwards as its carrier knows them, by port, and whether it can forward now. */
export const MachineForwards = obj({ status: ForwardStatus, forwards: arr(Forward) });

/** A machine's forwards (see `MachineForwards`). */
export type MachineForwards = Static<typeof MachineForwards>;

/** The agents' port forward tools' switches, each its tool's last part (`pi__ports__forwards__list`), in order. */
export const PORTS_SWITCHES = ["list", "open", "close"] as const;

/** A port forwards switch: a tool's, or `manage` (the kind's own tools). */
const PortsSwitch = oneOf(...PORTS_SWITCHES, MANAGE);

/** A port forwards switch (see `PortsSwitch`). */
export type PortsSwitch = Static<typeof PortsSwitch>;

/** The switches off. */
const Disabled = arr(PortsSwitch);

/** Hooty v1 includes timed shares. Keep its original contract for existing installations. */
const PortsKindV1 = portsPlugin.thing("forwards", {
	// One of the agent tools, under their heading in Settings; implementing it at version 1 keeps the kind's fingerprint.
	implements: AgentTools,
	version: 1,
	// Override here: people at Editor make one nearer, agents only at Admin (it changes what agents may do).
	make: { atLeast: { people: editor, agents: admin } },
	placeAtLeast: { people: editor, agents: admin },
	override: true,
	state: { disabled: Disabled },
	methods: {
		/** Forwards `port` of `machine` as the calling person; answers the forward (one per port). */
		open: method(obj({ machine: MachineId, port: Port, name: opt(ForwardName), public: opt(bool()) }), Forward),
		/** Makes forward `forward` of `machine` public or private. */
		setPublic: method(obj({ machine: MachineId, forward: ForwardId, public: bool() }), Forward),
		/** Closes forward `forward` of `machine`; nothing happens for one gone. */
		close: method(obj({ machine: MachineId, forward: ForwardId })),
		/**
		 * Hooty：开一个对外分享。`port` 是主人确认时看到的端口，对不上就不开；已经有一个在分享时，要在 `replaces` 里写明顶掉哪个。
		 */
		share: method(
			obj({
				machine: MachineId,
				forward: ForwardId,
				port: Port,
				mode: ShareMode,
				password: opt(str({ max: PASSWORD_MAX })),
				until: ShareUntil,
				replaces: opt(str({ max: 64 })),
			}),
			Share,
		),
		/** 改期限或者重设密码，网址不变。`version` 是主人看到的那一版。 */
		changeShare: method(
			obj({
				machine: MachineId,
				forward: ForwardId,
				share: str({ max: 64 }),
				version: int(),
				password: opt(str({ max: PASSWORD_MAX })),
				until: opt(ShareUntil),
			}),
			Share,
		),
		/** 停掉分享，网址马上失效；本来就停了也没事。 */
		stopShare: method(obj({ machine: MachineId, forward: ForwardId, share: str({ max: 64 }) })),
		/** `machine`'s forwards now, for the agents. */
		forwardsOn: method(obj({ machine: MachineId }), MachineForwards),
		/**
		 * Forwards `port` of `machine` as the agents of `conversation`; answers the forward (one per port).
		 * Hooty：AI 只能开给主人自己看的，不能对外公开。
		 */
		forwardPort: method(
			obj({
				machine: MachineId,
				conversation: ConversationKey,
				port: Port,
				name: opt(ForwardName),
			}),
			Forward,
		),
		/** Closes the forward of `port` of `machine` for the agents; answers it, `null` when there was none. */
		closePort: method(obj({ machine: MachineId, port: Port }), union([Forward, nul()])),
		/** Switches `tool` (or `manage`) on or off, the others as they are; answers the switches off now. */
		switchTool: method(obj({ tool: PortsSwitch, on: bool() }), Disabled),
	},
	ticks: {
		// Version 1 checked this tick before listing forwards.
		read: { label: messages.message("tickRead"), gives: ["disabled"], atLeast: viewer },
		use: {
			label: messages.message("tickUse"),
			for: "agents",
			gives: ["read", "forwardsOn", "forwardPort", "closePort"],
			atLeast: viewer,
		},
		// An Admin's, and an owner's only (checked in the methods: a declaration policy the rungs can't express).
		manage: {
			label: messages.message("tickManage"),
			for: "people",
			gives: ["read", "open", "setPublic", "close", "share", "changeShare", "stopShare"],
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "switchTool"],
			atLeast: { people: editor, agents: admin },
		},
	},
	// The switches off (a make's), left out all on.
	input: obj({ disabled: opt(Disabled) }),
	seed: { name: "Port forward tools", input: {} },
});

/**
 * Port forward tools: one seeded in Pi, an `override` kind (as the coding tools: the nearest in effect at a place
 * applies; people at Editor and agents at Admin make one nearer, Override here), one of the agent tools. They are the
 * agents' alone: what people see and change of a machine's forwards is its Settings' (`ForwardsOn`), whatever tools a
 * place has. Its ticks say who sees the tools' switches (Read: `disabled`), whether the agents have the tools (Use:
 * forwarding a port of the machine their conversation works on, each tool while its switch is on; an owner takes the
 * agents' Use away to keep them from forwarding) and who switches the tools (Edit: people at Editor, agents at Admin, as
 * it changes what agents may do). The switches are a value per thing of the plugin's (`ports-kind.ts`). Every
 * forwarding method names the machine, checked for the agents where the thing is held (the machine rule: their Work).
 */
export const PortsKind = PortsKindV1.evolve((e) =>
	e
		.removeTick("manage")
		.removeMethod("open")
		.removeMethod("setPublic")
		.removeMethod("close")
		.removeMethod("share")
		.removeMethod("changeShare")
		.removeMethod("stopShare"),
);

/** A port forwards thing's id. */
export type PortsId = IdOf<typeof PortsKind>;
export const PortsId = str<PortsId>();

/**
 * Machine `machine`'s forwards, live, for a person who sees the machine at `workspace` (the machine rule: Use or Read on
 * it there), whatever port forward tools the place has: whether it can forward now (`status`) and its forwards, a whole
 * list by port (a forward opened, made public or closed tells its row alone). An owner with Use on the machine opens,
 * makes public and closes them, as the forwards go through the owner's relay (checked in the methods: a policy no
 * rung expresses). Its admission carries the machine's kind.
 */
export const ForwardsOn = portsPlugin.remote("forwards-on", {
	version: 2,
	params: { workspace: WorkspaceId, machine: MachineId },
	hostAddress: () => Server(),
	admission: obj({ kind: KindName, owner: bool() }),
	state: { status: ForwardStatus, forwards: listOf(Forward) },
	methods: {
		/** Forwards `port` as the calling person; answers the forward (one per port). */
		open: method(obj({ port: Port, name: opt(ForwardName), public: opt(bool()) }), Forward),
		/** Makes `forward` public or private. */
		setPublic: method(obj({ forward: ForwardId, public: bool() }), Forward),
		/** Closes `forward`; nothing happens for one gone. */
		close: method(obj({ forward: ForwardId })),
		/**
		 * Hooty：开一个对外分享。`port` 是主人确认时看到的端口，对不上就不开；已经有一个在分享时，要在 `replaces` 里写明顶掉哪个。
		 */
		share: method(
			obj({
				forward: ForwardId,
				port: Port,
				mode: ShareMode,
				password: opt(str({ max: PASSWORD_MAX })),
				until: ShareUntil,
				replaces: opt(str({ max: 64 })),
			}),
			Share,
		),
		/** 改期限或者重设密码，网址不变。`version` 是主人看到的那一版。 */
		changeShare: method(
			obj({
				forward: ForwardId,
				share: str({ max: 64 }),
				version: int(),
				password: opt(str({ max: PASSWORD_MAX })),
				until: opt(ShareUntil),
			}),
			Share,
		),
		/** 停掉分享，网址马上失效；本来就停了也没事。 */
		stopShare: method(obj({ forward: ForwardId, share: str({ max: 64 }) })),
	},
});
