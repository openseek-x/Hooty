import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, globSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, rmdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	AllPeople,
	awaitWithContext,
	BACKGROUND_CONTEXT as context,
	until,
} from "@earendil-works/pi-roam/v1";
import { WebSocket, WorkspaceChanges } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { addressTarget } from "../address.ts";
import {
	BrowserDoor,
	Browsers,
	LIBRARY_PAGE_SIZE,
	type TabId,
} from "../contract.ts";
import {
	BrowserHost,
	liveHost,
	RunningBrowsersRegistry,
} from "../host/browser-host.ts";
import { ProfileChannel } from "../host/cdp.ts";
import { ControlArbiter } from "../host/control.ts";
import {
	isBlockedForTask,
	normalizeAddress,
	personalProfileId,
	profileDirName,
	safeFileName,
} from "../host/policy.ts";
import { publicAddress, taskNetwork } from "../host/task-network.ts";
import {
	BookmarkState,
	BrowserStats,
	DocumentText,
	SavedPages,
} from "../own-pages.ts";
import { browserPlugin } from "../plugin.ts";

it("binds grants to one conversation; taking over invalidates agent visibility and old user input", () => {
	const control = new ControlArbiter("27", true);
	assert.equal(control.canAgentUse("28"), false);
	const epoch = control.takeControl().epoch;
	assert.equal(control.canAgentUse("27"), false);
	assert.equal(control.handOff("28", epoch), undefined);
	assert.ok(control.handOff("27", epoch));
	assert.equal(control.acceptsInput(epoch), false);
	control.takeControl();
	assert.equal(control.handOff("27", epoch), undefined);
});

it("normalizes typed hosts and rejects unsafe destinations and file names", () => {
	assert.equal(normalizeAddress("localhost:8080"), "http://localhost:8080/");
	assert.equal(normalizeAddress("example.com"), "https://example.com/");
	for (const address of [
		"javascript:alert(1)",
		"file:///test",
		"https://user:pass@example.com",
	])
		assert.equal(normalizeAddress(address), undefined);
	for (const host of [
		"localhost",
		"127.1",
		"10.1.2.3",
		"169.254.169.254",
		"[::1]",
		"[::ffff:127.0.0.1]",
		"metadata.google.internal",
		"100.64.0.1",
	])
		assert.ok(isBlockedForTask(`https://${host}/`), host);
	assert.equal(safeFileName(" .. "), "file");
});

it("task network rejects literal and resolved loopback before connecting", async (t) => {
	const proxy = await taskNetwork();
	const client = createConnection(proxy.port, "127.0.0.1");
	t.after(() => {
		client.destroy();
		proxy.close();
	});
	await once(client, "connect");
	client.write(Buffer.from([5, 1, 0]));
	const [hello] = await once(client, "data");
	assert.deepEqual([...hello], [5, 0]);
	client.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 1, 187]));
	const [reply] = await once(client, "data");
	assert.equal(reply[1], 2);
	assert.equal(await publicAddress("198.18.0.4", 443), undefined);
	assert.equal(await publicAddress("127.1", 80), undefined);
});

it("classifies human address input without searching unsafe links or sending suggestions", () => {
	for (const text of [
		"localhost:8000",
		"localhost",
		"192.168.1.1",
		"[::1]:8080",
		"例子.测试",
		"intranet/path",
		"https://example.org/a b",
	])
		assert.equal(addressTarget(text)?.kind, "address", text);
	for (const text of [
		"file:///secret",
		"javascript:alert(1)",
		"https://person:pwd@example.com/",
		"/Users/me/secret",
		"ftp://abc",
		"token=abc",
		"secret@example.com",
	])
		assert.equal(addressTarget(text), undefined, text);
	for (const engine of ["Google", "Bing", "Baidu"] as const) {
		const target = addressTarget("中文 & English", engine);
		assert.ok(target?.kind === "search");
		assert.equal(
			new URL(target.url).searchParams.get(engine === "Baidu" ? "wd" : "q"),
			"中文 & English",
		);
	}
	assert.equal(addressTarget("?example.org")?.kind, "search");
});

async function fixture(t: TestContext) {
	const server = createServer((req, res) => {
		res.setHeader("Content-Type", "text/html; charset=utf-8");
		if (req.url === "/links") {
			res.end(`<!doctype html><title>Results</title>
				<style>body {margin:0} a,button {display:block;height:60px;width:100%}</style>
				<a target="_blank" href="/result"><span>Article</span></a>
				<button onclick="window.open('/result')">Open window</button>
				<a href="/result">Same page</a>`);
			return;
		}
		if (req.url?.startsWith("/payload-")) {
			res.setHeader("Content-Disposition", 'attachment; filename="report.txt"');
			res.setHeader("Content-Type", "application/octet-stream");
			if (req.url === "/payload-slow") {
				res.setHeader("X-Content-Type-Options", "nosniff");
				res.setHeader("Content-Length", "65536");
				res.write(Buffer.alloc(16384, 1));
				return;
			}
			res.end(req.url);
			return;
		}
		if (req.url === "/keyboard") {
			res.end(
				`<title>Input</title><style>body{margin:0;font:20px monospace}input,p,a{position:absolute;left:10px;margin:0;line-height:32px}input{top:8px}p{top:66px}a{top:126px}::selection{background:#125dec;color:white}</style><input aria-label="username" placeholder="username"><p>Example Domain text selection</p><a href="/result">Result</a><script>document.onkeydown=e=>{if(e.key==='a')document.title=(e.metaKey?'meta':e.ctrlKey?'ctrl':'none')+':'+e.keyCode};document.onselectionchange=()=>{if(String(getSelection()).startsWith('Example'))document.title='Selected:'+getSelection()}</script>`,
			);
			return;
		}
		if (req.url === "/result") {
			res.end(
				`<title>Upload result</title><h1>File uploaded</h1><p>example.txt</p>`,
			);
			return;
		}
		if (req.url?.startsWith("/quote")) {
			res.end(
				`<title>Shipping details</title><style>body{margin:0;font:18px sans-serif}p{position:absolute;top:50px;left:12px;margin:0}</style><p>退货政策 14 天</p><section style="position:absolute;top:240px">第二段 不应被框选</section><input value="SECRET_INPUT" style="position:absolute;top:280px"><aside hidden>NEVER_QUOTE</aside>`,
			);
			return;
		}
		if (req.url === "/sync") {
			res.end(
				`<title>Sync</title><style>body{background:#111}</style><audio src="/impulse.wav" loop preload="auto"></audio><script>const a=document.querySelector('audio');document.onclick=()=>a.play();function tick(){document.body.style.background=a.currentTime%1>.35&&a.currentTime%1<.65?'#0f0':'#111';requestAnimationFrame(tick)}tick()</script>`,
			);
			return;
		}
		if (req.url === "/impulse.wav") {
			const sampleRate = 16000,
				bytes = sampleRate * 8 * 2;
			const wav = Buffer.alloc(44 + bytes);
			wav.write("RIFF");
			wav.writeUInt32LE(36 + bytes, 4);
			wav.write("WAVEfmt ", 8);
			wav.writeUInt32LE(16, 16);
			wav.writeUInt16LE(1, 20);
			wav.writeUInt16LE(1, 22);
			wav.writeUInt32LE(sampleRate, 24);
			wav.writeUInt32LE(sampleRate * 2, 28);
			wav.writeUInt16LE(2, 32);
			wav.writeUInt16LE(16, 34);
			wav.write("data", 36);
			wav.writeUInt32LE(bytes, 40);
			for (let i = 0; i < bytes / 2; i++) {
				const phase = (i % sampleRate) / sampleRate;
				if (phase > 0.35 && phase < 0.65)
					wav.writeInt16LE(
						Math.round(3000 * Math.sin((i * Math.PI) / 8)),
						44 + i * 2,
					);
			}
			res.setHeader("Content-Type", "audio/wav");
			res.end(wav);
			return;
		}
		if (req.url === "/live-title") {
			res.end(
				`<title>Before</title><button style="position:absolute;inset:0" onclick="this.textContent='Done';document.title='Intermediate';document.title='已保存'">Change</button>`,
			);
			return;
		}
		if (req.url === "/remember") {
			res.end(
				`<title>Saved</title><p>${req.headers.cookie?.includes("session=demo") ? "known" : "fresh"}</p><script>document.cookie="session=demo;max-age=3600"</script>`,
			);
			return;
		}
		if (req.url === "/files") {
			res.end(
				`<title>Downloads</title>${["one", "two", "slow"].map((id) => `<a href="/payload-${id}" download>${id}</a>`).join(" ")}`,
			);
			return;
		}
		if (req.url === "/review") {
			res.end(
				`<title>Review</title><h1>0</h1><form onsubmit="event.preventDefault();document.querySelector('h1').innerText=String(Number(document.querySelector('h1').innerText)+1)"><input value="demo"><button>Send</button><button formaction="https://other.example/">Save</button><button formaction="/payment">Continue</button></form><button>Pay</button><script>onresize=()=>document.querySelector('input').value='changed'</script>`,
			);
			return;
		}
		if (req.url === "/find") {
			res.end(
				`<title>Local reading</title><p>目标 <b>A</b>bc</p><p hidden>目标 Abc</p><p style="display:none">目标 Abc</p><p style="margin-top:1800px">目标 ABC</p><input value="目标 Abc"><p>[.*+]</p>`,
			);
			return;
		}
		if (req.url === "/upload") {
			res.end(
				`<input type=file style="position:fixed;left:0;top:0" onchange="document.title=this.files[0]?.name || 'Empty'"><p>Upload</p>`,
			);
			return;
		}
		if (req.url === "/density") {
			// 只有右下角能滚动。背景颜色标记点击、输入和滚动位置，必须从实际显示的画面读回。
			res.end(`<title>Density</title>
				<style>body{background:#333}input{position:fixed;top:45%;left:25%;height:10%;width:50%}
				div{position:fixed;inset:60% 0 0 60%;overflow:auto}p{height:300vh}</style>
				<input onclick="document.body.style.background='red'" oninput="document.body.style.background='lime'">
				<div onscroll="document.body.style.background=this.scrollTop>0?'blue':'lime'"><p>Scroll</p></div>`);
			return;
		}
		if (req.url === "/interactive") {
			res.end(
				`<title>Shared test</title><style>body{background:#336699}input{position:fixed;top:45%;left:25%;height:10%;width:50%}</style><h1 id="message">Ready</h1><input oninput="document.getElementById('message').innerText=this.value;document.body.style.background='#00ff00'">`,
			);
			return;
		}
		res.end(
			`<title>Shared test</title><style>body{background:#336699}</style><h1>Before</h1><input aria-label="query"><button onclick="document.querySelector('h1').innerText=document.querySelector('input').value">Apply</button><button onclick="alert('Hello')">Dialog</button><button>Pay</button>${req.url === "/password" ? '<input type="password" value="NEVER_SEND">' : ""}`,
		);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	const addr = server.address();
	assert.ok(addr && typeof addr !== "string");
	return `http://127.0.0.1:${addr.port}`;
}

it(
	"workspace notifications revoke only the archived session, preserving the shared personal profile",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const server = await testServer(
			{ plugins: [join(import.meta.dirname, "..")] },
			context,
		);
		t.after(() => server.close(context));
		const user = await owner(server, context);
		const host = liveHost(
			await until(
				await server.host.registry(RunningBrowsersRegistry, context),
				(v) => v.kind === "live",
				within("browser host", context),
			),
		);
		await server.host.root(async (ctx) => {
			const store = await thingsStore(server.host, ctx);
			const make = (name: string) =>
				store.makeWorkspace(
					{
						workspace: store.pi,
						kind: SessionWorkspace.name,
						name,
						input: {},
						by: { kind: "person", person: user.person },
					},
					ctx,
				);
			const first = await make("First");
			const second = await make("Second");
			for (const session of [first, second]) {
				host.beginRun(session, "1", "worker", "run");
				const tab = await host.userOpen(
					session,
					user.person,
					`${url}/remember`,
				);
				host.handOff(session, tab.tab, "1", tab.epoch, tab.documentRev);
			}
			host.library.save(user.person, "bookmarks", `${url}/`, "keep");
			let disconnected = false;
			host.sharing.wait(first, user.person, {
				sendJson() {},
				sendFrame() {},
				close() {
					disconnected = true;
				},
			});
			const firstTabs = () => host.tabsOf(first, user.person);
			const archive = (archived: boolean) =>
				store.setArchived(
					{ parent: store.pi, workspace: first, archived },
					ctx,
				);
			await archive(true);
			assert.ok(disconnected);
			assert.throws(() => host.checkRun(first, "1", "run"));
			assert.equal(firstTabs()[0]?.holder, "user");
			await archive(false);
			host.beginRun(first, "1", "worker", "new");
			const handler = (
				await server.host.registry(WorkspaceChanges, ctx)
			).value.get(browserPlugin.name)?.value;
			assert.ok(handler);
			await handler.changed(
				{
					change: "restored",
					top: first,
					workspaces: [{ workspace: first, kind: SessionWorkspace.name }],
				},
				ctx,
			);
			host.checkRun(first, "1", "new");
			assert.deepEqual(host.agentList(first, "1"), []);
			// Keep the first session's quarantine path busy while the next deletion is delivered.
			const tab = firstTabs()[0].tab;
			await host.userNavigate(first, tab, `${url}/payload-direct`);
			const download = async () => (await host.downloads(first, tab))[0];
			for (let i = 0; i < 120 && !(await download())?.done; i++)
				await delay(20);
			const file = await download();
			assert.equal(file?.state, "completed");
			const paths = globSync(`browser/**/${file.id}`, { cwd: server.dataDir });
			assert.equal(paths.length, 1);
			const path = join(server.dataDir, paths[0]);
			const partial = `${path}.crdownload`;
			await rename(path, partial);
			await mkdir(path);
			await store.removeWorkspace({ workspace: first }, ctx);
			for (let i = 0; i < 200 && firstTabs().length; i++) await delay(10);
			assert.deepEqual(firstTabs(), []);
			host.checkRun(second, "1", "run");
			assert.equal(host.agentList(second, "1").length, 1);
			assert.equal(host.library.hasBookmark(user.person, `${url}/`), true);
			const again = await host.userOpen(second, user.person, `${url}/remember`);
			assert.match((await host.userText(second, again.tab)).text, /known/);
			await store.removeWorkspace({ workspace: second }, ctx);
			for (let i = 0; i < 200 && host.tabsOf(second, user.person).length; i++)
				await delay(10);
			assert.deepEqual(host.tabsOf(second, user.person), []);
			assert.ok(existsSync(partial));
			await rmdir(path);
			for (let i = 0; i < 300 && existsSync(partial); i++) await delay(20);
			assert.equal(existsSync(partial), false);
		}, context);
	},
);

it(
	"永久删除人员时清理个人环境、命名环境和配对，保留另一人的浏览器数据",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const server = await testServer(
			{ plugins: [join(import.meta.dirname, "..")] },
			context,
		);
		t.after(() => server.close(context));
		const kept = await owner(server, context);
		const store = await thingsStore(server.host, context);
		const other = await person(
			server,
			{ name: "Other", in: [store.pi] },
			context,
		);
		const host = liveHost(
			await until(
				await server.host.registry(RunningBrowsersRegistry, context),
				(v) => v.kind === "live",
				within("browser host", context),
			),
		);
		const removed = other.person;
		const env = host.saveEnvironment(removed, "Work");
		const scope = host.library.scope(removed, env);
		const url = "https://example.org/help";
		for (const id of [removed, scope, kept.person]) {
			host.library.save(id, "bookmarks", url, "Book");
			host.library.save(id, "history", url, "Visit");
			host.library.setRemember(id, false);
		}
		await host.userOpen("one", removed);
		await host.userOpen("two", removed, undefined, env);
		const closed = Promise.withResolvers<void>();
		host.sharing.wait("one", removed, {
			sendJson() {},
			sendFrame() {},
			close: closed.resolve,
		});
		const personalDir = join(
			server.dataDir,
			"browser",
			"personal",
			profileDirName(personalProfileId(removed)),
		);
		const namedDir = join(
			server.dataDir,
			"browser",
			"named",
			profileDirName(env),
		);
		assert.ok(existsSync(personalDir) && existsSync(namedDir));
		const cleared = Promise.withResolvers<void>();
		const stop = host.library.watch(removed, () => {
			if (!host.library.hasBookmark(removed, url)) cleared.resolve();
		});
		t.after(stop);
		await server.host.root(
			async (ctx) =>
				(await ctx.get(AllPeople, {})).removePerson({ person: removed }, ctx),
			context,
			{ principal: kept },
		);
		await Promise.all([closed.promise, cleared.promise]);
		const waiting = within("the profile folders to be removed", context);
		while (existsSync(personalDir))
			await delay(10, undefined, { signal: waiting.abortSignal });
		assert.equal(existsSync(namedDir), false);
		assert.deepEqual(host.tabsOf("one", removed), []);
		assert.deepEqual(host.tabsOf("two", removed), []);
		assert.deepEqual(host.library.environments(removed), []);
		for (const id of [removed, scope]) {
			assert.equal(host.library.hasBookmark(id, url), false);
			assert.equal(host.library.count(id, "history"), 0);
			assert.equal(host.library.remember(id), true);
		}
		await host.forgetOwner(removed);
		assert.equal(host.library.hasBookmark(kept.person, url), true);
		assert.equal(host.library.count(kept.person, "history"), 1);
		assert.equal(host.library.remember(kept.person), false);
	},
);

it(
	"同一会话的两人并发使用独立浏览器，不能复用对方或普通会话的控制权",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "hooty-actors-"));
		const host = new BrowserHost(dir, { set() {} });
		host.start();
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const run = async (person: string) => {
			const key = `bot-1-${person}`;
			host.beginRun("s", key, "worker", person, person);
			return host.agentOpen("s", key, "https://task.invalid/");
		};
		const [a, b] = await Promise.all([run("a"), run("b")]);
		assert.throws(() => host.checkRun("s", "bot-1-a", "a", "b"));
		assert.deepEqual(host.agentList("s", "1"), []);
		assert.deepEqual(
			host.agentList("s", "bot-1-a").map((v) => v.tab),
			[a.tab],
		);
		assert.deepEqual(
			host.tabsOf("s", "b").map((v) => v.tab),
			[b.tab],
		);
		assert.deepEqual(host.tabsOf("s", "other"), []);
		await assert.rejects(host.agentRead("s", "bot-1-a", b.tab, 400));
		host.finishRun("s", "bot-1-a", "worker", "a");
		assert.deepEqual(host.agentList("s", "bot-1-a"), []);
		assert.equal(host.agentList("s", "bot-1-b").length, 1);
	},
);

it(
	"ending a session during task profile startup cannot publish a late tab",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "hooty-startup-"));
		const host = new BrowserHost(dir, { set() {} });
		host.start();
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		host.beginRun("s", "1", "worker", "run");
		const opening = host.agentOpen("s", "1", "https://task.invalid/");
		await host.endSession("s", false);
		await assert.rejects(opening, /stopping/);
		assert.deepEqual(host.agentList("s", "1"), []);
	},
);

it(
	"updates a tab title after an in-page change without navigation or another history write",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-title-"));
		const host = new BrowserHost(dir, { set() {} });
		host.start();
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const row = await host.userOpen("s", "a", `${url}/live-title`);
		const current = () => host.tabsOf("s", "a")[0];
		const detach = host.addViewer("s", row.tab, {
			sendJson() {},
			sendFrame() {},
		});
		// Let all initial navigation events drain. Some shells report only the first title.
		await delay(700);
		assert.equal(current()?.title, "Before");
		const history = host.library.list("a", "history").entries;
		for (const type of ["down", "up"] as const) {
			await host.input("s", row.tab, row.epoch, {
				kind: "mouse",
				type,
				x: 40,
				y: 40,
			});
		}
		for (let i = 0; i < 100 && current()?.title !== "已保存"; i++)
			await delay(25);
		detach();
		assert.equal(current()?.title, "已保存");
		assert.equal(current()?.documentRev, row.documentRev);
		assert.equal(current()?.epoch, row.epoch);
		assert.deepEqual(host.library.list("a", "history").entries, history);
	},
);

it(
	"shows the next page when Chromium refused the picture while it was swapping pages",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-swap-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const row = await host.userOpen("s", "a", `${url}/result`);
		const { send } = ProfileChannel.prototype;
		const refused = Promise.withResolvers<void>();
		t.mock.method(
			ProfileChannel.prototype,
			"send",
			function (this: ProfileChannel, ...args: Parameters<typeof send>) {
				if (args[0] !== "Page.startScreencast") return send.apply(this, args);
				t.mock.restoreAll();
				setImmediate(refused.resolve);
				return Promise.reject(new Error("Not attached to an active page"));
			},
		);
		const shown = Promise.withResolvers<void>();
		t.after(
			host.addViewer("s", row.tab, {
				sendJson() {},
				sendFrame: () => shown.resolve(),
			}),
		);
		await refused.promise;
		await host.userNavigate("s", row.tab, `${url}/files`);
		await shown.promise;
	},
);

it(
	"keeps a new size that arrives while Chromium takes a screenshot of the page",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-size-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const row = await host.userOpen("s", "a", `${url}/interactive`);
		const { send } = ProfileChannel.prototype;
		const resized = Promise.withResolvers<void>();
		t.mock.method(
			ProfileChannel.prototype,
			"send",
			function (this: ProfileChannel, ...args: Parameters<typeof send>) {
				const answer = send.apply(this, args);
				if (args[0] === "Page.captureScreenshot") {
					t.mock.restoreAll();
					const size = host.setViewport("s", row.tab, 300, 400);
					// The screenshot's caller goes on first, as it does without this test.
					void Promise.all([answer, size]).then(
						() => setImmediate(resized.resolve),
						resized.reject,
					);
				}
				return answer;
			},
		);
		const first = Promise.withResolvers<void>();
		t.after(
			host.addViewer("s", row.tab, {
				sendJson() {},
				sendFrame: () => first.resolve(),
			}),
		);
		await first.promise;
		// The page is still and its picture forgotten: the host takes a screenshot.
		host.audience("s", row.tab);
		await resized.promise;
		// One right picture may have come before the screenshot ended. Only what the page shows from now on counts.
		host.audience("s", row.tab);
		const shown = Promise.withResolvers<void>();
		t.after(
			host.addViewer("s", row.tab, {
				sendJson() {},
				// Only a picture of the current size is ever sent.
				sendFrame: () => shown.resolve(),
			}),
		);
		await shown.promise;
	},
);

// 读取 JPEG 的 SOF 段宽高，验证宿主发出的帧按设备像素倍率渲染。
function jpegSize(jpeg: Buffer) {
	for (let pos = 2; pos + 9 < jpeg.length && jpeg[pos] === 0xff; ) {
		const marker = jpeg[pos + 1];
		if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2)
			return {
				height: jpeg.readUInt16BE(pos + 5),
				width: jpeg.readUInt16BE(pos + 7),
			};
		if (marker === 0xda || marker === 0xd9) break;
		const len = jpeg.readUInt16BE(pos + 2);
		if (len < 2) break;
		pos += len + 2;
	}
	return undefined;
}
it(
	"renders crisp frames at the device pixel density and falls back within the pixel budget",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-density-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const row = await host.userOpen("s", "a", `${url}/interactive`);
		const frames: { width: number; height: number }[] = [];
		t.after(
			host.addViewer("s", row.tab, {
				sendJson() {},
				sendFrame: (frame) => {
					const size = jpegSize(frame.subarray(4));
					if (size) frames.push(size);
				},
			}),
		);
		const waitSize = async (width: number, height: number) => {
			for (let i = 0; i < 120; i++) {
				if (frames.some((f) => f.width === width && f.height === height))
					return;
				await delay(50);
			}
			assert.fail(
				`没有收到 ${width}x${height} 的画面，已收到 ${JSON.stringify(frames.slice(-5))}`,
			);
		};
		await host.setViewport("s", row.tab, 400, 300, row.epoch, 2);
		await waitSize(800, 600);
		assert.equal(host.tabsOf("s", "a")[0].viewportScale, 2);
		// 滚动后首次点击要重启采集，但不能在按下和松开之间改写坐标系。
		const channel = t.mock.method(ProfileChannel.prototype, "send");
		const point = { x: 200, y: 150 };
		await host.input("s", row.tab, row.epoch, {
			kind: "wheel",
			...point,
			deltaX: 0,
			deltaY: 120,
		});
		for (const type of ["down", "up"] as const)
			await host.input("s", row.tab, row.epoch, {
				kind: "mouse",
				type,
				...point,
			});
		const methods = channel.mock.calls.map((call) => call.arguments[0]);
		channel.mock.restore();
		assert.ok(!methods.includes("Emulation.setDeviceMetricsOverride"));
		assert.ok(methods.includes("Page.startScreencast"));
		// 超过 3840×2400 的像素上限时退回 1 倍，避免截帧过大。
		await host.setViewport("s", row.tab, 1921, 1200, row.epoch, 2);
		await waitSize(1921, 1200);
		assert.equal(host.tabsOf("s", "a")[0].viewportScale, 1);
	},
);

it(
	"高分屏连续显示点击、输入、双向滚动和滚动后的首次点击，指针和滚轮命中原来的位置",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address, session } = await paneServer();
		const b = page.browser;
		try {
			const view = await b.evaluate<{ width: number; height: number }>(
				"({ width: innerWidth, height: innerHeight })",
			);
			await b.call("Emulation.setDeviceMetricsOverride", {
				width: view.width,
				height: view.height,
				deviceScaleFactor: 2,
				mobile: false,
			});
			await page.open(address);
			const pane = "[data-browser-pane]";
			await b.type(`${pane} input[name=url]`, `${url}/density`);
			await b.enter();
			await b.wait(
				`(() => { const c = document.querySelector('${pane} canvas'); if (!c) return false;` +
					" const r = c.getBoundingClientRect();" +
					" return c.width >= Math.round(r.width) * 2 - 2 && c.width <= Math.round(r.width) * 2 + 2" +
					" && c.dataset.pageSize === c.width + 'x' + c.height; })()",
			);
			const host = liveHost(
				await until(
					await page.server.host.registry(RunningBrowsersRegistry, context),
					(v) => v.kind === "live",
					within("host", context),
				),
			);
			assert.equal(host.tabsOf(session, page.as.person)[0].viewportScale, 2);
			const canvas = `${pane} canvas`;
			const color = (channel: number) =>
				b.wait(
					`document.querySelector('${canvas}').getContext('2d').getImageData(5,5,1,1).data[${channel}] > 200`,
				);
			await b.click(canvas);
			await color(0);
			await b.type(canvas, "高清");
			await color(1);
			const rect = await b.box(canvas);
			const wheel = (deltaY: number) =>
				b.call("Input.dispatchMouseEvent", {
					type: "mouseWheel",
					x: rect.x + rect.width * 0.8,
					y: rect.y + rect.height * 0.8,
					deltaX: 0,
					deltaY,
				});
			await wheel(120);
			await color(2);
			await wheel(-120);
			await color(1);
			await b.click(canvas);
			await color(0);
			await b.type(canvas, "连续");
			await color(1);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-density.png`);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"finds literal text across inline elements and excludes private, stale and callback visits",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-find-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const row = await host.userOpen("s", "alice", `${url}/find`);
		const visits = () => host.library.list("alice", "history").entries;
		assert.equal(visits()[0]?.url, `${url}/find`);
		const find = (query: string, index = 0) =>
			host.userFind("s", row.tab, row.epoch, row.documentRev, query, index);
		assert.deepEqual(await find("目标 abc", -1), {
			index: 1,
			total: 2,
			truncated: false,
		});
		assert.deepEqual(await find("目标 abc", 2), {
			index: 0,
			total: 2,
			truncated: false,
		});
		assert.equal((await find("[.*+]")).total, 1);
		assert.equal((await find("")).total, 0);
		host.bookmark("s", row.tab, row.url, row.documentRev, true);
		assert.equal(host.library.hasBookmark("alice", row.url), true);
		assert.throws(() =>
			host.bookmark("s", row.tab, `${row.url}/wrong`, row.documentRev, true),
		);
		host.handOff("s", row.tab, "1", row.epoch, row.documentRev);
		await assert.rejects(find("abc"));
		assert.equal(host.agentList("s", "1")[0].canGoBack, false);
		await assert.rejects(host.agentAct("s", "1", row.tab, { kind: "back" }));
		await assert.rejects(host.agentAct("s", "1", row.tab, { kind: "forward" }));
		await host.agentAct("s", "1", row.tab, {
			kind: "navigate",
			url: `${url}/agent`,
		});
		assert.equal(host.agentList("s", "1")[0].url, `${url}/agent`);
		host.setPrivate("s", row.tab, true);
		assert.throws(() =>
			host.bookmark("s", row.tab, row.url, row.documentRev, false),
		);
		await host.userNavigate("s", row.tab, `${url}/private`);
		const current = () => host.tabsOf("s", "alice")[0];
		for (let i = 0; i < 100 && (current().loading || !current().title); i++)
			await delay(20);
		assert.equal(current().url, `${url}/private`);
		host.setPrivate("s", row.tab, false);
		await host.userOpen("s", "alice", `${url}/login?code=secret`);
		assert.deepEqual(
			visits().map((item) => item.url),
			[row.url],
		);
		host.clearHistory("alice");
		await host.userText("s", row.tab);
		assert.deepEqual(visits(), []);
	},
);

it(
	"consumes approvals once, invalidates changed form contents and leaves high-risk actions to the person",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-review-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const { tab } = await host.userOpen("s", "alice", `${url}/review`);
		const current = () => host.tabsOf("s", "alice")[0];
		const prompt = async (name: string) => {
			const row = current();
			host.handOff("s", tab, "1", row.epoch, row.documentRev);
			const page = await host.agentRead("s", "1", tab);
			const button = page.elements.find((e) => e.name === name);
			assert.ok(button);
			const action = await host.agentAct(
				"s",
				"1",
				tab,
				{ kind: "click", ref: button.ref },
				page.documentRev,
			);
			assert.equal(action.status, "blocked");
			assert.equal(host.agentList("s", "1").length, 0);
			const review = current().review;
			assert.ok(review);
			return review;
		};
		const send = await prompt("Send");
		assert.equal(send.manual, false);
		await assert.rejects(host.decide("s", tab, "wrong", true));
		const outcomes = await Promise.allSettled([
			host.decide("s", tab, send.request, true),
			host.decide("s", tab, send.request, true),
		]);
		assert.deepEqual(
			outcomes.map((r) => r.status),
			["fulfilled", "rejected"],
		);
		assert.match((await host.userText("s", tab)).text, /^1/);
		const stale = await prompt("Send");
		await host.setViewport("s", tab, 810, 540);
		for (
			let i = 0;
			i < 50 && (await host.userText("s", tab)).elements[0].value !== "changed";
			i++
		)
			await delay(20);
		await assert.rejects(host.decide("s", tab, stale.request, true));
		const denied = await prompt("Send");
		await host.decide("s", tab, denied.request, false);
		await assert.rejects(host.decide("s", tab, denied.request, true));
		for (const name of ["Save", "Continue"]) {
			const manual = await prompt(name);
			assert.equal(manual.manual, true);
			await host.decide("s", tab, manual.request, false);
		}
		const expired = await prompt("Send");
		t.mock.timers.enable({ apis: ["Date"], now: expired.expires + 1 });
		try {
			await assert.rejects(host.decide("s", tab, expired.request, true));
		} finally {
			t.mock.timers.reset();
		}
		assert.equal(current().review, undefined);
		const pay = await prompt("Pay");
		assert.equal(pay.manual, true);
		await host.decide("s", tab, pay.request, true);
		assert.ok(current().private);
		assert.match((await host.userText("s", tab)).text, /^1/);
		host.setPrivate("s", tab, false);
		const old = await prompt("Send");
		await host.userNavigate("s", tab, `${url}/interactive`);
		await assert.rejects(host.decide("s", tab, old.request, true));
	},
);

it(
	"isolates same-name downloads, cancels in-flight transfers and removes only the selected file",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-files-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const { tab } = await host.userOpen("s", "alice", `${url}/files`);
		const other = await host.userOpen("other", "alice");
		const list = () => host.downloads("s", tab);
		const start = async (name: string) => {
			const previous = (await list()).length;
			const link = (await host.userText("s", tab)).elements.find(
				(el) => el.name === name,
			);
			assert.ok(link);
			for (const type of ["down", "up"] as const)
				await host.input("s", tab, 1, {
					kind: "mouse",
					type,
					x: link.rect.x + 3,
					y: link.rect.y + 3,
				});
			for (let i = 0; i < 120; i++) {
				const items = await list();
				if (items.length > previous && (items[0].done || name === "slow"))
					return items[0];
				await delay(20);
			}
			throw new Error(
				`missing ${name} download: ${JSON.stringify(await list())}`,
			);
		};
		const one = await start("one");
		const two = await start("two");
		assert.equal(one.filename, "report.txt");
		assert.equal(one.filename, two.filename);
		assert.notEqual(one.id, two.id);
		assert.equal(one.url, url);
		assert.deepEqual(await host.downloads("other", other.tab), []);
		await assert.rejects(host.downloadReader("other", other.tab, one.id));
		for (const [item, content] of [
			[one, "/payload-one"],
			[two, "/payload-two"],
		] as const) {
			const reader = await host.downloadReader("s", tab, item.id);
			try {
				assert.equal((await reader.read(0, reader.size)).toString(), content);
			} finally {
				await reader.close();
			}
		}
		await host.removeDownload("s", tab, one.id);
		await assert.rejects(host.downloadReader("s", tab, one.id));
		assert.equal((await list())[0].id, two.id);
		const slow = await start("slow");
		await host.cancelDownload("s", tab, slow.id);
		for (let i = 0; i < 100 && !(await list())[0].done; i++) await delay(20);
		assert.equal((await list())[0].state, "canceled");
		// A direct attachment leaves the tab on about:blank, not on an error page.
		await host.userNavigate("other", other.tab, `${url}/payload-direct`);
		const direct = () => host.downloads("other", other.tab);
		for (let i = 0; i < 120 && !(await direct())[0]?.done; i++) await delay(20);
		assert.equal((await direct())[0]?.state, "completed");
		const after = host.tabsOf("other", "alice")[0];
		assert.equal(after.url, "about:blank");
		assert.equal(after.error, undefined);
	},
);

it(
	"one Chromium tab: refs, user input, dialog, takeover during wait, private mode and redaction",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-browser-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		await assert.rejects(host.agentOpen("s", "1", url));
		const row = await host.userOpen("s", "alice", url);
		assert.equal(host.hasTab("s", row.tab, "bob"), false);
		assert.equal(host.tabsOf("s", "bob").length, 0);
		const { tab, documentRev } = row;
		// 交接后仍用网页的逻辑坐标点击元素，截图则按实际像素返回。
		await host.setViewport("s", tab, 640, 480, row.epoch, 2);
		const current = () => {
			const found = host.tabsOf("s", "alice").find((r) => r.tab === tab);
			assert.ok(found);
			return found;
		};
		const grant = () =>
			host.handOff("s", tab, "1", current().epoch, current().documentRev);
		assert.deepEqual(host.agentList("s", "1"), []);
		grant();
		assert.deepEqual(host.agentList("s", "2"), []);
		await assert.rejects(
			host.agentAct("s", "1", tab, {
				kind: "navigate",
				url: "https://example.com/",
			}),
		);
		const page = await host.agentRead("s", "1", tab);
		assert.equal(page.title, "Shared test");
		const ref = (name: string) => {
			const element = page.elements.find((e) => e.name === name);
			assert.ok(element);
			return element.ref;
		};
		await assert.rejects(
			host.agentAct(
				"s",
				"1",
				tab,
				{ kind: "click", ref: ref("Apply") },
				documentRev + 1,
			),
		);
		await host.agentAct(
			"s",
			"1",
			tab,
			{ kind: "fill", ref: ref("query"), text: "同一页面" },
			documentRev,
		);
		await host.agentAct(
			"s",
			"1",
			tab,
			{ kind: "click", ref: ref("Apply") },
			documentRev,
		);
		assert.match((await host.userText("s", tab)).text, /同一页面/);
		const pay = await host.agentAct(
			"s",
			"1",
			tab,
			{ kind: "click", ref: ref("Pay") },
			documentRev,
		);
		assert.equal(pay.status, "blocked");
		const review = current().review;
		assert.ok(review?.manual);
		assert.equal(current().holder, "user");
		assert.throws(grant);
		await host.decide("s", tab, review.request, false);
		grant();
		const shot = await host.agentScreenshot("s", "1", tab);
		assert.ok(shot.data.startsWith("/9j/"));
		assert.deepEqual(jpegSize(Buffer.from(shot.data, "base64")), {
			width: 1280,
			height: 960,
		});
		const blocked = await host.agentAct(
			"s",
			"1",
			tab,
			{ kind: "click", ref: ref("Dialog") },
			documentRev,
		);
		assert.equal(blocked.status, "blocked");
		assert.ok(blocked.dialog);
		await assert.rejects(host.respondDialog("s", tab, "stale", true));
		await host.respondDialog("s", tab, blocked.dialog.request, true);
		grant();
		const waiting = host.agentAct("s", "1", tab, { kind: "wait", ms: 5000 });
		host.takeControl("s", tab);
		assert.equal((await waiting).status, "unknown");
		await assert.rejects(host.agentRead("s", "1", tab));
		grant();
		host.setPrivate("s", tab, true);
		assert.throws(grant);
		assert.deepEqual(host.agentList("s", "1"), []);
		await assert.rejects(host.agentScreenshot("s", "1", tab));
		host.setPrivate("s", tab, false);
		await assert.rejects(host.agentRead("s", "1", tab));
		const secret = await host.userOpen("s", "alice", `${url}/password`);
		host.handOff("s", secret.tab, "1", secret.epoch, secret.documentRev);
		assert.ok(
			!JSON.stringify(await host.agentRead("s", "1", secret.tab)).includes(
				"NEVER_SEND",
			),
		);
		await assert.rejects(host.agentScreenshot("s", "1", secret.tab));
		const upload = await host.userOpen("s", "alice", `${url}/upload`);
		for (const type of ["down", "up"] as const)
			await host.input("s", upload.tab, upload.epoch, {
				kind: "mouse",
				type,
				x: 10,
				y: 10,
			});
		const request = () =>
			host.tabsOf("s", "alice").find((r) => r.tab === upload.tab)?.fileChooser;
		for (let i = 0; i < 100 && !request(); i++) await delay(20);
		const chooser = request();
		assert.ok(chooser);
		await assert.rejects(
			host.chooseFile(
				"s",
				upload.tab,
				"stale",
				"note.txt",
				"text/plain",
				"YQ==",
			),
		);
		await host.chooseFile(
			"s",
			upload.tab,
			chooser.request,
			"note.txt",
			"text/plain",
			"YQ==",
		);
		assert.equal((await host.userText("s", upload.tab)).title, "note.txt");
		await host.userClose("s", upload.tab);
	},
);

async function paneServer(remote = false) {
	let address = "";
	const page = await openPage(
		{
			plugins: [
				...(remote
					? [
							join(
								import.meta.dirname,
								"../../../apps/roam/test/plugins/other-host",
							),
						]
					: []),
				join(import.meta.dirname, ".."),
				join(import.meta.dirname, "..", "..", "hooty-ui"),
			],
			viewport: DESKTOP,
			as: async (server, ctx) => {
				const by = await owner(server, ctx);
				await server.host.root(async (c) => {
					const store = await thingsStore(server.host, c);
					const session = await store.makeWorkspace(
						{
							kind: SessionWorkspace.name,
							workspace: store.pi,
							name: "Test",
							input: {},
							by: { kind: "person", person: by.person },
						},
						c,
					);
					address = `/w/${store.pi}/${session}/-/~side/hooty.browser.pane?app=pi.coding.app`;
				}, ctx);
				return by;
			},
		},
		context,
	);

	return { address, page, session: address.split("/")[3] };
}

type PaneBrowser = Awaited<ReturnType<typeof paneServer>>["page"]["browser"];
/** 等画面、面板与宿主尺寸同步后再操作，未同步时旧画面不能用于定位。 */
const fitted = (b: PaneBrowser) =>
	b.wait(
		`(()=>{const c=document.querySelector('[data-browser-pane] canvas'),r=c.parentElement.getBoundingClientRect(),z=parseInt(document.querySelector('[data-zoom-reset]').textContent)/100;return c.dataset.pageSize===c.width+'x'+c.height&&Math.abs(c.width-r.width/z)<=1&&Math.abs(c.height-r.height/z)<=1})()`,
	);
/** 打开地址栏右侧的视图与设置菜单，点击其中的缩放、全屏或管理入口。 */
const openBrowserMenu = (b: PaneBrowser) => b.click("[data-more-menu]");
async function typeInPage(b: PaneBrowser, text: string) {
	await fitted(b);
	await b.type("[data-browser-pane] canvas", text);
}

/** 新标签直接显示 JPEG，视频和声音用例从同一个画面菜单切换。 */
async function selectVideo(b: PaneBrowser) {
	await b.wait(
		"document.querySelector('[data-browser-pane] canvas')?.height>350",
	);
	await fitted(b);
	await b.click("[data-media-status]");
	assert.ok(
		await b.evaluate(
			`!!document.querySelector('[data-media-jpeg][aria-pressed="true"]')`,
		),
	);
	await b.click("[data-media-auto]");
	await b.wait(
		"document.querySelector('[data-media-status]')?.dataset.mediaStatus==='video'",
	);
	await b.click("[data-media-status]");
}

async function interactionPage(t: TestContext, suffix = "/keyboard") {
	const url = await fixture(t);
	const { page, address, session } = await paneServer();
	t.after(() => page.close(context));
	const b = page.browser;
	await page.open(address);
	await b.type("[data-browser-pane] input[name=url]", url + suffix);
	await b.enter();
	const canvas = "[data-browser-pane] canvas";
	await b.wait(`document.querySelector('${canvas}')?.height>350`);
	await fitted(b);
	const host = liveHost(
		await until(
			await page.server.host.registry(RunningBrowsersRegistry, context),
			(v) => v.kind === "live",
			within("input host", context),
		),
	);
	const row = host.tabsOf(session, page.as.person)[0];
	const mouse = async (type: string, x: number, y: number, button = "left") => {
		const rect = await b.box(canvas);
		await b.call("Input.dispatchMouseEvent", {
			type,
			x: rect.x + (x * rect.width) / row.viewportWidth,
			y: rect.y + (y * rect.height) / row.viewportHeight,
			button,
			buttons: type === "mouseReleased" ? 0 : button === "right" ? 2 : 1,
			clickCount: type === "mouseMoved" ? 0 : 1,
		});
	};
	const click = async (x: number, y: number, button = "left") => {
		await mouse("mousePressed", x, y, button);
		await mouse("mouseReleased", x, y, button);
	};
	const shortcut = async (letter: string, modifiers: number) => {
		for (const type of ["rawKeyDown", "keyUp"])
			await b.call("Input.dispatchKeyEvent", {
				type,
				key: letter,
				code: `Key${letter.toUpperCase()}`,
				windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0),
				modifiers,
			});
	};
	const read = async () => await host.userText(session, row.tab);
	return {
		b,
		read,
		canvas,
		mouse,
		click,
		shortcut,
		host,
		session,
		row,
		person: page.as.person,
	};
}
const workTabs = '[data-pane-tab^="side:hooty.browser.pane"]';
const workClose = (tab: string) =>
	`[data-pane-close="side:hooty.browser.pane/${tab}"]`;

it(
	"旧会话只恢复一个起始页，点击打开和历史记录都留在当前标签",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address } = await paneServer();
		t.after(() => page.close(context));
		const b = page.browser;
		const field = "[data-browser-pane] input[name=url]";
		const count = () =>
			b.evaluate(`document.querySelectorAll('${workTabs}').length`);
		await page.open(address);
		await b.wait(`!!document.querySelector('${field}')`);
		// 旧版把最后一个网页编号保存在共用标签里，窗口恢复时地址栏也带该编号。
		await b.evaluate(`(() => {
			const key = Object.keys(localStorage).find(k => k.includes(":pi.coding.area:"));
			const layout = JSON.parse(localStorage.getItem(key));
			layout.value.views["side:hooty.browser.pane"] = {
				kind: "part", part: "hooty.browser.pane", tabs: "one", piece: ["expired"]
			};
			localStorage.setItem(key, JSON.stringify(layout));
		})()`);
		await page.open(address.replace("pane?", "pane/expired?"));
		await b.wait(
			`location.pathname.endsWith('/hooty.browser.pane') && !!document.querySelector('${field}')`,
		);
		assert.equal(await count(), 1);
		await b.type(field, `${url}/links`);
		await b.click("[data-browser-pane] button[type=submit]");
		await b.wait(
			`document.querySelector('[data-browser-pane] canvas')?.getAttribute('aria-label')==='Results'`,
		);
		assert.equal(await count(), 1);
		const shown = await b.evaluate("location.pathname");
		await b.click(field);
		await b.evaluate(`document.querySelector('${field}').select()`);
		await b.call("Input.insertText", { text: `${url}/result` });
		await b.enter();
		await b.wait(
			`document.querySelector('[data-browser-pane] canvas')?.getAttribute('aria-label')==='Upload result'`,
		);
		await b.click("[data-library-toggle]");
		await b.click('[data-library-open][title$="/links"]');
		await b.wait(
			`document.querySelector('[data-browser-pane] canvas')?.getAttribute('aria-label')==='Results'`,
		);
		assert.equal(await b.evaluate("location.pathname"), shown);
		assert.equal(await count(), 1);
		assert.deepEqual(b.errors, []);
	},
);

it(
	"普通左键连续打开搜索结果不增加标签，独立窗口在工作区打开并切换，关闭后回到来源页",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const { b, host, session, canvas, row, click, person } =
			await interactionPage(t, "/links");
		const rows = () => host.tabsOf(session, person);
		const showing = (title: string) =>
			b.wait(
				`document.querySelector('${canvas}')?.getAttribute('aria-label')==='${title}'`,
			);
		const count = () =>
			b.evaluate(`document.querySelectorAll('${workTabs}').length`);
		// 测试页面跟随浏览器语言，前进和后退都用实际的无障碍名称。
		const back =
			'[data-browser-pane] button:is([aria-label="Back"],[aria-label="后退"])';
		const forward =
			'[data-browser-pane] button:is([aria-label="Forward"],[aria-label="前进"])';
		await showing("Results");
		for (const y of [30, 150, 30]) {
			await click(24, y);
			await showing("Upload result");
			assert.equal(rows()[0].tab, row.tab);
			assert.equal(await count(), 1);
			assert.equal(rows().length, 1);
			await b.click(back);
			await showing("Results");
		}
		// 缓存恢复后既要有正确的标题，也要结束加载并能继续前进和后退。
		await b.wait(`document.querySelector('${forward}')?.disabled === false`);
		assert.equal(rows()[0].loading, false);
		await b.click(forward);
		await showing("Upload result");
		await b.wait(`document.querySelector('${forward}')?.disabled === true`);
		assert.equal(rows()[0].loading, false);
		await b.click(back);
		await showing("Results");
		assert.equal(rows()[0].tab, row.tab);
		await click(24, 90);
		await showing("Upload result");
		await b.wait(`document.querySelectorAll('${workTabs}').length===2`);
		assert.equal(rows().length, 2);
		assert.equal(
			await b.evaluate(
				`!!document.querySelector('[data-browser-pane] [data-active], [data-new-tab]')`,
			),
			false,
		);
		const popup = rows().find(({ tab }) => tab !== row.tab);
		assert.ok(popup);
		const popupTab = `[data-pane-tab="side:hooty.browser.pane/${popup.tab}"]`;
		// 标题和异步加载的共享按钮都会改变标签可用宽度。
		await b.wait(
			`document.querySelector('[data-title-bar] [data-coding-here]')?.offsetWidth > 0 && document.querySelector('${popupTab}[data-active] [data-pane-title]')?.textContent==='Upload result'`,
		);
		await b.click(workClose(popup.tab));
		await showing("Results");
		assert.equal(rows().length, 1);
		assert.equal(rows()[0].tab, row.tab);
		assert.equal(await count(), 1);
		assert.deepEqual(b.errors, []);
	},
);
it(
	"右键新开网页可从顶栏切回，关闭后台和最后一个标签会释放对应网页",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const { b, host, session, canvas, row, click, person } =
			await interactionPage(t, "/links");
		const rows = () => host.tabsOf(session, person);
		const tabOf = (id: string) =>
			`[data-pane-tab="side:hooty.browser.pane/${id}"]`;
		const close = async (id: string) => {
			// 未选中标签的关闭按钮在悬停后显示。
			const tab = await b.box(tabOf(id));
			await b.call("Input.dispatchMouseEvent", {
				type: "mouseMoved",
				x: tab.x + tab.width / 2,
				y: tab.y + tab.height / 2,
			});
			const closed = new Promise<void>((resolve) => {
				const off = host.watchTabs(session, () => {
					if (rows().some((tab) => tab.tab === id)) return;
					off();
					resolve();
				});
				t.after(off);
			});
			await b.click(workClose(id));
			await b.wait(`!document.querySelector('${tabOf(id)}')`);
			await awaitWithContext(closed, within("browser tab released", context));
		};
		await click(24, 30, "right");
		await b.click("[data-context-link]");
		await b.wait(
			`document.querySelector('${canvas}')?.getAttribute('aria-label')==='Upload result'`,
		);
		assert.equal(rows().length, 2);
		const popup = rows()[1].tab;
		// 共享按钮占位后再切回原标签，避免按下时关闭按钮移出可见区域。
		await b.wait(
			`document.querySelector('[data-title-bar] [data-coding-here]')?.offsetWidth > 0 && document.querySelector('${tabOf(popup)}[data-active] [data-pane-title]')?.textContent==='Upload result'`,
		);
		await b.click(`${tabOf(row.tab)} [role=tab]`);
		await b.wait(
			`document.querySelector('${tabOf(row.tab)}[data-active] [data-pane-title]')?.textContent==='Results' && document.querySelector('${canvas}')?.getAttribute('aria-label')==='Results'`,
		);
		await close(popup);
		assert.equal(rows()[0].tab, row.tab);
		await close(row.tab);
		assert.equal(rows().length, 0);
		assert.deepEqual(b.errors, []);
	},
);
it(
	"拖动浏览器分隔条时实时重排，收窄不缩字，松手后按最终宽度点击",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const { b, canvas } = await interactionPage(t, "/density");
		const divider = "[data-pane-divider][data-direction=row]";
		const box = await b.box(divider);
		const start = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		const before = await b.box(canvas);
		// 持续移动，直接读取画布像素宽度，避免把 CSS 拉伸旧图算作页面重排。
		const widths = new Set<number>();
		await b.drag(divider, start - 80, y, async () => {
			for (let step = 1; step <= 36; step++) {
				await b.call("Input.dispatchMouseEvent", {
					type: "mouseMoved",
					button: "left",
					buttons: 1,
					x: start - 80 - 6 * Math.min(step, 36 - step),
					y,
				});
				// 等面板的 ResizeObserver 处理本帧尺寸，再采样绘制前的高度。
				const picture = await b.evaluate<{ width: number; height: number }>(
					`new Promise(resolve => {
						const c = document.querySelector('${canvas}');
						const observer = new ResizeObserver(() => {
							observer.disconnect();
							resolve({ width: c.width, height: c.getBoundingClientRect().height });
						});
						observer.observe(c.parentElement);
					})`,
				);
				widths.add(picture.width);
				assert.ok(Math.abs(picture.height - before.height) < 2);
			}
		});
		assert.ok(widths.size > 1, "按住分隔条移动时应收到不同宽度的画面");
		await fitted(b);
		const after = await b.box(canvas);
		assert.ok(Math.abs(after.width - before.width - 80) < 2);
		assert.ok(Math.abs(after.height - before.height) < 2);
		await b.click(canvas);
		await b.wait(
			`document.querySelector('${canvas}').getContext('2d').getImageData(5,5,1,1).data[0] > 200`,
		);
	},
);

it(
	"forwards editing shortcuts to the actual focused field with Cmd and Ctrl, not the shell",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const { b, click, shortcut, read } = await interactionPage(t);
		await click(54, 24);
		await b.call("Input.insertText", { text: "abcdef" });
		const results = [];
		for (const [modifier, text] of [
			[4, "X"],
			[2, "Y"],
		] as const) {
			await shortcut("a", modifier);
			await b.call("Input.insertText", { text });
			await delay(150);
			const page = await read();
			results.push([page.elements[0].value, page.title]);
		}
		assert.deepEqual(results, [
			["X", "meta:65"],
			["Y", "ctrl:65"],
		]);
		await b.click("[data-find-toggle]");
		await b.type("[data-browser-find] input", "filter");
		await shortcut("a", 4);
		assert.equal((await read()).title, "ctrl:65");
	},
);
it(
	"renders the real drag selection in both transports and opens local menus for a link and a field",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const { b, mouse, click, read, canvas } = await interactionPage(t);
		await selectVideo(b);
		for (const mode of ["video", "jpeg"]) {
			if (mode === "jpeg") {
				await b.click("[data-media-status]");
				await b.click("[data-media-jpeg]");
				await b.wait(
					`document.querySelector('[data-media-status]').dataset.mediaStatus==='jpeg'`,
				);
				await b.click("[data-media-status]");
			}
			await click(40, 24);
			await b.wait(
				`(()=>{const d=document.querySelector('${canvas}').getContext('2d').getImageData(16,73,145,16).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i+2]-d[i]>70)n++;return n<100;})()`,
			);
			await mouse("mousePressed", 11, 82);
			for (let x = 20; x <= 210; x += 10) await mouse("mouseMoved", x, 82);
			await mouse("mouseReleased", 210, 82);
			await delay(350);
			assert.match((await read()).title, /^Selected:Example/);
			await b.wait(
				`(()=>{const d=document.querySelector('${canvas}').getContext('2d').getImageData(16,73,145,16).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i+2]-d[i]>70)n++;return n>500;})()`,
			);
		}
		await click(32, 142, "right");
		await b.wait(`!!document.querySelector('[data-context-link]')`);
		await click(46, 24);
		await b.call("Input.insertText", { text: "previous" });
		await click(46, 24, "right");
		await b.wait(
			`!!document.querySelector('[data-context-select]')&&!document.querySelector('[data-context-link]')`,
		);
		await b.click("[data-context-select]");
		await b.call("Input.insertText", { text: "Z" });
		await delay(150);
		assert.equal((await read()).elements[0].value, "Z");
	},
);
it(
	"routes both print shortcuts to the current page, never the workspace",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const { b, click, shortcut } = await interactionPage(t, "/result");
		await b.evaluate(
			`window.print=()=>{window.wrongPage=true};window.saved=[];const create=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{if(blob.type==='application/pdf')window.saved.push(blob);return create(blob)};document.addEventListener('click',ev=>{if(ev.target.download==='page.pdf')ev.preventDefault()},true)`,
		);
		for (const modifiers of [4, 2]) {
			await click(60, 30);
			await shortcut("p", modifiers);
			await b.wait(`!!document.querySelector('[data-page-print]')`);
			await b.click("[data-save-pdf]");
			await b.wait(`window.saved.length===${modifiers === 4 ? 1 : 2}`);
			assert.equal(
				await b.evaluate(`window.saved.at(-1).slice(0,5).text()`),
				"%PDF-",
			);
		}
		assert.equal(await b.evaluate(`!!window.wrongPage`), false);
	},
);
it(
	"restores the source JPEG after video settles and rejects stale local page actions",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const { b, canvas, host, session, row, click, shortcut } =
			await interactionPage(t, "/result");
		await selectVideo(b);
		await b.wait(`document.querySelector('${canvas}').dataset.still==='true'`);
		assert.equal(
			await b.evaluate(
				`document.querySelector('[data-media-status]').dataset.mediaStatus`,
			),
			"video",
		);
		const stamp = {
			epoch: row.epoch,
			documentRev: row.documentRev,
			width: row.viewportWidth,
			height: row.viewportHeight,
		};
		await assert.rejects(
			host.pagePdf(
				session,
				row.tab,
				{ ...stamp, documentRev: row.documentRev + 1 },
				() => true,
			),
		);
		await assert.rejects(
			host.pageMenu(session, row.tab, stamp, 12, 22, () => false),
		);
		await b.evaluate(
			`window.hootyHost={printPage:async pdf=>{window.panelPDF=atob(pdf).slice(0,5);return true}}`,
		);
		await click(60, 30);
		await shortcut("p", 4);
		await b.wait(`!!document.querySelector('[data-system-print]')`);
		assert.equal(await b.evaluate(`!!window.panelPDF`), false);
		await b.click("[data-system-print]");
		await b.wait(
			`window.panelPDF==='%PDF-'&&!document.querySelector('[data-page-print]')`,
		);
		host.handOff(session, row.tab, "owner-test", row.epoch, row.documentRev);
		await assert.rejects(host.pagePdf(session, row.tab, stamp, () => true));
		await assert.rejects(
			host.pageMenu(session, row.tab, stamp, 10, 20, () => true),
		);
		await b.wait(
			`document.querySelector('[data-media-status]').dataset.mediaStatus==='jpeg'&&!document.querySelector('${canvas}').dataset.still`,
		);
	},
);
it(
	"opens the browser in the existing conversation without a special rail action",
	{ skip: BROWSER_SKIP },
	async () => {
		const { page, address, session } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			await b.wait(
				`!!document.querySelector('[data-browser-pane] input[name=url]')`,
			);
			assert.equal(
				await b.evaluate(
					`!!document.querySelector('[data-new-browser-session]')||document.body.innerText.includes('新建浏览会话')`,
				),
				false,
			);
			assert.equal(
				await b.evaluate(`location.pathname.split('/')[3]`),
				session,
			);
			await b.wait(
				`!!document.querySelector('[data-browser-pane] input[name=url]') && location.pathname.includes('/~side/hooty.browser.pane')`,
			);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-start.png`);
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"shows the search engine before submission, sends an approved click and transfers only an isolated attachment",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address, session } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			const field = "[data-browser-pane] input[name=url]";
			await b.type(field, "资料查询");
			await b.wait(
				`document.querySelector('[data-search-hint] select')?.value==='Bing'`,
			);
			await b.evaluate(`document.querySelector('${field}').select()`);
			await b.call("Input.insertText", { text: `${url}/review` });
			await b.enter();
			await b.wait(
				`document.querySelector('[data-browser-pane] canvas')?.getAttribute('aria-label')==='Review' && document.querySelector('[data-browser-pane] canvas')?.height>500 && document.querySelector('[data-browser-pane] canvas')?.width<500`,
			);
			const registry = await page.server.host.registry(
				RunningBrowsersRegistry,
				context,
			);
			const host = liveHost(
				await until(
					registry,
					(value) => value.kind === "live",
					within("browser host", context),
				),
			);
			const current = () => host.tabsOf(session, page.as.person)[0];
			const row = current();
			host.handOff(session, row.tab, "1", row.epoch, row.documentRev);
			const button = (
				await host.agentRead(session, "1", row.tab)
			).elements.find((el) => el.name === "Send");
			assert.ok(button);
			await host.agentAct(
				session,
				"1",
				row.tab,
				{ kind: "click", ref: button.ref },
				row.documentRev,
			);
			await b.wait(
				`document.querySelector('[data-browser-review]')?.textContent.includes('Send')`,
			);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-review.png`);
			await b.click("[data-approve]");
			await b.wait(`!document.querySelector('[data-browser-review]')`);
			assert.match((await host.userText(session, row.tab)).text, /^1/);
			await host.userNavigate(session, row.tab, `${url}/files`);
			await b.wait(
				// 页面标题通过画布的无障碍名称反映到面板上。
				`document.querySelector('[data-browser-pane] canvas')?.getAttribute('aria-label')==='Downloads'`,
			);
			const link = (await host.userText(session, row.tab)).elements[0];
			for (const type of ["down", "up"] as const)
				await host.input(session, row.tab, current().epoch, {
					kind: "mouse",
					type,
					x: link.rect.x + 2,
					y: link.rect.y + 2,
				});
			await b.click("[data-download-toggle]");
			await b.wait(`!!document.querySelector('[data-download-save]')`);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-download.png`);
			// Capture the browser's attachment request instead of placing a file in the tester's Downloads folder.
			await b.evaluate(
				`(() => {const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){HTMLAnchorElement.prototype.click=click;const url=this.href;
     window.checkFile=fetch(url).then(async r=>[r.status,r.headers.get('content-disposition'),await r.text(),(await fetch(url,{credentials:"omit"})).ok]);};})()`,
			);
			await b.click("[data-download-save]");
			await b.wait("!!window.checkFile");
			const [status, header, content, replayed] =
				await b.evaluate<[number, string, string, boolean]>("window.checkFile");
			assert.equal(replayed, false);
			assert.equal(status, 200);
			assert.match(header, /attachment/i);
			assert.equal(content, "/payload-one");
			await b.click("[data-download-remove]");
			await b.click("[data-confirm-remove]");
			await b.wait(`!document.querySelector('[data-download-save]')`);
			await b.click("[data-drawer-close]");
			// A narrow split must still show the address and keep the download button with its peers.
			await b.evaluate(
				`document.querySelector('[data-browser-pane]').style.maxWidth='228px'`,
			);
			await b.wait(
				"document.querySelector('[data-browser-pane] canvas')?.width===228",
			);
			const toolbar = await b.evaluate(
				`(() => { const box = (selector) => document.querySelector(selector).getBoundingClientRect(); return {
					addressAboveControls: box('${field}').bottom <= box('[data-browser-star]').top,
					downloadBesideFind: box('[data-download-toggle]').top === box('[data-find-toggle]').top
				}; })()`,
			);
			assert.deepEqual(toolbar, {
				addressAboveControls: true,
				downloadBesideFind: true,
			});
			await b.click(field);
			await b.call("Input.insertText", { text: "?查询资料" });
			await b.wait(`!!document.querySelector('[data-search-hint] select')`);
			await b.evaluate(`document.querySelector('${field}').select()`);
			await b.call("Input.insertText", { text: `${url}/interactive` });
			await b.enter();
			await b.wait(
				`(() => { const canvas = document.querySelector('[data-browser-pane] canvas'); return document.querySelector('${field}').value==='${url}/interactive' && !document.querySelector('[data-search-hint]') && canvas?.getAttribute('aria-label')==='Shared test' && canvas.width===228; })()`,
			);
			assert.equal(current().url, `${url}/interactive`);
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"loads the plugin on a real server, opens the side pane and streams the inner browser to its canvas",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { address, page } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			const pane = "[data-browser-pane]";
			await b.type(`${pane} input[name=url]`, `${url}/interactive`);
			await b.enter();
			await b.wait(
				`document.querySelector('${pane} canvas')?.getContext('2d').getImageData(5,5,1,1).data[2] > 140`,
			);
			await b.wait(
				`document.querySelector('${pane} canvas')?.getAttribute('aria-label')==='Shared test'`,
			);
			await b.wait(
				`document.querySelector('${pane} canvas')?.width === Math.round(document.querySelector('${pane} canvas').getBoundingClientRect().width)`,
			);
			await openBrowserMenu(b);
			await b.click(`${pane} [data-zoom-in]`);
			await b.click(`${pane} [data-zoom-in]`);
			await b.wait(
				`document.querySelector('[data-zoom-reset]')?.textContent==='125%' && (()=>{const c=document.querySelector('${pane} canvas');return Math.abs(c.width*1.25-c.getBoundingClientRect().width)<2})()`,
			);
			await typeInPage(b, "共享输入");
			await b.wait(
				`document.querySelector('${pane} canvas')?.getContext('2d').getImageData(5,5,1,1).data[1] > 200`,
			);
			await openBrowserMenu(b);
			await b.click("[data-browser-fullscreen]");
			await b.wait(
				`document.querySelector('${pane}').dataset.fullscreen==='true' && document.querySelector('${pane}').getBoundingClientRect().width>=innerWidth-2 && document.querySelector('${pane} canvas').width>700`,
			);
			assert.match(await b.text(pane), /127\.0\.0\.1/);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-full.png`);
			await openBrowserMenu(b);
			await b.click("[data-browser-fullscreen]");
			await b.wait(
				`document.querySelector('${pane}').dataset.fullscreen==='false'`,
			);
			await openBrowserMenu(b);
			await b.click("[data-zoom-reset]");
			await b.wait(
				`document.querySelector('[data-zoom-reset]').textContent==='100%' && document.querySelector('${pane} canvas').width<500 && document.querySelector('${pane} canvas').height>500`,
			);
			await b.click(`${pane} [data-browser-text]`);
			await b.wait(
				`document.querySelector('${pane} pre')?.textContent.includes('共享输入')`,
			);
			await b.click(`${pane} [data-browser-text]`);
			await b.wait(
				`document.querySelector('${pane} [data-browser-star]')?.disabled===false`,
			);
			await b.click(`${pane} [data-browser-star]`);
			await b.wait(
				`document.querySelector('${pane} [data-browser-star]')?.getAttribute('aria-pressed')==='true'`,
			);
			await b.click(`${pane} input[name=url]`);
			for (const type of ["keyDown", "keyUp"])
				await b.call("Input.dispatchKeyEvent", {
					type,
					key: "f",
					code: "KeyF",
					windowsVirtualKeyCode: 70,
					modifiers: 2,
				});
			await b.wait(
				`document.activeElement.matches('${pane} [data-browser-find] input')`,
			);
			await b.type(`${pane} [data-browser-find] input`, "共享");
			await b.wait(
				`document.querySelector('${pane} [data-browser-find] output')?.textContent==='1/1'`,
			);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-find.png`);
			await b.escape();
			await b.wait(`!document.querySelector('${pane} [data-browser-find]')`);
			await b.click(`${pane} [data-library-toggle]`);
			await b.wait(
				`document.querySelector('${pane} [data-library-open]')?.textContent.includes('Shared test')`,
			);
			await b.click(`${pane} [data-library-section=bookmarks]`);
			await b.wait(
				`document.querySelector('${pane} [data-browser-library=bookmarks] [data-library-open]')?.textContent.includes('Shared test')`,
			);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-library.png`);
			await b.click(`${pane} [data-library-open]`);
			await b.wait(`!document.querySelector('${pane} [data-browser-library]')`);
			assert.equal(
				await b.evaluate(`document.querySelectorAll('${workTabs}').length`),
				1,
			);
			await b.click(`${pane} [data-library-toggle]`);
			await b.wait(
				`document.querySelector('${pane} [data-clear-history]')?.disabled===false`,
			);
			const remember = `${pane} [data-browser-library] input[type=checkbox]`;
			await b.click(remember);
			await b.wait(
				`document.querySelector('${remember}')?.checked===false && !document.querySelector('${remember}').disabled`,
			);
			await b.click(`${pane} [data-clear-history]`);
			await b.click("[data-things-confirm-go]");
			await b.wait(`!document.querySelector('${pane} [data-library-open]')`);
			await b.click(`${pane} [data-library-section=bookmarks]`);
			await b.wait(`!!document.querySelector('${pane} [data-library-open]')`);
			await b.click(`${pane} [data-library-remove]`);
			await b.wait(
				`document.querySelector('${pane} [data-browser-star]')?.getAttribute('aria-pressed')==='false'`,
			);
			await b.click(`${pane} [data-drawer-close]`);
			await b.click(`${pane} [data-hand-off]`);
			await b.click("[data-things-confirm-go]");
			await b.wait(
				`document.querySelector('${pane} [data-agent=true]') !== null`,
			);
			await b.escape();
			await b.wait(
				`document.querySelector('${pane} [data-agent=false]') !== null`,
			);
			await b.click(`${pane} [data-hand-off]`);
			await b.click("[data-things-confirm-go]");
			await b.wait(
				`document.querySelector('${pane} [data-agent=true]') !== null`,
			);
			await b.click(`${pane} canvas`);
			await b.wait(
				`document.querySelector('${pane} [data-agent=false]') !== null`,
			);
			await b.wait(
				`(() => {const c=document.querySelector('${pane} canvas'); return c.height>500 && Math.abs(c.height-c.getBoundingClientRect().height)<2;})()`,
			);
			await typeInPage(b, "成功");
			await b.click(`${pane} [data-browser-text]`);
			await b.wait(
				`document.querySelector('${pane} pre')?.textContent.includes('成功')`,
			);
			await b.click(`${pane} [data-browser-text]`);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(process.env.HOOTY_BROWSER_SHOT);
			await b.click(`${pane} [data-private-toggle]`);
			await b.wait(
				`document.querySelector('${pane} [data-hand-off]')?.disabled`,
			);
			await b.wait(
				`document.querySelector('${pane} [data-browser-star]')?.disabled && document.querySelector('${pane} [data-library-toggle]')?.disabled`,
			);
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"worker code mode reads, acts and requests user control on the very same granted tab",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const plugin = join(import.meta.dirname, "..");
		const server = await testServer(
			{ plugins: [TEST_MODEL_PROVIDER, plugin] },
			context,
		);
		try {
			const h = await testHarness(server, { plugins: [plugin] }, context);
			try {
				const registry = await server.host.registry(
					RunningBrowsersRegistry,
					context,
				);
				const host = liveHost(
					await until(
						registry,
						(value) => value.kind === "live",
						within("browser host", context),
					),
				);
				const user = await owner(server, context);
				const row = await host.userOpen(h.session, user.person, url);
				host.handOff(
					h.session,
					row.tab,
					String(ROOT_CONVERSATION_ID),
					row.epoch,
					row.documentRev,
				);
				const code = `
    const {tabs} = await tools.hooty__browser__tools__list({});
    const tab = tabs[0].tab;
    const {documentRev,elements} = await tools.hooty__browser__tools__read({tab});
    const act = action => tools.hooty__browser__tools__act({tab,documentRev,action});
    await act({kind:"fill",ref:elements[0].ref,text:"worker-test"});
    await act({kind:"click",ref:elements[1].ref});
    const shot = await tools.hooty__browser__tools__screenshot({tab});
    const {ok} = await tools.hooty__browser__tools__request_user({tab,reason:"Check"});
    return {ok, mime:shot.mimeType};`;
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage([fauxText("done")]),
				]);
				await h.host.root(async (ctx) => {
					const shown = Promise.withResolvers<unknown>();
					await (await ctx.get(Shows, {})).shownPart.on(
						({ value }) => shown.resolve(value),
						ctx,
					);
					assert.equal((await h.ask("go", ctx)).status, "done");
					const result = h.results().find((r) => r.tool === "codemode");
					assert.ok(result);
					assert.equal(result.isError, false, result.text.slice(0, 1024));
					assert.match(result.text, /image\/jpeg/);
					assert.deepEqual(
						await awaitWithContext(shown.promise, within("user handoff", ctx)),
						{ part: "hooty.browser.pane", value: row.tab },
					);
				}, context);
				assert.match(
					(await host.userText(h.session, row.tab)).text,
					/worker-test/,
				);
				assert.equal(host.tabsOf(h.session, user.person)[0].holder, "user");
				assert.deepEqual([server.errors, h.errors], [[], []]);
			} finally {
				await h.close(context);
			}
		} finally {
			await server.close(context);
		}
	},
);

it(
	"limits grants to a Durable run including a run that never calls a browser tool",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const plugin = join(import.meta.dirname, "..");
		const server = await testServer(
			{ plugins: [TEST_MODEL_PROVIDER, plugin] },
			context,
		);
		t.after(() => server.close(context));
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const host = liveHost(
				await until(
					await server.host.registry(RunningBrowsersRegistry, context),
					(v) => v.kind === "live",
					within("host", context),
				),
			);
			const user = await owner(server, context);
			const row = await host.userOpen(h.session, user.person, url);
			const current = () => host.tabsOf(h.session, user.person)[0];
			const grant = () =>
				host.handOff(
					h.session,
					row.tab,
					String(ROOT_CONVERSATION_ID),
					current().epoch,
					current().documentRev,
				);
			const count = `const {tabs}=await tools.hooty__browser__tools__list({});return 'visible='+tabs.length;`;
			const call = () =>
				fauxAssistantMessage([fauxToolCall("codemode", { code: count })], {
					stopReason: "toolUse",
				});
			const done = () => fauxAssistantMessage([fauxText("done")]);
			grant();
			h.respond([call(), call(), done(), call(), done(), done()]);
			assert.equal((await h.ask("first", context)).status, "done");
			for (let i = 0; i < 60 && current().holder === "agent"; i++)
				await delay(20);
			assert.equal(current().holder, "user");
			assert.equal((await h.ask("second", context)).status, "done");
			const results = h.results().filter((r) => r.tool === "codemode");
			assert.deepEqual(
				results.map((r) => r.text.match(/visible=\d/)?.[0]),
				["visible=1", "visible=1", "visible=0"],
			);
			grant();
			assert.equal((await h.ask("third", context)).status, "done");
			for (let i = 0; i < 60 && current().holder === "agent"; i++)
				await delay(20);
			assert.equal(current().holder, "user");
			for (const interrupt of ["abort", "restart"]) {
				const waiting = Promise.withResolvers<void>();
				h.respond([
					async (_context, options) => {
						waiting.resolve();
						if (!options?.signal?.aborted)
							await new Promise<void>((finish) =>
								options?.signal?.addEventListener("abort", () => finish(), {
									once: true,
								}),
							);
						return done();
					},
					done(),
				]);
				const running = h.ask(interrupt, context).catch(() => undefined);
				await awaitWithContext(waiting.promise, within("running", context));
				grant();
				assert.equal(current().holder, "agent");
				if (interrupt === "abort")
					await (await (await h.harness(context)).durable.root(context)).abort(
						context,
					);
				else await h.restart(context);
				await running;
				for (let i = 0; i < 80 && current().holder === "agent"; i++)
					await delay(20);
				assert.equal(current().holder, "user", interrupt);
			}
			assert.deepEqual([server.errors, h.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	},
);

it(
	"stops a locked profile without logging it out; reset signs out only its owner",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-data-"));
		const host = new BrowserHost(dir, { set() {} });
		const duplicate = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await duplicate.dispose();
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		async function visit() {
			const row = await host.userOpen("s", "a", `${url}/remember`);
			return (await host.userText("s", row.tab)).text;
		}
		assert.match(await visit(), /fresh/);
		await assert.rejects(duplicate.userOpen("s", "a", url), /in use/);
		await assert.rejects(duplicate.manage("s", "a", "sites"), /in use/);
		const other = await host.userOpen("s", "b", url);
		await host.userOpen("other", "a", url);
		host.library.save("a", "bookmarks", `${url}/`, "keep");
		const stats = await host.data("s", "a");
		assert.equal(stats.tabs, 2);
		assert.ok(stats.bytes > 0);
		assert.ok(stats.version);
		await host.manage("s", "a", "stop");
		assert.equal((await host.data("s", "a")).personal, false);
		assert.deepEqual(host.tabsOf("other", "a"), []);
		assert.match(await visit(), /known/);
		await host.manage("s", "a", "cache");
		assert.match(await visit(), /known/);
		await host.manage("s", "a", "cookies");
		assert.match(await visit(), /fresh/);
		assert.match(await visit(), /known/);
		await host.manage("s", "a", "sites");
		assert.match(await visit(), /fresh/);
		assert.equal(host.library.count("a", "bookmarks"), 1);
		await host.manage("s", "a", "bookmarks");
		assert.equal(host.library.count("a", "bookmarks"), 0);
		await host.manage("s", "a", "history");
		assert.equal(host.library.count("a", "history"), 0);
		assert.equal(host.tabsOf("s", "b")[0].tab, other.tab);
		assert.ok(host.library.count("b", "history") > 0);
	},
);

it(
	"pairs an authenticated allowed-host socket through the local pane and stops pixels and input on revoke",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address, session } = await paneServer(true);
		const b = page.browser;
		try {
			await page.open(address);
			await b.type("[data-browser-pane] input[name=url]", `${url}/interactive`);
			await b.enter();
			await b.wait(
				`document.querySelector('[data-browser-pane] canvas')?.height>300`,
			);
			const host = liveHost(
				await until(
					await page.server.host.registry(RunningBrowsersRegistry, context),
					(v) => v.kind === "live",
					within("host", context),
				),
			);
			const current = () => host.tabsOf(session, page.as.person)[0];
			// The test router terminates a trusted host on loopback. Use a real sign-in and a single-use
			// URL as a browser would, without the test server's Authorization header shortcut.
			const auth = await page.server.host.get(SignIns, {}, context);
			for (const end of ["stop", "signout", "private"] as const) {
				const mode = end === "private" ? "control" : "view";
				const { signIn } = await auth.issue(
					{
						person: page.as.person,
						name: page.as.name,
						provider: "owner",
						subject: "owner",
						label: "Device test",
						kind: "browser",
					},
					context,
				);
				const signed = await page.server.host.root(
					async (ctx) =>
						(
							await ctx.get(BrowserDoor, { session: session as SessionId })
						).view({}, ctx),
					context,
					{ principal: { ...page.as, signIn } },
				);
				const ws = new WebSocket(
					`ws://127.0.0.1:${page.server.port}${signed.url}`,
					{
						headers: { host: "other.example", origin: "https://other.example" },
					},
				);
				const frames = Promise.withResolvers<void>();
				const metadata: string[] = [];
				const pair = Promise.withResolvers<string>();
				ws.on("message", (buf, binary) => {
					if (binary) {
						frames.resolve();
						return;
					}
					metadata.push(String(buf));
					const message = JSON.parse(String(buf));
					if (message.type === "pair") pair.resolve(message.code);
				});
				ws.on("error", pair.reject);
				ws.once("close", () => pair.reject(new Error("no pairing")));
				const code = await awaitWithContext(
					pair.promise,
					within("pair code", context),
				);
				assert.match(code, /^\d{8}$/);
				assert.equal(current().remote, undefined);
				await openBrowserMenu(b);
				await b.click("[data-open-manage]");
				await b.type("[data-browser-manage] input", code);
				if (process.env.HOOTY_BROWSER_SHOT)
					await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-manage.png`);
				await b.click(`[data-browser-action=${mode}]`);
				await b.click("[data-confirm-manage]");
				await b.wait(`!!document.querySelector('[data-sharing]')`);
				await awaitWithContext(frames.promise, within("shared JPEG", context));
				await fitted(b);
				assert.ok(
					metadata.every(
						(value) =>
							!/(interactive|Shared test|downloads|profile|session|dialog|review|tab)/.test(
								value,
							),
					),
				);
				const {
					epoch,
					tab,
					viewportWidth: width,
					viewportHeight: height,
				} = current();
				const received = t.mock.method(host.sharing, "input");
				const input = (event: unknown) =>
					ws.send(
						JSON.stringify({ type: "input", event, epoch, width, height }),
					);
				for (const type of ["down", "up"])
					input({
						kind: "mouse",
						type,
						x: Math.floor(width / 2),
						y: Math.floor(height / 2),
						button: "left",
					});
				input({ kind: "text", text: "device" });
				// 同一连接的 pong 排在三条输入之后，再等真实处理函数完成，包括只读拒绝。
				const pong = once(ws, "pong");
				ws.ping();
				await awaitWithContext(pong, within("input received", context));
				const { calls } = received.mock;
				received.mock.restore();
				assert.equal(calls.length, 3);
				await awaitWithContext(
					Promise.all(calls.map((call) => call.result)),
					within("input handled", context),
				);
				assert.match(
					(await host.userText(session, tab)).text,
					mode === "view" ? /Ready/ : /device/,
				);
				const closed = once(ws, "close");
				if (end === "signout")
					await auth.revoke({ person: page.as.person, signIn }, context);
				else if (end === "stop") await b.click("[data-sharing] button");
				else host.setPrivate(session, tab, true);
				await awaitWithContext(closed, within("disconnected", context));
				await b.wait(`!document.querySelector('[data-sharing]')`);
				assert.equal(current().remote, undefined);
				assert.throws(() =>
					host.shareTab(
						session,
						page.as.person,
						tab,
						current().epoch,
						current().documentRev,
						"control",
						code,
					),
				);
			}
			auth.release();
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"pauses capture behind the text drawer or hidden panel without losing the page",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address, session } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			await b.type("[data-browser-pane] input[name=url]", `${url}/interactive`);
			await b.enter();
			const canvas = "[data-browser-pane] canvas";
			await b.wait(`document.querySelector('${canvas}')?.height>300`);
			const host = liveHost(
				await until(
					await page.server.host.registry(RunningBrowsersRegistry, context),
					(v) => v.kind === "live",
					within("host", context),
				),
			);
			const [row] = host.tabsOf(session, page.as.person);
			async function capture(on: boolean) {
				for (
					let n = 0;
					n < 80 && host.captureActive(session, row.tab) !== on;
					n++
				)
					await delay(20);
				assert.equal(host.captureActive(session, row.tab), on);
			}
			await capture(true);
			await b.click("[data-browser-text]");
			await capture(false);
			await b.wait(
				`document.querySelector('[data-browser-pane] pre')?.textContent.includes('Ready')`,
			);
			await b.click("[data-browser-text]");
			await capture(true);
			await b.evaluate(
				`document.querySelector('[data-browser-pane]').style.display='none'`,
			);
			await capture(false);
			await b.evaluate(
				`document.querySelector('[data-browser-pane]').style.display=''`,
			);
			await capture(true);
			await typeInPage(b, "恢复");
			await b.wait(
				`document.querySelector('${canvas}').getContext('2d').getImageData(5,5,1,1).data[1]>200`,
			);
			assert.equal(host.tabsOf(session, page.as.person)[0].tab, row.tab);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"displays real WebRTC video, paints subsequent page changes and switches back to JPEG",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			await b.evaluate(
				`(()=>{const PC=RTCPeerConnection;window.RTCPeerConnection=class extends PC{constructor(...args){super(...args);window.testPC=this}}})()`,
			);
			await b.type("[data-browser-pane] input[name=url]", `${url}/interactive`);
			await b.enter();
			const canvas = "[data-browser-pane] canvas";
			const status = `document.querySelector('[data-media-status]')?.dataset.mediaStatus`;
			await selectVideo(b);
			await b.wait(`testPC.connectionState==='connected'`);
			await b.click("[data-private-toggle]");
			await b.wait(
				`testPC.connectionState==='closed'&&${status}==='jpeg'&&document.querySelector('[data-private-toggle]').getAttribute('aria-pressed')==='true'`,
			);
			await b.click("[data-private-toggle]");
			await b.wait(`${status}==='video'&&testPC.connectionState==='connected'`);
			await typeInPage(b, "流畅播放");
			await b.wait(
				`document.querySelector('${canvas}').getContext('2d').getImageData(5,5,1,1).data[1]>200`,
			);
			assert.equal(await b.evaluate(status), "video");
			await b.click("[data-media-status]");
			await b.click("[data-media-detect]");
			await b.wait(`${status}==='silent'`);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-media.png`);
			assert.ok(
				await b.evaluate(
					`!!document.querySelector('[data-media-settings] p')?.textContent`,
				),
			);
			await b.click("[data-media-jpeg]");
			await b.wait(`${status}==='jpeg'&&testPC.connectionState==='closed'`);
			await b.click("[data-media-status]");
			await typeInPage(b, "切换");
			await b.click("[data-browser-text]");
			await b.wait(
				`document.querySelector('[data-browser-pane] pre')?.textContent.includes('切换')`,
			);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"falls back to a fresh JPEG after a failed peer, with no WebRTC API or supported audio",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			await b.evaluate(
				`(()=>{const PC=RTCPeerConnection;window.RTCPeerConnection=class extends PC{constructor(...args){super(...args);window.testPC=this}}})()`,
			);
			await b.type("[data-browser-pane] input[name=url]", `${url}/interactive`);
			await b.enter();
			const canvas = "[data-browser-pane] canvas";
			const status = `document.querySelector('[data-media-status]')?.dataset.mediaStatus`;
			await selectVideo(b);
			await b.evaluate(
				`testPC.close();testPC.dispatchEvent(new Event('connectionstatechange'));window.RTCPeerConnection=undefined`,
			);
			await b.wait(`${status}==='fallback'`);
			await typeInPage(b, "丢失连接");
			await b.wait(
				`document.querySelector('${canvas}').getContext('2d').getImageData(5,5,1,1).data[1]>200`,
			);
			await b.click("[data-media-status]");
			await b.click("[data-media-auto]");
			await b.wait(
				`${status}==='fallback'&&!document.querySelector('[data-media-detect]')`,
			);
			await b.click("[data-media-status]");
			await typeInPage(b, "继续");
			await b.click("[data-browser-text]");
			await b.wait(
				`document.querySelector('[data-browser-pane] pre')?.textContent.includes('继续')`,
			);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"captures only opted-in playing page audio, measures decoded pulses against flashes and mutes on demand",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			// The test never emits sound to a real speaker. Sample the received media track independently of volume.
			await b.evaluate(
				`(()=>{const create=document.createElement.bind(document);document.createElement=(name,...args)=>{const e=create(name,...args);if(name==='video'){window.sink=e;e.volume=0;}return e;};window.addEventListener('click',()=>{window.ac??=new AudioContext();ac.resume();})})()`,
			);
			await b.type("[data-browser-pane] input[name=url]", `${url}/sync`);
			await b.enter();
			const canvas = "[data-browser-pane] canvas";
			const status = `document.querySelector('[data-media-status]')?.dataset.mediaStatus`;
			await selectVideo(b);
			assert.equal(
				await b.evaluate("sink.srcObject.getAudioTracks().length"),
				0,
			);
			await fitted(b);
			await b.click(canvas);
			await b.wait(
				`document.querySelector('${canvas}').getContext('2d').getImageData(5,5,1,1).data[1]>200`,
			);
			await b.click("[data-media-status]");
			await b.click("[data-media-detect]");
			await b.wait(`['muted','fallback','silent'].includes(${status})`);
			assert.equal(await b.evaluate(status), "muted");
			assert.equal(
				await b.evaluate(
					"sink.muted&&sink.srcObject.getAudioTracks().length===1",
				),
				true,
			);
			await b.click("[data-media-sound]");
			await b.wait(`${status}==='playing'&&!sink.muted`);
			await b.evaluate(
				`(()=>{const src=ac.createMediaStreamSource(sink.srcObject);const meter=ac.createAnalyser();src.connect(meter);meter.fftSize=512;const data=new Float32Array(512);let hasAudio=true,hasVideo=true;window.pulses=[];window.flashes=[];window.sampling=setInterval(()=>{meter.getFloatTimeDomainData(data);const a=data.some(v=>Math.abs(v)>.012),v=document.querySelector('${canvas}').getContext('2d').getImageData(5,5,1,1).data[1]>200;const now=performance.now();if(a&&!hasAudio)pulses.push(now);if(v&&!hasVideo)flashes.push(now);hasAudio=a;hasVideo=v;},10);})()`,
			);
			// Playback needs a moment to settle on a slow machine. Judge the latest five flashes, and keep watching for up
			// to 30 seconds: a lasting skew never gets there. A flash counts once the pulse after it could be heard.
			let offsets: number[] = [];
			const synced = () =>
				offsets.length === 5 && offsets.toSorted((a, b) => a - b)[2] <= 200;
			for (let i = 0; i < 60 && !synced(); i++) {
				await delay(500);
				offsets = (await b.evaluate(
					"flashes.filter(v=>performance.now()-v>600).slice(-5).map(v=>Math.min(...pulses.map(a=>Math.round(Math.abs(v-a)))))",
				)) as number[];
			}
			const counts = await b.evaluate(
				"clearInterval(sampling),'pulse count '+pulses.length+', flash count '+flashes.length",
			);
			t.diagnostic(
				`${counts}, latest absolute offsets (ms): ${offsets.join(", ")}`,
			);
			assert.ok(synced(), `sound and picture stay apart: ${offsets} ms`);
			await b.click("[data-media-sound]");
			await b.wait(`${status}==='muted'&&sink.muted`);
			await b.click("[data-media-jpeg]");
			await b.wait(`${status}==='jpeg'&&sink.srcObject===null`);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"refuses stale, private, delegated, shared, sensitive and cross-session quotes",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const dir = await mkdtemp(join(tmpdir(), "hooty-cite-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const row = await host.userOpen(
			"s",
			"alice",
			`${url}/quote?preview=yes#intro`,
		);
		const request = (r: typeof row) => ({
			tab: r.tab,
			epoch: r.epoch,
			documentRev: r.documentRev,
			width: r.viewportWidth,
			height: r.viewportHeight,
			region: false,
		});
		const req = request(row);
		const snap = await host.reference("s", req);
		assert.equal(snap.origin, url);
		assert.equal(snap.image, undefined);
		assert.match(snap.text, /退货/);
		assert.doesNotMatch(
			JSON.stringify(snap),
			/preview=yes|intro|SECRET_INPUT|NEVER_QUOTE/,
		);
		await assert.rejects(host.reference("other", req));
		await assert.rejects(host.reference("s", { ...req, width: req.width + 1 }));
		await assert.rejects(
			host.reference("s", { ...req, documentRev: req.documentRev - 1 }),
		);
		host.handOff("s", row.tab, "1", row.epoch, row.documentRev);
		assert.throws(() => host.checkReference("s", req));
		const current = () =>
			host.tabsOf("s", "alice").find((r) => r.tab === row.tab) ?? row;
		await assert.rejects(host.reference("s", request(current())));
		host.takeControl("s", row.tab);
		host.setPrivate("s", row.tab, true);
		await assert.rejects(host.reference("s", request(current())));
		host.setPrivate("s", row.tab, false);
		assert.throws(() => host.checkReference("s", req));
		let code = "";
		const stop = host.sharing.wait("s", "alice", {
			sendJson: (msg) => {
				if ((msg as { type: string }).type === "pair")
					code = (msg as { code: string }).code;
			},
			sendFrame: () => {},
			close: () => {},
		});
		host.shareTab(
			"s",
			"alice",
			row.tab,
			current().epoch,
			current().documentRev,
			"view",
			code,
		);
		await assert.rejects(host.reference("s", request(current())));
		stop();
		const secret = await host.userOpen("s", "alice", `${url}/password`);
		await assert.rejects(host.reference("s", request(secret)));
		await assert.rejects(
			host.reference("s", { ...request(secret), region: true }),
		);
		const callback = await host.userOpen(
			"s",
			"alice",
			`${url}/quote?token=private`,
		);
		await assert.rejects(host.reference("s", request(callback)));
	},
);

it(
	"persists named environments without sharing login, grants, history or bookmarks and refuses stale deletion",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t),
			dir = await mkdtemp(join(tmpdir(), "hooty-environments-"));
		let host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const work = host.saveEnvironment("alice", " Work "),
			home = host.saveEnvironment("alice", "家庭");
		assert.throws(() => host.saveEnvironment("alice", "ｗｏｒｋ"));
		assert.throws(() => host.saveEnvironment("alice", "../Work"));
		assert.throws(() => host.saveEnvironment("bob", "Work", work));
		assert.deepEqual(host.environments("s", "bob"), []);
		await assert.rejects(host.userOpen("s", "bob", undefined, work));
		host.saveEnvironment("alice", "工作", work);
		assert.equal(host.environments("s", "alice")[0].label, "工作");
		const first = await host.userOpen("s", "alice", `${url}/remember`, work);
		assert.equal(first.profile, "named");
		assert.equal(first.profileId, work);
		const read = async (session: string, row: typeof first) =>
			(await host.userText(session, row.tab)).text;
		assert.match(await read("s", first), /fresh/);
		host.bookmark("s", first.tab, first.url, first.documentRev, true);
		const other = await host.userOpen(
			"another",
			"alice",
			`${url}/remember`,
			work,
		);
		assert.match(await read("another", other), /known/);
		assert.equal(host.hasTab("s", other.tab, "alice"), false);
		await assert.rejects(
			host.stopEnvironment("s", "alice", work, true, "工作"),
		);
		await host.userClose("another", other.tab);
		const separate = await host.userOpen("s", "alice", `${url}/remember`, home);
		assert.match(await read("s", separate), /fresh/);
		const personal = await host.userOpen("s", "alice", `${url}/remember`);
		assert.match(await read("s", personal), /fresh/);
		assert.equal(
			host.library.count(host.library.scope("alice", work), "bookmarks"),
			1,
		);
		assert.equal(
			host.library.count(host.library.scope("alice", home), "bookmarks"),
			0,
		);
		assert.equal(host.library.count("alice", "bookmarks"), 0);
		host.handOff("s", first.tab, "a", first.epoch, first.documentRev);
		assert.equal(host.agentList("s", "a").length, 1);
		await host.stopEnvironment("s", "alice", work, false, "工作");
		assert.deepEqual(host.agentList("s", "a"), []);
		assert.equal(host.tabsOf("s", "alice").length, 2);
		await host.dispose();
		host = new BrowserHost(dir, { set() {} });
		assert.equal(host.environments("s", "alice").length, 2);
		const reopened = await host.userOpen("s", "alice", `${url}/remember`, work);
		assert.match(await read("s", reopened), /known/);
		assert.equal(reopened.agentGranted, false);
		const key = host.library.scope("alice", work);
		assert.ok(host.library.count(key, "history"));
		await assert.rejects(
			host.stopEnvironment("s", "alice", work, true, "Work"),
		);
		await assert.rejects(host.stopEnvironment("s", "bob", work, true, "工作"));
		await host.stopEnvironment("s", "alice", work, true, "工作");
		assert.equal(host.library.count(key, "history"), 0);
		assert.equal(host.library.count(key, "bookmarks"), 0);
		assert.deepEqual(
			host.environments("s", "alice").map((e) => e.id),
			[home],
		);
		await assert.rejects(host.userOpen("s", "alice", undefined, work));
		const replacement = host.saveEnvironment("alice", "工作");
		assert.notEqual(replacement, work);
		assert.match(
			await read(
				"s",
				await host.userOpen("s", "alice", `${url}/remember`, replacement),
			),
			/fresh/,
		);
		assert.match(
			await read(
				"s",
				await host.userOpen("s", "alice", `${url}/remember`, home),
			),
			/known/,
		);
	},
);

it(
	"protects downloads left by another session even after its last named tab closes",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t),
			dir = await mkdtemp(join(tmpdir(), "hooty-env-download-"));
		const host = new BrowserHost(dir, { set() {} });
		t.after(async () => {
			await host.dispose();
			await rm(dir, { recursive: true, force: true });
		});
		const env = host.saveEnvironment("owner", "Research");
		const opening = host.userOpen("one", "owner", `${url}/files`, env);
		await assert.rejects(
			host.stopEnvironment("two", "owner", env, true, "Research"),
		);
		const row = await opening;
		const link = (await host.userText("one", row.tab)).elements.find(
			(e) => e.name === "one",
		);
		assert.ok(link);
		for (const type of ["down", "up"] as const)
			await host.input("one", row.tab, row.epoch, {
				kind: "mouse",
				type,
				x: link.rect.x + 2,
				y: link.rect.y + 2,
			});
		for (
			let i = 0;
			i < 120 && !(await host.downloads("one", row.tab))[0]?.done;
			i++
		)
			await delay(20);
		assert.equal((await host.downloads("one", row.tab))[0]?.state, "completed");
		await host.userClose("one", row.tab);
		assert.deepEqual(host.environments("two", "owner")[0], {
			id: env,
			label: "Research",
			other: true,
			running: true,
			tabs: 0,
		});
		await assert.rejects(
			host.stopEnvironment("two", "owner", env, true, "Research"),
		);
		await assert.rejects(
			host.stopEnvironment("two", "owner", env, false, "Research"),
		);
		assert.equal((await host.data("two", "owner")).downloads, 0);
		await host.manage("two", "owner", "downloads");
		assert.equal((await host.data("one", "owner")).downloads, 1);
		await host.manage("one", "owner", "downloads");
		const remove = host.stopEnvironment("two", "owner", env, true, "Research");
		await assert.rejects(host.userOpen("one", "owner", undefined, env));
		assert.throws(() => host.saveEnvironment("owner", "Race", env));
		await remove;
		assert.deepEqual(host.environments("two", "owner"), []);
	},
);
it(
	"follows saved pages, environments and counts without rescanning storage for each change",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const { page, address, session } = await paneServer();
		const b = page.browser;
		try {
			const host = liveHost(
				await until(
					await page.server.host.registry(RunningBrowsersRegistry, context),
					(v) => v.kind === "live",
					within("host", context),
				),
			);
			const owner = page.as.person;
			const measure = t.mock.method(host, "data");
			const link = "https://example.org/shared";
			// 会话来自 paneServer 创建的会话地址。即使所有者已登录，缺少本机证明也不能读。
			const scope = { session: session as SessionId, local: "0".repeat(64) };
			await (await page.server.client(page.as, context)).root(async (ctx) => {
				await assert.rejects(ctx.get(Browsers, scope), { code: "forbidden" });
				await assert.rejects(
					ctx.get(DocumentText, {
						...scope,
						tab: "one" as TabId,
						documentRev: 1,
					}),
					{
						code: "forbidden",
					},
				);
				await assert.rejects(ctx.get(BrowserStats, scope), {
					code: "forbidden",
				});
				await assert.rejects(
					ctx.get(SavedPages, {
						...scope,
						environment: "",
						kind: "history",
						query: "",
						offset: 0,
					}),
					{ code: "forbidden" },
				);
				await assert.rejects(
					ctx.get(BookmarkState, { ...scope, environment: "", url: link }),
					{ code: "forbidden" },
				);
			}, context);
			host.library.save("another", "history", link, "other owner");
			for (let n = 0; n <= LIBRARY_PAGE_SIZE; n++)
				host.library.save(owner, "history", `${link}/${n}`, `Page ${n}`);
			await page.open(address);
			const entries = "document.querySelectorAll('[data-library-open]')";
			await b.wait(`${entries}.length === ${LIBRARY_PAGE_SIZE}`);
			await b.click("[data-library-older]");
			await b.wait(`${entries}.length === 1`);
			assert.doesNotMatch(
				await b.text("[data-browser-library]"),
				/other owner/,
			);
			await b.type("[data-browser-library] input[type=search]", "New visit");
			await b.wait(`${entries}.length === 0`);
			host.library.save(owner, "history", link, "New visit");
			await b.wait(`${entries}[0]?.textContent.includes("New visit")`);
			await b.click("[data-library-section=bookmarks]");
			await b.wait(
				"!!document.querySelector('[data-browser-library=bookmarks]')",
			);
			assert.equal(await b.evaluate(`${entries}.length`), 0);
			host.library.save(owner, "bookmarks", link, "Saved later");
			await b.wait(`${entries}[0]?.textContent.includes("Saved later")`);
			assert.equal(measure.mock.callCount(), 0);
			await b.click("[data-open-manage]");
			const empty =
				"document.querySelector('[data-browser-action=bookmarks]')?.disabled";
			await b.wait(`${empty} === false`);
			assert.equal(measure.mock.callCount(), 1);
			host.library.remove(owner, "bookmarks", link);
			host.saveEnvironment(owner, "Shared workspace");
			await b.wait(
				`${empty} && document.querySelector('[data-env-row] bdi')?.textContent === "Shared workspace"`,
			);
			assert.equal(measure.mock.callCount(), 1);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);
it(
	"switches environments in the real pane, inherits new tabs and requires the exact name before removal",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address, session } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			await b.click("[data-open-manage]");
			await b.click("[data-env-new]");
			await b.type("[data-env-name]", "工作");
			await b.click("[data-env-confirm]");
			await b.click("[data-env-row] [data-env-open]");
			const name = `document.querySelector('[data-env-current]')?.textContent`;
			await b.wait(`${name}==='工作'`);
			await b.type("[data-browser-pane] input[name=url]", `${url}/remember`);
			await b.enter();
			await b.wait(
				`document.querySelector('[data-browser-pane] canvas')?.getAttribute('aria-label')==='Saved'`,
			);
			await b.click(
				'[data-pane-tabs]:has([data-pane-tab^="side:hooty.browser.pane/"]) [data-coding-add]',
			);
			await b.click('[data-coding-add-item="hooty.browser.pane"]');
			await b.wait(
				`document.querySelectorAll('${workTabs}').length===2&&!!document.querySelector('[data-library-open]')`,
			);
			await b.click("[data-library-open]");
			await b.wait(
				`document.querySelector('[data-browser-pane] canvas')?.getAttribute('aria-label')==='Saved'`,
			);
			const host = liveHost(
				await until(
					await page.server.host.registry(RunningBrowsersRegistry, context),
					(v) => v.kind === "live",
					within("host", context),
				),
			);
			const rows = () => host.tabsOf(session, page.as.person);
			assert.equal(rows().length, 2);
			assert.equal(rows()[0].profileId, rows()[1].profileId);
			assert.equal(rows()[1].profile, "named");
			await openBrowserMenu(b);
			await b.click("[data-open-manage]");
			await b.click("[data-env-open=personal]");
			await b.wait(`!!document.querySelector('[data-env-current=personal]')`);
			assert.equal(rows().length, 3);
			assert.equal(
				await b.evaluate(`!!document.querySelector('[data-library-open]')`),
				false,
			);
			await openBrowserMenu(b);
			await b.click("[data-open-manage]");
			await b.click("[data-env-rename]");
			await b.evaluate(`document.querySelector('[data-env-name]').select()`);
			await b.call("Input.insertText", { text: "项目" });
			await b.click("[data-env-confirm]");
			await b.wait(
				`document.querySelector('[data-env-row] bdi')?.textContent==='项目'`,
			);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(
					`${process.env.HOOTY_BROWSER_SHOT}-environments.png`,
				);
			await b.click("[data-env-row] [data-env-open]");
			await b.wait(`${name}==='项目'`);
			assert.equal(rows().length, 3);
			await openBrowserMenu(b);
			await b.click("[data-open-manage]");
			await b.click("[data-env-remove]");
			await b.type("[data-env-name]", "项");
			assert.ok(
				await b.evaluate(
					`document.querySelector('[data-env-confirm]').disabled`,
				),
			);
			await b.call("Input.insertText", { text: "目" });
			await b.click("[data-env-confirm]");
			await b.wait(
				`document.querySelectorAll('${workTabs}').length===1&&!!document.querySelector('[data-env-current=personal]')`,
			);
			await openBrowserMenu(b);
			await b.click("[data-open-manage]");
			await b.wait(
				`!!document.querySelector('[data-env-new]')&&!document.querySelector('[data-env-row]')`,
			);
			assert.equal(rows().length, 1);
			assert.equal(rows()[0].profile, "personal");
			assert.deepEqual(host.environments(session, page.as.person), []);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

async function selectArea(
	b: PaneBrowser,
	start: [number, number],
	end: [number, number],
) {
	const box = (await b.evaluate(
		`(()=>{const c=document.querySelector('[data-reference-canvas]');const r=c.getBoundingClientRect();return {left:r.left,top:r.top,x:r.width/c.width,y:r.height/c.height}})()`,
	)) as { left: number; top: number; x: number; y: number };
	for (const type of ["mousePressed", "mouseMoved", "mouseReleased"]) {
		const [x, y] = type === "mousePressed" ? start : end;
		await b.call("Input.dispatchMouseEvent", {
			type,
			x: box.left + box.x * x,
			y: box.top + box.y * y,
			button: "left",
			buttons: type === "mouseReleased" ? 0 : 1,
			clickCount: 1,
		});
	}
}
it(
	"quotes only the selected glyphs into a removable draft chip and preserves the original composer text",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address, session } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			const field = "[data-coding-session] [data-message]";
			await b.type(field, "原草稿");
			await b.type(
				"[data-browser-pane] input[name=url]",
				`${url}/quote?preview=yes`,
			);
			await b.enter();
			await b.wait(
				`document.querySelector('[data-browser-pane] canvas')?.height>300&&!document.querySelector('[data-cite]').disabled`,
			);
			await fitted(b);
			await b.click("[data-cite]");
			await b.wait(
				`document.querySelector('[data-reference-canvas]')?.height>300||document.querySelector('[data-reference-panel] output[data-refused]')`,
			);
			assert.ok(
				await b.evaluate(`!!document.querySelector('[data-reference-canvas]')`),
				await b.text("[data-reference-panel]"),
			);
			await selectArea(b, [202, 105], [1, 23]);
			await b.wait(`!!document.querySelector('[data-reference-text]')`);
			assert.equal(
				await b.evaluate(
					`document.querySelector('[data-reference-text]').value`,
				),
				"退货政策 14 天",
			);
			await b.type("[data-reference-question]", "能否退货？");
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-quote.png`);
			await b.click("[data-ask-hooty]");
			await b.wait(
				`!!document.querySelector('[data-chip-kind="quote"], [data-reference-panel] [role=alert]')`,
			);
			assert.ok(
				await b.evaluate(
					`!!document.querySelector('${field} [data-chip-kind="quote"]')`,
				),
				await b.text("[data-browser-pane]"),
			);
			assert.match(await b.text(field), /原草稿/);
			assert.match(await b.text(field), /能否退货/);
			const host = liveHost(
				await until(
					await page.server.host.registry(RunningBrowsersRegistry, context),
					(v) => v.kind === "live",
					within("host", context),
				),
			);
			assert.equal(host.tabsOf(session, page.as.person)[0].agentGranted, false);
			// The "added" notice makes the page shorter.
			await b.wait(`!document.querySelector('[data-reference-panel]')`);
			await fitted(b);
			await b.click("[data-cite]");
			await b.click("[data-reference-page]");
			await b.wait(
				`document.querySelector('[data-reference-text]')?.value.includes('第二段')`,
			);
			assert.doesNotMatch(
				String(
					await b.evaluate(
						`document.querySelector('[data-reference-text]').value`,
					),
				),
				/SECRET|NEVER|preview/,
			);
			await b.click("[data-ask-hooty]");
			await b.wait(
				`document.querySelectorAll('${field} [data-chip-kind="quote"]').length===2`,
			);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"crops an opt-in image, annotates and undoes on the crop, then lands a real JPEG in the composer",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			await b.type("[data-browser-pane] input[name=url]", `${url}/quote`);
			await b.enter();
			await b.wait(
				`document.querySelector('[data-browser-pane] canvas')?.height>300&&!document.querySelector('[data-cite]').disabled`,
			);
			await fitted(b);
			await b.click("[data-cite]");
			await b.wait(
				`document.querySelector('[data-reference-canvas]')?.height>300`,
			);
			await selectArea(b, [1, 19], [220, 127]);
			await b.click("[data-include-image]");
			const count = `document.querySelector('[data-mark-undo]')?.dataset.markUndo`;
			await selectArea(b, [6, 23], [166, 65]);
			await b.wait(`${count}==='1'`);
			await b.click("[data-mark-arrow]");
			await selectArea(b, [195, 80], [148, 53]);
			await b.wait(`${count}==='2'`);
			await b.click("[data-mark-undo]");
			await b.wait(`${count}==='1'`);
			const dim = await b.evaluate(
				`(()=>{const c=document.querySelector('[data-reference-canvas]');const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;return [c.width,c.height,data.some((v,i)=>i%4===0&&v>210&&data[i+1]<95)]})()`,
			);
			assert.deepEqual(dim, [219, 108, true]);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-annotated.png`);
			// The side pane can finish loading before the conversation mounts its attachment target.
			await b.wait(
				`document.querySelector('[data-coding-session] [data-message]')?.isContentEditable && !!document.querySelector('[data-coding-session] [data-composer-attach]')`,
			);
			await b.click("[data-ask-hooty]");
			await b.wait(
				`!!document.querySelector('[data-mention-type="pi.files.file"], [data-reference-panel] [role=alert], [data-upload=failed]')`,
			);
			assert.ok(
				await b.evaluate(
					`!!document.querySelector('[data-message] [data-mention-type="pi.files.file"]')`,
				),
				await b.text("[data-browser-pane]"),
			);
			assert.ok(
				await b.evaluate(
					`!!document.querySelector('[data-message] [data-chip-kind=quote]')`,
				),
			);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"maps an agent target to the exact canvas and shows sanitized steps, interruptions and private reset",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const url = await fixture(t);
		const { page, address, session } = await paneServer();
		const b = page.browser;
		try {
			await page.open(address);
			await b.type("[data-browser-pane] input[name=url]", url);
			await b.enter();
			await b.wait(
				`document.querySelector('[data-browser-pane] canvas')?.height>300&&!document.querySelector('[data-cite]').disabled`,
			);
			await fitted(b);
			const host = liveHost(
				await until(
					await page.server.host.registry(RunningBrowsersRegistry, context),
					(v) => v.kind === "live",
					within("host", context),
				),
			);
			const row = host.tabsOf(session, page.as.person)[0];
			const tab = row.tab;
			host.handOff(session, tab, "1", row.epoch, row.documentRev);
			const { elements, documentRev } = await host.agentRead(session, "1", tab);
			const field = elements.find((e) => e.name === "query");
			const button = elements.find((e) => e.name === "Apply");
			assert.ok(field && button);
			const fill = await host.agentAct(
				session,
				"1",
				tab,
				{ kind: "fill", ref: field.ref, text: "test-value-do-not-log" },
				documentRev,
			);
			assert.equal(fill.status, "settled");
			await b.wait(`!!document.querySelector('[data-agent-target=fill]')`);
			const click = await host.agentAct(
				session,
				"1",
				tab,
				{ kind: "click", ref: button.ref },
				documentRev,
			);
			assert.equal(click.status, "settled");
			await b.wait(`!!document.querySelector('[data-agent-target=click]')`);
			const moved = (await host.userElements(session, tab)).elements.find(
				(e) => e.ref === button.ref,
			);
			assert.ok(moved);
			await b.wait(
				`!!document.querySelector('[data-activity-toggle=settled]')`,
			);
			const mapped = (await b.evaluate(
				`(()=>{const c=document.querySelector('[data-browser-pane] canvas');const a=c.getBoundingClientRect(),r=document.querySelector('[data-agent-target]').getBoundingClientRect();return [Math.round((r.left-a.left)*c.width/a.width),Math.round((r.top-a.top)*c.height/a.height)]})()`,
			)) as number[];
			assert.ok(
				Math.abs(mapped[0] - moved.rect.x) <= 2 &&
					Math.abs(mapped[1] - moved.rect.y) <= 2,
				JSON.stringify({ mapped, rect: moved.rect }),
			);
			await b.click("[data-activity-toggle]");
			await b.wait(
				`!!document.querySelector('[data-step=click][data-result=settled]')&&!!document.querySelector('[data-step=fill][data-result=settled]')`,
			);
			assert.doesNotMatch(
				await b.text("[data-activity-panel]"),
				/test-value|127\.0|Apply|query/,
			);
			if (process.env.HOOTY_BROWSER_SHOT)
				await b.screenshot(`${process.env.HOOTY_BROWSER_SHOT}-steps.png`);
			await b.click("[data-show-cursor]");
			await b.wait(`!document.querySelector('[data-agent-target]')`);
			await b.click("[data-activity-toggle]");
			const waiting = host.agentAct(session, "1", tab, {
				kind: "wait",
				ms: 5000,
			});
			await b.escape();
			assert.equal((await waiting).status, "unknown");
			// The new step's label can move the button: click once it is drawn.
			await b.wait(`!!document.querySelector('[data-activity-toggle=done]')`);
			await b.click("[data-activity-toggle]");
			await b.wait(
				`!!document.querySelector('[data-step=wait][data-result=unknown]')&&!!document.querySelector('[data-step=release]')`,
			);
			await b.click("[data-private-toggle]");
			await b.wait(
				`!document.querySelector('[data-activity-panel], [data-activity-toggle], [data-agent-target]')&&document.querySelector('[data-cite]').disabled`,
			);
			assert.deepEqual([page.server.errors, b.errors], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);
