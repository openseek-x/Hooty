// A checkpoint is a pointer to an enrolled identity, never an action, value,
// window, reason, snapshot, native handle or reusable decision.
const documentIssues = {
	documentIdentity:
		"不能将窗口对应的本地文件与原先的空白文稿核对一致。不会按标题或窗口顺序改选。",
	documentHierarchy: "无法完整核验文稿窗口的控件层级，已停止。",
	documentChildren: "无法核实文稿窗口中某个控件的子项数量或内容结构，已停止。",
	documentRole: "文稿窗口里有无法安全识别的控件角色或状态，已停止。",
	documentLayout: "文稿窗口包含简单编辑器范围之外的控件，已停止。",
	documentEditors: "不能确定窗口中恰好有一个多行编辑区，已停止。",
	documentReadOnly: "无法核实多行编辑区可写并能报告字符数，已停止。",
	documentLabel: "编辑区标签的格式不符合安全要求，已停止。",
	documentNotEmpty: "指定编辑区已不是空白，不能以填写操作覆盖。",
	documentValue: "无法核验编辑区的字符数或内容状态，已停止。",
};
export const documentIssue = (status: string) =>
	Object.hasOwn(documentIssues, status);
// A refusal never confers an app token. Keep failures before a grant
// distinct from failures of the authenticated inspect-only channel.
const beforeInspection = {
	auditBinding: "只读任务、应用或试用范围不匹配，未进入授权。",
	auditOriginalInstance: "原测试进程已退出、在前台或不能唯一核实，未进入授权。",
	auditFile: "无法核对原空白测试文件，未进入授权。",
	auditAuthority: "授权期间无法重新核实目标身份，未连接应用。",
};
const duringInspection = {
	auditAttachment: "只读连接未通过范围检查，已停止。",
	noWindow: "原进程没有返回窗口，无法核对原测试文稿。不会重新打开或另建文稿。",
	severalWindows: "原进程返回了多个窗口，未读取窗口内容或改选。",
	minimizedWindow: "唯一窗口处于最小化状态，未恢复或操作该窗口。",
	elementOwner: "无法核验窗口或控件所属进程，未返回界面结构。",
	zoomOwner: "无法确认缩放按钮属于原窗口，未返回界面结构。",
	editorOwner: "无法确认编辑区属于原窗口，未返回界面结构。",
	attributeDenied: "只读检查触及未获准的属性，已在读取前阻止。",
};
export type BeforeInspection = keyof typeof beforeInspection;
export const beforeInspectionIssue = (s: string): s is BeforeInspection =>
	Object.hasOwn(beforeInspection, s);
export const inspectionIssue = (s: string) =>
	Object.hasOwn(duringInspection, s);
const issues: Record<string, string> = {
	...beforeInspection,
	...duringInspection,
	...documentIssues,
	interfaceConfirmed:
		"目标应用的界面已显示这次操作成功。本次操作已结束；没有独立验证对方收到、远端发布或永久删除，不会重复操作。",
	actionDeclined: "你拒绝了这次变更，未执行该动作，不会重试。",
	actionNotVisible: "没有确认变更窗口可见，未执行该动作。",
	actionExpired: "变更确认已过期，未执行该动作。",
	confirmationExpired: "变更确认已过期，未执行该动作。",

	foreground:
		"目标应用正在前台，为避免干扰已停止。请切回其他应用后告诉我继续。",
	permissionRevoked: "应用授权已失效，连接已关闭。没有自动重新申请。",
	intent_required:
		"请根据任务指定内容类型；若任务指定了确切应用名，使用 named 并提供应用名。",
	catalog_changed: "应用身份或候选已变更，本次没有连接或操作目标。",
	instanceUnavailable:
		"已取得授权，但无法核实唯一运行实例。应用可能已经启动；未操作文稿，不会重新启动。请检查应用状态后告诉我继续。",
	windowBlocked:
		"已连接应用，但界面包含非普通窗口或不支持的窗口状态。请检查是否有文件选择框或弹窗，处理后再继续。未操作文稿。",
	windowsUnavailable:
		"已取得授权，但没有读到可核验的窗口列表。请检查应用是否就绪，未操作文稿，不会重新启动。",

	host_unavailable:
		"尚未连接可验证身份的 Hooty Computer 宿主，这一步未访问应用。请检查工作台启动和签名，不要给终端或 Node 授权。",
	connection_lost:
		"与应用的连接已断开，原授权已失效。请检查应用，处理好后告诉我继续。",
	stopped: "本轮电脑操作已结束。请先核对实际结果，不会自动重试。",
	invalid_text: "输入内容不符合本机格式或长度要求，未执行该操作。",
	needs_user: "这一步需要你本人处理。处理好后告诉我继续，我会重新检查界面。",
	missing_system_permission:
		"尚未确认 Mac 辅助功能权限。请在系统设置的隐私与安全性中检查对应的 Hooty 宿主，处理好后告诉我继续。",
	panel_not_visible:
		"未能确认 Hooty 的应用授权窗口已在当前桌面显示。未打开应用，请回到 Mac 后告诉我继续。",
	permission_unavailable:
		"本机授权服务没有返回有效结果，未启动目标应用。请检查本机授权服务。",
	declined: "你拒绝了这次访问，未打开应用。不会改用其他应用重试。",
	expired: "授权请求已过期，未继续操作。",
	locked: "Mac 当前无法进行交互。请解锁并回到本机后告诉我继续。",
	documentBound:
		"已经新建了文稿。本轮只允许在刚创建的编辑区填空一次并核对，不会重新搜索或改写其他窗口。已停止，请先在 Mac 上核对这份新文稿。",
	menuUnavailable:
		"当前应用没有可核验的新建空白文稿命令，或原窗口不能安全保留。没有执行新建。请检查目标界面，处理好后告诉我继续。",
	labelUnavailable:
		"应用没有返回可核验的控件标签，无法排除敏感字段。这一步未执行。请在 Mac 上检查或自行处理该界面，完成后告诉我继续。",
	sensitiveField:
		"当前界面含受保护的输入框。请在 Mac 上自行处理，离开该界面后告诉我继续。不要发送密码或验证码。",
	unsupported: "当前界面没有可安全执行的操作。请处理当前界面后告诉我继续。",
	unavailable: "无法读取当前应用的状态。请检查应用是否响应，处理后告诉我继续。",
	outOfScope: "无法确认目标应用身份，已停止访问。",
	unknown: "无法确认上一步是否已生效。请先核对实际结果，我不会自动重试。",
	interface_changed:
		"应用界面已改变，旧操作已取消。请确认当前界面，处理好后告诉我继续。",
	stale: "目标或界面已经改变，旧操作已失效。请确认当前界面后再继续。",
	busy: "目标正被其他操作使用，请稍后再继续。",
	ambiguous: "存在多个匹配项，无法安全确定目标。",
	not_found: "没有找到符合条件的目标。",
	needs_grant: "没有当前目标的有效授权。",
	no_checkpoint: "没有可以安全继续的检查点，请重新确认任务。",
};
export const blocks = (status: string) =>
	beforeInspectionIssue(status) ||
	inspectionIssue(status) ||
	documentIssue(status) ||
	[
		"actionDeclined",
		"actionNotVisible",
		"actionExpired",
		"confirmationExpired",
		"catalog_changed",
		"instanceUnavailable",
		"windowBlocked",
		"windowsUnavailable",
		"permissionRevoked",
		"foreground",
		"panel_not_visible",
		"connection_lost",
		"host_unavailable",
		"stopped",
		"interface_changed",
		"missing_system_permission",
		"permission_unavailable",
		"declined",
		"expired",
		"locked",
		"sensitiveField",
		"labelUnavailable",
		"menuUnavailable",
		"unsupported",
		"unavailable",
		"outOfScope",
		"unknown",
	].includes(status);
export const mayResume = (status: string) =>
	[
		"foreground",
		"panel_not_visible",
		"connection_lost",
		"needs_user",
		"interface_changed",
		"missing_system_permission",
		"locked",
		"sensitiveField",
		"labelUnavailable",
		"menuUnavailable",
		"unsupported",
		"unavailable",
		"ambiguous",
		"not_found",
	].includes(status);
export function explain(status: string) {
	return Object.hasOwn(issues, status) ? issues[status] : undefined;
}
