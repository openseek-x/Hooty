import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, ComputerIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { ComputerTools, verbs } from "./contract.ts";
import { computer } from "./plugin.ts";

const m = computer.messages({
	en: {
		title: "Computer Use",
		note: "Requires a verified Mac host. Enabling tools does not grant access.",
		native: "Use Mac interfaces",
		status: "Check permission",
		request_user: "Ask owner",
	},
	"zh-Hans": {
		title: "操作电脑",
		note: "需要已验证的 Mac 宿主。启用工具不会授予应用权限。",
		native: "操作 Mac 界面",
		status: "检查权限",
		request_user: "请本人处理",
	},
});
// Settings only. No transcript cards, approval UI, menu commands or sidebar.
export default defineFacet((_host, self) => {
	self.contribute(Translations, m.translations);
	switchesPage(self, ComputerTools, {
		makeRow: CheckRow,
		title: m.message("title"),
		icon: ComputerIcon,
		switches: verbs,
		note: m.message("note"),
		hiddenLine: m.message("note"),
		labels: {
			native: { label: m.message("native") },
			status: { label: m.message("status") },
			request_user: { label: m.message("request_user") },
		},
	});
});
