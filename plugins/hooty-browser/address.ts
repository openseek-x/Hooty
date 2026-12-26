// Search is a person-only, submit-time decision. No online suggestions. Never turn a rejected URL (especially a
// local file, an embedded password or an unsupported scheme) into a query as a fallback.
export const ENGINES = {
	Bing: "https://www.bing.com/search",
	Google: "https://www.google.com/search",
	Baidu: "https://www.baidu.com/s",
};
export type Engine = keyof typeof ENGINES;
export function addressTarget(
	input: string,
	engine: Engine = "Bing",
): { kind: "address" | "search"; url: string } | undefined {
	const text = input.trim();
	if (!text || text.length > 4096 || /[\p{Cc}]/u.test(text)) return;
	if (text === "about:blank") return { kind: "address", url: text };
	const explicit = text.startsWith("?");
	const query = explicit ? text.slice(1).trim() : text;
	if (!query) return;
	if (!explicit) {
		if (/^(?:[~/\\]|\.{1,2}\/)|\\/.test(text)) return;
		if (
			/^(?:javascript|file|data|blob|chrome|about|http|https|ftp|mailto):\d/i.test(
				text,
			)
		)
			return;
		const hostPort = /^[^\s/:?#]+:\d+(?:[/?#]|$)/.test(text);
		const http = /^https?:\/\//i.test(text);
		if (!http && !hostPort && /^[a-z][a-z\d+.-]*:/i.test(text)) return;
		const head = text.split(/[/?#]/)[0];
		if (
			http ||
			hostPort ||
			(!/\s/.test(head) &&
				(/^(localhost|\[[\da-f:.]+\](?::\d+)?)$/i.test(head) ||
					/[.。．]/.test(head) ||
					text.includes("/")))
		) {
			try {
				const url = new URL(http ? text : `https://${text}`);
				if (!url.hostname || url.username || url.password) return;
				// Bare hosts retain the host's loopback/internal HTTP default.
				return { kind: "address", url: text };
			} catch {
				return;
			}
		}
		if (
			/@|:\/\/|(?:password|token|secret|api[_-]?key|authorization|cookie)\s*[:=]|^bearer\s|^[a-z\d_-]{40,}$/i.test(
				text,
			)
		)
			return;
	}
	const url = new URL(ENGINES[engine]);
	url.searchParams.set(engine === "Baidu" ? "wd" : "q", query);
	if (url.href.length > 4096) return;
	return { kind: "search", url: url.href };
}
