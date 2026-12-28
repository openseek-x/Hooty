// 仅供本机所有者页面订阅的浏览数据，和会话标签、工具分开。
import {
	bool,
	int,
	method,
	obj,
	type ParamsOf,
	Server,
	str,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import {
	BrowserData,
	type Browsers,
	LibraryKind,
	LibraryPage,
	LOCAL_BROWSER,
	ManageAction,
	TabId,
} from "./contract.ts";
import { browserPlugin } from "./plugin.ts";

export type BrowserScope = ParamsOf<typeof Browsers>;

/** 正文是打开抽屉时的快照。同一文档的输入和内容会改变，关闭时释放，下次重新读取。 */
export const DocumentText = browserPlugin.remote(
	"document-text",
	{
		version: 1,
		params: { ...LOCAL_BROWSER, tab: TabId, documentRev: int() },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { text: whileFollowed(str()) },
		methods: {},
	},
	{ linger: false },
);

/** 地址参数没有可选值，空串代表个人环境。命名环境由服务端按所有者校验。 */
const EnvironmentKey = str({ max: 36 });

/** SQLite 每次只返回一个有界页面及其翻页、记录开关状态。 */
export const SavedPages = browserPlugin.remote("saved-pages", {
	version: 1,
	params: {
		...LOCAL_BROWSER,
		environment: EnvironmentKey,
		kind: LibraryKind,
		query: str({ max: 200 }),
		offset: int({ min: 0 }),
	},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { page: whileFollowed(LibraryPage) },
	methods: {},
});

/** 只跟随当前可收藏的地址，同一地址在不同环境分别保存。 */
export const BookmarkState = browserPlugin.remote("bookmark-state", {
	version: 1,
	params: {
		...LOCAL_BROWSER,
		environment: EnvironmentKey,
		url: str({ max: 2048 }),
	},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { saved: whileFollowed(bool()) },
	methods: {},
});

/** 统计个人目录需要遍历文件，只在管理页持有这个对象。 */
export const BrowserStats = browserPlugin.remote("stats", {
	version: 1,
	params: LOCAL_BROWSER,
	hostAddress: () => Server(),
	admission: obj({}),
	state: { summary: whileFollowed(BrowserData) },
	methods: { refresh: method(), manage: method(obj({ action: ManageAction })) },
});
