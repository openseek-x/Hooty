const el = (id) => document.getElementById(id);
const notes = {
	off: "请在同一 Chrome 中打开本机 Hooty，在浏览器设置中发起连接。",
	pair: "核对上方地址与本机 Hooty 一致，再输入面板内的配对码。仅在你本人发起连接时配对。",
	wrong: "配对码不正确，请重试。",
	paired: "已连接 Hooty，尚未共享。请打开目标网页，再点击扩展。",
	live: "正在共享一个标签。可随时断开，原页面不会关闭。",
	failed: "无法共享。请检查是否为普通网页，并重新发起连接。",
};
let id;
async function update(message) {
	const result = await chrome.runtime
		.sendMessage(message)
		.catch(() => ({ state: "off" }));
	const state = result.state;
	el("status").textContent = notes[state];
	if (result.origin) el("origin").textContent = result.origin;
	el("stop").hidden = state === "off";
	el("pair").hidden = state !== "pair" && state !== "wrong";
	el("grant").hidden = true;
	if (state === "paired" && message.type === "state") {
		const [tab] = await chrome.tabs.query({
			active: true,
			currentWindow: true,
		});
		if (tab?.id !== undefined && tab.id !== result.source && !tab.incognito) {
			id = tab.id;
			el("grant").hidden = false;
			el("status").textContent = "已连接 Hooty。仅共享当前标签，默认只看。";
		}
	}
}
el("pair").onsubmit = (e) => {
	e.preventDefault();
	void update({ type: "pair", code: el("code").value });
	el("code").value = "";
};
el("share").onclick = () => {
	el("share").disabled = true;
	void update({ type: "share", id, control: el("control").checked });
};
el("stop").onclick = () => update({ type: "stop" });
void update({ type: "state" });
