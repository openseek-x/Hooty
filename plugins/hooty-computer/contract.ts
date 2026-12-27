import {
	agentTool,
	arr,
	bool,
	type Contract,
	int,
	lit,
	method,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	type ThingKind,
	union,
} from "@earendil-works/pi-roam/v1";
import {
	ConversationKey,
	toolSwitches,
} from "@earendil-works/pi-roam/v1/harness";
import { computer } from "./plugin.ts";

export const appNames = ["boop-lab", "boop", "textedit"] as const;
export const AppName = oneOf(...appNames);
export type AppName = Static<typeof AppName>;
export { verbs } from "./verbs.ts";

import { verbs } from "./verbs.ts";

const kind = computer.thing("tools", toolSwitches(verbs, "Computer Use"));
export const ComputerTools: ThingKind<
	Contract,
	{ disabled: string[] },
	unknown
> = kind;
// pilot 是旧的逐项接口，只在隔离测试改写 verbs 后才会出现。
export const toolName = (verb: Call["op"] | "pilot") =>
	agentTool(ComputerTools.name, verb);
export const Token = str({ min: 36, max: 36 });
export const Text = str({ max: 16384 });
const Choice = oneOf("normal", "priority");
const ControlRef = oneOf(
	"body",
	"submit",
	"normal",
	"priority",
	"flag",
	"pages",
);
const InteractionState = obj({
	selection: Choice,
	checked: bool(),
	page: int(),
	pages: int(),
});
export const Action = union([
	obj({ kind: lit("select"), ref: Choice }),
	obj({ kind: lit("check"), ref: lit("flag"), checked: bool() }),
	obj({
		kind: lit("scroll"),
		ref: lit("pages"),
		direction: oneOf("up", "down"),
	}),
	obj({ kind: lit("replace"), text: Text }),
	obj({ kind: lit("append"), text: Text }),
	obj({ kind: lit("submit") }),
	obj({ kind: lit("resize"), preset: oneOf("compact", "wide") }),
	obj({ kind: lit("click"), ref: lit("submit") }),
]);
export type Action = Static<typeof Action>;
const DraftId = oneOf("draft-a", "draft-b");
export const AppCall = union([
	obj({ op: lit("discover"), app: AppName }),
	obj({ op: lit("launch"), app: lit("boop-lab") }),
	obj({ op: lit("editor"), app: lit("boop-lab") }),
	obj({
		op: lit("fill"),
		app: lit("boop-lab"),
		snapshot: Token,
		text: str({ min: 1, max: 1024 }),
	}),
]);
export type AppCall = Static<typeof AppCall>;
// General control API. All IDs are issued by the host, not bundle names or paths.
export const Intent = oneOf(
	"text",
	"richText",
	"spreadsheet",
	"presentation",
	"image",
	"pdf",
	"named",
);
export type Intent = Static<typeof Intent>;
const Operation = oneOf("fill", "replace", "check", "select", "scroll");
const Role = oneOf(
	"textField",
	"textArea",
	"checkBox",
	"button",
	"radioButton",
	"row",
	"scrollBar",
);
const Effect = oneOf("send", "publish", "delete");
export const NativeRequest = union([
	// Selecting a candidate is only meaningful as part of an actual open.
	// No grant, approval method, executable identity or UI route on this wire.
	obj({
		op: lit("candidates"),
		intent: opt(Intent),
		query: opt(str({ min: 1, max: 80 })),
	}),
	obj({
		op: lit("open"),
		candidate: Token,
		reason: str({ min: 1, max: 160 }),
	}),
	obj({ op: lit("resume") }),
	obj({ op: lit("apps") }),
	obj({ op: lit("open"), app: Token }),
	obj({ op: lit("windows"), app: Token }),
	obj({ op: lit("menu"), app: Token }),
	obj({ op: lit("effect"), app: Token, window: Token, operation: Effect }),
	obj({
		op: lit("commitEffect"),
		app: Token,
		operation: Effect,
		snapshot: Token,
		ref: Token,
	}),
	obj({ op: lit("newDocument"), app: Token, snapshot: Token, ref: Token }),
	obj({ op: lit("observe"), app: Token, window: Token }),
	obj({
		op: lit("locate"),
		app: Token,
		operation: Operation,
		role: opt(Role),
		label: opt(str({ min: 1, max: 256 })),
	}),
	obj({
		op: lit("find"),
		app: Token,
		window: Token,
		operation: Operation,
		role: opt(Role),
		label: opt(str({ min: 1, max: 256 })),
	}),
	obj({
		op: lit("fill"),
		app: Token,
		snapshot: Token,
		ref: Token,
		text: str({ min: 1, max: 1024 }),
	}),
	obj({
		op: lit("replace"),
		app: Token,
		snapshot: Token,
		ref: Token,
		text: str({ min: 1, max: 1024 }),
	}),
	obj({ op: lit("select"), app: Token, snapshot: Token, ref: Token }),
	obj({
		op: lit("scroll"),
		app: Token,
		snapshot: Token,
		ref: Token,
		direction: oneOf("up", "down"),
	}),
	obj({
		op: lit("check"),
		app: Token,
		snapshot: Token,
		ref: Token,
		checked: bool(),
	}),
]);
export type NativeRequest = Static<typeof NativeRequest>;
const SurfaceNode = obj({
	parent: int(),
	role: str({ max: 24 }),
	label: opt(str({ max: 256 })),
	enabled: opt(bool()),
	empty: opt(bool()),
	checked: opt(bool()),
	selected: opt(bool()),
	position: opt(int()),
	ref: opt(Token),
	operation: opt(Operation),
});
export const Call = union([
	obj({ op: lit("native"), request: NativeRequest }),
	AppCall,
	obj({ op: lit("status") }),
	obj({ op: lit("windows") }),
	obj({ op: lit("observe"), target: opt(DraftId) }),
	obj({ op: lit("capture"), snapshot: Token }),
	obj({ op: lit("act"), snapshot: Token, action: Action }),
	obj({ op: lit("request_user"), reason: str({ max: 240 }) }),
]);
export type Call = Static<typeof Call>;
const WindowInfo = obj({
	target: DraftId,
	width: int(),
	height: int(),
	minimized: bool(),
	resizable: bool(),
});
const NativeNode = obj({
	parent: int(),
	role: oneOf(
		"window",
		"group",
		"radioGroup",
		"scrollBar",
		"scrollArea",
		"list",
		"table",
		"row",
		"toolbar",
		"splitGroup",
		"textField",
		"textArea",
		"button",
		"label",
		"checkBox",
		"radioButton",
		"slider",
		"image",
		"link",
		"popup",
	),
	enabled: opt(bool()),
	ref: opt(ControlRef),
});
export const Answer = obj({
	candidates: opt(
		arr(
			obj({ name: str({ max: 80 }), candidate: opt(Token), app: opt(Token) }),
		),
	),
	match: opt(SurfaceNode),
	// The target and actual message or content exist only on the native side.
	effect: opt(obj({ operation: Effect, ref: Token })),
	commands: opt(
		arr(
			obj({
				ref: Token,
				operation: lit("newDocument"),
				label: str({ min: 1, max: 96 }),
			}),
		),
	),
	windowRef: opt(Token),
	targets: opt(arr(obj({ app: Token, name: str({ max: 80 }) }))),
	nativeWindows: opt(
		arr(obj({ ref: Token, width: int(), height: int(), minimized: bool() })),
	),
	surface: opt(
		obj({ window: Token, snapshot: Token, nodes: arr(SurfaceNode) }),
	),
	app: opt(AppName),
	editor: opt(obj({ role: lit("textArea"), empty: bool(), canFill: bool() })),
	image: opt(
		obj({
			type: lit("image"),
			mimeType: lit("image/png"),
			data: str({ max: 88000 }),
		}),
	),
	boxes: opt(
		arr(
			obj({
				ref: ControlRef,
				x: int(),
				y: int(),
				width: int(),
				height: int(),
				masked: bool(),
			}),
		),
	),
	interaction: opt(InteractionState),
	window: opt(WindowInfo),
	inventory: opt(arr(WindowInfo)),
	tree: opt(arr(NativeNode)),
	status: str(),
	snapshot: opt(Token),
	text: opt(Text),
	message: opt(str()),
	receipt: opt(int()),
	target: opt(DraftId),
	windows: opt(arr(DraftId)),
	controls: opt(
		arr(
			obj({
				ref: ControlRef,
				role: oneOf(
					"textField",
					"button",
					"radioButton",
					"checkBox",
					"scrollBar",
				),
				action: oneOf("edit", "click", "select", "check", "scroll"),
				needsConfirmation: bool(),
			}),
		),
	),
});
export type Answer = Static<typeof Answer>;
export const PanelState = obj({
	available: bool(),
	mode: oneOf("sandbox", "rehearsal", "ax", "apps", "native"),
	nativeApps: opt(arr(obj({ app: Token, name: str({ max: 80 }) }))),
	applications: opt(arr(obj({ app: AppName, granted: bool(), state: str() }))),
	running: bool(),
	target: oneOf("draft-a", "draft-b"),
	phase: oneOf("idle", "busy", "ready", "working", "review"),
	revision: int(),
	allowed: bool(),
	text: Text,
	receipt: int(),
	notice: str(),
	review: opt(
		obj({
			id: Token,
			body: Text,
			recipient: str(),
			deadline: int(),
			before: Text,
			kind: oneOf("replace", "submit"),
		}),
	),
	events: arr(obj({ at: int(), kind: str() })),
});
export type PanelState = Static<typeof PanelState>;
export const OwnerAction = union([
	obj({ op: lit("revoke_native"), app: Token }),
	obj({ op: lit("grant_app"), app: AppName }),
	obj({ op: lit("revoke_app"), app: AppName }),
	obj({ op: lit("enable") }),
	obj({ op: lit("stop") }),
	obj({ op: lit("revoke") }),
	obj({ op: lit("edit"), text: Text, revision: int() }),
	obj({ op: lit("decide"), id: Token, approve: bool() }),
	obj({ op: lit("select"), target: oneOf("draft-a", "draft-b") }),
]);
export type OwnerAction = Static<typeof OwnerAction>;

// 以下是实际提供给模型的接口。应用用名称指代，窗口和快照由本机签名程序签发。
const Ref = int();
const Way = oneOf("up", "down", "left", "right");
export const MacAction = union([
	obj({ kind: lit("click"), ref: Ref, double: opt(bool()) }),
	obj({ kind: lit("click"), x: int(), y: int(), double: opt(bool()) }),
	obj({ kind: lit("contextMenu"), ref: Ref }),
	obj({ kind: lit("setText"), ref: Ref, text: str({ max: 20000 }) }),
	obj({
		kind: lit("type"),
		ref: opt(Ref),
		text: str({ min: 1, max: 20000 }),
	}),
	obj({
		kind: lit("key"),
		key: str({ min: 1, max: 16 }),
		modifiers: opt(arr(oneOf("command", "shift", "option", "control"))),
		times: opt(int()),
	}),
	obj({
		kind: lit("selectText"),
		ref: Ref,
		text: str({ min: 1, max: 20000 }),
		occurrence: opt(int()),
	}),
	obj({ kind: lit("scroll"), ref: Ref, direction: Way, pages: opt(int()) }),
	obj({ kind: lit("select"), ref: Ref }),
	obj({ kind: lit("adjust"), ref: Ref, direction: oneOf("up", "down") }),
	obj({ kind: lit("menu"), path: arr(str({ min: 1, max: 200 })) }),
]);
export type MacAction = Static<typeof MacAction>;
const MacName = str({ min: 1, max: 80 });
export const MacRequest = union([
	obj({ op: lit("apps"), kind: opt(Intent) }),
	obj({ op: lit("open"), app: MacName, reason: str({ min: 1, max: 160 }) }),
	obj({ op: lit("windows"), app: MacName }),
	obj({ op: lit("read"), app: MacName, window: Token }),
	obj({ op: lit("screenshot"), app: MacName, window: Token }),
	obj({
		op: lit("act"),
		app: MacName,
		window: opt(Token),
		snapshot: opt(Token),
		action: MacAction,
	}),
]);
export type MacRequest = Static<typeof MacRequest>;
const Size = obj({ width: int(), height: int() });
export const MacAnswer = obj({
	status: str(),
	message: opt(str()),
	apps: opt(arr(obj({ name: MacName, open: bool() }))),
	windows: opt(
		arr(
			obj({
				window: Token,
				title: opt(str({ max: 400 })),
				width: int(),
				height: int(),
				minimized: bool(),
				main: bool(),
			}),
		),
	),
	window: opt(Token),
	snapshot: opt(Token),
	screen: opt(str()),
	partial: opt(bool()),
	choices: opt(arr(str({ max: 400 }))),
	pressed: opt(int()),
	image: opt(
		obj({
			type: lit("image"),
			mimeType: lit("image/jpeg"),
			data: str({ max: 540000 }),
		}),
	),
	imageSize: opt(Size),
	windowSize: opt(Size),
});
export type MacAnswer = Static<typeof MacAnswer>;
const bound = { conversation: ConversationKey, run: Token };
export const WorkerDesk = computer.remote("desk", {
	version: 4,
	params: { session: SessionId, worker: Token },
	hostAddress: () => Server(),
	admission: obj({}),
	// 签名程序是否随本次服务启动。没有它时功能不可用，不能让模型放弃其他办法。
	state: { host: bool() },
	methods: {
		begin: method(obj(bound)),
		finish: method(obj(bound)),
		invoke: method(obj({ ...bound, call: Call }), Answer),
		mac: method(obj({ ...bound, request: MacRequest }), MacAnswer),
	},
});
