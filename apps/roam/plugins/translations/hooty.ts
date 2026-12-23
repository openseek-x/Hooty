// Hooty：中文界面里把 Radius 说成“Hooty 云”。译文文件一句不改，上游更新了照样能直接合进来；在这里统一换字，
// 换完意思不对的（我们的云端不卖模型、不按用量收费）才单独重写。
// 英文和其他语言先不动，等要做海外再说。

import { formatNumber, formatTime, type MessagesOf, type Translation } from "@earendil-works/pi-roam/v1";
import type { messages as home } from "@earendil-works/pi-roam/v1/home";
import type { messages as onboarding } from "@earendil-works/pi-roam/v1/onboarding";
import type { messages as radius } from "@earendil-works/pi-roam/v1/radius";
import type { messages as page } from "@earendil-works/pi-roam/v1/things";
import type { LanguageTexts } from "./languages.ts";

const MOMENT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

/** 单独重写的句子，按命名空间分。带数字、名字的句子换不了字，也写在这里。 */
type Rewritten = {
	readonly "pi.home": Partial<MessagesOf<typeof home>>;
	readonly "pi.onboarding": Partial<MessagesOf<typeof onboarding>>;
	readonly "pi.radius": Partial<MessagesOf<typeof radius>>;
	readonly "pi.things.page": Partial<MessagesOf<typeof page>>;
};

/** 一种中文的说法：云端叫什么、设置里在哪、重写的句子、这个插件的介绍。 */
type Words = {
	readonly cloud: string;
	/** 原来指路的那一段，和现在的位置。 */
	readonly path: readonly [from: string, to: string];
	readonly rewritten: Rewritten;
	readonly about: string;
};

const SIMPLIFIED: Words = {
	cloud: "Hooty 云",
	path: ["全局 → Radius 连接", "设置 → Hooty 云"],
	about: "登录 Hooty 云后，可以用手机从任何地方打开这台电脑，在这里操作别的机器，AI 也能联网搜索、把文件发布成链接。",
	rewritten: {
		"pi.home": { fromRadius: (count) => `本设备 · ${formatNumber(count)} 台来自 Hooty 云` },
		"pi.onboarding": {
			anywhereText: "登录 Hooty 云后，在手机或别的电脑的浏览器里也能接着聊。",
			radiusWhy:
				"可以不登录，这台电脑上的功能都能用。以后想用手机打开、请别人进来、操作别的机器，或者让 AI 联网搜索、发布链接，再到“设置 → Hooty 云”登录也行。",
		},
		"pi.radius": {
			connectionTitle: "Hooty 云",
			signedOutHint:
				"登录后，可以用手机从任何地方打开这台电脑，把会话分享给别人，在这里操作别的机器，AI 也能联网搜索、把文件发布成链接。不登录也能用，这台电脑上的功能不受影响。",
			signOutHint:
				"退出后，手机就打不开这台电脑了，你分享过的人也进不来，在这里也操作不了别的机器，AI 也不能联网搜索和发布链接，重新登录就能恢复。已经发布的链接不受影响。这台电脑上的会话和设置都还在。",
			accountFailed: "没能连上 Hooty 云。请检查网络；如果提示登录已失效，请在“设置 → Hooty 云”中重新登录。",
			remoteHint: "用手机或别的电脑的浏览器打开这台电脑。除了你自己，只有你分享过的人能打开。",
			remoteNotEnabled: "Hooty 云还没有为这个账号开通远程访问。开通后会自动连上。",
			// 云端只有联网搜索、读网页和发布链接，没有模型。内容会发给谁要写明白。
			modelsAndTools: "联网和发布",
			toolsSwitch: "让 AI 联网搜索、发布链接",
			toolsHint:
				"AI 可以自己上网查资料、读网页。搜索词和网址会经过 Hooty 云发给 DeepSeek 去查，Hooty 云只记次数，不记内容。让它发布的文件存在 Hooty 云，没公开的别人打不开。",
			integrationHint: "联网搜索每天的次数有上限，用完了第二天恢复。",
			ownerOnlyTools: "只有这台电脑的所有者能改这个开关。",
			// 两件事要分清：在这里操作别的机器，和让别的 Hooty 操作这台电脑。
			machines: "操作别的机器",
			syncSwitch: "显示我的机器",
			syncHint:
				"加进来的机器会自动出现。开新会话时点“不使用项目 → 选择文件夹”，就能选它来干活。在这里删掉的不会自己回来，要用时再加回来。",
			noMachines: "还没有别的机器。",
			listing: "正在看你有哪些机器…",
			inPi: "可以使用",
			deletedByHand: "已经在这里删掉",
			notInPi: "还没显示出来",
			addBack: "加回来",
			addToPi: "显示",
			addHint:
				"在要添加的那台机器上打开终端，运行下面的命令。它会装一个小程序（pi-env），把那台机器连到你的 Hooty 云。装好后，一分钟内就会出现在机器列表里。",
			asking: "正在准备命令…",
			expires: (at) => `这条命令只能用一次，${formatTime(at, MOMENT)} 之前有效。`,
			newCode: "换一条新的",
			machineId: "机器编号",
			copyMachineId: "复制机器编号",
			atRadius: "状态",
			gone: "已经移除",
			remove: "从 Hooty 云移除这台机器",
			removeNamed: (name) => `从 Hooty 云移除“${name}”？`,
			removeHint:
				"移除后，你的所有 Hooty 都不能再操作它，正在上面做的事会马上断开。以后想再用，要在那台机器上重新运行添加的命令。",
			machineOffline: "连不上这台机器：它可能关机、睡眠或者断网了，也可能是 pi-env 没在运行。",
			machineRemoved: "这台机器已经从 Hooty 云移除。要再用就重新添加，不用了就在这里删掉。",
			deviceSwitch: "让别的 Hooty 操作这台电脑",
			deviceHint:
				"打开后，登录了同一个账号的其他 Hooty 也能在这台电脑上跑命令、改文件。会装一个开机自动运行的小程序（pi-env），关掉就会卸载。",
			deviceSignedOut: "先到“设置 → Hooty 云”登录，才能打开。",
			deviceOther: (gateway) =>
				`这台电脑上的 pi-env 连着别的账号或者别的云端（${gateway}）。换成现在登录的账号才能用。`,
			deviceOtherNamed: (name, gateway) =>
				`这台电脑上的 pi-env 用“${name}”这个名字连着别的账号或者别的云端（${gateway}）。换成现在登录的账号才能用。`,
			deviceReplace: "换成现在登录的账号",
			deviceReplaceTitle: "换成现在登录的账号？",
			deviceReplaceHint: "会断开原来的账号，用现在登录的账号重新连上。别的 Hooty 正在这台电脑上做的事会停下来。",
			deviceReplaceConfirm: "换",
			deviceRemoveTitle: "不再让别的 Hooty 操作这台电脑？",
			deviceRemoveHint: "这里的 pi-env 是手动装的，会一起卸载。别的 Hooty 正在这台电脑上做的事会停下来。",
			deviceRevoked: "这台电脑已经从 Hooty 云移除，手动装的 pi-env 还在。打开就重新加进来，不用了可以卸载它。",
			deviceUninstall: "从这台电脑卸载 pi-env",
			deviceFailed: "没能用上这台电脑的 pi-env，详细信息里有原因。",
			deviceChanged: "这台电脑的 pi-env 刚刚变了，看一下现在的样子再试一次。",
		},
		// 只有 Hooty 云会带人和团队进来，所以直接说团队，不说“由谁管理”。
		"pi.things.page": {
			managedRosterPerson: () => "这个人在你的团队里。要移出团队，请打开 Hooty 云的网页，在“团队”里改。",
			managedRosterGroup: () => "这是你的一个团队。要加人、移出人或者改名，请打开 Hooty 云的网页，在“团队”里改。",
		},
	},
};

const TRADITIONAL: Words = {
	cloud: "Hooty 雲",
	path: ["全域 → Radius 連線", "設定 → Hooty 雲"],
	about: "登入 Hooty 雲後，可以用手機從任何地方開啟這部電腦，在這裡操作別的機器，AI 也能聯網搜尋、把檔案發布成連結。",
	rewritten: {
		"pi.home": { fromRadius: (count) => `這部裝置 · ${formatNumber(count)} 台來自 Hooty 雲` },
		"pi.onboarding": {
			anywhereText: "登入 Hooty 雲後，在手機或別的電腦的瀏覽器裡也能接著聊。",
			radiusWhy:
				"可以不登入，這部電腦上的功能都能用。以後想用手機開啟、請別人進來、操作別的機器，或者讓 AI 聯網搜尋、發布連結，再到「設定 → Hooty 雲」登入也行。",
		},
		"pi.radius": {
			connectionTitle: "Hooty 雲",
			signedOutHint:
				"登入後，可以用手機從任何地方開啟這部電腦，把工作階段分享給別人，在這裡操作別的機器，AI 也能聯網搜尋、把檔案發布成連結。不登入也能用，這部電腦上的功能不受影響。",
			signOutHint:
				"登出後，手機就打不開這部電腦了，您分享過的人也進不來，在這裡也操作不了別的機器，AI 也不能聯網搜尋和發布連結，重新登入就能恢復。已經發布的連結不受影響。這部電腦上的工作階段和設定都還在。",
			accountFailed: "沒能連上 Hooty 雲。請檢查網路；如果提示登入已失效，請在「設定 → Hooty 雲」重新登入。",
			remoteHint: "用手機或別的電腦的瀏覽器開啟這部電腦。除了您自己，只有您分享過的人能開啟。",
			remoteNotEnabled: "Hooty 雲還沒有為這個帳號開通遠端存取。開通後會自動連上。",
			modelsAndTools: "聯網和發布",
			toolsSwitch: "讓 AI 聯網搜尋、發布連結",
			toolsHint:
				"AI 可以自己上網查資料、讀網頁。搜尋詞和網址會經過 Hooty 雲傳給 DeepSeek 去查，Hooty 雲只記次數，不記內容。讓它發布的檔案存在 Hooty 雲，沒公開的別人打不開。",
			integrationHint: "聯網搜尋每天的次數有上限，用完了第二天恢復。",
			ownerOnlyTools: "只有這部電腦的擁有者能改這個開關。",
			machines: "操作別的機器",
			syncSwitch: "顯示我的機器",
			syncHint:
				"加進來的機器會自動出現。開新工作階段時點「不使用專案 → 選擇資料夾」，就能選它來做事。在這裡刪掉的不會自己回來，要用時再加回來。",
			noMachines: "還沒有別的機器。",
			listing: "正在看您有哪些機器…",
			inPi: "可以使用",
			deletedByHand: "已經在這裡刪掉",
			notInPi: "還沒顯示出來",
			addBack: "加回來",
			addToPi: "顯示",
			addHint:
				"在要新增的那台機器上開啟終端機，執行下面的指令。它會安裝一個小程式（pi-env），把那台機器連到您的 Hooty 雲。裝好後，一分鐘內就會出現在機器清單裡。",
			asking: "正在準備指令…",
			expires: (at) => `這條指令只能用一次，${formatTime(at, MOMENT)} 之前有效。`,
			newCode: "換一條新的",
			machineId: "機器編號",
			copyMachineId: "複製機器編號",
			atRadius: "狀態",
			gone: "已經移除",
			remove: "從 Hooty 雲移除這台機器",
			removeNamed: (name) => `要從 Hooty 雲移除「${name}」嗎？`,
			removeHint:
				"移除後，您的所有 Hooty 都不能再操作它，正在上面做的事會馬上中斷。以後想再用，要在那台機器上重新執行新增的指令。",
			machineOffline: "連不上這台機器：它可能關機、睡眠或者斷網了，也可能是 pi-env 沒在執行。",
			machineRemoved: "這台機器已經從 Hooty 雲移除。要再用就重新新增，不用了就在這裡刪掉。",
			deviceSwitch: "讓別的 Hooty 操作這部電腦",
			deviceHint:
				"開啟後，登入了同一個帳號的其他 Hooty 也能在這部電腦上跑指令、改檔案。會安裝一個開機自動執行的小程式（pi-env），關掉就會解除安裝。",
			deviceSignedOut: "先到「設定 → Hooty 雲」登入，才能開啟。",
			deviceOther: (gateway) =>
				`這部電腦上的 pi-env 連著別的帳號或者別的雲端（${gateway}）。換成現在登入的帳號才能用。`,
			deviceOtherNamed: (name, gateway) =>
				`這部電腦上的 pi-env 用「${name}」這個名字連著別的帳號或者別的雲端（${gateway}）。換成現在登入的帳號才能用。`,
			deviceReplace: "換成現在登入的帳號",
			deviceReplaceTitle: "要換成現在登入的帳號嗎？",
			deviceReplaceHint: "會中斷原來的帳號，用現在登入的帳號重新連上。別的 Hooty 正在這部電腦上做的事會停下來。",
			deviceReplaceConfirm: "換",
			deviceRemoveTitle: "不再讓別的 Hooty 操作這部電腦？",
			deviceRemoveHint: "這裡的 pi-env 是手動裝的，會一起解除安裝。別的 Hooty 正在這部電腦上做的事會停下來。",
			deviceRevoked: "這部電腦已經從 Hooty 雲移除，手動裝的 pi-env 還在。開啟就重新加進來，不用了可以解除安裝。",
			deviceUninstall: "從這部電腦解除安裝 pi-env",
			deviceFailed: "沒能用上這部電腦的 pi-env，詳細資料裡有原因。",
			deviceChanged: "這部電腦的 pi-env 剛剛變了，看一下現在的樣子再試一次。",
		},
		"pi.things.page": {
			managedRosterPerson: () => "這個人在您的團隊裡。要移出團隊，請開啟 Hooty 雲的網頁，在「團隊」裡改。",
			managedRosterGroup: () => "這是您的一個團隊。要加人、移出人或者改名，請開啟 Hooty 雲的網頁，在「團隊」裡改。",
		},
	},
};

/** 上游的名字。后面跟着汉字时，中间那个空格一起去掉（“Radius 账号”变成“Hooty 云账号”）。 */
const RADIUS = /Radius(?: (?=\p{Script=Han}))?/gu;

export const hootySimplified = (texts: LanguageTexts) => renamed(texts, SIMPLIFIED);
export const hootyTraditional = (texts: LanguageTexts) => renamed(texts, TRADITIONAL);

/** 别的语言照旧叫 Radius：它的条目现在按类型名显示，类型名得是这个名字，不能是“连接”。 */
export const keepsRadius = (texts: LanguageTexts): LanguageTexts => ({
	...texts,
	catalogs: texts.catalogs.map(
		(catalog): Translation =>
			catalog.namespace === "pi.radius"
				? { ...catalog, messages: { ...catalog.messages, connectionTitle: "Radius" } }
				: catalog,
	),
});

function renamed(texts: LanguageTexts, { cloud, path, rewritten, about }: Words): LanguageTexts {
	const say = (text: string) => text.replaceAll(...path).replace(RADIUS, cloud);
	const { plugins } = texts.pluginTexts;
	return {
		...texts,
		catalogs: texts.catalogs.map((catalog): Translation => {
			const { namespace } = catalog;
			const own = Object.hasOwn(rewritten, namespace) ? rewritten[namespace as keyof Rewritten] : {};
			const messages = Object.entries(catalog.messages).map(([key, value]) => {
				if (typeof value === "string") return [key, say(value)];
				// 登录的句子由登录那边把名字传进来（“登录 Radius 失败。”），名字正好是它时换掉。
				if (namespace !== "pi.auth") return [key, value];
				const render = value as (...args: readonly unknown[]) => string;
				return [
					key,
					(...args: readonly unknown[]) => render(...args.map((arg) => (arg === "Radius" ? cloud : arg))),
				];
			});
			return { ...catalog, messages: { ...Object.fromEntries(messages), ...own } };
		}),
		pluginTexts: {
			...texts.pluginTexts,
			plugins: Object.fromEntries(
				Object.entries(plugins).map(([name, words]) => [
					name,
					{
						...words,
						...(words.title === undefined ? {} : { title: say(words.title) }),
						...(words.description === undefined
							? {}
							: { description: name === "pi.radius" ? about : say(words.description) }),
					},
				]),
			),
		},
	};
}
