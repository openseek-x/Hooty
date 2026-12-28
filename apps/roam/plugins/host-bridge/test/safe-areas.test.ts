// The host's values as the page's CSS properties (`safe-areas.ts`) in Chromium (only when asked: `PI_ROAM_BROWSER_TESTS=1`
// with `CHROMIUM_BIN`), in an app (`app-page.ts`), at the phone's and the desktop's size, light and dark. Screenshots
// go to `SHOTS` (`/v1/testing`: `PI_ROAM_SHOTS`, else `/tmp/pi-roam-shots/`).

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	type Browser,
	DESKTOP,
	owner,
	PHONE,
	SHOTS,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { pathTo } from "../../../test/page-tools.ts";
import type { Values } from "../spec/schemas.ts";
import { AppPage, areas, change, expected, SETTLED } from "./app-page.ts";
import { BUILDS, type TestPi, testPi } from "./test-pi.ts";

describe("the safe areas", { skip: BROWSER_SKIP }, () => {
	let pi: TestPi;
	let browser: Browser;
	let app: AppPage;

	before(async () => {
		pi = await testPi(context);
		browser = pi.browser;
		app = new AppPage(pi);
		await mkdir(SHOTS, { recursive: true });
	}, BUILDS);

	after(async () => {
		await pi?.close(context);
	});

	describe("the app's values", () => {
		it("shares the Mac toolbar with session tabs only where they fit, keeping the Windows bar separate", async () => {
			const { person } = await owner(pi.server, context);
			const path = await pi.server.host.root(async (ctx) => {
				const store = await thingsStore(pi.server.host, ctx);
				const session = await store.makeWorkspace(
					{
						kind: SessionWorkspace.name,
						workspace: store.pi,
						name: "Notes",
						input: {},
						by: { kind: "person", person },
					},
					ctx,
				);
				return pathTo([store.pi, session], "?app=pi.coding.app");
			}, context);
			// Reserve the switcher on the left and Downloads on the right.
			const wide = {
				...areas(DESKTOP.width),
				titlebarArea: { x: 360, y: 0, width: DESKTOP.width - 360 - 80, height: 52 },
			};
			const tabs = "[data-coding-area] [data-pane-tabs]";
			for (const windows of [false, true]) {
				await app.open(wide, DESKTOP, windows ? { webview2: true } : {});
				await browser.open(pi.origin + path);
				await app.ready();
				await browser.wait(`document.querySelector("${tabs} [role=tab]") !== null`);
				await browser.evaluate(SETTLED);
				const bar = await browser.box("[data-title-bar]");
				if (windows) {
					assert.equal((await browser.box(tabs)).y, bar.y + bar.height, "Windows keeps the tabs below the bar");
					continue;
				}
				assert.equal((await browser.box(tabs)).y, bar.y, "Mac tabs share the toolbar");
				assert.ok((await browser.box(`${tabs} [role=tab]`)).x >= wide.titlebarArea.x);
				const end = await browser.box(`${tabs} [data-pane-group-end]`);
				assert.ok(end.x + end.width <= bar.x + bar.width);
				await app.move({ x: end.x + end.width / 2, y: end.y + end.height / 2 });
				await app.answered("control !== null");
				await app.move({ x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 });
				await app.answered("control === null");
				await browser.evaluate(change({ ...wide, titlebarArea: { ...wide.titlebarArea, width: 160 } }));
				await browser.evaluate(SETTLED);
				assert.equal((await browser.box(tabs)).y, bar.y + bar.height, "no room beside the window controls");
				await browser.evaluate(change(wide));
				await browser.evaluate(SETTLED);
				assert.equal((await browser.box(tabs)).y, bar.y, "the tabs return when the controls move back");
			}
		});

		for (const viewport of [PHONE, DESKTOP]) {
			const size = viewport.phone ? "phone" : "desktop";
			it(`are applied once the app answered hello, each property from its own value, at the ${size}'s size, light and dark`, async () => {
				const values: Values = { ...areas(viewport.width), insets: { top: 52, right: 4, bottom: 6, left: 2 } };
				await app.open(values, viewport);
				await app.ready();
				assert.deepEqual(await app.set(), expected(values));
				await browser.screenshot(join(SHOTS, `40-host-bridge-${size}.png`));
				await browser.colorScheme("dark");
				await browser.screenshot(join(SHOTS, `40-host-bridge-${size}-dark.png`));
				assert.deepEqual(await app.set(), expected(values));
				await browser.colorScheme("light");
			});
		}

		it("a change updates the properties", async () => {
			await app.open(areas(DESKTOP.width));
			await app.ready();
			// Full screen with the bar shown below the menu bar: the bar moved down 24 px.
			const next: Values = {
				...areas(DESKTOP.width, 76),
				titlebarArea: { x: 80, y: 24, width: 1200, height: 52 },
			};
			await browser.evaluate(change(next));
			assert.deepEqual(await app.set(), expected(next));
		});

		it("with the titlebar area's right inset the width follows the viewport, its text the same across a resize", async () => {
			// A property changed on the root restyles every element: on each frame of a live resize, most of its time.
			const wide: Values = { ...areas(DESKTOP.width), titlebarAreaInsetRight: 12 };
			await app.open(wide, DESKTOP);
			await app.ready();
			assert.equal((await app.set())["--titlebar-area-width"], "calc(100vw - 80px - 12px)");
			const resolved = `(() => { const probe = document.createElement("div"); probe.style.width = "var(--titlebar-area-width)"; document.body.append(probe); const width = probe.getBoundingClientRect().width; probe.remove(); return width; })()`;
			assert.equal(await browser.evaluate<number>(resolved), DESKTOP.width - 80 - 12);
			await browser.evaluate(change({ ...areas(DESKTOP.width - 200), titlebarAreaInsetRight: 12 }));
			assert.deepEqual(await app.set(), expected(wide), "a narrower window: the same text");
			// A host that gives no inset: the width as given.
			await browser.evaluate(change(areas(DESKTOP.width)));
			assert.equal((await app.set())["--titlebar-area-width"], `${DESKTOP.width - 80}px`);
		});
	});
});
