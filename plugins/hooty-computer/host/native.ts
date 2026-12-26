import type { Answer } from "../contract.ts";
export type WindowInfo = NonNullable<Answer["window"]>;
export type WindowId = WindowInfo["target"];
export type InteractionState = NonNullable<Answer["interaction"]>;
export type Tree = NonNullable<Answer["tree"]>;
const containers = new Set([
	"window",
	"group",
	"scrollArea",
	"radioGroup",
	"list",
	"table",
	"row",
	"toolbar",
	"splitGroup",
]);
const leaves = new Set([
	"textField",
	"textArea",
	"button",
	"label",
	"checkBox",
	"radioButton",
	"slider",
	"scrollBar",
	"image",
	"link",
	"popup",
]);
const exact = (x: unknown, keys: string[]): x is Record<string, unknown> =>
	!!x &&
	typeof x === "object" &&
	!Array.isArray(x) &&
	Object.keys(x).every((k) => keys.includes(k));
const dimension = (v: unknown) =>
	typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 16384;
export function ids(value: unknown): value is WindowId[] {
	return (
		Array.isArray(value) &&
		value.length <= 2 &&
		new Set(value).size === value.length &&
		value.every((v) => v === "draft-a" || v === "draft-b")
	);
}
export function windowInfo(w: unknown): w is WindowInfo {
	return (
		exact(w, ["target", "width", "height", "minimized", "resizable"]) &&
		ids([w.target]) &&
		dimension(w.width) &&
		dimension(w.height) &&
		typeof w.minimized === "boolean" &&
		typeof w.resizable === "boolean" &&
		!(w.minimized && w.resizable)
	);
}
export function inventory(
	value: unknown,
	windows: unknown,
): value is WindowInfo[] {
	return (
		ids(windows) &&
		Array.isArray(value) &&
		value.length === windows.length &&
		value.every((v, i) => windowInfo(v) && v.target === windows[i])
	);
}
// The signed helper supplies anonymous pre-order records. Reject unknown fields,
// invalid parentage and forged bindings rather than forwarding raw native data.
export function tree(value: unknown): value is Tree {
	if (!Array.isArray(value) || !value.length || value.length > 64) return false;
	const path: number[] = [],
		refs = new Set<string>();
	for (const [i, n] of value.entries()) {
		if (
			!exact(n, ["parent", "role", "ref", "enabled"]) ||
			typeof n.role !== "string" ||
			typeof n.parent !== "number" ||
			!Number.isInteger(n.parent) ||
			(n.enabled !== undefined && typeof n.enabled !== "boolean") ||
			!(containers.has(n.role) || leaves.has(n.role))
		)
			return false;
		if (i === 0) {
			if (n.role !== "window" || n.parent !== -1) return false;
		} else {
			if (n.role === "window") return false;
			while (path.length && path.at(-1) !== n.parent) path.pop();
			if (!path.length || path.length > 8) return false;
		}
		if (containers.has(n.role)) path.push(i);
		if (n.ref !== undefined) {
			if (
				n.enabled !== true ||
				!(
					(n.role === "radioButton" &&
						(n.ref === "normal" || n.ref === "priority")) ||
					(n.role === "checkBox" && n.ref === "flag") ||
					(n.role === "scrollBar" && n.ref === "pages") ||
					(n.role === "button" && n.ref === "submit") ||
					(n.role === "textField" && n.ref === "body")
				) ||
				refs.has(n.ref)
			)
				return false;
			refs.add(n.ref);
		}
	}
	return (
		refs.has("body") &&
		refs.has("submit") &&
		(refs.size === 2 || refs.size === 6)
	);
}
export function interaction(value: unknown): value is InteractionState {
	return (
		exact(value, ["selection", "checked", "page", "pages"]) &&
		(value.selection === "normal" || value.selection === "priority") &&
		typeof value.checked === "boolean" &&
		value.pages === 5 &&
		typeof value.page === "number" &&
		Number.isInteger(value.page) &&
		value.page >= 0 &&
		value.page < 5
	);
}
export function validBindings(
	refs: unknown,
	nodes: Tree | undefined,
	state: unknown,
) {
	const expected =
		state === undefined
			? ["body", "submit"]
			: ["body", "flag", "normal", "pages", "priority", "submit"];
	if (!nodes && state !== undefined) return false;
	return (
		JSON.stringify(refs) === JSON.stringify(expected) &&
		(!nodes ||
			JSON.stringify(
				nodes
					.map((n) => n.ref)
					.filter(Boolean)
					.sort(),
			) === JSON.stringify(expected))
	);
}
export function controls(
	nodes: Tree | undefined,
	legacy: string[],
	hasText: boolean,
): Answer["controls"] {
	const refs = nodes ? nodes.map((n) => n.ref).filter(Boolean) : legacy;
	return refs.map((ref) => {
		switch (ref) {
			case "body":
				return {
					ref,
					role: "textField",
					action: "edit",
					needsConfirmation: hasText,
				};
			case "submit":
				return {
					ref,
					role: "button",
					action: "click",
					needsConfirmation: true,
				};
			case "normal":
			case "priority":
				return {
					ref: ref as "normal" | "priority",
					role: "radioButton",
					action: "select",
					needsConfirmation: false,
				};
			case "flag":
				return {
					ref,
					role: "checkBox",
					action: "check",
					needsConfirmation: false,
				};
			case "pages":
				return {
					ref,
					role: "scrollBar",
					action: "scroll",
					needsConfirmation: false,
				};
			default:
				throw Error("invalid control");
		}
	});
}
