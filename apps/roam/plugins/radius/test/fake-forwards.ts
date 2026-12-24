// Hooty：假中继里云端的端口名单和分享（`/v1/servers/<id>/forwards`、`…/shares`），规则和真云端一样：
// 名单要带着现在的版本才改得动，一个转发同时只有一个开着的分享，换分享要说清楚换掉哪一个，过期按云端的钟算。
// 用例可以直接改它的样子：`failing` 让每个请求都失败，`losing` 做完了但不回答，`ahead` 让云端的钟快一些。

import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

type State = "live" | "expired" | "revoked" | "used_up";

/** 云端的一个分享，时间是秒。 */
export type FakeShare = {
	readonly id: string;
	readonly forward: string;
	readonly url: string;
	readonly mode: string;
	state: State;
	version: number;
	expires_at: number;
	password: string | undefined;
};

type Listed = { readonly forward: string; readonly port: number; readonly name: string };

export class FakeForwards {
	version = 0;
	list: readonly Listed[] = [];
	readonly shares: FakeShare[] = [];
	/** 每个请求：方法、路径的最后一段、正文。 */
	readonly requests: { readonly method: string; readonly what: string; readonly body: unknown }[] = [];
	/** 每个请求都这样回答，不做任何事。 */
	failing: number | undefined;
	/** 照做，但不回答，直接断开：开分享时回答丢了。 */
	losing = false;
	/** 云端的钟快多少秒。 */
	ahead = 0;
	/** 下一次报名单之前先发生的事：别的请求抢先改了。 */
	beforePut: (() => void) | undefined;

	/** 云端的现在，秒。 */
	now(): number {
		return Math.floor(Date.now() / 1000) + this.ahead;
	}

	/** 转发 `forward` 最近的分享。 */
	shareOf(forward: string): FakeShare | undefined {
		return this.shares.findLast((share) => share.forward === forward);
	}

	/** 是这里的请求就回答，返回 `true`。 */
	handle(request: IncomingMessage, body: string, response: ServerResponse): boolean {
		const found = /^\/v1\/servers\/[0-9a-f-]{36}\/(forwards|shares)(?:\/([^/]+))?(\/shares)?$/.exec(
			request.url ?? "",
		);
		if (found === null) return false;
		const [, kind, id = "", sharing] = found;
		const asked = body === "" ? undefined : JSON.parse(body);
		const what = kind === "forwards" ? (sharing === undefined ? "forwards" : "shares") : "share";
		this.requests.push({ method: request.method!, what, body: asked });
		if (this.failing !== undefined) {
			response.writeHead(this.failing).end();
			return true;
		}
		const [status, answer] = this.#answer(`${request.method} ${what}`, decodeURIComponent(id), asked);
		if (this.losing) request.socket.destroy();
		else response.writeHead(status, { "content-type": "application/json" }).end(answer && JSON.stringify(answer));
		return true;
	}

	#answer(what: string, id: string, asked: Record<string, never>): [number, object?] {
		for (const share of this.shares)
			if (share.state === "live" && share.expires_at <= this.now()) share.state = "expired";
		switch (what) {
			case "GET forwards":
				return [200, this.#listed()];
			case "PUT forwards": {
				this.beforePut?.();
				this.beforePut = undefined;
				if (asked.base !== this.version) return refuse(409, "stale");
				this.list = asked.forwards;
				this.version++;
				for (const share of this.shares)
					if (share.state === "live" && !this.list.some(({ forward }) => forward === share.forward))
						share.state = "revoked";
				return [200, this.#listed()];
			}
			case "POST shares":
				return this.#open(id, asked);
			case "PATCH share": {
				const share = this.shares.find((one) => one.id === id);
				if (share?.state !== "live") return refuse(404, "not_found");
				if (share.version !== asked.version) return refuse(409, "stale");
				share.version++;
				share.expires_at = this.#until(asked) ?? share.expires_at;
				share.password = asked.password ?? share.password;
				return [200, shown(share)];
			}
			case "DELETE share": {
				const share = this.shares.find((one) => one.id === id);
				if (share?.state === "live") share.state = "revoked";
				return [204];
			}
			default:
				return [405];
		}
	}

	#open(forward: string, asked: Record<string, never>): [number, object?] {
		const listed = this.list.find((one) => one.forward === forward);
		if (listed === undefined) return refuse(404, "not_found");
		if (listed.port !== asked.port) return refuse(409, "port_changed");
		const open = this.shares.find((one) => one.forward === forward && one.state === "live");
		if (open?.id !== asked.replaces) return refuse(409, "already_shared");
		if (open !== undefined) open.state = "revoked";
		const label = randomBytes(16).toString("hex");
		const share: FakeShare = {
			id: randomUUID(),
			forward,
			url: `http://pub--${label}.radius.localhost:8787`,
			mode: asked.mode,
			state: "live",
			version: 1,
			expires_at: this.#until(asked)!,
			password: asked.password,
		};
		this.shares.push(share);
		return [201, shown(share)];
	}

	#until(asked: { readonly seconds?: number; readonly expires_at?: number }): number | undefined {
		return asked.expires_at ?? (asked.seconds === undefined ? undefined : this.now() + asked.seconds);
	}

	#listed(): object {
		const forwards = this.list.map((one) => {
			const share = this.shareOf(one.forward);
			return { ...one, url: "http://unused", share: share === undefined ? null : shown(share) };
		});
		return { version: this.version, now: this.now(), forwards };
	}
}

/** 云端说出来的分享：没有密码。 */
function shown({ password: _password, forward: _forward, ...share }: FakeShare): object {
	return share;
}

function refuse(status: number, error: string): [number, object] {
	return [status, { error, error_description: error }];
}
