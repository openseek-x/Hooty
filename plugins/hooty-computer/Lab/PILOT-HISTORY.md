# Computer Use · P 至 N12 历史试验记录

以下内容仅解释历史验证、素材和局限，**不是当前产品或授权指南**。N13 起旧 Web 主人页、应用列表、卡片、预览命令和专用按钮均已移除。专用动作只在回归测试的临时副本启用。当前工具、权限和验证范围以 [插件 README](../README.md) 为准。

## N12e 隔离验收 · 复用 `native.mfxtec8c`

- `test/native-trial.ts` 用脚本模型和真实 Pi Worker，分多次模型请求执行发现、审批和操作。`surface-preview`、`native-preview` 都实点通过：初始无应用选择列表，只有目标和理由，待批停止、允许后继续、跨轮复用不覆盖、撤权后重新申请、拒绝后终止。脚本只用于演练，不向外部模型发送数据。另有自动测试检查第二候选匹配、多个匹配不猜、无权不启动、重复操作及身份替换。
- 另做了两项**经临时转接的选应用验证**。本会话 AI 根据任务和相同顺序的候选名称、短期引用分别选择离线编辑器（写两行）和随机表单（勾选且不提交），并说明用途。隔离测试端模拟主人决定。允许分支中，固定测试动作经签名宿主分别返回 `verified:textArea` 和 `verified:checkBox`，随后撤权；拒绝分支未启动。两段执行共 186 次采样未检测到应用切换、指针位置或剪贴板变更计数变化。这不是正式工作台的自由自然语言端到端验收。
- 最终回归：`verify` 的 Swift 50/50、AppKit 20/20、插件 43/43、单窗图检查通过；`native-test` 8/8、`native-ax-test` 9/9（229 次采样无上述变化）、`surface-test` 8/8、`vision-test` 7/7、`apps-test` 6/6。验收日志位于 `.artifacts/n12e/` 下的 `ui-surface-turns-2.log`、`ui-native-turns.log`、`decision.log`、`selected-1.log` 和 `reg-*.log`。
- 安装包元数据原型 `InstalledCandidate` 按名称在 `/Applications` 和 `/System/Applications` 定向检查，不扫描全盘。校验身份、签名、文件及已签元数据，排除自身、系统审批和声明处理网页协议的应用等。仅对原测试范围内系统文本编辑器实测签名元数据，不启动、不读文稿。没有将此原型作为可执行目标接入 Worker，不能据此认定所有不适合的应用都已排除。

## N12d 早期真机验收 · `native.mfxtec8c`（当时的手动授权 UI 已替换）

- 跨进程链路：临时 Pi 服务 → 真实 Worker（脚本模型）→ `native` → 0.4.0 版 `Hooty Native Pilot` → 公开 AX。宿主 CDHash 为 `6a699d431dadb57149118487a256690ba16201cf`。系统授权后，两个目标的预检都从 `missingSystemPermission` 变成 `appGrantRequired`；应用仍须分别允许。
- `native-test` 8/8，`native-ax-test` 首轮 9/9（含故障与隔离测试）。运行时发现两个应用及其窗口，按操作能力查找唯一可填写字段。单行框、多行框分别写入中文、Emoji 和组合字符，逐字节回读，拒绝重放；下一轮设置复选框并重新观察验证。421 次采样未检测到应用切换、鼠标位置或剪贴板计数变化；未读取其他应用内部键盘焦点。
- `native-preview` 主人界面实点：逐个允许、后台打开、查看控件、勾选、试填、刷新状态并撤销。已占用的输入框不再提供填写按钮。服务和测试程序均已退出。此项为本机手动操作入口，不等同于自然语言模型验收。
- 回归：`verify` 的 Swift 47/47、AppKit 20/20、插件 31/31；`surface-test` 8/8、`vision-test` 7/7、`apps-test` 6/6。锁屏时旧截图检查曾返回 ScreenCaptureKit -3811，解锁后复测通过。日志在 `.artifacts/native.mfxtec8c/` 下的 `n12d-postgrant.log`、`n12d-ax-1.log`、`n12d-ui.log` 与 `regression-*.log`。

## N11 · 发现应用、后台启动与 Boop 跨进程读写

**真机试点通过**：0.3.2 版 `Hooty App Pilot` 已在独立的 Boop 离线副本上通过 `apps-ax-test` 6/6（含故障注入）。模型使用脚本，Worker、进程、原生窗口和 AX 操作均为真实调用。可以直接复用已验收的签名包，不要为运行测试重复构建。

`cd plugins/hooty-computer` 后运行。与之前的 `Hooty Computer Pilot` 是**不同的签名身份和授权**。此阶段只构建独立试点，不改变工作台、系统已有应用或其权限。

| 命令 | 范围 |
| --- | --- |
| `./plugin.sh apps-local-test` | 在一次性本地副本内用实际 `BoopEditor.swift` 和公开 AX 接口仅操作自身，核验空白、冲突、Unicode、旧凭据和等长手改拒绝。不需要辅助功能权限；不能替代跨进程验收。首次需下载校验过的开源源码。 |
| `./plugin.sh apps-build` | 首次从 GitHub codeload 获取三份校验过的开源源码，构建两份独立的 `.app` 到 `.artifacts/apps.*`，不安装、不启动。重新构建会变更 ad hoc 签名。 |
| `./plugin.sh apps-test` | 隔离 Pi 服务和真实 Worker，以脚本模型在应用授权前后验证发现、启动、跨轮复用、第二连接拒绝与撤销。只启动测试副本，不使用 AX 读写；若无系统权限，还检验读取被拒绝。 |
| `./plugin.sh apps-ax-test` | 仅在本人同意并为本次的 **Hooty App Pilot** 开启辅助功能后运行。验证单一文本区与一次性试写、精确回读、禁止重放。不需要录屏、终端或 Node 授权。 |


### 支持范围

- `discover({app})` **先检查所选应用自己的授权**。只在固定位置检查单个应用，不遍历安装列表、近期文件或其他应用窗口。不返回路径、PID、签名细节或窗口标题。只有 `boop-lab`、`boop`、`textedit` 三个目录 ID，不接受模型填写的命令、路径、链接、参数或原生标识。
- `boop` 指标准位置安装的 Boop（校验标识和开发者团队），`textedit` 指 Apple 签名的系统文本编辑。二者最多返回安装和身份检查结果，**不能启动或读取**。不承认改名、替换、符号链接或有多个候选的目标。`not_found` 仅表示在指定位置没有找到，不推断整台电脑的情况。
- `boop-lab` 指独立测试构建，不能当作本人使用的 Boop。授权后明确调用 `launch({app:"boop-lab"})`，用 Launch Services 的非激活配置启动。发现不会隐式启动，无法验证时不切前台、不附着既有进程。校验签名中的代码哈希、文件身份、进程路径、PID、启动时间以及唯一性；后续调用复核同一进程。只有此专用配置支持这四个应用工具，不复用旧文稿授权或截图链路。
- `editor({app:"boop-lab"})` 另需系统 AX。只接受一个已核验窗口里 `AXScrollArea` 下唯一的 `AXTextArea`。限 80 个节点、9 层，拒绝脚本选择框、未知或安全控件。只允许返回空白或与本次写入逐字节一致的内容；不把用户改动的内容返回给模型。`fill({app:"boop-lab",snapshot,text})` 只对空白编辑器允许一次，最多 1024 UTF-8 字节；派发前再核验进程、窗口、控件、空白状态和 30 秒凭据。写后精确回读，失败不重发。没有保存、覆盖、执行脚本、外发、模拟按键或任意控件调用入口。

### 独立第三方构建与边界

`Lab/build-boop.py` 使用 [Boop 1.4.0](https://github.com/IvanMathy/Boop/tree/2c30ad5db8a23d0e7ce5624a19d898fc8cd72305) 和其锁定的 [SavannaKit](https://github.com/IvanMathy/savannakit/tree/bb51ee074152a7361e7085d10723f699c79fe673)、[Fuse](https://github.com/IvanMathy/fuse-swift/tree/acb9a2ec2789ce1dcca4d01872a20da801e7ac55)（均 MIT，许可证随本地副本保存）。保留上游编辑器、主窗口和 AX 实现，没有给目标加控制管道。独立 ID `local.hooty.BoopOffline`，只启用 App Sandbox，不授予网络和用户文件权限。移除启动更新检查、个人脚本加载、系统服务注册，不打包脚本和品牌图标。这是对真实开源编辑器的隔离适配，**不是官方发行包或个人环境兼容性验收**。

授权只在独立单主人服务内存中有效。私有中继验证签名宿主，但上游调用方尚非生产可信主体；不要把此试点扩展到个人应用读写。`./plugin.sh verify` 不联网，不包含 `apps-*` 测试。

### 原生适配与延时回归

- `AXRuler` 只能是与编辑器同属唯一滚动区的无子节点行号标尺，不读取它的值。SavannaKit 未提供 `AXEnabled` 时，必须同时满足属性列表未声明、读取明确返回 `attributeUnsupported`、存在该标尺和必要文本属性且 `AXValue` 可写。显式禁用、读取故障、嵌套控件和跨窗口引用仍拒绝。
- `apps.QUwn8z` 曾通过单次写入和即时回读，但稍后再取编辑器被拒绝。延时自检复现了 macOS 绿色缩放按钮的菜单子树变化。0.3.2 版通过窗口 `AXZoomButton` 属性、直接父节点、角色、子角色、归属窗口和原按钮身份确认该按钮，不进入它的系统菜单。仍检查编辑区和工具栏，普通按钮下的嵌套控件仍拒绝。
- `apps-local-test` 的临时自检副本只允许访问 `getpid()`，检查代码不链接进最终 Boop 目标。首次观察后 600ms、写前 500ms、写后 600ms 的延时复核在修正前失败，修正后连续三次通过。真实 Worker 验收保留两次 600ms 跨轮间隔。

### 0.3.2 真机记录 · `apps.nfCfMm`

1. `verify`：Swift 44/44、AppKit 20/20、插件 21/21；`vision-test` 7/7；授权前 `apps-test` 6/6。另在临时主人页面实点独立授权、安装检查、后台启动和撤权。未启动个人安装版应用。
2. 本人开启辅助功能，预检为 `appGrantRequired`。独立应用授权后，Worker 发现并后台启动测试副本，重复请求复用原进程；第二连接及其他对话不能操作该实例。重新观察后旧快照失效。多行中文、Emoji、组合字符一次写入，写后逐字节核验，再次跨轮回读仍一致。拒绝重放，非空编辑器不再发放填写凭据。撤权后再次发现需重新授权，测试程序全部退出。
3. `apps-ax-test` 首轮读写通过，但 216 次采样中检测到指针位置变化，不能判定干扰来源，保留 `.artifacts/apps.nfCfMm/n11e-ax-first.log`（5/6）。另起空白副本独立复测，`.artifacts/apps.nfCfMm/n11e-ax-quiet.log` **6/6**（含故障注入），208 次采样未检测到应用激活、指针位置或剪贴板计数变化。不读取其他应用的内部键盘焦点。

## 独立 Pilot：两个窗口、一个文本框和一个离线按钮

在本目录运行，无需启动浏览器插件或改动开发工作台。已存在 `.artifacts/current-pilot.path` 时，测试**沿用**它指向的签名包，不会自动重签。修改 Swift 后才显式运行 `./plugin.sh pilot-build` 构建到一个新的目录，ad hoc 签名变化可能需要本人重新授权。不要把调试签名当成发行身份。

| 入口 | 实际执行范围 |
| --- | --- |
| `./plugin.sh pilot-test` | 无权限测试：双向验签、拒绝错误目标、真实 Worker 联调、跨轮停止与撤权。宿主内部的 AppKit 文本框和 `NSButton`，不是 AX 输入。 |
| `./plugin.sh pilot-ax-test` | 仅在本人同意后运行。使用同一套 Worker 测试，通过系统 AX 访问独立的临时测试应用；测试代码只批准固定离线样例。没有权限时不能通过。 |

观察只支持 `draft-a` / `draft-b`，控件为 `body` 和 `submit`。`act` 需要同一次观察发出的快照，`{kind:"click",ref:"submit"}` 与 `submit` 共用一次性敏感确认。点击后必须回读原文不变、回执只加一；若目标变化或结果未知，不重试。演练和真机都不接触个人应用。单个 Pilot 实例仅服务一个测试对话，停止后原对话下一轮复用授权，撤权销毁实例。没有授权时不会自动降级为可写沙盒。

`Lab/WatchPilot.swift` 是测试专用的干扰监测，不随宿主交付。验收窗口内约每 10 ms 检查鼠标位置和剪贴板变更计数，监测应用激活切换，仅输出变化标记和样本数。不会读取其他应用的文稿、标题、按键或剪贴板内容。测试期间人为切换应用或移动鼠标也会使 AX 无干扰判定不通过；未发现应用切换不代表已证明某个外部应用的键盘焦点始终不变。

## N08 · 控件树和窗口管理

在 `plugins/hooty-computer/` 中，`./plugin.sh tree-build` 只替换 `.artifacts/current-tree.path` 指针，不替换上一阶段的 `.artifacts/current-pilot.path`。`tree-test` 是签名宿主内演练；`tree-ax-test` 是另需本人系统授权的跨进程测试。两条命令都会使用真实的隔离 Pi Worker 和固定测试数据。控件树和调整窗口的入口在 Worker 工具，不是常驻桌面控制面板。

- `windows({})` 在有应用授权后列举随附应用的窗口，只给出引用、宽高（点）、最小化和能否调整大小。首次调用会在后台启动临时测试应用，不返回窗口标题、正文或写入凭据，并使上次观察失效。老版本 Pilot 及单文稿沙盒不支持此工具，不能据此猜测窗口。
- `observe({target:"draft-a"})` 选中后台操作目标，不切前台。返回 `window` 和按前序排列的 `tree`，每个节点的 `parent` 是父节点在数组中的下标，根为 -1。`ref` 仅由已审查的应用适配器赋予；节点下标、AX 原始属性、路径、坐标或 PID 都不能作为动作参数。正文仍只从选定窗口的允许字段读取，不属于控件树。
- `act({snapshot,action:{kind:"resize",preset:"wide"}})` 只改宽度（`wide` 540 点，`compact` 380 点），保持高度。动作后回读尺寸、正文、结构和回执。每次使用新的快照，不自动重复。最小化或不可调整的窗口不具备此能力，不主动恢复、前置、关闭或移动窗口。
- `NativeTree.swift` 通用层能识别 18 类角色，根深度 0，最多深度 8、64 节点；拒绝循环、未知角色、安全输入、嵌套窗口和重复绑定。`NativeWindow.swift` 处理去歧义、窗口状态和预设宽度。识别角色不等于已支持其操作；当前仅对测试应用的 `body` 和 `submit` 赋予交互引用。`host/native.ts` 对原生返回的窗口和树再做字段及结构检查。批准覆盖后仍复核目标尺寸、树和原文。


**N08 跨进程实测通过**：`pilot.O8smEk` 经本人授权后，`./plugin.sh tree-ax-test` 5/5（含一项启动故障注入）。真实 AX 枚举窗口与控件树、A 宽度 380 → 540 → 380 点、B 尺寸及正文未变；停止、撤权与覆盖回归通过。前两轮检测到鼠标移动，不能归因。最终测试在鼠标静止 1.5 秒后开始，在 Worker 操作阶段的 93 次采样中，未检测到应用切换、鼠标位置或剪贴板计数变化。没有读取外部应用内部焦点。日志：`.artifacts/pilot.O8smEk/n08-ax-quiet.log`。

`Desk` 对新 AX 连接的首次只读清单及首次绑定的 `stale` 最多延时 150 ms 复核一次，限同一个连接、同一执行和目标，停止或撤权即放弃。后续绑定或派发失败不能借此重试。测试监测器的 `--quiet-start` 只影响独立 AX 验收，最多等待 8 秒；不在正常操作中要求用户停止移动鼠标，也不丢弃操作开始后的变化。

## N09 · 后台单选、复选与滚动

`./plugin.sh interaction-build` 构建单独的签名宿主，路径写入 `.artifacts/current-interaction.path`。不替换旧版 `current-tree.path` 或 `current-pilot.path`。`./plugin.sh interaction-test` 在签名宿主的隐藏控件中验证；`./plugin.sh interaction-ax-test` 使用独立的测试应用，须本人为新版宿主批准辅助功能。首次授权用 `open -R "$(cat .artifacts/current-interaction.path)"` 定位对应版本。旧的同名临时授权不能复用；测试后可由本人撤销。

`observe` 在支持的窗口返回 `interaction: {selection, checked, page, pages}`。只有出现对应控件引用时才允许下列 `act` 动作，每次尝试都需要重新观察取得单次快照：

| 动作 | 范围及验证 |
| --- | --- |
| `{kind:"select",ref:"priority"}` 或 `ref:"normal"` | 两个 `NSButton` 单选项。只接受唯一选中；不等于选择任意文本或列表项。 |
| `{kind:"check",ref:"flag",checked:true}` 或 `false` | 指定目标状态，不提供无条件翻转。重复选择与勾选返回 `unchanged`，不派发。 |
| `{kind:"scroll",ref:"pages",direction:"down"}` 或 `"up"` | 对绑定滚动条执行一次语义翻页；`page` 从 0 开始，范围 0–4。在边界返回 `boundary`，不派发。 |

`InteractionPanel.swift` 是测试程序自己的 AppKit 单选与复选按钮、NSScrollView 和分页 NSScroller。翻页的回读根据实际 `NSClipView.bounds` 与文档高度计算，不是输入计数器。跨进程驱动只调用控件声明支持的 AXPress、AXIncrement、AXDecrement；不支持时拒绝，无模拟滚轮、键盘、全局点击或切前台兜底。状态包含在快照和敏感操作确认中。只有期望的单项变化、原文、窗口、其他控件和回执全部匹配才报告成功。本次试点并不意味着任意应用的滚动条均具备相同语义。

本地验证：Swift 34/34，插件测试 16/16，AppKit 文稿回读 20/20，签名宿主演练 5/5，上一版树协议演练 5/5。已验证真实视口依次移动 90、180、270、360 点再返回，半页、超界、重复动作和过期引用不会派发。

**N09 跨进程实测通过**：本人授权 `pilot.w4OOrC` 后，`./plugin.sh interaction-ax-test` 首轮 5/5（含一项启动故障注入）。真实 Worker 通过签名宿主和公开 AX 操作独立测试应用：A 选中「优先」、勾选「标记」，翻页 0→1→2→1；重复请求、边界和旧引用被拦截。B 保持原样，A 的选项、勾选和页码随后还原。窗口尺寸、停止、撤权和覆盖确认回归通过。190 次采样未检测到应用切换、鼠标位置或剪贴板计数变化，未读取外部应用内部键盘焦点。日志：`.artifacts/pilot.w4OOrC/n09-ax-first.log`。

## N10 · 单窗口脱敏图与控件对齐

`./plugin.sh vision-build` 构建独立签名宿主，指针为 `.artifacts/current-vision.path`。`./plugin.sh vision-test` 在隔离的 Pi Worker 与隐藏 AppKit 文稿上演练传图。`./plugin.sh vision-ax-test` 验证实际 AX 几何和单窗截图；需要本人把该版本的宿主加入辅助功能，不需要给任何程序授予整机录屏权限。可用 `open -R "$(cat .artifacts/current-vision.path)"` 定位。`vision-preview` / `vision-ax-preview` 启动对应的独立文稿面板，图片从 Worker 的 `capture` 工具请求。

- 单独调用 `capture({snapshot})` 消费最近一次 `observe` 的快照。普通观察、窗口清单和写入不自动截图。成功只返回脱敏 `image`、目标及尺寸和 `boxes`，不重复返回正文，不返回新凭据。控件框通过 `ref` 关联到该次观察的树，原点是窗口左上角，单位为输出像素，不能作任意坐标点击。`observe` **仍可读取已授权的非安全文稿文字**，遮挡承诺针对图片。
- 跨进程测试使用**配合式取图**。签名宿主创建内嵌测试应用的专用子进程，核验启动时间、父子关系、包与可执行文件。子进程只通过继承管道接收一次性随机标记及两个固定目标之一。它从 `SCShareableContent.currentProcess` 选择自身唯一的窗口号，用 `desktopIndependentWindow` 获取该窗口，不枚举其他应用，不抓取显示器、子窗口、鼠标、声音或麦克风。隐藏演练使用 AppKit 视图渲染，不是截屏失败时的回退。此方案**不证明对未适配第三方应用的截图能力**。
- 宿主在取图前后复核状态，读取同一批 AX 元素的窗口相对几何，与 AppKit 渲染区域按引用核对。进程、视图结构、控件状态或窗口尺寸发生变化，附属弹窗、安全输入、编辑中、控件不明、过期、撤权、迟到等都不能交付图片。窗口初现期间只等待窗口服务的尺寸元数据精确一致，不重试实际截图。
- 在测试应用进程内部，从空白画布开始，仅复制已审查的五个固定非编辑控件：两个单选按钮、复选框、滚动条、离线提交按钮。正文框整块遮挡，窗口标题与其它区域不复制。宿主侧再验证 PNG 尺寸、像素遮挡与区域边界，重新编码去除元数据。未脱敏图不进管道或日志。**允许返回的遮挡图和模型调用结果仍可能保存在会话历史中**。测试只使用合成数据。

**N10 跨进程实测通过**：本人授权 `pilot.Vns6Xo` 后，`./plugin.sh vision-ax-test` 先通过 6/6，增加异常路径后通过 7/7（含启动故障注入和传输途中失效测试）。真实 Pi Worker 通过签名宿主和跨进程 AX，分别在 A 宽 540 点、A 恢复 380 点并写入测试文字、B 宽 380 点时显式取图，六个控件引用均经复核。`test/delivered-frame.ts` 在脚本模型的下一次请求中检查实际图片块，核验三幅 PNG 的标题和共 30,100 个正文框像素均被遮挡。Code Mode 用 `image(result.image)` 输出图片，返回文字时只选取元数据。B 正文保持为空、回执为 0，A 的离线提交取消一次、批准后只计一次。

接收端以单调时钟限制取图和传输时间，拒绝畸形几何、角色错配、CRC 错误、非 RGB8、超限解压或遮挡不完整的帧。测试在截到真实图片后、交付前分别注入停止、撤权、切换窗口和超期，均未交付图片；坏管道模拟失败后本轮失效。旧快照不能再次截图或写入。`./plugin.sh verify`：Swift 37/37、AppKit 20/20、插件 19/19；另测签名演练 7/7，旧树和交互协议各 5 项适用测试通过。`./check.sh image` 在重叠窗口上实测遮挡、状态变化及拒绝条件，并要求出现完整结束标记，避免 AppKit 提前退出时误判成功。

早期三轮分别遇到 A 初态断言失败、鼠标移动、一次取图被拒；没有放宽检查或自动重发。新增只含拒绝类别的诊断，独立调时试验四组共 12 次截图成功，尚不能断言偶发拒绝已根除。随后两次完整通过的 Worker 测试分别采样 214、210 次，未检测到应用切换、鼠标位置或剪贴板计数变化；没有读取其他应用内部焦点。记录：`.artifacts/pilot.Vns6Xo/n10-ax-traced.log`、`.artifacts/pilot.Vns6Xo/n10-ax-final.log`。

## 本机交互：用户直接工作，停止的是 AI 当前执行

- **不设接管或交还。** [Peekaboo Mac 菜单栏](https://github.com/steipete/Peekaboo/blob/dc7e3b2329086d95baf5d789b2a87b72838e0589/Apps/Mac/Peekaboo/Features/StatusBar/StatusBarComponents/StatusBarHeader.swift#L36-L50) 在执行时显示停止。[取消逻辑](https://github.com/steipete/Peekaboo/blob/dc7e3b2329086d95baf5d789b2a87b72838e0589/Apps/Mac/Peekaboo/Core/PeekabooAgent.swift#L329-L345) 清理旧队列。Hooty 停止本轮读写，丢弃迟到结果，保留应用授权。用户需要自己操作时也结束本轮，之后直接发新消息。
- **冲突按目标处理。** [Orca](https://github.com/stablyai/orca/blob/a02f123767c2e34c91d5f32ff081e37546a9b606/src/cli/skills/guides/orca-computer-use.md#L101-L107) 优先操作语义控件；[Cua Driver](https://github.com/trycua/cua/blob/e512674dbe2b8008bb977523cd030dd066f575b8/libs/cua-driver/docs/native-window-sdk-migration.md#L55-L69) 明确不自动切前台，旧引用须在原窗口重新解析。沙盒允许直接手改；旧快照、待确认的覆盖或提交立即失效。无关会话的修改不影响当前目标。
- **不把远程查看器当成本机操作模型。** [OpenClaw Desktop](https://github.com/openclaw/openclaw/blob/2cb0c16e7adcc24d73da134c146b3801d9eaea7f/docs/nodes/computer-use.md#L20-L26) 有只读与可输入切换。本机用户已能直接操作应用，不需要查看器。旧验收包的「我来接管」仅是测试停止信号的按钮，不是产品流程。

## 进度与证据

- [x] 独立 Swift Package、检查脚本、受限的 Cua 验证环境。
- [x] Cua Driver 0.86.0 原生 ABI 调用、签名校验、缺少清单时拒绝启动、受限会话启停。只开放 `start_session` / `end_session`，不读取桌面。未验证该驱动的输入行为。
- [x] 三层授权核心：系统状态、按应用授权、单次敏感操作确认。测试宿主固定为单个本机主人，许可保存在内存，同一应用不因新任务或窗口重复询问。由测试侧栏展示确认内容；模拟提交仅计数。
- [x] 窗口身份、快照消费、并发互斥、停止、拒绝过期操作、回读和故障处理。24 项 Swift Testing 用例通过。
- [x] 独立 AppKit 进程内验证：两个同标题隐藏窗口，20/20 次文本精确回读；中文、emoji、Unicode 组合序列和前后空格保持原样；旁边的文本框未变化；人工改值后旧操作被拒绝。此路径用 `stringValue` 写入、`accessibilityValue()` 读取。实验中直接设置控件的辅助功能值未改变文本，回读正确报告不匹配。这不是跨进程测试。
- [x] 纯 Swift 公共 AX API 参考驱动、独立验收包、主程序和内嵌测试程序 ad hoc 签名校验通过。
- [x] 2026-12-26 本机 macOS 27.2.1：本人授权测试宿主后，Swift AX 跨进程读取两个同名窗口，仅向第一个写入 `中文测试 🦉` 并精确回读，第二个保留原值，状态 `verified_two_windows`。同机命令行状态检查仍为 `not granted`。这次未使用 Cua 执行输入。
- [x] 重新构建临时签名包并由本人授权。实际 AX 读取遇到 `NSSecureTextField` 时在读取值之前拒绝。人为延迟真实 AX 读取的返回，停止后结果被丢弃；本人点击「我来接管」后，排队中的测试写入被拒绝。
- [x] 首轮跨进程连续写入 20/20，第二窗口不变，未检测到焦点或剪贴板计数变化。每轮耗时 P50 19 ms、P95 27 ms。观测到鼠标移动，不能归因，整轮为部分通过。
- [x] 第二轮写入 20/20，P50 18 ms、P95 22 ms，其余检查再次通过，仍检测到鼠标位置变化。本人确认此前有手动移动鼠标。
- [x] 2026-12-26 16:41:33，第三轮保持鼠标静止复测，`suite_passed`。20/20 写入匹配，对照窗口未变，P50 23 ms、P95 30 ms。未检测到鼠标位置、焦点或剪贴板计数变化；安全输入框、接管和迟到结果检查均通过。三轮累计写入 60/60，完整无干扰验收以第三轮为准。
- [x] ScreenCaptureKit 本机同进程双窗口重叠测试：单窗口过滤，分别验证 128×80 图片，去掉 3px 边缘后逐像素检查主色；加入安全输入框后拒绝捕获。没有全屏、屏幕区域裁剪或第三方应用窗口截图。
- [ ] 对照验证 Cua 的单窗口行为、后台干扰、数据处理和撤销；第三方应用的截图隔离须另行验收。
- [x] 独立插件清单、开关协议、`host/desk.ts` 与 `Sources/ComputerBridge/`。提交只计数。
- [x] 主人登录和本机来源验证、Worker 生命周期、工具开关、侧栏与操作记录。独立预览已实测授权、写入、提交确认、停止、切换、手改、待确认时撤销。存在其他有角色的用户时保守拒绝，并撤销既有授权。
- [x] 原生只读预检和确定性目标选择规则。命令行即使具备系统权限，也不能据此启用跨进程能力。
- [x] Pilot 自签名本机通道、签名宿主内的双窗口和语义按钮、Worker 与预览页联调。`pilot-test` 3/3：包含缺权限拒绝、切换文稿、撤权和单次确认。未授权时没有进入 AX 读写。
- [x] N05 本人授权后 `pilot.qOX1xW` 通过真实 Pi Worker → Pilot → 独立测试 App 的 AXValue 和 AXPress 测试。取消后 A 回执为 0，确认后为 1；A 原文精确回读，B 仍为空且回执 0。76 个样本未检测到应用切换、鼠标移动或剪贴板计数变化。没有检查其他应用内部的输入焦点。证据：`.artifacts/pilot.qOX1xW/ax-second.log`。
- [x] N06 / N07 同一签名包在 AX 模式下另测 2/2：待批时停止、跨轮复用授权、撤权时待批失效、重新授权后旧执行仍拒绝；切换文稿使覆盖失效、新确认只覆盖 A，B 原样。证据：`.artifacts/pilot.qOX1xW/ax-lifecycle.log`。
- [ ] 真实第三方应用适配、正式工作台联调、跨插件安全验证及发行签名。

- `Sources/ComputerCore/Driver.swift`：目标、操作、驱动协议、单次派发许可。允许列表只有测试应用的两个固定窗口；没有可根据模型输入添加应用的接口。
- `Sources/ComputerCore/Authorization.swift`：应用许可、敏感操作预览和 60 秒内有效的一次确认。确认绑定原始文稿、收件人和本次执行。批准只能由本人在本机作出，**不得注册为模型工具**。
- `Sources/ComputerCore/DesktopHost.swift`：单写者、30 秒快照、状态复核、拒绝旧请求。执行句柄是内部实现，不是用户要多点一次的任务授权。停止撤销待发许可；已经通过最后派发检查的输入可能仍完成。未验证或结果不明时不重发。AXPress 允许有限次数的只读等待，绝不重发动作。
- `Sources/ComputerCore/AXFixtureDriver.swift`：只接受固定的测试程序，检查包路径、可执行文件、进程启动时间、窗口及文本框身份。通过 AXValue 读取和替换；仅配对测试窗口可对唯一的离线按钮执行 AXPress。没有模拟键盘或前台兜底。身份检查仅适用于本地试验，发行前需验证目标签名和调用方身份。
- `Sources/ComputerCore/CaptureGuard.swift`：一次性截图许可。图片交付前后校验进程、窗口、视图版本、撤销状态。`Sources/ComputerLab/ImageSmoke.swift` 只能截取自己创建的空白单色窗口，画面不落盘。视图版本变化测试使用可控替身；尚无跨进程的实时安全控件识别保证。
- `Sources/ComputerLab/`、`Sources/ComputerFixture/`：机器状态检查、进程内验证和可选双窗口验收。`Tests/ComputerCoreTests/` 使用可控驱动模拟并发和失败，不需要系统权限。

## 驱动选择

暂不锁死生产驱动。以 Swift AX 做最小对照，Cua 保持在 `Lab/cua/`，不加入 Hooty 发行依赖。探针只用 `createConfigured` 和 `Bounded`，不通过默认构造器连接或唤起已装的服务。固定 npm 版本，脚本禁用安装钩子，核验原生库签名及团队标识。主 SDK 标注 MIT，Darwin 原生包为 MIT AND MPL-2.0；若将来分发需核对 `node-runtime-NOTICE.md`、源码可得性和第三方依赖。不能把“SDK 能加载”当成“可以安全操作用户应用”。
