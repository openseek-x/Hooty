// AI 发布文件用的两个工具。文件在会话进程里读、从会话进程传上去；登录令牌不在这里，向本机服务端要的是只能传
// 这一次的票据（`publishing.ts`）。没登录、没权限时这两个工具不出现（`worker.ts`）。

import { setTimeout as sleep } from "node:timers/promises";
import {
	arr,
	bool,
	type Context,
	type Ctx,
	described,
	int,
	type JsonObject,
	type JsonValue,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { chord, defineExtension, type ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { type PickedFile, pick } from "./publish-files.ts";
import { notesOn } from "./publish-notes.ts";
import {
	DAYS_MAX,
	LINKS,
	LIST,
	PATH_MAX,
	PUBLISH,
	type Published,
	Publishing,
	publishedIn,
	refusalIn,
	TITLE_MAX,
	type Ticket,
	Who,
} from "./publishing.ts";

/** 传一次最多等多久、最多试几次。票据一共 10 分钟有效，同一张传几次都只算一次。 */
const UPLOAD_WAIT = 5 * 60_000;
const TRIES = 3;
/** 跳过的文件最多列几个。 */
const LEFT_OUT_MAX = 20;

const Link = {
	url: str(),
	title: str(),
	who: Who,
	team: opt(str()),
	version: int(),
	expires: described(str(), "The day it is deleted, unless published again."),
};

export const PublishArgs = obj({
	path: opt(
		described(
			str({ min: 1, max: PATH_MAX }),
			"The file or folder to publish. A folder needs index.html or index.md at its top. Leave out to change only the settings of `update`.",
		),
	),
	update: opt(
		described(
			str({ min: 1, max: PATH_MAX }),
			"The link to update. It stays the same and shows the new version. Leave out for a new link.",
		),
	),
	title: opt(described(str({ min: 1, max: TITLE_MAX }), "Shown above the content; the file's name when left out.")),
	who: opt(
		described(
			Who,
			"Who can open it: `me` (only the user, signed in; the default of a new link), `team` (members of one team), `anyone` (everyone with the link).",
		),
	),
	team: opt(
		described(
			str({ min: 1, max: TITLE_MAX }),
			'The team\'s name, with `who: "team"`; needed when the user has several.',
		),
	),
	days: opt(described(int({ min: 1, max: DAYS_MAX }), "Days until it is deleted; 90 for a new link.")),
});
export type PublishArgs = Static<typeof PublishArgs>;

export function publishTools(session: SessionId) {
	return defineExtension({
		name: LINKS,
		namespace: {
			name: LINKS,
			description:
				"Publish a file or folder from this computer as a web link the user can open anywhere or send to others " +
				"(web pages, Markdown, tables, pictures, PDFs, Office files), update one, or list them.",
			instructions: INSTRUCTIONS,
		},
		tools: [publish(session), list(session)],
	});
}

const INSTRUCTIONS = `Publish only what the user asked to publish. New links are private to the user (\`who: "me"\`); use \`anyone\` or \`team\` only when the user wants others to see it. The user may be asked to allow it first.

To change something already published, pass its link as \`update\`: the link stays the same. \`list\` shows the user's links and \`manage\`, the page where the user can delete them.

Web pages run in a sandbox:
- Scripts, styles, forms and requests to other sites work. localStorage, sessionStorage, IndexedDB, cookies and service workers don't: keep state in memory.
- Load files next to the page by relative paths (\`./app.js\`), not \`/app.js\`. For Vite, build with \`--base ./\`.
- Give links to other sites \`target="_blank"\`.
- A page or Markdown file with local pictures, styles or scripts needs its whole folder published, with that page as index.html or index.md.

Files whose name starts with a dot, node_modules, symbolic links and types Hooty Cloud doesn't take are left out (\`left_out\`). Fix what \`notes\` says, then publish again with \`update\`. Always give the user the link.`;

function publish(session: SessionId) {
	return defineTool({
		name: PUBLISH,
		description: "Publish a file or folder as a link, publish a new version of one, or change who can open it.",
		parameters: PublishArgs,
		structuredOutputSchema: obj({
			...Link,
			left_out: described(arr(str()), "Files in the folder that weren't published."),
			notes: described(arr(str()), "What won't work in the published page."),
		}),
		// 脚本跑完只留下这些，卡片靠它显示链接。
		subject: (_args, outcome) => kept(outcome?.structuredOutput),
		execute: async ({ path, update, ...wish }, { env }, context) => {
			if (path === undefined) {
				if (update === undefined) throw new Error("Give `path`, the file or folder to publish.");
				const changed = await ask(session, (cloud, ctx) => cloud.change({ update, wish }, ctx), context);
				return answered({ ...shown(changed), left_out: [], notes: [] });
			}
			if (env === undefined) throw new Error("This session has no files to publish.");
			const title = wish.title ?? (update === undefined ? await nameOf(env, path, context) : undefined);
			// 先要票据再读文件：没有这个团队、链接不是自己的，一上来就知道。
			const ticket = await ask(
				session,
				(cloud, ctx) => cloud.ticket({ update, wish: { ...wish, title } }, ctx),
				context,
			);
			const picked = await pick(env, path, ticket, context);
			const done = await upload(ticket, picked.files, context);
			return answered({ ...shown(done), left_out: some(picked.leftOut), notes: notesOn(picked.files) });
		},
	});
}

function list(session: SessionId) {
	return defineTool({
		name: LIST,
		description: "The user's published links, newest first, and the page where the user manages them.",
		parameters: obj({}),
		structuredOutputSchema: obj({
			items: arr(
				obj({
					...Link,
					published: str(),
					blocked: described(bool(), "Taken down by Hooty Cloud: nobody can open it."),
				}),
			),
			manage: str(),
		}),
		replay: "safe",
		execute: async (_args, _api, context) => {
			const { items, manage } = await ask(session, (cloud, ctx) => cloud.list(ctx), context);
			const mine = items.map((item) => ({
				...shown(item),
				published: day(item.published_at),
				blocked: item.blocked,
			}));
			return answered({ items: mine, manage });
		},
	});
}

type Cloud = Reference<typeof Publishing>;

/** 请本机服务端去问云端。 */
export function ask<T>(
	session: SessionId,
	what: (cloud: Cloud, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	context: Context,
): Promise<T> {
	return chord(async (ctx) => what(await ctx.get(Publishing, { session }), ctx), context);
}

/** 卡片要的几项。提醒和跳过的文件不留，太长了整个都会被丢掉。 */
function kept(result: JsonValue | undefined): JsonObject {
	const { url, title, who, team } = (result ?? {}) as Partial<ReturnType<typeof shown>>;
	return { ...(url && { url }), ...(title && { title }), ...(who && { who }), ...(team && { team }) };
}

/** 一个链接，写成 AI 好懂的样子。 */
function shown({ url, title, who, team, version, expires_at }: Published) {
	return { url, title, who, ...(team === undefined ? {} : { team }), version, expires: day(expires_at) };
}

function day(seconds: number): string {
	return new Date(seconds * 1000).toISOString().slice(0, 10);
}

function some(names: readonly string[]): string[] {
	if (names.length <= LEFT_OUT_MAX) return [...names];
	return [...names.slice(0, LEFT_OUT_MAX), `and ${names.length - LEFT_OUT_MAX} more`];
}

/** 没给标题时，用文件或文件夹的名字。 */
async function nameOf(env: ExecutionEnv, path: string, context: Context): Promise<string> {
	const full = await env.absolutePath(path, context);
	const name = (full.ok ? full.value : path).split(/[\\/]/).findLast((part) => part !== "");
	return Array.from(name ?? path)
		.slice(0, TITLE_MAX)
		.join("");
}

/** 传上去。云端忙、网断了就用同一张票据再试，不会多出一个版本。 */
export async function upload(ticket: Ticket, files: readonly PickedFile[], context: Context): Promise<Published> {
	const head = JSON.stringify({ files: files.map(({ path, bytes }) => ({ path, size: bytes.byteLength })) });
	const body = new Blob([`${head}\n`, ...files.map(({ bytes }) => bytes)]);
	for (let tried = 1; ; tried++) {
		const answer = await send(ticket, body, context);
		if (answer.kind === "done") return answer.published;
		if (answer.kind === "refused" || tried === TRIES) throw new Error(answer.words);
		await sleep(2000 * tried + Math.random() * 1000, undefined, { signal: context.abortSignal });
	}
}

type Answer =
	| { readonly kind: "done"; readonly published: Published }
	| { readonly kind: "refused" | "again"; readonly words: string };

async function send({ ticket, url }: Ticket, body: Blob, context: Context): Promise<Answer> {
	const wait = AbortSignal.timeout(UPLOAD_WAIT);
	let status: number;
	let answer: unknown;
	try {
		const response = await fetch(url, {
			method: "POST",
			headers: { authorization: `Bearer ${ticket}`, "content-type": "application/octet-stream" },
			body,
			redirect: "error",
			signal: context.abortSignal === undefined ? wait : AbortSignal.any([wait, context.abortSignal]),
		});
		status = response.status;
		answer = await response.json();
	} catch {
		context.abortSignal?.throwIfAborted();
		return { kind: "again", words: "The upload to Hooty Cloud didn't get through. Try again later." };
	}
	if (status === 200) return { kind: "done", published: publishedIn(answer) };
	return { kind: status >= 500 ? "again" : "refused", words: refusalIn(answer, status) };
}
