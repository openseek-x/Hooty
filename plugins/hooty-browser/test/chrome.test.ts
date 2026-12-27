import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	SIGN_IN_STORAGE,
} from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	owner,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { extensionBrowser } from "./extension-browser.ts";

it(
	"pairs the real MV3 extension with local Hooty and shares only the selected, already open document",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const previous = process.env.HOOTY_CHROME_BRIDGE_PREVIEW;
		process.env.HOOTY_CHROME_BRIDGE_PREVIEW = "1";
		t.after(() => {
			if (previous === undefined)
				delete process.env.HOOTY_CHROME_BRIDGE_PREVIEW;
			else process.env.HOOTY_CHROME_BRIDGE_PREVIEW = previous;
		});
		const server = await testServer(
			{
				plugins: [
					join(import.meta.dirname, ".."),
					join(import.meta.dirname, "../../hooty-ui"),
				],
			},
			ctx,
		);
		t.after(() => server.close(ctx));
		const person = await owner(server, ctx);
		const address = await server.host.root(async (c) => {
			const store = await thingsStore(server.host, c);
			const session = await store.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					workspace: store.pi,
					name: "Test",
					input: {},
					by: { kind: "person", person: person.person },
				},
				c,
			);
			return `/w/${store.pi}/${session}/-/~side/hooty.browser.pane?app=pi.coding.app`;
		}, ctx);
		const auth = await server.host.get(SignIns, {}, ctx);
		const issued = await auth.issue(
			{
				person: person.person,
				name: person.name,
				provider: "test",
				subject: person.person,
				label: "Hooty Chrome test",
				kind: "browser",
			},
			ctx,
		);
		const local = `http://127.0.0.1:${server.port}`;
		const requests: string[] = [];
		const fixture = createServer((req, res) => {
			if (req.url !== "/favicon.ico") requests.push(String(req.url));
			res.setHeader("content-type", "text/html");
			res.end(
				"<style>body{background:red;height:2400px}</style><body onclick=\"document.body.style.background='blue'\">Unshared until selected</body>",
			);
		});
		fixture.listen(0, "127.0.0.1");
		await once(fixture, "listening");
		t.after(() => {
			fixture.closeAllConnections();
			fixture.close();
		});
		const a = fixture.address();
		if (!a || typeof a === "string") throw Error("fixture");
		const base = `http://127.0.0.1:${a.port}`;
		const open = await extensionBrowser(t);
		const other = await open(`${base}/other`);
		let target = await open(`${base}/target`);
		await target.evaluate(`document.body.style.background='lime'`);
		const pane = await open(`${local}/_pi-roam/signed-in`);
		await pane.evaluate(
			`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},${JSON.stringify(issued.token)})`,
		);
		await pane.navigate(local + address);
		const popup = () =>
			open(
				"chrome-extension://fmihjcphjoghkbaclbamhbndojikgbco/popup.html",
				true,
			);
		const stage = `document.querySelector('[data-chrome-stage]')?.dataset.chromeStage`;
		const width = `document.querySelector('[data-chrome-frame]')?.width`;
		const start = async (control: boolean) => {
			await pane.activate();
			await pane.wait(
				`!!document.querySelector('[data-open-manage],[data-chrome-open]')`,
				"management",
			);
			await pane.evaluate(
				`document.querySelector('[data-open-manage]')?.click()`,
			);
			await pane.wait(
				`!!document.querySelector('[data-chrome-open]')`,
				"Chrome opt-in",
			);
			await pane.evaluate(
				`document.querySelector('[data-chrome-open]').click()`,
			);
			await pane.wait(`${stage}==='pair'`, "pair code");
			const code = await pane.evaluate<string>(
				`document.querySelector('[data-chrome-code]').textContent`,
			);
			const settings = await popup();
			await settings.wait(
				`!document.querySelector('#pair').hidden`,
				"pairing prompt",
			);
			await settings.evaluate(
				`document.querySelector('#code').value='00000000';document.querySelector('#pair').requestSubmit()`,
			);
			await settings.wait(
				`document.querySelector('#status').textContent.includes('不正确')`,
				"bad code refused",
			);
			assert.equal(await pane.evaluate(stage), "pair");
			await settings.evaluate(
				`document.querySelector('#code').value=${JSON.stringify(code)};document.querySelector('#pair').requestSubmit()`,
			);
			await pane.wait(`${stage}==='paired'`, "paired, not shared");
			assert.equal(await pane.evaluate(width), 0);
			await settings.close();
			await target.activate();
			await target.wait("!document.hidden", "selected tab visible");
			const grant = await popup();
			await grant.wait(
				`!document.querySelector('#grant').hidden`,
				"explicit grant",
			);
			if (control)
				await grant.evaluate(`document.querySelector('#control').click()`);
			await grant.evaluate(`document.querySelector('#share').click()`);
			// 扩展会再核对活动标签。等它回复后再切回面板，避免在后台等首帧解码。
			await grant.wait(
				`document.querySelector('#grant').hidden`,
				"extension answered share request",
			);
			await grant.close();
			await pane.activate();
			await pane.wait(
				`!document.hidden&&${stage}==='shared'&&${width}>0`,
				"shared pixels",
			);
		};
		await start(true);
		const pixel = `document.querySelector('[data-chrome-frame]').getContext('2d').getImageData(70,70,1,1).data`;
		assert.ok(await pane.evaluate(`${pixel}[1]>200`));
		await pane.click("[data-chrome-frame]");
		await target.wait(
			`document.body.style.background==='blue'`,
			"clicked original state",
		);
		await pane.wait(`${pixel}[2]>200`, "same tab updated");
		assert.equal(await other.evaluate(`document.body.style.background`), "");
		assert.deepEqual(requests, ["/other", "/target"]);
		await pane.evaluate(`document.querySelector('[data-chrome-stop]').click()`);
		await pane.wait(
			`!document.querySelector('[data-chrome-frame]')`,
			"local disconnect",
		);
		assert.equal(
			await target.evaluate(`document.body.style.background`),
			"blue",
		);
		const ended = async (reason: string) => {
			await pane.wait(`${stage}==='ended'&&${width}===0`, reason);
			await pane.evaluate(
				`document.querySelector('[data-chrome-stop]').click()`,
			);
		};
		await target.evaluate(`document.body.style.background='lime'`);
		await start(false);
		await pane.click("[data-chrome-frame]");
		const revoke = await popup();
		await revoke.wait(
			`!document.querySelector('#stop').hidden`,
			"stop in popup",
		);
		assert.equal(
			await target.evaluate(`document.body.style.background`),
			"lime",
		);
		await revoke.evaluate(`document.querySelector('#stop').click()`);
		await ended("extension disconnect");
		await revoke.close();
		await start(false);
		await target.evaluate(`history.pushState(null,'','#changed')`);
		await ended("same-document navigation clears the screen");
		await start(false);
		await target.navigate(`${base}/changed`);
		await ended("full navigation disconnects");
		await start(false);
		await target.close();
		await ended("tab closed");
		target = await open(`${base}/fresh`);
		await start(false);
		await pane.navigate(local + address);
		await pane.wait(
			`!!document.querySelector('[data-open-manage]')`,
			"reloaded app",
		);
		const disconnected = async () => {
			const info = await popup();
			await info.wait(
				`document.querySelector('#status')?.textContent.includes('请在同一')`,
				"no resumed pairing",
			);
			await info.close();
		};
		await disconnected();
		await start(false);
		await auth.revoke({ person: person.person, signIn: issued.signIn }, ctx);
		await pane.wait(`!${width}`, "sign-out erased live preview");
		await disconnected();
		assert.equal(await other.evaluate(`document.body.style.background`), "");
		assert.deepEqual(server.errors, []);
	},
);
