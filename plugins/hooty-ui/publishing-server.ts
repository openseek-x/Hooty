// `Publishing` 的服务端：替会话进程去问 Hooty 云。登录令牌只在这里用，不出服务端。
//
// 谁能用跟着“云端工具”走，和联网搜索一样：登录了、那个开关开着、这个会话的 AI 又有它的使用权，才行。每次调用都
// 再看一遍。共享给别人的项目里也能用，发布的都算主人的，所以能不能公开只问主人。

import {
	allow,
	type Context,
	constant,
	deny,
	type FacetHost,
	HOOTY_CLOUD,
	type PiRoamPrincipal,
	PluginError,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import {
	callerKey,
	callerOfPrincipal,
	givesTo,
	OwnerAccess,
	People,
	Things,
	thingIdFor,
} from "@earendil-works/pi-roam/v1/server";
import { RadiusAccess, type RadiusAccessValue, shellOf } from "@earendil-works/pi-roam/v1/server/radius";
import { hooty } from "./plugin.ts";
import { fieldsOf, idIn, PublishedPage, Publishing, publishedIn, refusalIn, ticketIn } from "./publishing.ts";

/** “云端工具”是按这个名字放进来的，编号由它算出（`apps/roam/plugins/radius/mcp-sync.ts` 的 `MCP_KEY`）。 */
const CLOUD_TOOLS = "pi.radius.mcp";

/** 问一次云端最多等多久。 */
const WAIT = 30_000;

type Method = "GET" | "POST" | "PATCH";

export function servePublishing(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Publishing,
		({ session }, principal, _admitted, self) => {
			const access = self.registry(RadiusAccess);
			const things = self.get(Things, {});
			const people = self.get(People, {});
			const pi = self.writable<WorkspaceId | undefined>(undefined);
			self.onLive(async (ctx) => pi.set(await things.pi({}, ctx)));
			const answers = givesTo(self, session, callerOfPrincipal(principal));
			const on = self.derive([access, pi, answers], ([access, pi, answers]) => {
				if (access === undefined || !HOOTY_CLOUD.supports("tools", access.gateway) || pi === undefined)
					return false;
				const tools = thingIdFor(pi, McpServerKind, CLOUD_TOOLS);
				return Object.hasOwn(answers, tools) && answers[tools]?.ticks.includes("use") === true;
			});
			const ask = async (method: Method, path: string, context: Context, body?: object) => {
				if (!on.value || access.value === undefined)
					throw refused(
						"Publishing is off here: this Hooty isn't signed in to Hooty Cloud, or this session may not use its tools.",
					);
				return askCloud(access.value, method, path, context, body);
			};
			return {
				on,
				ticket: async ({ update, wish }, ctx) =>
					ticketIn(await ask("POST", "/v1/publish/tickets", ctx, { ...wish, ...(update && { update }) })),
				change: async ({ update, wish }, ctx) =>
					publishedIn(await ask("PATCH", `/v1/publish/${encodeURIComponent(idIn(update))}`, ctx, wish)),
				list: async (ctx) => {
					const { items, manage } = await ask("GET", "/v1/publish", ctx);
					if (!Array.isArray(items) || typeof manage !== "string")
						throw refused("Hooty Cloud's answer isn't understood.");
					return { items: items.map(publishedIn), manage };
				},
				owner: async (ctx) => (await people.owner({}, ctx)).person,
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("hooty: only this session's own AI publishes"),
				),
		},
	);
}

export function servePublishedPage(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		PublishedPage,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") return { url: constant("") };
			const access = self.registry(RadiusAccess);
			const { owner } = self.get(OwnerAccess, { callerKey: callerKey(principal) });
			return {
				url: self.derive([access, owner], ([access, owner]) => {
					const site =
						access === undefined || !owner || !HOOTY_CLOUD.supports("tools", access.gateway)
							? undefined
							: shellOf(access.gateway);
					return site === undefined ? "" : `${site}/published`;
				}),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("hooty: this page is for people")),
		},
	);
}

/** 用主人的登录问一次云端。云端说不行，就把它的说明原样带回去，AI 会告诉用户。 */
async function askCloud(
	access: RadiusAccessValue,
	method: Method,
	path: string,
	context: Context,
	body?: object,
): Promise<Readonly<Record<string, unknown>>> {
	const bearer = await access.token(context);
	const wait = AbortSignal.timeout(WAIT);
	let status: number;
	let answer: unknown;
	try {
		const response = await fetch(new URL(path, access.gateway), {
			method,
			headers: { authorization: `Bearer ${bearer}`, accept: "application/json", "content-type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			// 令牌只交给这一个地址，不跟着跳转走。
			redirect: "error",
			signal: context.abortSignal === undefined ? wait : AbortSignal.any([wait, context.abortSignal]),
		});
		status = response.status;
		answer = await response.json();
	} catch {
		context.abortSignal?.throwIfAborted();
		throw refused("Hooty Cloud can't be reached right now. Try again later.");
	}
	if (status !== 200) throw refused(refusalIn(answer, status));
	return fieldsOf(answer);
}

/** 不行的原因，会原样到 AI 那里。 */
function refused(words: string): PluginError {
	return new PluginError(hooty.id("publish"), words);
}
