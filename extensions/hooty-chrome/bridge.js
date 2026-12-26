// MV3, ephemeral. Only the extension popup can pair or pick a tab. The web port has neither capability.
// Never take a debugger command, a target, script, URL or key from the page. Do not enumerate targets.
const api = chrome.debugger;
let link;
let releasing = false;
const live = (c) =>
	link === c && Date.now() < c.until && Date.now() - c.pulse < 12000;
function badge(text) {
	void chrome.action.setBadgeBackgroundColor({
		color: text === "LIVE" ? "#B82928" : "#286457",
	});
	void chrome.action.setBadgeText({ text });
	void chrome.action.setTitle({
		title:
			text === "LIVE"
				? "正在共享一个标签 · 点击断开"
				: text
					? "已连接 Hooty · 尚未共享"
					: "连接本机 Hooty",
	});
}
function stop(c) {
	if (!c || c !== link) return;
	link = undefined;
	clearInterval(c.watch);
	clearTimeout(c.next);
	badge("");
	c.port.disconnect();
	if (c.attached) {
		releasing = true;
		void api
			.detach(c.target)
			.catch(() => {})
			.finally(() => {
				releasing = false;
			});
	}
}
function send(c, message) {
	if (!live(c)) return stop(c);
	try {
		c.port.postMessage(message);
	} catch {
		stop(c);
	}
}
function check(c) {
	if (!live(c) || !c.attached) throw Error("disconnected");
}
async function documentOf(c) {
	check(c);
	const {
		frameTree: { frame },
	} = await api.sendCommand(c.target, "Page.getFrameTree");
	check(c);
	const url = new URL(frame.url);
	if (
		!/^https?:$/.test(url.protocol) ||
		url.username ||
		url.password ||
		url.origin === c.origin ||
		frame.unreachableUrl ||
		!frame.loaderId
	)
		throw Error("unsupported page");
	const token = JSON.stringify([
		frame.id,
		frame.loaderId,
		frame.url,
		frame.urlFragment,
	]);
	if (c.token && c.token !== token) throw Error("navigated");
	c.token = token;
	c.frame = frame.id;
	return url.origin;
}
// One image in flight. Recheck the original loader after capturing, before releasing any pixels.
async function capture(c) {
	try {
		check(c);
		const { cssVisualViewport: v } = await api.sendCommand(
			c.target,
			"Page.getLayoutMetrics",
		);
		check(c);
		if (
			!v ||
			v.scale !== 1 ||
			v.clientWidth < 1 ||
			v.clientHeight < 1 ||
			v.clientWidth > 4096 ||
			v.clientHeight > 3072
		)
			throw Error("viewport");
		const { data } = await api.sendCommand(c.target, "Page.captureScreenshot", {
			format: "jpeg",
			quality: 65,
			captureBeyondViewport: false,
			fromSurface: true,
		});
		await documentOf(c);
		check(c);
		if (!data || data.length > 4194304) throw Error("image too large");
		c.size = [v.clientWidth, v.clientHeight];
		c.waiting = true;
		send(c, { type: "image", seq: ++c.seq, data });
	} catch {
		stop(c);
	}
}
async function gesture(c, m) {
	if (
		!c.control ||
		!c.size ||
		c.busy ||
		!Number.isSafeInteger(m.seq) ||
		m.seq !== c.seq ||
		![m.x, m.y].every((n) => Number.isFinite(n) && n >= 0 && n < 1)
	)
		return;
	c.busy = true;
	try {
		await documentOf(c);
		check(c);
		const point = {
			x: Math.floor(m.x * c.size[0]),
			y: Math.floor(m.y * c.size[1]),
		};
		if (m.type === "scroll" && Number.isFinite(m.delta)) {
			await api.sendCommand(c.target, "Input.dispatchMouseEvent", {
				type: "mouseWheel",
				...point,
				deltaX: 0,
				deltaY: Math.max(-600, Math.min(600, m.delta)),
			});
		} else if (m.type === "click") {
			await api.sendCommand(c.target, "Input.dispatchMouseEvent", {
				type: "mousePressed",
				...point,
				button: "left",
				clickCount: 1,
			});
			await documentOf(c);
			check(c);
			await api.sendCommand(c.target, "Input.dispatchMouseEvent", {
				type: "mouseReleased",
				...point,
				button: "left",
				clickCount: 1,
			});
		}
	} catch {
		stop(c);
	} finally {
		c.busy = false;
	}
}
chrome.runtime.onConnectExternal.addListener((port) => {
	const s = port.sender;
	if (
		link ||
		releasing ||
		port.name !== "hooty-browser-v1" ||
		s?.frameId !== 0 ||
		!s.tab ||
		s.tab.incognito ||
		!/^http:\/\/(127\.0\.0\.1|localhost):\d+\/w\//.test(s.url) ||
		new URL(s.url).origin !== s.origin
	)
		return port.disconnect();
	const code = String(
		10000000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 90000000),
	);
	const c = {
		port,
		origin: s.origin,
		source: s.tab.id,
		code,
		pulse: Date.now(),
		until: Date.now() + 120000,
		seq: 0,
		attempts: 0,
	};
	link = c;
	port.onDisconnect.addListener(() => stop(c));
	c.watch = setInterval(() => {
		if (!live(c)) stop(c);
	}, 1000);
	port.onMessage.addListener((m) => {
		if (!live(c) || !m) return stop(c);
		if (m.type === "pulse") {
			c.pulse = Date.now();
			return;
		}
		if (m.type === "stop") return stop(c);
		if (!c.attached || !c.token) return;
		if (m.type === "painted" && m.seq === c.seq && c.waiting) {
			c.waiting = false;
			c.next = setTimeout(() => capture(c), 180);
		}
		if (m.type === "click" || m.type === "scroll") void gesture(c, m);
	});
	send(c, { type: "pair", code });
});
async function share(c, id, control) {
	if (
		!live(c) ||
		!c.paired ||
		c.target ||
		!Number.isInteger(id) ||
		id === c.source
	)
		return false;
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	if (
		!live(c) ||
		c.target ||
		!tab ||
		tab.id !== id ||
		tab.incognito ||
		tab.discarded ||
		tab.status !== "complete"
	)
		return false;
	c.target = { tabId: id };
	c.control = control === true;
	try {
		releasing = true;
		try {
			await api.attach(c.target, "1.3");
			if (!live(c)) {
				await api.detach(c.target);
				stop(c);
				return false;
			}
		} finally {
			releasing = false;
		}
		c.attached = true;
		await api.sendCommand(c.target, "Page.enable");
		const origin = await documentOf(c);
		check(c);
		badge("LIVE");
		send(c, { type: "shared", origin, control: c.control });
		void capture(c);
		return true;
	} catch {
		stop(c);
		return false;
	}
}
// No onMessageExternal. Even a paired page cannot request a different tab or enable control.
chrome.runtime.onMessage.addListener((m, s, reply) => {
	if (
		s.id !== chrome.runtime.id ||
		s.url !== chrome.runtime.getURL("popup.html")
	)
		return false;
	const c = link;
	if (!c || !live(c)) {
		stop(c);
		reply({ state: "off" });
		return false;
	}
	if (m.type === "stop") {
		stop(c);
		reply({ state: "off" });
		return false;
	}
	if (m.type === "pair" && !c.paired) {
		if (typeof m.code !== "string" || m.code !== c.code) {
			if (++c.attempts >= 3) stop(c);
			reply({ state: link === c ? "wrong" : "off" });
			return false;
		}
		c.code = undefined;
		c.paired = true;
		c.until = Date.now() + 600000;
		badge("ON");
		send(c, { type: "paired" });
	}
	if (m.type === "share") {
		void share(c, m.id, m.control)
			.then((ok) => reply({ state: ok ? "live" : "failed", origin: c.origin }))
			.catch(() => {
				stop(c);
				reply({ state: "failed" });
			});
		return true;
	}
	reply({
		state: c.target ? "live" : c.paired ? "paired" : "pair",
		origin: c.origin,
		source: c.source,
	});
	return false;
});
api.onEvent.addListener((source, event, p) => {
	const c = link;
	if (!c?.target || source.tabId !== c.target.tabId) return;
	if (
		(event === "Page.frameNavigated" && !p.frame.parentId) ||
		((event === "Page.frameStartedLoading" ||
			event === "Page.frameStartedNavigating" ||
			event === "Page.navigatedWithinDocument" ||
			event === "Page.frameDetached") &&
			(!c.frame || p.frameId === c.frame))
	)
		stop(c);
});
api.onDetach.addListener((source) => {
	const c = link;
	if (c?.target && source.tabId === c.target.tabId) {
		c.attached = false;
		stop(c);
	}
});
// No global tab listeners. Only our attached document and the initiating port are observed.
badge("");
