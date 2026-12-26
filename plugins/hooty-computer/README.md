# Computer Use

`hooty.computer` 是独立的 Mac 原生界面插件。**N13 仍在隔离试验，不是日常工作台上的整机控制功能。** 交互按任务和实际界面设计，不要求用户添加应用、挑安装类型或在对话中批准。执行使用 macOS 公开辅助功能 API（AX），不借助浏览器、全局键鼠或每应用一份脚本。

## 当前能做什么

- 模型可从最少的候选信息自行选定目标。**发现不启动应用、不读窗口、不请求权限。** 只有实际使用目标时才由签名宿主请求必要权限。没有会话授权卡、专用侧栏、接管或停止按钮，也没有 Web 批准接口。`web.tsx` 仅提供工具开关；开关不是应用授权。宿主通用的生成取消机制未改动。
- 获准后后台打开测试应用，按窗口和实时控件的角色、可用动作、必要标签和状态来找目标。可单次填写空白单行/多行输入框，或把明确的布尔复选框设为所需状态。动作前复查，动作后读回，无法验证不报告成功。
- 不可靠就停止。对话中应说明哪一步受阻、哪些步骤已核实、哪些未执行、本人需要做什么。处理好并确认后，重新观察再继续。不要把密码、验证码或系统授权转交给模型。授权弹窗本身可能请求注意或改变焦点；执行目标不能借此切到前台。

**真实边界：** 通用的是界面操作逻辑，不是应用覆盖面。现有签名宿主只接入两个签名中封存的离线沙盒目标（随机布局表单、基于 Boop 的离线编辑器）。宿主知道目标身份，AX 执行器不通过应用名、标题、坐标或预设控件 ID 选择动作。未接入可信宿主时 `native` 明确返回 `host_unavailable`。不把用户的个人应用、现有文稿或账号当作测试对象。

## 谁可以弹窗

| 场景 | 真实机制与限制 |
| --- | --- |
| 缺少系统辅助功能权限 | 已验签的 **Hooty Consent Pilot 0.5.1** 通过 `AXIsProcessTrustedWithOptions` 和 `kAXTrustedCheckOptionPrompt` 发起异步请求。即时返回的是当前状态，不是用户选择。由 macOS 决定是否提示、是否需到「系统设置 → 隐私与安全性 → 辅助功能」操作。不能保证再次弹出，不把超时说成拒绝。 |
| 本机 macOS 27.2.1 | 没有按目标请求 AX 的新接口。系统许可可能覆盖整台电脑，不能强迫系统再为每个目标显示一次隐私弹窗。仅有全局许可时，还要显示明确标注「Hooty 应用授权 · 隔离测试」的 AppKit 原生窗口，由本人允许或拒绝；它不是系统隐私提示。 |
| macOS 27.3 及以后 | 本机 27.3 SDK 的 `HIServices/AXUIElement.h` 提供 `kAXTrustedCheckOptionTargetBundleIdentifier` 及 `kAXTrustedCheckTargetAllApplications`。优先按需请求指定目标；只有目标限定系统许可时不重复弹 Hooty 确认。运行时分支已经编译并模拟状态，尚未在支持该 API 的系统上实点。 |
| 敏感操作 | 目标是对发送、发布、删除、覆盖等具体动作另做单次确认，绑定对象及变更内容，不增加任务或窗口授权层。**通用试点尚不开放这些动作**。旧固定样本中的模拟提交不代表已支持真实敏感操作。 |

新版系统等待上限约 45 秒，原生应用确认约 75 秒，没有默认允许键。0.5.1 用不主动激活宿主的 `NSPanel` 代替 `NSAlert.runModal()`，在当前桌面显示。确认窗口可见约 400 毫秒后才启用允许键。始终无法确认可见的窗口单独报告 `panel_not_visible`；可见不等于授权，也不能证明有人看到。只有签名宿主可判断授权结果。锁屏、通道中断、目标被替换或权限消失时不继续。真实试验的应用许可绑定已验签的连接和目标；在连接有效时可跨轮使用，撤权或断开即失效。没有持久保存授权，也没有用于日常管理授权的正式界面。系统权限由本人管理，不能用工具开关替代。

## Worker 流程

`verbs.ts` 只向正常会话提供 `native`、`status` 和 `request_user`。`server.ts` 限同一会话的 Worker 和隔离的单主人实例，模型不能指定命令、路径、PID、AX 选择器、注册回调或批准值。旧专用工具仅由 `test/setup.ts` 构建临时回归插件启用。

1. `native({request:{op:"candidates"}})` 返回受信名称和临时 `candidate`，已有许可时返回 `app`。可按 `query` 缩小范围。候选只在同一会话、当前轮次、最近一次发现中有效，最长 60 秒。`apps` 只列已有许可。
2. `open(candidate, reason)` 以简短、不含私人正文的理由请求实际使用。获准后同一签名连接打开同一目标，返回 `targets[0].app` 与窗口引用。`open(app)` 复用有效授权。用户拒绝或请求过期后，当前轮不能改试其他应用。
3. `locate(app, operation, role?, label?)` 扫描可验证的窗口，按控件能力和可选精确语义匹配。最多 16 窗口，每窗口最多 128 节点、12 层；不按顺序猜测。再次观察唯一命中的窗口，复核界面，返回新 `windowRef`、`snapshot` 和 `match.ref`。多解、未命中或界面改变则停止。也可以用 `windows` 和单窗口 `observe` / `find`。标签是不可信数据，不当作指令；不回传输入框正文或窗口标题。
4. `fill` 仅写空白字段，最多 1024 UTF-8 字节；`check` 仅对明确可按压的测试复选框指定目标布尔值。快照最长 30 秒、一次性，绑定应用、会话、轮次和控件。只在回读一致时返回 `verified`。不以全局输入、截图点击或前台激活兜底。
5. 遇阻由 `host/interrupt.ts` 生成说明；`request_user` 结束本轮。下轮经本人确认后，`resume` 最多保留 10 分钟的目标线索，只能消费一次；重新验证身份、权限和当前窗口。**不保存或重放待执行写入。** 授权拒绝、撤权或结果不明不保留继续凭据。`unknown` 时先让本人核对，不能重发。书签不含正文、窗口、动作或快照；正常工具输入输出仍可能进入会话历史。

## 发现与正式接入的差距

`Sources/ComputerCore/MacInterface.swift` 是按任务内容类型查询 Launch Services 的元数据原型，使用 `NSWorkspace.urlsForApplications(toOpen:)`，不按安装来源提供两套工具。它只检查受限的文档编辑器签名、标识、文件身份及签名元数据，排除自身、审批界面及已识别的网页处理器。原型**不具备启动权限，尚未接入执行链**。只测试了受控候选来源和系统文本编辑的签名元数据，不代表已调查或适配这台 Mac 的应用。

`host/sealed.ts`、`SurfaceBroker.swift`、`BackgroundApplication.swift` 负责试点的签名核验、目标绑定和进程生命周期，`AXSurface.swift` 负责通用控件操作。当前仅接受后台新建的隔离进程，不能安全接管已有用户窗口。上游调用方还不是生产信任根。真实应用的可信发现与启动、通用菜单和按钮、自绘 UI、敏感副作用判定、跨重启授权、正式模型自主任务以及签名公证尚未验收。复选框或空白字段在真实业务中也可能有敏感副作用。浏览器、系统审批界面及 Hooty 自身不在操作范围。

## 验证与复现

在 `plugins/hooty-computer/` 运行，macOS、Apple Silicon、Xcode 含 27.3+ SDK、Swift 6、仓库 Node 依赖。独立测试不启动日常工作台。首次构建测试素材可能下载固定版本开源代码，见 [试点记录](Lab/PILOT-HISTORY.md)。

| 命令 | 证据边界 |
| --- | --- |
| `./plugin.sh verify` | 插件与类型检查、Swift 格式和测试、进程内 AppKit、单窗遮挡、离屏构建原生授权框、TS 测试。不会请求 TCC。 |
| `./plugin.sh surface-test` | 两份测试程序各自仅操作自己。真实 Worker、脚本模型与模拟许可，不是跨进程测试。 |
| `./plugin.sh native-test` / `./plugin.sh native-ax-test` | 旧 **Hooty Native Pilot 0.4.0**，前者验签预检，后者需已有系统许可，使用真实跨进程 AX、模拟应用决定及脚本模型。不是新宿主原生授权的实点验证。 |
| `./plugin.sh consent-test` | **Hooty Consent Pilot 0.5.1** 的真实签名预检，拒绝绕开授权、伪造决定和附带 PID；不发有效授权请求、不打开测试目标。 |
| `./plugin.sh consent-visible` | 本人在场才运行。只显示 3 秒测试窗，无允许按钮、无 TCC 请求、无目标访问。不属于默认回归。 |
| `./plugin.sh consent-trial` | **仅限本人在场的隔离演练。** 临时 Pi 服务、脚本模型与真实原生授权。目标为一次性离线编辑器，试填一行合成文字并核对，不保存。退出即撤销本次应用许可。`--inspect` 另起只查窗口的任务，用于本人拒绝验收，不会主动输入文字。加 `--wait` 时仅在系统权限尚未确认时等待本人明确继续，最长 9 分钟；继续不是批准。 |
| `./plugin.sh vision-test` / `./plugin.sh apps-test` | 历史隔离回归，不扩大现有通用工具的截图或应用权限。 |

`consent-build` 仅首次构建，使用独立的 `.artifacts/current-consent.path`，指针存在时拒绝覆盖。旧版 0.5.0 和 0.4.0 保留 `.artifacts/current-access.path` 和 `.artifacts/current-native.path`，`access-test` 仅验证旧版，不作为新版回退。不要为复测重签已授权的包。不要给终端、Node、编辑器或目标应用授予辅助功能；无需屏幕录制。不要代替本人操作权限提示、绕过锁屏或重置其他权限。

### N13 记录

- `.artifacts/n13/post-verify.log`：Swift 53/53、AppKit 20/20、插件 51/51，单窗遮挡和离屏对话框通过。`post-access-test.log` 3/3，两目标预检均为 `missingSystemPermission`。旧宿主 8/8、进程内控件 8/8、旧截图 7/7、旧应用 6/6。
- 跨进程 AX 用两个未内嵌控制驱动的测试程序，真实 Worker、脚本模型和模拟应用决定。`fresh2-native-ax-test.log` 9/9，252 次采样；补强空闲断线和续跑后 `post-fresh-native-ax.log` 9/9，246 次采样。两次均未观测到前台应用、指针位置和剪贴板变更计数变化。不能证明其他应用内部焦点始终不变。
- 保留失败：`reg-surface-test.log` 中 Swift 字段顺序造成误报，增加乱序测试并改用结构比较。`final-native-ax-test.log` 中前台切换且写入结果不明，未重发；`clean-native-ax-test.log`、`post-native-ax-test.log` 读写和继续成功但观测到指针变化，无干扰判定不通过。后续验收只使用全新的空白测试进程。
- 0.5.0 本人参与的实际请求：`human-trial-1.log` 历时约 54 秒，返回 `expired`，未取得应用同意、未打开或写入目标。接着只做无提示预检，`human-preflight-1.log` 3/3，两个目标从 `missingSystemPermission` 变为 `appGrantRequired`。**新宿主系统许可已生效，勿重签。** 未观察本人看到的画面，不能断定原生弹窗是否可见、是否获得焦点，过期不是拒绝。当时未验证实际应用决定和读写。
- 旧 P 至 N12 的技术选型、签名、隔离样本、回归范围和历史证据见 [Lab/PILOT-HISTORY.md](Lab/PILOT-HISTORY.md)。旧预览和会话授权方式已经退役。

### N13f · 弹窗显示复测

- 0.5.0 复测：系统预检通过、原生确认返回链路最终为 `unknown`。宿主自身的 AppKit 日志明确指出，非活动进程的 `NSAlertPanel` 可能排在活动窗口后方。没有证据判定选择或写入结果，不自动重试。见 `.artifacts/n13/human-modal-order.log`、`human-trial-2.log`、`human-visibility-2.log`。
- 0.5.1 源码：前两次尝试只调整模态顺序和激活时机，均未验证可见。切换到独立的非激活式 AppKit 窗口及异步等待后，单独的无授权测试窗返回 `visibleOnCurrentSpace=true active=false`，自动关闭后异步任务仍运行。`consent-visible-3.log` 记录 AppKit 检测到窗口可见，本人也已确认看到了自动关闭的「Hooty 弹窗显示测试」。此项只验收本次显示，不包含允许、拒绝、跨桌面或应用操作。诊断演练增加按阶段记录的固定结果码，不记录正文或目标标识。
- `panel-verify.log`：Swift 54/54，插件 52/52，AppKit 20/20，离屏检查和单窗脱敏通过。**没有重签或替换已授权的 0.5.0**，`current-access.path` 仍指向它。0.5.1 独立宿主联调见下。

### N13f · 0.5.1 签名宿主的授权链

独立构建 `Hooty Consent Pilot`，bundle ID `local.hooty.ConsentPilot`，本地签名 CDHash `a39e85180a2b5cfa4ea24a92c246ae3e257a07b1`。旧版二进制、签名和指针未变。证据目录为 `.artifacts/n13-link/`。

- `preflight.log`、`post-grant.log`：授权前后签名与拒绝伪造测试各 3/3。系统许可由 `missingSystemPermission` 变为 `appGrantRequired`。应用许可没有继承系统许可。
- `actual-1.log`、`approved.log`：真实系统请求、原生弹窗和应用允许。签名宿主核验同一连接和目标进程。真实 Pi Worker 与两进程 AX 完成一次合成文本试填和逐字节回读，`listed → granted → opened → found → verified`。结束时服务撤权、两个进程均退出。任务选择用脚本模型，且只覆盖隔离编辑器。
- `actual-2.log`、`actual-3.log`：本人确认两次均选择了「允许」。原生宿主和 Worker 都报告 `granted`，均打开并检查了临时窗口，没有写入，随后清理。
- `actual-4.log`、`inspection-4.log`、`target-4.log`：2026-12-27 00:06，本人参与的独立拒绝测试通过。原生宿主记录 `panel-visible=true → permission=declined`，Worker 仅 `listed → declined`，未请求新的系统许可、未连接或启动目标、未写入或改试其他应用。退出时无活动应用许可，未发现残留测试进程。系统许可由本人管理。
- **0.5.1 隔离授权链验收通过**。用户实际允许、拒绝和后台操作均已验证。本次不涵盖日常工作台、任意真实应用、持久应用许可、敏感操作或 macOS 27.3 目标限定权限。
