// Hooty 云：地址，和现在有哪些功能。界面和服务端都只看这一个文件；以后开放一项，改这里的一行。

/** 云端的功能。没有的那些，界面上不出现，也不为它们发请求。 */
export type HootyCloudFeature = "models" | "tools" | "machines" | "ports" | "machinePorts" | "sharing" | "backup";

/** 地址和功能（见文件开头）。 */
export const HOOTY_CLOUD: {
	/** 电脑上的程序连的地址。 */
	readonly gateway: string;
	/** 人用浏览器打开的账号站。 */
	readonly site: string;
	/** 国内验收网关和海外正式网关都不接收第三方 API 密钥。 */
	readonly isHooty: (gateway: string) => boolean;
	/** 仅国内验收网关限制共享和工具。具体工具由服务端按配置提供。 */
	readonly supports: (feature: HootyCloudFeature, gateway: string) => boolean;
	readonly has: Record<HootyCloudFeature, boolean>;
} = {
	gateway: "https://gw.hooty.dev",
	site: "https://hooty.dev",
	isHooty(gateway) {
		return gateway === HOOTY_CLOUD.gateway || gateway === "https://gw.hooty.cn";
	},
	supports(feature, gateway) {
		if (gateway === "https://gw.hooty.cn" && (feature === "sharing" || feature === "tools")) return false;
		return HOOTY_CLOUD.has[feature];
	},
	has: {
		// 卖模型走单独的中转站，这一项以后也不开。
		models: false,
		// 云端工具：发布链接，配置了搜索密钥时还可联网搜索和读网页。
		tools: true,
		// 在一台电脑里操作另一台。
		machines: true,
		// 给这台电脑上的端口一个网址，也能限时分享给别人。
		ports: true,
		// 给另一台机器（pi-env）上的端口网址。它自己管“公开”，没有密码、期限和撤销，所以先不开。
		machinePorts: false,
		// 发链接请别人进来。
		sharing: true,
		backup: false,
	},
};
