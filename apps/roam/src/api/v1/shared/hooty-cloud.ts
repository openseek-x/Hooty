// Hooty 云：地址，和现在有哪些功能。界面和服务端都只看这一个文件；以后开放一项，改这里的一行。

/** 云端的功能。没有的那些，界面上不出现，也不为它们发请求。 */
export type HootyCloudFeature = "models" | "tools" | "machines" | "ports" | "sharing" | "backup";

/** 地址和功能（见文件开头）。 */
export const HOOTY_CLOUD: {
	/** 电脑上的程序连的地址。 */
	readonly gateway: string;
	/** 人用浏览器打开的账号站。 */
	readonly site: string;
	/** 国内验收网关和海外正式网关都不接收第三方 API 密钥。 */
	readonly isHooty: (gateway: string) => boolean;
	/** 默认站点保留本人远程访问。自建网关继续沿用原有能力。 */
	readonly supports: (feature: HootyCloudFeature, gateway: string) => boolean;
	readonly has: Record<HootyCloudFeature, boolean>;
} = {
	gateway: "https://gw.hooty.dev",
	site: "https://hooty.dev",
	isHooty(gateway) {
		return gateway === HOOTY_CLOUD.gateway || gateway === "https://gw.hooty.cn";
	},
	supports(feature, gateway) {
		if (HOOTY_CLOUD.isHooty(gateway) && (feature === "sharing" || feature === "tools")) return false;
		return HOOTY_CLOUD.has[feature];
	},
	has: {
		// 卖模型走单独的中转站，这一项以后也不开。
		models: false,
		// 云端工具：联网搜索和读网页。
		tools: true,
		// 在一台电脑里操作另一台。
		machines: true,
		// 给电脑上的端口一个网址。
		ports: false,
		// 发链接请别人进来。
		sharing: true,
		backup: false,
	},
};
