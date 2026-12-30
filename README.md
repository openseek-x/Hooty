<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/Hooty-Logo-Dark.svg">
    <img src="branding/Hooty-Logo.svg" width="184" alt="Hooty">
  </picture>
</h1>

<p align="center">
  Hooty 是一款开源的桌面 AI 助手，能在你的电脑上读写文件、操作网页、运行命令。
</p>

<p align="center">
  <a href="https://github.com/openseek-x/Hooty/releases/latest"><strong>下载 macOS 版</strong></a> ·
  <a href="https://hooty.dev/#work">观看演示</a> ·
  <a href="https://github.com/openseek-x/Hooty/releases">更新日志</a> ·
  <a href="https://github.com/openseek-x/Hooty/issues">反馈问题</a>
</p>

[![Hooty 在 Mac 上整理门店周报，手机浏览器同步显示同一段对话。界面内容为示例。](https://hooty.dev/assets/og.80d50ec519.jpg)](https://hooty.dev/)

## Hooty 能做什么

> 对比三家门店 10 月和 11 月的销售明细，写一份周报。下次例会最值得讨论的两件事是什么？

在这个示例里，Hooty 对照两份销售明细，把各店的销售额和环比变化写进 `11月周报.md`。大学城店销售额涨了 14.1%，周末却两次缺货，滨江店则连续两周下滑。你可以在对话旁打开报告，核对数字，接着问「下个周末，大学城店该多备多少货？」

<details>
<summary>查看周报和完整界面</summary>

![左侧是项目和会话，中间是 Hooty 对三家门店的分析，右侧打开了生成的周报。数据为示例。](https://hooty.dev/assets/shots/desk-file-1400.c5503cf0c3.webp)

</details>

- **一起浏览网页。** 在对话旁打开浏览器，框选网页上的文字或图表，附上问题发给 Hooty。也可以把当前标签页交给它操作，随时点「我来接管」。
- **在项目里写代码。** 让 Hooty 查找问题、修改文件、运行测试。想试另一种解法，可以从某条回复分叉出新会话。两边的对话互不影响，但共用同一份项目文件。
- **安排定时任务。** 选好项目和时间，让 Hooty 每周五生成周报。你可以查看每次的运行记录。任务在本机执行，如果到点时 Hooty 没有运行，这一次就会跳过。
- **用手机接着做。** 在 Mac 上登录 Hooty 云并开启远程访问。让 Mac 保持在线，用手机浏览器[登录同一账号](https://hooty.dev/login)，就能查看进度、确认操作、继续对话。

## 快速开始

**Mac 版需要 Apple 芯片和 macOS 26.2 或更高版本。** 安装包自带浏览器。Windows 11 用户请看 [Windows 解压版](apps/roam-windows/README.md#windows-解压版)。

1. [下载 Hooty](https://github.com/openseek-x/Hooty/releases/latest)，打开 `.dmg`，将 Hooty 拖入「应用程序」。
2. 打开「设置 → 模型」，用自己的账号或 API 密钥连接模型服务。
3. 新建会话，选择模型和审批模式。默认的「逐个确认」会在运行高风险命令前询问你。直接写入或编辑有权限的文件无需确认。

<details>
<summary>macOS 阻止首次打开怎么办？</summary>

当前安装包尚未经过 Apple 公证。请先确认它来自本仓库的发布页，再前往「系统设置 → 隐私与安全性」选择「仍要打开」。

</details>

## Mac 命令行

带有命令行安装菜单的正式版可从「Hooty → 安装 hooty 命令行工具…」安装。它使用应用自带的 Node，在 `~/.local/bin/hooty` 创建链接。重复安装会保留已有链接，也不会覆盖其他同名程序或修改 Shell 配置。终端找不到命令时，先运行 `export PATH="$HOME/.local/bin:$PATH"`。

```bash
hooty --version
hooty                    # 启动或连接默认实例，输出私人登录链接
hooty list               # 查看本机的 Hooty 实例
hooty paths              # 查看默认实例的配置、数据、日志和缓存目录
hooty --instance work paths  # 查看 work 的目录，后续操作同样要指定实例
hooty start --instance work
hooty status --instance work
hooty plugin list
hooty config check
hooty bot --help           # 查看 Bot、群聊和任务命令
hooty --help
```

[Bot 命令行](plugins/hooty-ui/README.md#bot-命令行) 使用单独的成员登录。复制当前账号的「登录另一台设备」链接后，可用 `pbpaste | hooty bot login --stdin` 登录。先用 `hooty bot list --json` 和 `hooty room list --json` 确认当前账号的可见范围。

首次启动创建全新的 Hooty 环境，自动分配并记住本机端口。应用和终端共用同一实例。新版不导入旧环境的会话、密钥和配置，也不会停止旧服务。旧服务的定时任务可能仍在运行，重新设置同一任务前请先核对。

默认实例的配置文件是 `~/.config/hooty/server/default/pi.json`。各实例共用 `~/.config/hooty/plugins/`、`skills/`、`prompts/`、`AGENTS.md` 和 `mcp.json`。本机附件和会话临时文件分别存放在 `~/Library/Application Support/Hooty/` 下的 `uploads/` 和 `scratch/`。项目内的 `.pi/` 与通用 `.agents/skills/` 仍会按原规则生效。

## 数据和权限

- **本机使用**无需登录 Hooty 云。项目文件和会话保存在你的电脑上。使用在线模型时，对话和任务涉及的文件内容会发送给所选模型服务。
- **工具审批**按会话设置。「逐个确认」会在删除文件、向外发送数据等高风险命令执行前询问你。「完全访问」跳过询问。两种模式都会拦截清空磁盘等危险命令，工具自身的权限限制仍然有效。升级后原有的「只读模式」会转为「逐个确认」，请重新核对文件访问权限。
- **远程访问**通过 Hooty 云转发。使用云端联网搜索或网页读取时，搜索词或目标网址会发送给 DeepSeek。详见[隐私政策](https://hooty.dev/privacy)。

## 从源码运行

准备 Git、Bash、rsync、npm 和 Node.js 26.15.1 或更高版本。

```sh
git clone https://github.com/openseek-x/Hooty.git
cd Hooty
npm run setup
npm run dev
```

用浏览器打开终端输出的 `Open` 链接。**该链接拥有本机开发实例的所有者权限，请勿分享。**

Windows 11 x64 和 ARM64 的下载、开发版构建和本机数据目录见 [Windows 客户端](apps/roam-windows/README.md)。0.0.9 提供未签名的 ZIP 解压版。

<details>
<summary>运行 iPhone 客户端（iOS 26.2 及以上）</summary>

用 Xcode 打开 [Hooty.xcodeproj](apps/roam-ios/Hooty.xcodeproj)，选择 Hooty 和 iPhone 模拟器，运行应用。真机调试需选择自己的签名团队。

电脑端需要使用包含手机版入口的 Hooty 界面插件，在电脑上登录同一个 Hooty 云账号并开启远程访问。手机上点「登录 Hooty」，到浏览器粘贴设备码并确认。回到应用后可选择在线电脑，也可扫描电脑的远程访问二维码，核对名称后连接。扫码只在账号已获授权的电脑中查找。电脑仍负责运行任务和保存文件。旧版主机可从右上角菜单打开标准界面。

最低部署版本为 26.2。开发时建议使用 26.5 模拟器。当前测试环境的 26.2 模拟器在载入会话时出现过网页进程退出，26.2 真机尚待验证。若连接中断，点「重新连接」后先核对会话进度，应用不会自动重发消息。

</details>

<details>
<summary>运行 Mac 客户端、热加载和测试</summary>

安装 Xcode 并完成上面的 `npm run setup` 后，在仓库根目录运行 `make -C apps/roam-mac run` 即可启动 Hooty Dev，无需先启动网页预览。开发版、正式版和网页预览分别保存登录信息和会话。

| 命令 | 用途 |
| --- | --- |
| `npm run status` | 查看网页预览实例状态 |
| `npm run apply` | 同步并热加载界面和浏览器插件 |
| `npm run check` | 运行代码检查、类型检查和测试 |
| `npm run stop` | 停止网页预览实例 |
| `make -C apps/roam-mac stop` | 停止 Hooty Dev 的本机服务 |

网页预览的数据在 `.local/dev/`，Hooty Dev 使用 `~/.hooty-dev/`。重装依赖前，请先结束任务并停止所有使用本仓库源码的实例。升级前请备份数据、密钥和插件。

</details>

### pi-env 升级说明

Pi 1.12.0 暂时提前引入上游 [Windows 关闭连接修复](https://github.com/earendil-works/pi/commit/4595411f84cdc2246bc374bd0a3d40ca0eba7203) 和 [独立机器重连修复](https://github.com/earendil-works/pi/commit/ed3cf65fb402dc48990b019e97b828b0b3e85ea9)。npm 客户端仍为 1.12.0，修复版原生程序的 `--version` 为 `pi-env 1.12.0-build.202612300100`。

- **从源码运行**时，普通安装不需要 Rust。要使用本机修复版，请准备 rustup 和本机编译工具，先运行 `node scripts/pi-env/build.mjs`，停用当前目录的源码实例后运行 `npm run setup`。未准备的目标仍使用 npm 原件，安装时会提示。可运行 `node --expose-gc --test --test-timeout=60000 scripts/pi-env/runtime.test.mjs` 验证当前程序。
- **本地打包**前，从同一次可信桌面构建下载八份 `pi-env-*` 产物，按产物名分别解压到 `.local/pi-env/pi-env-<系统>-<架构>/`，每个目录直接放 `build.json` 和 `pi-env` 或 `pi-env.exe`。也可按 [构建矩阵](.github/workflows/mac.yml) 在对应平台运行 `node scripts/pi-env/build.mjs <系统>-<架构>` 后汇总。缺件、版本或校验值不符会停止打包。独立安装的远端 Agent 需单独升级。
- **切回官方版**时，先确认配套正式版含两笔修复。按整版升级流程同步 npm 和锁文件，撤掉 daemon 构建、下载及替换步骤，改用正式版本运行连接回归。单独核对 pi-durable 写入保护。详见[构建、验证和回滚记录](apps/roam/docs/development-records/2026-12-30-修复pi-env连接释放与重连.md)。

<details>
<summary>对上游的改动</summary>

| pi-env 相关文件 | 改动 | 需要在打包时实现的原因 |
| --- | --- | --- |
| `scripts/{pi-env/,fix-deps.mjs,dev.sh,test/pi-env.test.mjs}`、`.github/workflows/{mac,windows}.yml`、`apps/roam-mac/scripts/{pieces-hooty.ts,smoke-app.sh}`、`apps/roam-windows/{Package/runtime.ts,Pi.UITests/HootyInstallTests.cs}` | 固定上游源码和两笔修复，核对各目标产物，在桌面运行包中测试连接释放和重连 | socket 和独立 Agent 的重连由原生程序处理，插件无法改变这些行为 |

| Windows 客户端文件（相对 `apps/roam-windows/`） | 改动 | 需要在原生端实现的原因 |
| --- | --- | --- |
| `Pi/{PiWindow.xaml,PiWindow.xaml.cs,Pi.csproj,AppPackage.cs,app.manifest}`、`Pi.Core/{AppVariant,PiChoice,PiChannel,LocalPiChannel,HootyRuntime}.cs` | 默认使用 Hooty 或 Hooty Dev 各自的实例，拒绝目录联接，先认证并复用已运行的服务。显式选择时连接指定 Pi | 页面加载前就要确定数据目录、服务身份和 WebView2 配置 |
| `Pi.Core/{PageModel,WindowState}.cs` | 连接到不兼容的服务时停止等待，允许恢复后重新加载 | 服务就绪前没有版本信息，窗口在登录前处理连接结果 |
| `Package/{variants.conf,AppxManifest.xml,logos.sh,Assets,build.ps1,pack.ps1,runtime.ts}`、`Pi/Assets/`、`Pi.Core/InstalledRuntime.cs` | 准备 Windows 图标、包名和别名，组装 Node、Pi、界面、浏览器和 MSIX。安装后从签名包展开独立运行目录 | WindowsApps 中的辅助程序无法直接启动，运行包和用户数据需要分开 |
| `ci/{desktop-package,portable}.ps1`、`Pi.UITests/HootyTests.cs`、根目录 `.github/workflows/{mac,windows}.yml`、`scripts/{desktop-version.sh,verify-desktop-assets.py}`、`apps/roam-mac/scripts/publish-github.sh` | [桌面发版](apps/roam-windows/README.md#桌面发版)统一版本。0.0.8 仅发布 Mac，0.0.9 发布 Mac 和 Windows 双架构解压版 | 测试签名的 MSIX 仅用于实装检查。Windows 解压目录单独验证，Mac 另有 Sparkle 更新源 |
| `Pi.Core.Tests/`、`Pi.UITests/`、`tools/vm`、`ci/test/`、根目录 `.github/workflows/windows.yml`、`package.json`、`scripts/{dev.sh,test/windows-runtime.test.mjs}` | 检查两种架构、打包边界、启动与登录，分开真实窗口和上游演示页测试 | 网页测试覆盖不到原生启动和打包流程 |

| Mac 客户端文件（相对 `apps/roam-mac/`） | 改动 | 需要在原生端实现的原因 |
| --- | --- | --- |
| `scripts/{pieces-hooty.ts,payload.sh,test/payload.sh,pins/payload-code.txt}` | 在平台包中校验并提取 arm64 的 `rg` 与许可证，纳入签名清单 | 通用包禁止原生可执行文件，项目命令也不能依赖用户安装的搜索程序 |
| `scripts/{hooty-plugins.ts,smoke-browser.mjs}` | 两端共用界面和浏览器打包、点击与截图验证。Windows 生成内置浏览器文件清单，Mac 保留快照校验和电脑控制 | 两个平台使用不同的安装目录和原生组件 |
| `PiKit/Sources/Window/` 下的 `PiPage.swift`、`PiWindow.swift`、`WindowCover.swift`、`LaunchScreen.swift` | 本机窗口首次加载时显示晨光动画，页面就绪后退场 | 启动时网页插件尚未加载，窗口负责呈现等待与恢复操作 |
| `PiKit/Package.swift`、`PiKit/Sources/Resources/` | 随包提供字标字体子集和许可 | 首帧需要直接读取本地字形 |
| `PiKit/Tests/Window/LaunchScreenTests.swift`、`UITests/Support/PiRoam.swift` | 验证启动状态和实际绘制，按当前命令行输出识别测试服务 | 网页测试覆盖不到 SwiftUI 和 Mac 启动流程 |
| `App/PiApp.swift`、`PiKit/Sources/Pi/` 下的 `HootyCLI.swift`、`PiHome.swift`、`Pi.swift`、`PiRoamCommand.swift`、`RuntimeCopies.swift`、`LocalPis.swift`、`ThisMacSource.swift` | 安装和执行命令，隔离正式版的运行包、实例和开关 | 启动和运行包选择发生在插件加载之前 |
| `PiKit/Sources/` 下的 `Background.swift`、`Installation/ServerUpdate.swift`、`Pi/{LocalPiState,RadiusSource}.swift`、`Window/{AppCommands,BrowserSignIn,MenuBarItem,PiMenuContent,PiMenuRow,PiSwitcher,SignOutAlert,WindowCover}.swift`、`Resources/Localizable.xcstrings` | 命令安装菜单与本机登录、切换、升级提示 | 由原生菜单和窗口呈现 |
| `PiKit/Tests/` 对应的服务与窗口测试、`AppTests/Support/PackagedApp.swift`、`UITests/{Downloads,History,Pi}UITests.swift` | 检查安装冲突、路径、启动以及提示文案 | 涉及应用包、系统菜单及进程 |

### 升级 Pi Roam 时

当前基于 1.12.0，已提前引入 [云端重连 6549fef](https://github.com/earendil-works/pi/commit/6549fef836a13f6e9e8a073761c809616e5dd19a) 和 [Widget 本地文件指引 1d33def](https://github.com/earendil-works/pi/commit/1d33deffc8887752ca63ffcf4732b34264f1e82e)。正式版包含相应改动后，逐项核对并去掉重复补丁。合并 `remote-link.ts` 时保留团队名单通知、分享能力和撤权检查。合并 Widget 工具时核对模型能看到选取和拖入文件的说明，保留本地处理与下载确认要求。按[开发记录](apps/roam/docs/development-records/2026-12-30-云重连与Widget本地文件指引.md)复测后更新下表。

| 服务及内置插件文件（相对 `apps/roam/`） | 改动 | 原因 |
| --- | --- | --- |
| `plugins/radius/remote-link.ts`、`plugins/radius/test/{remote-link.test,fake-relay,mutations}.ts` | 按连接时长和拒绝原因退避，处理 `Retry-After` 与悬挂响应，验证被顶替、重连和取消 | 只有内置连接管理器能直接获取握手响应、关闭原因和当前连接的取消信号 |
| `plugins/html-widgets/{worker.ts,README.md,test/worker.test.ts}` | 说明如何选取、拖入、分块处理和导出本地文件，测试模型实际可见的指引 | Widget 的工具描述和按需说明由内置插件注册，其他插件无法覆盖 |
| `plugins/sessions/{contract.worker.ts,README.md}` | 向工作进程公开已有的 `Revisions` 文档 | 任务详情与聊天共用编辑及回退范围，避免通过旧任务号读取已撤回内容 |
| `src/{bin,bot-command}.ts`、`test/hooty-cli.test.ts`、`plugins/sign-in/{device-link,test/device-link.test}.ts`、`plugins/sign-in/README.md` | [Bot、群聊和任务 CLI](plugins/hooty-ui/README.md#bot-命令行) 的参数、设备登录和本机通信 | 本地命令分派早于插件执行，登录插件负责核销一次性链接，业务和权限校验在 `hooty.ui` |
| `src/{bin,files,login-command}.ts`、`src/plugin-kit/{commands,scaffold}.ts`、`test/{files.test,hooty-cli.test,mutations}.ts` | 命令、配置目录、独立端口与测试 | 服务启动前需要确定实例和加载路径 |
| `src/{server,worker}.ts`、`src/api/v1/{server,worker,shared/control}.ts`、`plugins/runner/{local-runner,worker-process}.ts` | 传递可选的当前实例命令 | 用户启动的子进程不应继承正式版标记 |
| `plugins/environments/{local-mode,this-device,worker,test/this-device.test}.ts`、`plugins/files/{file-chip,test/file-chip.test}.tsx` | 本机附件和临时目录、附件标识 | 两端需要使用同一位置，保留远端路径规则 |
| `plugins/control/{agent-plugins,answer,new-plugin,server,source-commands,worker,test/answer.test}.ts`、`plugins/docs/{identity-section,worker,test/identity-section.test}.ts`、`src/{config/config-reader,web/messages}.ts` | 命令提示保留当前实例，通用页面不指定启动器 | 内置工具和基础页面会直接生成操作说明 |
| `docs/{pi-roam,plugins,writing-plugins,target-api}.md`、`README.md` | 说明正式版的命令、用户配置和插件路径 | 区分正式版与源码示例 |
| `plugins/prompt/{agent-tools,contract,location-lists,machine-paths,new-prompt-file,project-context,prompt-files,prompt-files-server,server,skill-contents,skills-found,skills-list,templates-found,templates-list}.ts`、`plugins/mcp/{file-config,file-servers,files-agent-tools,files-kind}.ts`、`plugins/mcp/{files-settings,server-make}.tsx`、`plugins/mcp/{server-make.module.css,messages.ts}`、两者的 `README.md` 和 `test/` | 用户配置、监听、界面与测试改用 `~/.config/hooty/`；公开技能/模板/AGENTS.md 只读列表和受控文件读写契约 `PromptFiles`（含脚本标记）；MCP 创建表单增加常用模板预设 | 这些插件自行读取本机和远端工作机文件，创建表单无外部替换入口 |
| `plugins/chrome/{me-modal-route.tsx,me-modal-route.module.css,messages.ts}`、`plugins/things/add-thing.tsx`、`src/things/contract.web.ts`、`plugins/commands/command-list.tsx`、`plugins/translations/catalogs/*/{chrome,mcp}.ts` | 设置导航增加快速检索和布局挂钩、`AddThing` 支持自定义标题、快捷键桌面列表拓宽按键列、补充多语言词条并将中文“登录”细化为“已登录设备” | 设置框架、新建弹窗标题和快捷键网格布局由内置插件直接渲染 |
| `plugins/harness/{contract,contract.worker,worker,agent-parts,harness-part,installed-tool,runtime,test/mutations}.ts`、`plugins/sessions/agent-conversation.ts`、`plugins/subagents/{tasks,tool}.ts`、`docs/{harness,recipes}.md` 和 `docs/recipes/rc-approvals/test/policy.test.ts` | 可选的 `HarnessPolicy` 在引用展开前确定输入来源，执行前取得工具和实际环境。来源随排队输入、派生任务和回执保留 | 普通输入没有来源标记。仅靠提示词和审批钩子无法覆盖引用展开与恢复执行。与 `hooty.ui` 0.11.0、`hooty.browser` 0.8.6、`hooty.computer` 0.6.1 及桌面启动器一起升级，见[开发记录](plugins/hooty-ui/docs/development-records/2026-12-29-Bot会话与派工.md#bot-按发起人权限执行0110) |
| `src/things/{access-rules,contract.server,store,world}.ts`、`src/api/v1/{worker,worker/request-raise}.ts`、`test/entry-points.test.ts` | Bot 代办按明确授权收窄权限，受信任的 Worker 传递本次发起人 | 默认真人与普通 Agent 保持原行为。`Things`、`ThingsStore` v2 |
| `plugins/{environments,files}/contract.server.ts`、`plugins/terminals/{host,own,tools,tools-object,test/tools-object.test}.ts` | 用同一路径检查、系统进程隔离及项目终端身份约束群命令 | 仅检查工作目录无法限制另一个进程，终端工具契约 v2 |
| `src/project-shell.ts`、`src/api/v1/{server,worker}.ts`、`test/entry-points.test.ts`、`package.json`、根 `package-lock.json`、`scripts/install-{pieces,trial}.ts`、`test/install-pieces.test.ts`、`docs/{install,harness}.md` | 服务与 Worker 共同提供 `projectCommand`。按系统和架构引入固定版本的 `@vscode/ripgrep-*`，随平台包提供 `rg` | 插件缓存无法稳定定位原生程序。宿主只给受限进程提供该程序，不传递宿主的环境变量 |
| `plugins/mcp/{connection,contract,contract.server,mcp-server,sign-ins,store,worker}.ts` 和 `test/{sign-in,store}.test.ts` | 记录设置连接和登录的真人，执行时对照当前凭证与活动连接 | 服务器文档 v2。仅能编辑连接无法证明登录归属，旧数据不推断登录人 |
| `plugins/providers/held-provider.ts`、`test/held-provider.test.ts`、`README.md` | 含个人 Bot 资料的请求跳过缓存预热，仅传递最终事件 | 流式片段会早于插件的受众复核写入会话。须与 `hooty.ui` 0.9.0 一起更新 |
| `plugins/providers/` 下的 `{contract,server,discovery,discovery-server,discover-models,model-provider,model-provider-store}.ts` | 兼容端点按需读取模型，兼容使用 Bearer 获取列表的 Anthropic 网关，创建时一并保存所选模型 | 凭据解析、配置版本和创建事务由内置提供商插件管理 |
| `plugins/providers/` 下的 `{web,compatible-make,compatible-models,config-sheets,model-provider-settings,model-sheet,model-editor,model-selection,directory-list}.tsx`、`{model-drafts,model-numbers,messages}.ts`、`test/{compatible.test,contract.test,discovery.test,mutations,provider-case.node}.ts`、`test/{config-sheets,sign-in-make}.test.tsx`、`README.md`，以及 `plugins/translations/catalogs/*/providers.ts`、`docs/target-api.md` | 搜索、多选、参考模型和参数编辑，配套说明、翻译与验证 | 兼容端点创建表单和模型设置没有供其他插件替换的入口 |
| `plugins/radius/messages.ts`、`plugins/translations/catalogs/*/radius.ts` | 远程访问遇到 403 时提醒核对账号和在线设备数量，429 时说明会自动重试 | 拒绝原因和等待时间可能不同，命令行直接读取内置英文消息，页面插件无法单独修正 |
| `plugins/translations/{hooty,hooty-abroad}.ts`、`plugins/translations/test/hooty.test.ts` | 统一命令和路径的多语言提示，去掉旧的 403 提示覆盖，检查八种语言的拒绝与限流提示 | 在已有翻译层处理固定文案，保留用户输入，避免页面覆盖共用消息 |

</details>

## 许可证

Hooty 客户端采用 [MIT 许可证](LICENSE)。Mac 启动字标的资源圆体子集采用 [SIL OFL 1.1](apps/roam-mac/PiKit/Sources/Resources/OFL.txt)。

## 鸣谢

感谢上游项目 [Pi Roam](https://github.com/earendil-works/pi) 的开发者和贡献者。相关代码遵循 [MIT 许可证](apps/LICENSE)。
