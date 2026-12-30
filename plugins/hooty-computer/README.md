# Computer Use

「操作电脑」`hooty.computer` 0.6.1 让 Hooty 像人一样操作 Mac 应用：读界面、点击、输入、按键、滚动和截图。**发行版仍要求 Developer ID 签名，尚未验收。** 本机开发版「Hooty Local」使用固定的自签名证书，见[本机开发版](#本机开发版hooty-local)。它已通过 TextEdit 存到桌面和备忘录购物清单两项固定步骤验收，截图也能正常返回。真实模型已自主完成过购物清单和一次跨三个应用的任务。实施过程和验收结果见[开发记录](docs/development-records/2026-12-27-Computer-Use通用操作.md)。

通过 Bot 调用时，桌面操作与授权仍受原有会话限制。独立回复通过 `openRun` 取得本轮使用权，执行结束或取消时释放。已有任务占用时不会接管它的操作。普通对话沿用原生命周期。账号与发起人规则见 [Bot 权限说明](../hooty-ui/README.md#个人目录群聊和工具权限)。

## 用户流程

1. 说出任务。AI 按应用名称或文件类型查找，不需要手动添加应用。查找只核对元数据，不启动应用，也不读窗口。
2. 首次使用某个应用时，Mac 弹窗请本人允许。允许后持续到 Hooty 退出，也可以随时撤销。
3. AI 读取窗口，按控件编号操作，再根据新界面决定下一步。不认识的控件只标为 `other`，不影响其余部分。
4. 操作都在后台进行，不切换前台应用和桌面，也不移动鼠标。只有目标应用正在前台、本人又在打字或点击时，才会先等一等。个别应用执行命令时会自己跳到前台（例如备忘录新建条目），Hooty 会立刻切回原来的应用，可能闪一下；本人主动切过去的不会被切走。
5. 发送、发布、删除、付款、覆盖内容、放弃修改、退出、授权类操作，以及没有名称的按钮，每次都由 Mac 弹窗确认，显示的内容取自真实控件。应用弹出的通知、定位、隐私等说明页，按「继续」「启用」这类按钮前也会确认，并显示说明原文；「以后」「取消」不用确认。拒绝后，本轮不再执行其他操作，仍可读取界面。
6. 停止生成会立即断开正在操作的应用。`unknown` 表示操作可能已经生效，要先看界面，不会自动重做。

## 权限和撤销

| 层 | 实际机制 |
| --- | --- |
| macOS 辅助功能 | `Hooty Computer.app` 使用公开的 `AXIsProcessTrustedWithOptions`。返回值是当前状态，不是本人的选择。系统决定是否显示提示或要求前往「系统设置 → 隐私与安全性 → 辅助功能」。异步等待上限约 45 秒，超时不是拒绝。不要给终端、Node、编辑器授权。 |
| 应用许可 | 本机 macOS 27.2.1 只有全局 AX 许可。因此还由明确标注 Hooty 的 AppKit 原生窗口单独请求目标许可，**不是伪称 macOS 的系统弹窗**。等待约 75 秒，连续可见约 400 毫秒才启用允许键，无默认允许。27.3+ 按运行时可用性使用公开的目标限定键；仅当系统确有独立目标许可时免重复询问，未实机验证新版系统。 |
| 高风险操作 | 判断规则在签名程序的 `ActionRisk.swift` 中，模型不能跳过。确认框最多等 90 秒，超时按未执行处理。判断依据是控件名称和对话框文字，**名称没有说明后果的控件可能漏判**。 |
| 旧的逐步接口（仅隔离试用） | 小步滚动不再确认。为防自动保存、同步或设置变更，填写、覆盖、选项改变、新建文稿及有外部影响的动作仍保守地核对一次。弹窗展示应用、具体命令或控件、对象和相应的原值/新值或正文；长预览滚到底部才可执行。最长约 27 秒，原快照不得超过 30 秒。拒绝、超时、无法确认可见、失联、权限或界面变化均不得据此写入。不设任务级或窗口级权限。 |

正式宿主默认仅允许当前连接。只有专用 Data Protection Keychain 可用时才提供默认关闭的“记住此应用”。许可按本机用户、宿主版本和位置、单主人、目标精确身份隔离；每次使用重查授权代次。重新取得系统许可时，旧记录不能自动成为新决定。无专属权限不回退到文件或普通登录钥匙串。

本人在已签名的 Hooty 应用包中打开 `Contents/Helpers/Hooty Computer.app`（无参数）可管理**已记住**的应用，按名称撤销或全部撤销，不能从这里添加。相同名称的旧身份一并撤销。系统权限另由本人在系统设置管理。撤销不等于撤回已派发的动作。

## 能力和限制

- 正常工具只有 `status`、`native` 和 `request_user`。`status` 只查看启动通道和当前连接状态；`needs_grant` 不代表钥匙串里没有许可。`host_unavailable` 表示缺少可信 Mac 宿主，不应要求本人给其他进程授权。
- `native` 的请求有 `apps`、`open`、`windows`、`read`、`screenshot`、`act`。`act` 支持 `click`、`contextMenu`、`setText`、`type`、`selectText`、`key`、`scroll`、`select`、`adjust`、`menu`。
- `selectText` 按原文选中输入框里的一段文字，出现多次时必须用 `occurrence` 指明第几处。`key` 的 `times` 可连按 2–50 次，只限方向键、Tab、Home、End、翻页、删除，以及 Command 加 `=`、`-`、`[`、`]`。窗口、焦点或风险中途变化就停下，用 `pressed` 返回实际次数。
- 会话开头有一小段 `mac_apps` 提示，告诉模型直接使用内置功能。只在签名程序已随服务启动时出现；没有 Developer ID 的发行版不会显示，也不会让模型避开其他电脑操作技能。
- 后台激活使用 macOS 的非公开接口（`LiveFocus.swift`）。系统升级后可能失效；取不到接口时返回失败，不会改为切到前台。这类接口不能用于 Mac App Store 版本。
- 先读看得见的控件，最多 1500 个；屏幕外的只在总数不到 500 时补读。文字最多 24000 个字符，超出时标 `partial`。每份快照只能用一次，120 秒后过期。最多同时打开 8 个应用。
- `verified` 表示已经回读到变化，`sent` 表示已发出但没有确认，需要看返回的界面。
- 保存文稿时，以存储面板显示的位置为准。实测 ⌘D 不一定能切到桌面，需要从位置菜单里选。面板预填的文件名可以直接改，同名文件仍由「替换」按钮单独确认。
- 截图只包含目标窗口，不为截图切换桌面，密码框会被遮住；无法确认遮挡完整时不返回图片。
- 不读取密码框，不发送剪贴板快捷键，不提供苹果菜单和「服务」菜单，不操作浏览器、终端、系统设置和 Hooty 自身。没有辅助功能信息的自绘界面只能靠截图和坐标，可靠性较低。
- 应用名目前要用英文包名，例如 `Notes`；中文显示名、Numbers 和访达还查不到。
- 旧的逐步接口（`candidates`、`observe`、`fill`、`effect` 等）只在隔离测试和旧试用包里以 `pilot` 工具存在，正式插件不提供。
- `request_user` 结束本轮。`resume` 最多保留 10 分钟的一次性目标线索，不保存旧窗口、操作、待写内容或快照。拒绝、撤权及不明结果不产生续写凭据。

## 包和信任边界

`apps/roam-mac/scripts/hooty-plugins.ts` 只复制明列的插件文件，不带 Lab、源码测试、试点注册表或签名产物。`build-app.sh` 构建独立 `Hooty Computer.app`；`sign-app.sh` 先签子包再签主应用。正式启用要求主程序、Node、宿主使用同一团队 Developer ID Application 和硬化运行时。可选 `HOOTY_COMPUTER_PROFILE` 需匹配精确的 `<主程序 bundle id>.computer`，例如 `com.hooty.app.dev.computer`，并通过发行描述文件、证书和有效期检查。无描述文件的可信包仅支持连接期许可。Sparkle 更新密钥不是 Apple 代码签名凭据。

Mac 主程序检查自身、宿主签名和运行时副本的整份 `MANIFEST` 后，以私有 socket 连接见证进程。仅首次 `start → supervisor → server` 传递该通道。已运行的服务、重新附着、重启、handover、外来插件、apply 或断线都不能继承该能力；不因此阻止正常 Pi 服务。带通道的服务禁用 Node、Chord 代码和插件编译缓存。只允许单主人、对应会话的 Worker 主对话。重新校验不是对同一用户并发篡改的完整防护；该设计不把任意同 UID 程序视作可信宿主。

没有正式调用链就拒绝，不回退到老试点。`host/sealed.ts`、`SurfaceBroker.swift`、`BackgroundApplication.swift` 仅用于历史试点，正式入口为 `DesktopBroker.swift`、`DesktopPermission.swift`、`UserApplication.swift` 及通用 `AXSurface.swift`。

### 本机开发版（Hooty Local）

没有 Developer ID 时，在本机用固定的自签名证书构建。它的名称和 bundle ID（`com.hooty.app.local`）是独立的，不能分发给别人。

**它与日常 Hooty 共用 `default` 实例**，直接使用已有的模型、会话和设置。两者不要同时运行。Computer Use 的通道只在 Hooty Local 自己启动后台服务时建立：如果服务已经由别的 Hooty 启动，或通过「Restart Now」重启，就连不上，需要先停止服务，再由 Hooty Local 启动。

- `./plugin.sh local-build`：首次运行会创建证书，保存在 `~/Library/Application Support/Hooty Local Signing/`。证书不变时，系统权限的签名要求也不变。删除这个目录后需要重新授权。应用输出到 `.artifacts/local/Hooty Local.app`。
- `./plugin.sh local-accept check`：检查签名链路，不请求权限，不操作应用。
- `./plugin.sh local-accept textedit|notes`：**仅本人在场时运行**。会请求辅助功能、屏幕录制和应用许可，然后新建购物清单；TextEdit 任务会存到桌面。
- 信任策略只在 `HOOTY_LOCAL_DEV` 下编译，由构建脚本写入源码副本。发行版不包含，也不接受这张证书。

### 独立本机试用（Hooty Preview 2）

没有 Apple 发行签名时，只在单独的 `Lab/Preview/` 构建中启用 `HOOTY_LOCAL_PREVIEW`。正式包不打入这里的文件，也不从环境变量选择信任策略。试用包与日常 Hooty 的名称、bundle ID、工作目录和 Pi 实例均不同；不要安装、挪动、重签、覆盖或代替旧试点。**临时签名不是 Apple 对开发者身份的背书，校验只针对本机构建时信任的源码和工具链。**

- 试用构建用 CryptoKit 在独立进程内生成一次性签名密钥。只有公钥编译到主程序、原生子包和包内插件。父包、包内 Node 和原生宿主完成 `ad-hoc + hardened runtime` 签名后，该进程只签一条三者 CDHash 的绑定记录并退出，私钥不落盘。旁边的 `Hooty Preview.binding` 不是凭据，不能授权、更改路径或替换构建。Node 本身可被其他程序运行，不凭 Node 签名授予权限。
- 固定本机用户及包路径，检查签名、启动进程和原有私有通道；整份运行时仍按 `MANIFEST` 复核。没有更新源，试用包不链接 Sparkle，保留系统库验证。仅限本次连接的应用许可，不展示持久记住选项，不读取个人签名身份、复用已授权试点或在钥匙串不可用时改存文件。
- 在 `plugins/hooty-computer/` 中用 `./plugin.sh preview-build` 从已提交的源码构建新候选，再按输出执行 `./plugin.sh preview-select '<候选的完整 .app 路径>'`。通过所有非授权检查后才独占写入 `.artifacts/current-preview2.path`，已有指针时禁止重新构建和改选。第一代已授权包及 `.artifacts/current-preview.path` 保持原样。构建可下载项目已固定的依赖；不要提交制品、签名绑定记录或独立 HOME。
- `./plugin.sh preview-check` 只做拒绝、启动及元数据检查。一路由真实 Mac 程序通过 `--pi cu-preview start`、分离的 supervisor 和首个 server 加载已打包插件，验证注册并停止；加载无害外来插件后不能接收见证。另一路使用包内 Pi 测试服务、真实 Worker 和脚本模型，在收到有效 `status` 后只发现 TextEdit，不启动、不读窗口、不请求许可。这两条路径均不是本人在图形工作台的自然语言任务。
- **仅本人在场且同意测试时**执行 `./plugin.sh preview-inspect`。固定测试指令不接受外部目标或操作：重新发现 TextEdit，实际使用时请求 `Hooty Computer Preview 2` 的系统权限及 Hooty 应用许可。首次试用的授权不转移。复核由专用 `inspect` 收窄到**只连接已运行的唯一后台实例**，不启动、不重新打开；只列普通窗口一次，即刻关闭，不读标题或文稿，不写入或保存。`inspected` 表示至少有一个普通窗口，`empty` 不是有窗口的成功样本。拒绝或过期即结束，不自动重试。请勿给终端、Node、主应用或旧试点授权。
- `./plugin.sh preview-workbench` 仅供本人同意后单独启动图形工作台。使用预绑定、只能新建一次的 HOME，命名实例和独立端口，不使用日常登录 shell 或导入模型凭据。试用工作台和日常工作台的验收分开。授权、启动以及应用自身行为可能请求前台注意。

### 单文稿填写试用（Hooty Preview 3）

- 仅用于已取得本人同意、后台已打开的那一份独立空白测试文件。`./plugin.sh preview-fill-build` 从前次测试准备记录核对私有临时文件的路径、设备、inode 和修改时间，生成**另一份**独立签名的 Preview 3。不能从模型、环境或命令行传入目标、文件、文本或权限。`preview-fill-select` 和 `preview-fill-check` 只验签、启动隔离链和检查元数据。指针是 `.artifacts/current-preview3.path`，不改旧包。
- **本人在场且已同意后**，`./plugin.sh preview-fill` 只连接现有唯一后台实例。签名宿主要求应用许可，核对唯一普通窗口的 `AXDocument` 与原文件、唯一可写的空白编辑区和控件标签。不以标题、窗口顺序或前台焦点代替。文件名只用于本机确认；角色、可填写状态和一次性选择号不是授权。真实 Pi Worker 采用隔离测试模型转接本次 AI 的操作选择，不能代替本人的原生确认，不算正式图形工作台验收。
- 只可能填入 `Hooty 后台写入测试 🦉`。操作前重新观察、由本人核对确切变更，审批后再次绑定。`verified_fill` 要求原生层逐字节回读一致，且再观察原控件已非空、没有第二次填写或替换能力。不会发保存、关闭、删除或发送命令；应用本身可能自动保存。不明结果不重试。拒绝、无法排除敏感字段或位置不符均停止，不用键鼠或文件写入代替。

### 单文稿只读诊断（Hooty Preview 4）

- `./plugin.sh preview-audit-build` 仅接受与上一版一致的原始空白测试文件，独立生成 `local.hooty.preview4.computer`。`preview-audit-select` / `preview-audit-check` 不请求权限。旧三版不覆盖、不重签。测试模型没有填写程序、持久许可或通用工作台入口。
- 仅本人已同意且在场时运行一次 `./plugin.sh preview-audit`。只连接当初打开文件的现有后台进程，只接受 `inspect`。先核对唯一普通窗口和 `AXDocument`，与写入版复用控件检查，但不读标题、正文或选中内容；安全标签只在本机检查，不输出。不会进入操作循环。遇到未核实的身份、撤权、锁屏或断开不交付结构。
- `diagnosed` 只表示完成诊断，并非可填写。控件类别、能力标志和检查结果只保存在隔离目录的 `diagnosis.json`（0600、独占创建），不返回给模型；未知角色收敛为 `other`。只有 `compatibleMetadata` 表示通过已检查的元数据条件，不能证明 AXValue 可读写。不得自动续跑填写流程。
- 已签名第四版的 `outOfScope` 不能区分进程身份、窗口状态和归属校验，也不是“用户拒绝”。后续源码将 `auditBinding / auditOriginalInstance / auditFile / auditAuthority` 与只读连接后的 `noWindow / severalWindows / minimizedWindow / elementOwner / zoomOwner / editorOwner / attributeDenied` 分开。只在对应阶段接受这些无值的拒绝码，不生成操作、部分报告或续作书签。源码变化不会修改已签名的试用宿主。

## 验证与复现

在 `plugins/hooty-computer/` 运行。使用 Apple Silicon、Xcode、Swift 6 和仓库固定版本的 Node。本人实际操作前先确认是独立测试环境，不启动或替换日常工作台。首次构建隔离素材可能下载已固定版本和摘要的开源源代码，见 [试点记录](Lab/PILOT-HISTORY.md)。

| 命令 | 证据边界 |
| --- | --- |
| `./plugin.sh verify` | 类型与插件检查、Swift 格式和测试、进程内 AppKit、单窗遮挡、离屏授权框及 TS。桌面测试需要解锁。 |
| `./plugin.sh surface-test` | 透明自身 AppKit 及真实 Worker、脚本模型、模拟应用许可。上游 Boop 原样检查与有标签的独立合成文稿分开，前者遇到 `AXDescription` 读取失败时必须在写入前停止。 |
| `./plugin.sh local-accept check` | 本机开发版的签名、见证、服务端和 Worker 链路，不含授权和真实操作。 |
| `./plugin.sh desktop-test` | 临时打包的 Release helper 和插件，ad-hoc 验签、直接调用拒绝、真实 Worker 无宿主和伪造见证测试。 |
| `./plugin.sh workbench-test` | 临时 HOME、独立端口和真实 Release CLI。核验内建插件接收后拒绝无效见证、实际加载外来插件时收不到通道。不启动日常工作台。 |
| `./plugin.sh consent-test` | 历史 **Hooty Consent Pilot 0.5.1** 签名预检和伪造请求拒绝；不发有效请求。 |
| `./plugin.sh native-test` / `./plugin.sh native-ax-test` | 历史 **Hooty Native Pilot 0.4.0** 预检 / 已获许可的隔离跨进程 AX，模拟应用同意。不是 0.6.0 正向验收。 |
| `./plugin.sh consent-visible` / `./plugin.sh consent-trial` | **仅本人在场时**，前者是无许可按钮的 3 秒显示测试；后者使用隔离 0.5.1、临时 Pi 和真实授权，默认向空白离线编辑器写一次合成内容；`--inspect` 只查窗口。 |

禁止为复测重签或覆盖 `.artifacts/current-{native,access,consent}.path` 指向的旧授权包，不自动点击任何审批，不唤醒或绕过锁屏。正式验收另用完整签名包，先查窗口，再由本人指定新的空白测试文稿；发送、发布、删除、覆盖需分别准备明确的专用测试对象并由本人确认。无真实账号或可核验的隔离目标时不尝试。

### N14–N18 证据分层

- 第三代临时包 `cd53534` 的首次真实填写**未通过**。11:13–11:14 已在后台存在的唯一 TextEdit 进入检查，`preview: unsupported`（79）。模型选择和原生变更确认均未发生，写入命令 0 次；临时文稿元数据不变、仍是 0 字节。此回执不能判断具体控件或属性。未重试、未换应用。`.artifacts/preview3/{fill-1,post}.log`。
- 离线修正：绑定文稿的拒绝细分为文件身份、控件层级、子项、角色、布局、编辑区数量、可写能力、标签、非空和取值核验。仅固定分类，不回传实际路径、标题、正文或原始错误信息。Swift 91/91，自身 AppKit 文件交换、额外控件、双编辑区、非空等通过；隔离插件专项 33/33，当前工作树插件自动测试 82/82。这些分类尚未用于真实 TextEdit，不能将本地 AppKit 测试视为真实写入成功。

- 第一代 Preview 的首次只读验收：本人确认允许，系统 TextEdit 已启动，窗口结果为 `unknown`，没有重发。只查已运行进程和签名元数据后定位到默认 `arm64e.x1` 与实际 `arm64e` 不一致。`3181b32` 正向验证两份签名、错误路径和不匹配哈希拒绝。`39b96cc` 将明确的连接/窗口阻塞与结果不明区分。复现记录在 `.artifacts/preview-check/`。
- 第二代 Preview 独立身份 `local.hooty.preview2.computer`。隔离回归 Swift 88/88、AppKit 20/20、插件 75/75、发行策略拒绝测试 3/3，另有真实 Worker + 模拟传输核验六种只读结果。`instanceUnavailable` 表示不能核验唯一实例，`windowBlocked` 可能有文件选择框或非普通窗口，`windowsUnavailable` 表示没能可靠列窗。三者均终止本轮，不自动重试。日志 `.artifacts/preview2/`。
- 第二代真实只读验收（`0dc0c1c`）：按本人要求，先用 Launch Services 在后台打开一份独立的零字节测试文稿。此为准备步骤，不算插件启动。随后通过包内真实 Worker（固定测试指令）、系统许可检查和原生应用授权，`inspect` 连接已有 TextEdit 实例。实际 AX 返回非空的普通窗口列表，`preview: inspected`、退出码 0。未读标题或正文，未编辑、未保存。仅证明只读连接，不证明自然语言任务、写入或持久复用。见 `.artifacts/preview2/{prepare-empty,instance-for-read,inspect-1}.log`。

- 0.6.0 解锁后复测：Swift 85/85，AppKit 20/20，插件 73/73。`surface-test` 19/19，包括同名窗口只填新建编辑区、替换编辑区后拒绝，以及原版离线 Boop 标签不可读时停止（不是 Boop 写入成功）。
- 临时签名工作台试验：`e717fed` 的 JS 发行负载加本机试用源码，`.artifacts/preview-check/select3.log` 中 `first_server_verified → external_isolated`、独立 Worker `listed`。六种原生直调、错误验证密钥、身份、路径、额外目标、错 HOME、独立 Node 父进程及挪动同签名包均被拒。尚未据此验收真实应用授权、持久化或用户任务。

- 应用签名身份不仅含路径和主程序文件标识，还包括全部逐份验签的可执行切片。系统静态签名默认架构和真实进程的架构可能不同；只匹配事先验过的具体切片，不以进程自报值补录。持久许可使用内存替身验证代次与撤销，不是实际钥匙串正例。
- `d679fc1` 隔离快照：Swift 85/85，AppKit 20/20，插件 67/67，临时宿主 3/3。自身合成表单验证了三个严格受限的敏感动作；模拟确认和本机 UI 回执不是本人实点或外部送达。
- 同一快照实际完成 pieces、payload、Xcode Release、嵌套宿主及完整 ad-hoc 签名，主包和子包严格深度验签通过，`--witness` 直接调用退出 77。完整 runtime 副本运行前后均通过 35,726 文件清单检查；内置插件与外部插件分别通过包内 Node 启动测试。未运行日常 Hooty，未做正式 Developer ID 启动或公证。
- 保留负例：同一快照附加 `surface-test` 原始 14/15，未修改的上游离线编辑器声明 `AXDescription` 却返回 `-25200`，定位中止。后续增加明确的标签不可核验状态和独立的带标签样本，不等于恢复了原编辑器写入。不同构建、模拟许可与实际授权不可混报。证据见本机构建目录 `.artifacts/n18-final/`。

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
