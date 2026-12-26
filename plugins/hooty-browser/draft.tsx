import { Composer } from "@earendil-works/elanor-react";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect } from "react";

// The transcript's native quote chip: converted into a blockquote on send, removable with backspace.
// No mention resolver or live link to the tab. A draft never carries a browser grant, tab id or document handle.
type Quote = { kind: "quote"; id: string; label: string; text: string };
type Draft = { label: string; text: string; question: string; image?: File };
type Insert = (draft: Draft) => "done" | "noDraft" | "noAttachment";
const targets = new Map<string, Set<Insert>>();
const target = (session: string, conversation: string) =>
	JSON.stringify([session, conversation]);
export function DraftBridge({ where }: ComposerButtonProps) {
	const editor = Composer.useActions<Quote>();
	const { session, conversation } = where;
	useLayoutEffect(() => {
		if (session === undefined || conversation === undefined) return;
		const key = target(session, conversation);
		const insert: Insert = ({ label, text, question, image }) => {
			if (image) {
				const before = editor.getValue();
				editor.attach([image]);
				if (
					!editor
						.getValue()
						.some((x) => typeof x !== "string" && !before.includes(x))
				)
					return "noAttachment";
			}
			const chip: Quote = {
				id: `quote:web-${crypto.randomUUID()}`,
				kind: "quote",
				label,
				text,
			};
			if (!editor.insert([chip, `\n${question}`], { startLine: true }))
				return "noDraft";
			editor.focus({ at: "caret" });
			return "done";
		};
		const entries = targets.get(key) ?? new Set<Insert>();
		entries.add(insert);
		targets.set(key, entries);
		return () => {
			entries.delete(insert);
			if (!entries.size) targets.delete(key);
		};
	}, [editor, session, conversation]);
	return null;
}
export function addToDraft(
	session: string,
	conversation: string,
	draft: Draft,
) {
	const entries = targets.get(target(session, conversation));
	// Fail closed on a missing or ambiguous editor. Never use the last active composer as a fallback.
	if (entries?.size !== 1) return "noDraft";
	return Array.from(entries)[0](draft);
}
