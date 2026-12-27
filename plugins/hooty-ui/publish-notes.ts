// 发布前看一眼网页里有没有发出去就不能用的写法，提醒 AI 改。只是提醒，照样发布；看漏了也没有害处。

import type { PickedFile } from "./publish-files.ts";

/** 最多提醒几条、一个文件最多看多长。 */
const NOTES_MAX = 10;
const LOOK_MAX = 2 * 1024 * 1024;

const STORES = /\b(?:localStorage|sessionStorage|indexedDB|document\s*\.\s*cookie|serviceWorker)\b/g;
/** 网页里的 `src="…"`、`href="…"`，和 Markdown 里的 `](…)`。 */
const LINKS = { page: /\s(?:src|href|poster)\s*=\s*["']([^"'\s]+)["']/gi, markdown: /\]\(\s*<?([^\s)>]+)/g };

export function notesOn(files: readonly PickedFile[]): string[] {
	const notes: string[] = [];
	const names = new Set(files.map(({ path }) => path));
	for (const { path, bytes } of files) {
		const page = /\.html?$/i.test(path);
		if (!page && !/\.(?:m?js|md|markdown)$/i.test(path)) continue;
		const text = new TextDecoder().decode(bytes.subarray(0, LOOK_MAX));
		const markdown = /\.(?:md|markdown)$/i.test(path);
		const stores = markdown ? [] : [...new Set([...text.matchAll(STORES)].map(([name]) => name))];
		if (stores.length > 0)
			notes.push(
				`${path} uses ${stores.join(", ")}, which published pages don't have. Keep that in memory instead.`,
			);
		if (!page && !markdown) continue;
		const links = [...text.matchAll(markdown ? LINKS.markdown : LINKS.page)].map((match) => match[1]!);
		const rooted = links.find((link) => /^\/(?!\/)/.test(link));
		if (rooted !== undefined)
			notes.push(
				`${path} refers to ${rooted}. Paths starting with / don't work in a published page: make them relative.`,
			);
		const missing = links.find((link) => isHere(link) && !names.has(within(path, link)));
		if (missing !== undefined) notes.push(`${path} refers to ${missing}, which wasn't published with it.`);
	}
	return notes.length > NOTES_MAX ? [...notes.slice(0, NOTES_MAX), `and ${notes.length - NOTES_MAX} more.`] : notes;
}

/** 指的是旁边的文件：不是别的网站、页内位置、`/` 开头，也不是还没填的模板。 */
function isHere(link: string): boolean {
	return !/^(?:[a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(link) && !/[{}$<>]/.test(link);
}

/** `link` 从 `page` 算起是哪个文件；指到文件夹时是它的首页。 */
function within(page: string, link: string): string {
	const { pathname } = new URL(link, `http://here/${page.split("/").map(encodeURIComponent).join("/")}`);
	let path = pathname.slice(1);
	try {
		path = decodeURIComponent(path);
	} catch {
		// 名字里本来就有 %，照原样比。
	}
	return (path === "" || path.endsWith("/") ? `${path}index.html` : path).normalize("NFC");
}
