import type { MacAnswer, MacRequest } from "../contract.ts";
import type { Directory, Enrollment } from "./catalog.ts";
import { guide } from "./interrupt.ts";
import type { SurfacePort } from "./surface.ts";

export const maxApps = 8;
type Windows = NonNullable<MacAnswer["windows"]>;
type Reply = { status: string } & Record<string, unknown>;
type Grant = {
	name: string;
	entry: Enrollment;
	port: SurfacePort;
	windows: Set<string>;
	// 上一轮收尾的 release 未完成前，不发下一个请求。
	idle: Promise<unknown>;
};
type Job = {
	run: string;
	stop: AbortController;
	grant?: Grant;
	acting: boolean;
};
class Lost extends Error {}

const keyOf = (name: string) => name.normalize("NFKC").toLowerCase();
const record = (x: unknown): x is Record<string, unknown> =>
	!!x && typeof x === "object" && !Array.isArray(x);
const whole = (x: unknown): x is number => Number.isInteger(x);
// 签名程序遇到这些情况会自行退出，对应的授权随连接一起失效。
const ended = new Set([
	"outOfScope",
	"stopped",
	"permissionRevoked",
	"missingSystemPermission",
]);
const halting = new Set([
	"declined",
	"actionDeclined",
	"actionExpired",
	"actionNotVisible",
]);

/** 已授权应用的连接。同一时间只处理一个请求；停止时正在执行的请求连同授权一起作废。 */
export class Live {
	private grants = new Map<string, Grant>();
	private job?: Job;
	private halted?: string;
	private directory: Directory;
	constructor(directory: Directory) {
		this.directory = directory;
	}
	get allowed() {
		return [...this.grants.values()].some((g) => !g.port.closed);
	}
	private drop(grant: Grant) {
		if (this.grants.get(keyOf(grant.name)) === grant)
			this.grants.delete(keyOf(grant.name));
		grant.port.close();
	}
	end(run: string) {
		if (this.halted === run) this.halted = undefined;
		const job = this.job;
		if (job && job.run !== run) return;
		if (job) {
			this.job = undefined;
			job.stop.abort();
			if (job.grant) this.drop(job.grant);
		}
		// 让签名程序作废本轮引用，并把焦点还给本人原来的应用。
		for (const grant of this.grants.values())
			grant.idle = grant.idle
				.then(() => grant.port.send({ op: "release" }))
				.catch(() => this.drop(grant));
	}
	revoke() {
		this.job?.stop.abort();
		this.job = undefined;
		this.halted = undefined;
		for (const grant of [...this.grants.values()]) this.drop(grant);
	}
	async request(run: string, q: MacRequest): Promise<MacAnswer> {
		if (this.job) return { status: "busy" };
		if (this.halted === run && (q.op === "open" || q.op === "act"))
			return { status: "halted" };
		const job: Job = { run, stop: new AbortController(), acting: false };
		this.job = job;
		try {
			const answer = await this.dispatch(job, q);
			// 操作已经完成，只是随后的读取被停止：如实报告操作结果，不能说成没有执行。
			const done =
				q.op === "act" && ["verified", "sent"].includes(answer.status);
			if (job.stop.signal.aborted && !done)
				return { status: job.acting ? "unknown" : "stopped" };
			if (halting.has(answer.status)) this.halted = run;
			return answer;
		} catch {
			// 断线后不自动重连，也不重做；已发出的操作按「不确定」报告。
			if (job.grant) this.drop(job.grant);
			if (job.acting) return { status: "unknown" };
			if (job.stop.signal.aborted) return { status: "stopped" };
			return { status: job.grant ? "connection_lost" : "host_unavailable" };
		} finally {
			if (this.job === job) this.job = undefined;
		}
	}
	private async dispatch(job: Job, q: MacRequest): Promise<MacAnswer> {
		if (q.op === "apps") return this.apps(job, q.kind);
		let grant = this.grants.get(keyOf(q.app));
		if (grant?.port.closed) {
			this.drop(grant);
			grant = undefined;
		}
		if (q.op === "open") {
			if (!grant) {
				const next = await this.connect(job, q.app, q.reason);
				if ("status" in next) return next;
				grant = next;
			}
			const opened = await this.list(job, grant, "opened");
			const main =
				opened.windows?.find((w) => w.main) ?? opened.windows?.[0];
			if (opened.status !== "opened" || !main || main.minimized) return opened;
			// 顺带读出主窗口，省去一次往返；读不到不影响打开结果。
			const view = await this.read(job, grant, main.window);
			return view.status === "read"
				? { ...opened, ...view, status: "opened" }
				: opened;
		}
		if (!grant) return { status: "needs_open" };
		switch (q.op) {
			case "windows":
				return this.list(job, grant, "listed");
			case "read":
				return this.read(job, grant, q.window);
			case "screenshot": {
				const reply = await this.ask(job, grant, {
					op: "capture",
					window: q.window,
				});
				return reply.status === "captured"
					? picture(reply.picture)
					: { status: reply.status };
			}
			case "act":
				return this.act(job, grant, q);
		}
	}
	private async apps(job: Job, kind: Extract<MacRequest, { op: "apps" }>["kind"]) {
		const open = [...this.grants.values()]
			.filter((g) => !g.port.closed)
			.map(({ name }) => ({ name, open: true }));
		if (!kind || kind === "named") return { status: "listed", apps: open };
		const found = await this.directory.lookup(
			{ intent: kind },
			job.stop.signal,
		);
		if (found.status !== "listed") return { status: found.status };
		const names = new Set(open.map((x) => keyOf(x.name)));
		return {
			status: "listed",
			apps: [
				...open,
				...found.entries
					.filter((x) => !names.has(keyOf(x.name)))
					.map(({ name }) => ({ name, open: false })),
			],
		};
	}
	private async connect(
		job: Job,
		app: string,
		reason: string,
	): Promise<Grant | MacAnswer> {
		if (this.grants.size >= maxApps) return { status: "too_many_apps" };
		const { signal } = job.stop;
		const found = await this.directory.lookup(
			{ intent: "named", query: app },
			signal,
		);
		if (found.status !== "listed") return { status: found.status };
		if (found.entries.length !== 1) return { status: "ambiguous" };
		const [entry] = found.entries;
		entry.verify();
		// 只有签名程序的本机弹窗能给出授权；这里只传名称和用途说明。
		const choice = await entry.authorize(entry.name, reason, signal);
		if (choice.status !== "granted") return { status: choice.status };
		if (!choice.port) return { status: "permission_unavailable" };
		if (signal.aborted) {
			choice.port.close();
			return { status: "stopped" };
		}
		const grant: Grant = {
			name: entry.name,
			entry,
			port: choice.port,
			windows: new Set(),
			idle: Promise.resolve(),
		};
		this.grants.set(keyOf(entry.name), grant);
		return grant;
	}
	private async ask(
		job: Job,
		grant: Grant,
		command: Parameters<SurfacePort["send"]>[0],
	): Promise<Reply> {
		job.grant = grant;
		await grant.idle;
		if (job.stop.signal.aborted || grant.port.closed) throw new Lost();
		grant.entry.verify();
		if (command.op === "act") job.acting = true;
		const reply = await grant.port.send(command);
		if (job.stop.signal.aborted) throw new Lost();
		if (!record(reply) || typeof reply.status !== "string") throw new Lost();
		if (command.op === "act") job.acting = false;
		if (ended.has(reply.status)) this.drop(grant);
		return reply as Reply;
	}
	private async list(
		job: Job,
		grant: Grant,
		status: string,
	): Promise<MacAnswer> {
		const reply = await this.ask(job, grant, { op: "windows" });
		if (reply.status !== "listed") {
			if (status === "opened") this.drop(grant);
			return { status: reply.status };
		}
		const windows = inventory(reply.windows);
		grant.windows = new Set(windows.map((w) => w.window));
		return { status, windows };
	}
	private async read(
		job: Job,
		grant: Grant,
		window: string,
	): Promise<MacAnswer> {
		const reply = await this.ask(job, grant, { op: "observe", window });
		return reply.status === "observed"
			? { status: "read", ...outline(reply.view) }
			: { status: reply.status };
	}
	private async act(
		job: Job,
		grant: Grant,
		{ window, snapshot, action }: Extract<MacRequest, { op: "act" }>,
	): Promise<MacAnswer> {
		const reply = await this.ask(job, grant, {
			op: "act",
			window,
			snapshot,
			action,
		});
		const { status } = reply;
		if (status === "menu")
			return {
				status,
				choices: Array.isArray(reply.choices)
					? reply.choices.filter((x) => typeof x === "string")
					: [],
			};
		if (status !== "verified" && status !== "sent") return { status };
		// 连续按键提前停下时，要让模型知道实际按了几次。
		const pressed = whole(reply.pressed) ? { pressed: reply.pressed } : {};
		// 操作已经完成；之后读界面失败不能改写操作结果。
		try {
			const before = grant.windows;
			const { windows = [] } = await this.list(job, grant, "listed");
			const changed =
				windows.length !== before.size ||
				windows.some((w) => !before.has(w.window));
			const target =
				windows.find((w) => w.window === window) ??
				windows.find((w) => w.main) ??
				windows[0];
			const view = target
				? await this.read(job, grant, target.window)
				: undefined;
			return {
				...(view?.status === "read" ? view : {}),
				...(changed ? { windows } : {}),
				...pressed,
				status,
			};
		} catch {
			this.drop(grant);
			return { status, ...pressed, message: guide("read_failed") };
		}
	}
}

function inventory(raw: unknown): Windows {
	if (!Array.isArray(raw)) throw new Lost();
	return raw.map((w) => {
		if (
			!record(w) ||
			typeof w.ref !== "string" ||
			!whole(w.width) ||
			!whole(w.height)
		)
			throw new Lost();
		return {
			window: w.ref.toLowerCase(),
			...(typeof w.title === "string" ? { title: w.title } : {}),
			width: w.width,
			height: w.height,
			minimized: w.minimized === true,
			main: w.main === true,
		};
	});
}
function picture(raw: unknown): MacAnswer {
	if (
		!record(raw) ||
		typeof raw.jpeg !== "string" ||
		!whole(raw.width) ||
		!whole(raw.height) ||
		typeof raw.scale !== "number" ||
		!(raw.scale > 0)
	)
		throw new Lost();
	const { width, height, scale } = raw;
	return {
		status: "captured",
		image: { type: "image", mimeType: "image/jpeg", data: raw.jpeg },
		imageSize: { width, height },
		windowSize: {
			width: Math.round(width / scale),
			height: Math.round(height / scale),
		},
	};
}

/** 把控件树写成缩进大纲：[序号] 角色 "名称" = "内容" {可用操作}。没有信息的容器不单独占行。 */
export function outline(raw: unknown) {
	if (
		!record(raw) ||
		typeof raw.window !== "string" ||
		typeof raw.snapshot !== "string" ||
		!Array.isArray(raw.nodes)
	)
		throw new Lost();
	const depth: number[] = [];
	const lines: string[] = [];
	for (const [index, node] of raw.nodes.entries()) {
		if (!record(node) || !whole(node.parent) || node.parent >= index)
			throw new Lost();
		const level = node.parent < 0 ? 0 : depth[node.parent];
		const can = Array.isArray(node.can) ? node.can : [];
		const label = typeof node.label === "string" ? node.label : undefined;
		const value = typeof node.value === "string" ? node.value : undefined;
		const plain = ["group", "splitGroup", "scrollArea", "cell", "column", "other"];
		if (
			// 网页类应用几乎每个容器都带右键菜单，只有这一项时不值得单独占行。
			can.every((x) => x === "contextMenu") &&
			label === undefined &&
			value === undefined &&
			plain.includes(String(node.role))
		) {
			depth.push(level);
			continue;
		}
		depth.push(level + 1);
		const parts = [`[${index}]`, String(node.role)];
		if (label !== undefined) parts.push(JSON.stringify(label));
		if (value !== undefined)
			parts.push(
				`= ${JSON.stringify(value)}${node.truncated === true ? "…" : ""}`,
			);
		if (can.length) parts.push(`{${can.join(" ")}}`);
		else if (Array.isArray(node.frame)) parts.push(`@${node.frame.join(",")}`);
		if (typeof node.on === "boolean") parts.push(node.on ? "on" : "off");
		if (node.focused === true) parts.push("focused");
		if (node.enabled === false) parts.push("disabled");
		if (node.secure === true) parts.push("password");
		lines.push(`${"  ".repeat(level)}${parts.join(" ")}`);
	}
	return {
		window: raw.window.toLowerCase(),
		snapshot: raw.snapshot.toLowerCase(),
		screen: lines.join("\n"),
		...(raw.partial === true ? { partial: true } : {}),
	};
}
