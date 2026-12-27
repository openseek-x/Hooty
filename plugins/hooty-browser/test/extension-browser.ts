// Test-only Chrome for Testing profile. Never point at an installed profile, Hooty's own Chromium, or a TCP port.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { findChromium } from "../host/chromium.ts";

// Only a hang guard: a busy CI machine takes over nine seconds to open a tab.
const HANG = 50_000;

export const extension = join(
	import.meta.dirname,
	"../../../extensions/hooty-chrome",
);
export async function extensionBrowser(t: TestContext) {
	// The embedded headless shell used by the inner browser cannot load MV3.
	const executable = process.env.CHROMIUM_BIN || findChromium();
	if (!executable) throw Error("No Chromium for extension testing");
	const profile = await mkdtemp(join(tmpdir(), "hooty-mv3-"));
	const child = spawn(
		executable,
		[
			"--headless=new",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-background-networking",
			"--disable-sync",
			"--disable-component-update",
			"--use-mock-keychain",
			"--password-store=basic",
			"--mute-audio",
			"--window-size=1366,820",
			"--remote-debugging-pipe",
			`--user-data-dir=${profile}`,
			`--disable-extensions-except=${extension}`,
			`--load-extension=${extension}`,
			"about:blank",
		],
		{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
	);
	const tx = child.stdio[3] as Writable,
		rx = child.stdio[4] as Readable;
	const calls = new Map<
		number,
		(r: { result: unknown; error?: { message: string } }) => void
	>();
	let pending = "",
		id = 0;
	rx.setEncoding("utf8");
	rx.on("data", (chunk: string) => {
		const list = (pending + chunk).split("\0");
		pending = list.pop() ?? "";
		for (const packet of list) {
			const msg = JSON.parse(packet);
			calls.get(msg.id)?.(msg);
			calls.delete(msg.id);
		}
	});
	function call<T = unknown>(
		method: string,
		params: object = {},
		sessionId?: string,
	) {
		return new Promise<T>((resolve, reject) => {
			const seq = ++id;
			const timer = setTimeout(() => {
				calls.delete(seq);
				// The address only: an evaluated expression can hold the test's sign-in token.
				const { url = "" } = params as { url?: string };
				reject(new Error(`test timeout: ${method} ${url}`));
			}, HANG);
			calls.set(seq, (r) => {
				clearTimeout(timer);
				if (r.error) reject(new Error(r.error.message));
				else resolve(r.result as T);
			});
			tx.write(`${JSON.stringify({ method, id: seq, params, sessionId })}\0`);
		});
	}
	t.after(async () => {
		if (child.exitCode === null && child.signalCode === null) {
			const done = once(child, "exit");
			const timer = setTimeout(() => child.kill("SIGKILL"), 3500);
			void call("Browser.close").catch(() => {});
			await done;
			clearTimeout(timer);
		}
		await rm(profile, { recursive: true, force: true, maxRetries: 5 });
	});
	return async (url: string, background = false) => {
		const { targetId } = await call<{ targetId: string }>(
			"Target.createTarget",
			{ url, background },
		);
		const { sessionId } = await call<{ sessionId: string }>(
			"Target.attachToTarget",
			{ targetId, flatten: true },
		);
		const evaluate = async <T = unknown>(expression: string) => {
			const res = await call<{
				result: { value: T };
				exceptionDetails?: unknown;
			}>(
				"Runtime.evaluate",
				{ expression, returnByValue: true, awaitPromise: true },
				sessionId,
			);
			if (res.exceptionDetails) throw Error("test evaluation failed");
			return res.result.value;
		};
		const wait = async (expression: string, description: string) => {
			const end = Date.now() + HANG;
			do {
				if (await evaluate(expression).catch(() => false)) return;
				await delay(40);
			} while (Date.now() < end);
			throw Error(`Timed out: ${description}`);
		};
		await wait(
			'document.readyState==="complete"&&location.href!=="about:blank"',
			"document loaded",
		);
		return {
			evaluate,
			wait,
			activate: () => call("Target.activateTarget", { targetId }),
			close: () => call("Target.closeTarget", { targetId }),
			navigate: (url: string) => call("Page.navigate", { url }, sessionId),
			click: async (selector: string) => {
				const point = await evaluate<{ x: number; y: number }>(
					`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`,
				);
				for (const type of ["mousePressed", "mouseReleased"])
					await call(
						"Input.dispatchMouseEvent",
						{ type, button: "left", clickCount: 1, ...point },
						sessionId,
					);
			},
		};
	};
}
