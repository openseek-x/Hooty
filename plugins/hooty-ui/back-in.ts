// 手机远程打开后，浏览器清掉了这一页存的登录（Safari 七天没来会自己清），再打开只剩一个“已退出”的页面。
// 云端在它自己的 cookie 里留了一个标记：这个浏览器是登录着 Hooty 云进来的。看到它就重新登录一次，再回到原来的页面。
// 在手机上点了退出，云端会把标记一起清掉，所以不会又自己登录回来。
//
// 这段在没登录的页面里直接跑，没有插件、没有权限，也不带任何秘密。30 秒内只跳一次，登不上就停在那里，不来回跳。

/** 本机测试的云端没有 https，cookie 名字前面就没有 `__Host-`。 */
export const BACK_IN = `(() => {
	if (!/(?:^|; )(?:__Host-)?hooty-remote=1(?:;|$)/.test(document.cookie)) return;
	const last = Number(sessionStorage.getItem("hooty.back-in"));
	if (Date.now() - last < 30000) return;
	sessionStorage.setItem("hooty.back-in", String(Date.now()));
	const here = location.pathname + location.search;
	location.replace("/_pi-roam/sign-in/radius/#route=" + encodeURIComponent(here));
})();`;
