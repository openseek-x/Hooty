// Hooty：登录和邀请的那几页说什么、长什么样。被邀请的人还没进来，页面的语言设置和主题都还没加载，只能看浏览器首选什么
// 语言（`Accept-Language`）：中文就说这里的，别的说英文，提到产品的几句也换成 Hooty。样子跟账号站一致，
// 从那边点“加入”过来不会像换了一个产品。

import type { MessagesOf } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";

const CHINESE = {
	signingIn: "正在打开…",
	linkUsed: "这个链接用过了或者过期了。",
	stillSignedIn: (name) => `你已经用“${name}”进来过了。`,
	nextTime: (address) => `下次直接打开 ${address} 就行，这个浏览器会一直记着你。`,
	continueToPi: "继续",
	yourName: "你的名字",
	yourNameHint: "这里的其他人会看到这个名字。",
	join: "加入",
	refusedInvalid: "这个邀请链接不能用了：可能用过了、被收回了，或者地址没复制全。请对方重新发一个。",
	refusedExpired: "这个邀请链接过期了。请对方重新发一个。",
	refusedGone: "对方已经把要分享给你的内容删掉了。",
	refusedInviter: "发链接的人自己已经没有权限邀请别人了。请那里的其他人重新发一个。",
	refusedGroupGone: "链接里要加入的群组已经没有了。请对方重新发一个。",
	linkFailed: "没有成功。请重新点一次对方发来的链接。",
	noAccess: (owner) => `你现在没有权限打开这里。请“${owner}”分享给你。`,
	relayedSignInFailed: "没能打开。请刷新页面再试一次。",
} satisfies Partial<MessagesOf<typeof messages>>;

/** 这几页上的一句话；带名字的把名字也给它。 */
export type Say = (key: keyof typeof CHINESE, name?: string) => string;

/** 浏览器首选的语言（它的 `Accept-Language`）是不是中文。 */
export function prefersChinese(languages: string | null | undefined): boolean {
	return typeof languages === "string" && /^\s*zh\b/i.test(languages);
}

/** 英文：照上游的，只有提到产品的几句说 Hooty。 */
export const ENGLISH: Say = (key, name = "") => {
	switch (key) {
		case "stillSignedIn":
			return messages(key, name);
		case "nextTime":
			return `Next time, open Hooty at ${name}: this browser stays signed in.`;
		case "continueToPi":
			return "Continue to Hooty";
		case "noAccess":
			return `You don't have access to this Hooty. Ask ${name} to share it with you.`;
		case "relayedSignInFailed":
			return "Couldn't sign you in to this Hooty. Reload to try again.";
		default:
			return messages(key);
	}
};

/** 按浏览器首选的语言说。 */
export function wordsFor(languages: string | null | undefined): Say {
	if (!prefersChinese(languages)) return ENGLISH;
	return (key, name = "") => {
		const words = CHINESE[key];
		return typeof words === "string" ? words : words(name);
	};
}

/** 一只猫头鹰，身体是 `body` 色。写在样式里，还没加入的浏览器除了邀请页什么都取不到。 */
function owl(body: string): string {
	const eye = (x: number) =>
		`<circle cx='${x}' cy='96' r='32.5' fill='#fff'/><circle cx='${x + 3.5}' cy='94' r='17.7' fill='#191937'/>` +
		`<circle cx='${x + 9}' cy='88.5' r='4' fill='#fff'/>`;
	const svg =
		"<svg xmlns='http://www.w3.org/2000/svg' viewBox='119 13 244 156'>" +
		`<path fill='${body}' d='M134 34C134 28.7 137.1 26.6 142 28.9C174 44 209 30 241 68C273 30 308 44 340 28.9C344.9 26.6 348 28.7 348 34C347.9 46 345 57 338.8 65.5A55 55 0 0 1 255 135.8L241 124L227 135.8A55 55 0 0 1 143.2 65.5C137 57 134.1 46 134 34Z'/>` +
		`${eye(189)}${eye(293)}` +
		"<path fill='#ff8226' d='M225.8 130.6C223.4 126.3 225.4 123 230 123H252C256.6 123 258.6 126.3 256.2 130.6L245 150.2Q241 157 237 150.2Z'/></svg>";
	return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** 接在链接页样式后面的几行：换颜色、圆角，放上猫头鹰。`:root` 连写几遍，才压得过上游深色那条带条件的。 */
export const LOOK = `
:root:root:root {
	color-scheme: light dark;
	--semantic-color-background-canvas: #ffffff;
	--semantic-color-text-primary: #191937;
	--semantic-color-text-secondary: #62627a;
	--semantic-color-border-edge: #b9b9ca;
	--semantic-color-background-fill-secondary: #ffffff;
	--semantic-color-background-fill-primary: #191937;
	--semantic-color-background-fill-primary-hover: #2c2c57;
	--semantic-color-text-on-primary-fill: #ffffff;
	--semantic-color-text-link: #2c52c4;
	--semantic-color-focus-ring: #2c52c4;
	--semantic-dimension-radius-small: 10px;
	--hooty-owl: ${owl("#191937")};
}
@media (prefers-color-scheme: dark) {
	:root:root:root {
		--semantic-color-background-canvas: #17172c;
		--semantic-color-text-primary: #ececf4;
		--semantic-color-text-secondary: #a3a3bd;
		--semantic-color-border-edge: #55557a;
		--semantic-color-background-fill-secondary: #17172c;
		--semantic-color-background-fill-primary: #ffc138;
		--semantic-color-background-fill-primary-hover: #ffce5c;
		--semantic-color-text-on-primary-fill: #191937;
		--semantic-color-text-link: #9db4ff;
		--semantic-color-focus-ring: #ffc138;
		--hooty-owl: ${owl("#ffc138")};
	}
}
body { align-items: start; }
main { max-inline-size: 448px; padding: clamp(40px, 14svh, 128px) 24px 32px; }
main::before {
	content: "";
	display: block;
	inline-size: 72px;
	block-size: 46px;
	margin-block-end: 28px;
	background: var(--hooty-owl) center / contain no-repeat;
}
button, #open { box-shadow: none; font-weight: 600; }
:focus-visible { outline: 2px solid var(--semantic-color-focus-ring); outline-offset: 2px; }
`;
