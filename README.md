# Hooty

基于 Pi Roam 的 AI 工作平台。界面优先用独立插件实现，插件做不到或硬绕更麻烦的地方才小改 `apps/roam/`。当前是源码开发环境，不是独立发行的桌面客户端。

## 本机预览

```sh
npm run dev      # 启动独立实例，或给已运行的实例生成新的本机登录链接
npm run status   # 查看端口、版本和进程
npm run apply    # 同步并热加载 hooty-ui 和 hooty-browser
npm run check    # 三个插件的清单和代码检查、类型检查、依赖补丁测试、上游六组规则、组件和浏览器测试，并列出相对上游改过的文件
npm run stop     # 只停止 Hooty 开发实例
```

打开 `npm run dev` 输出的 `Open` 链接，进去就是新会话，直接输入任务。该链接具有所有者权限，勿分享或提交。预览工作台不需要配置模型；发送真实任务需在开发实例内添加模型。不要将该实例暴露到公网。

### Mac 上的 Pi 归属

| 入口 | 默认数据位置 | 端口与更新范围 |
|---|---|---|
| Hooty 正式版 | `~/Library/Application Support/Pi/pis/default` | 默认 8799。更新只处理当前主目录内由桌面运行包启动的 Pi |
| Hooty Dev、`apps/roam-mac` 的 `make` | `~/.hooty-dev/Library/Application Support/Pi/pis/default` | 新启动的 default 选空闲端口。独立保存登录、插件、运行包和数据库 |
| `npm run dev` | 当前仓库的 `.local/dev` | 独立端口。源码与底层依赖由当前仓库提供 |

首次进入隔离后的 Dev 需要单独登录，正式版的会话与凭据留在原处。已有预览和 UI 测试可显式设置 `CFFIXED_USER_HOME` 指定测试目录，勿指向正式版主目录。隔离按 Pi 文件和服务划分，操作系统用户及其系统权限不变。

桌面安装更新后，后台 Pi 可能仍在运行旧包。选择 **Restart Now** 后，有会话进程或插件更新的 Pi 保留更新入口。会话进程也可能只是在显示历史。结束任务、关闭相关会话并等插件更新完成后，选择 **Restart Pi to Update**。长期使用的个人 Pi 应从仓库外的固定运行包启动，保留自己的数据目录和配套插件。该实例需要单独升级。

## 目录

- `apps/roam/`：[Pi 官方仓库](https://github.com/earendil-works/pi)里的 Pi Roam，正式版本 `v1.12.0`（`145f6b3a1f9239e82e587ad60a17290227ae1b55`），加了下面列的改动。它的底层包（`pi-durable`、`pi-ai`、`chord` 等）从 npm 安装，版本和它配套，不在本仓库里。
- `apps/roam-mac/` 和 `apps/roam-windows/` 是同一版本的桌面外壳。macOS 开发版和正式版共用[深蓝夜枭图标](apps/roam-mac/App/AppIcon.icon)，轮廓和眼睛在 `Assets/Hooty.svg` 中绘制，底色在 `icon.json` 中配置。Windows 仍使用上游图标。
- `apps/LICENSE`：上面三个目录的 MIT 许可证，版权归上游。
- `plugins/hooty-ui/`：Hooty 的界面插件，每个文件管什么见它自己的 [README](plugins/hooty-ui/README.md)。`test/pages.test.ts`（布局）和 `test/settings.test.ts`（设置）在临时实例和真实浏览器里把电脑和手机各走一遍，不调用真实模型。
- `plugins/hooty-browser/`：[内置浏览器（开发预览）](plugins/hooty-browser/README.md)。在已有会话里点「+」→「浏览器」，或用 ⌘K 搜索「打开浏览器」。`npm run dev -- --browser-preview` 可启动数据隔离的本机预览。0.8 的 macOS Apple Silicon 构建默认带插件和 Chromium，随 Hooty 整包更新，无需另装 Chrome。源码预览仍使用本机浏览器；尚未正式发行。可在齿轮中创建、切换、停止和删除独立的命名环境。已有 Chrome 的单标签共享需要[单独安装扩展](extensions/hooty-chrome/README.md)和显式开启开发开关，默认关闭。支持框选网页、引用正文、截图标注到当前对话草稿，以及 AI 操作光标与最近步骤。引用不授予 AI 持续浏览权限。本机个人页支持 WebRTC 视频、JPEG 回退和手动开启同源媒体声音。支持按任务撤权，点浏览器齿轮可管理数据或向已登录的 HTTPS 设备限时共享单个标签（仅 JPEG）；不自动开启远程入口。
- `branding/`：Hooty 字标、猫头鹰、应用图标的原始素材。插件里用的猫头鹰和眼睛是按它重画的 SVG。
- `.local/dev/`：开发实例的独立配置、登录凭据、数据库、日志与运行用插件副本，已忽略。不要编辑此处的插件，`apply` 会覆盖生成副本。独立实例并不是文件系统沙箱，授权后的工具仍然以本机用户运行。

## 对上游的改动

`npm run check` 最后会列出全部改动。每处只改必要的几行，不重构、不挪文件、不改内部包名。

| 文件（`apps/roam/` 下） | 改了什么 | 为什么不用插件 |
|---|---|---|
| `plugins/host-bridge/{transport.ts,web.tsx,signed-out.generated.ts,spec/fixture/stand-in*.js}`、`plugins/layout/pane-splits.tsx` 及相关测试，`chrome`、`coding` 注释及 `docs/` 的标题栏说明 | [Mac 会话标签与原生工具栏共用一行](apps/roam/docs/development-records/2026-12-28-合并Mac会话顶栏.md)，避开设备切换和下载按钮，分栏中心放不下标题时整排下移。桥接层按通道来源识别 WebView2，Windows 保留独立标题栏 | 插件无法撤销桥接层的 `HostNeedsSeparateBar`，只有分栏布局能决定所有标签是否一起换行。标题对齐输入框和去重由 Hooty 界面插件处理 |
| `src/server.ts`、`test/apply.test.ts`、`test/mutations.ts` | 源码版本变化时，在更新任何插件前要求重启。同步修正重启目录测试的匹配位置 | 热加载前的检查由服务进程执行 |
| `plugins/radius/{account-sign-in,commands,pi-relay,radius-api}.ts`、`plugins/radius/test/` | 列举、打开和按链接查找 Pi 时，区分凭据被拒和临时网络故障，旧请求不影响新登录 | 只有内置账号服务能核对请求使用的登录和凭据 |
| `../roam-mac/PiKit/` 的 `RadiusSource`、`PageModel`、`PiPage` 和相关测试 | [个人机器连接](apps/roam/docs/development-records/2026-12-27-修复个人机器连接与会话加载.md)刷新失败时撤下旧绿点，等待账号登录时保留登录入口 | 设备菜单和窗口连接状态由原生客户端管理 |
| `../roam-mac/Makefile`、`PiKit` 的 `PiHome`、`Pi`、`PiRoamCommand`、`ThisMacSource`、`LocalPi*`、`RuntimeCopies`、`CommandChannel`、`ServerUpdate`、文案和测试 | Dev 使用独立的 Pi 目录和端口，重启更新前核对服务是否空闲 | 查找实例、选择运行包和重启都在插件启动前由原生端决定 |
| `plugins/transcript/list/plain-list.tsx`、`plain-list.module.css` | WebKit 补入历史消息时保持当前阅读位置，避免长会话首次上滑连跳多屏 | 历史分页和滚动定位由会话列表内部控制 |
| `plugins/transcript/failure-kind.ts`、`rows/live-rows.tsx`、`test/failure-kind.test.ts`、`test/transcript-view.component.test.tsx` | [模型失败提示](apps/roam/docs/development-records/2026-12-28-会话清理与页面订阅及错误分类.md)按停止原因、诊断字段和结构化响应分类。无法确定时展开原文 | 失败行由会话列表直接渲染，插件扩展点无法替换其标题和详情 |
| `plugins/transcript/list/`、`plugins/transcript/transcript-view.tsx` | [长对话左侧的轮次导航](apps/roam/docs/development-records/2026-12-26-长对话轮次导航.md)支持悬停预览、点击跳转和当前位置高亮 | 列表只渲染部分消息，插件拿不到已加载的完整轮次和列表的定位方法 |
| `../roam-mac/PiKit/Sources/Pi/ComputerLaunch.swift`、`../roam-mac/scripts/hooty-plugins.ts` | 本机开发版可用固定的自签名证书启动 Computer Use，只在 `HOOTY_LOCAL_DEV` 下编译；打包清单加入 `live.ts` | 签名核对和打包由桌面外壳负责 |
| `src/things/`、`src/api/v1/server.ts` | 归档、恢复、移除工作区后，通过 `WorkspaceChanges` 通知插件。浏览器与 Computer Use 按会话清理控制权和临时资源 | 事件要与工作区变更一起提交，插件只负责消费通知 |
| `plugins/html-widgets/`、`plugins/translations/catalogs/*/html-widgets.ts`、`docs/page.md`、`test/mutations.ts` | Widget 铺满面板，移除顶部版本栏，历史版本仍可通过指定版本的链接打开。`pi.download(blob, name)` 显示文件名和大小，由用户确认导出 | 版本栏和面板边距由内置视图控制，沙箱下载由宿主页处理 |
| `plugins/sessions/`、`plugins/transcript/` | Hooty 在 `MessageFoot` 和 `AnswerFoot` 中绘制操作栏。编辑发送会替换该条及后续内容，保留原草稿，文件不回滚 | 框架提供发送者和仅针对本条消息的操作，服务端仍在同一事务中更新模型上下文与可见记录 |
| `plugins/sessions/` | 用户消息和 AI 回复下方的「从这里分叉」新建独立会话，继承原会话的共享或私有状态，只保留截至所选消息（含）的历史和模型上下文。侧边栏可分别进入。共用工作目录，不复制文件、不重跑工具 | 原生分支只在同一会话内，新增服务端协调两个会话进程传递历史，按原权限创建副本 |
| `plugins/home/server.ts` | 全新安装默认打开新会话 | 上游只允许在没设置过时占位，插件抢不过自带首页 |
| `plugins/coding/rail-sections.tsx` | 侧边栏先列项目，再列会话 | 列表顺序写死，用样式调会和键盘顺序对不上 |
| `plugins/coding/rail-new.tsx` | 按钮写“新会话”，不写“新建” | 没有替换点，上游另有现成的词 |
| `plugins/coding/session-area.tsx` | 电脑上对话的标签写会话名，不写“聊天” | 标题写死在组件里 |
| `plugins/preferences/contract.web.ts`、`plugins/chrome/me-modal-route.tsx` | “个人资料”弹窗的栏目可以分组 | 插件能加栏目，但只能排进“你的偏好设置”一组 |
| `plugins/coding/rail-model.ts` | 插件给的菜单项和自带的同名时，用插件的 | 不改的话项目菜单里会有两个“设置” |
| `plugins/coding/pane-commands.tsx` | ⌘K 里去掉“显示所有条目” | 命令由上游登记，插件去不掉 |
| `plugins/coding/test/mutations.ts`、`test/things/mutations.ts` | 两条测试规则跟着上面的改动更新 | 上游提交前会检查 |
| `src/things/names.ts` | 自带条目（技能、备份等）跟着界面语言显示，Hooty 云在英文里也不显示存的旧名 | 存的是英文名，界面上没有替换点 |
| `plugins/translations/catalogs/zh-Hans`、`zh-Hant` | 把中文改得更口语、更好懂 | 插件只能整份替换文案，不能只改几条 |
| `src/api/v1/shared/hooty-cloud.ts`（新）、`src/api/v1/shared/providers.ts`、`plugins/radius/gateway.ts` | 默认连 Hooty 云；官方的登录和 API 密钥不会发给我们 | 默认地址写死在代码里 |
| `plugins/providers/model-provider-account.ts` | 自定义 Claude 模型按协议和 ID 从内置表补齐自适应思考设置，显式配置优先，避免对话和压缩请求被拒绝 | 自定义模型的运行时定义由提供商插件内部生成 |
| `plugins/things/add-offers.ts` | 暂时隐藏 Google AI Ultra 的新增入口，已有连接和普通 Google 服务不受影响 | 设置和首次引导共用的新增列表没有过滤扩展点 |
| `plugins/radius/`、`plugins/providers/contract.ts`、`plugins/home/`、`plugins/backup/`、`plugins/onboarding/steps/share.tsx` | Hooty 云还没有的功能（模型、云备份）不显示，后台也不去问 | 都是上游组件内部的判断 |
| `plugins/radius/mcp-sync.ts` | 联网搜索的工具名用 `hooty`，不用 `radius` | 名字写死在代码里，AI 和看步骤的人都会看到 |
| `plugins/radius/contract.server.ts` | 多给插件一个函数：从云端地址算出账号站地址 | “去管理”要用，上游没有公开 |
| `plugins/radius/roster-hint.ts`（新）、`roster-sync.ts`、`remote-protocol.ts`、`remote-link.ts`、`remote.ts` | 团队里的人变了，马上重新拉名单，不用等 5 分钟 | 和云端的长连接在上游内部 |
| `plugins/ports/`、`plugins/radius/forward-cloud.ts`、`forward-ports.ts`（新）、`device-*.ts`、`remote*.ts`、`relay-origins.ts` | 电脑上的网站可以限时分享：密码或公开、到期自动停、随时停；AI 不能替主人分享 | 提前适配按机器管理的端口转发 v2，另保留 Hooty 的限时分享和权限限制 |
| `plugins/search/hooty-format.ts`（新）、`database.ts` | 旧版 Hooty 的中文搜索索引，打开时就地换成上游的写法 | 两边的格式版本号都是 2，上游看不出要换；重建会丢掉归档会话 |
| `src/things/row-tokens.ts`、`plugins/things/rows.tsx` | 输入行可以填日期和时间 | 上游的输入行只收文字 |
| `plugins/harness/runtime.ts` | 在别的机器上开的会话，第一次回答就能看到那边的 AGENTS.md | 上游的毛病：提前读的时候没带会话的身份，第一次读不到 |
| `plugins/radius/relayed.ts` | 机器离线、被移除时，步骤里写清楚原因，不只给一个代号 | 这句话写死在代码里 |
| `plugins/radius/credential.ts`、`plugins/providers/stored-credential.ts` | 退出登录时告诉云端；断网不再误报“要重新登录” | 登录逻辑在上游内部 |
| `plugins/translations/hooty.ts`、`hooty-abroad.ts`（新）、`languages.ts`、`web.ts` | Radius 在中文里统一换成“Hooty 云”，在英文等其他语言里换成“Hooty Cloud” | 同上，插件不能只改几条 |
| `plugins/auth/return-page.ts`、`callback-route.ts` | 登录完的那一页，中文浏览器显示中文，英文里的产品名也是 Hooty | 页面由服务端直接写出 |
| `plugins/sign-in/hooty-pages.ts`（新）、`link-page.ts`、`relayed.ts`、`invite.ts`、`owner.ts`、`device-link.ts` | 被邀请的人看到的那几页，中文浏览器显示中文，别的显示英文，名字和样子都是 Hooty 的 | 同上 |
| `plugins/home/intro.tsx`、`building-logo.tsx` | 标志的读屏名称写“Hooty” | 名字写死在组件里 |
| `src/installable.ts`、`src/web/public/`、`src/server.ts` | 加到主屏幕的名字、图标和网页标题是 Hooty | 静态文件，没有替换点 |
| 根目录 `scripts/fix-deps.mjs`、`../roam-mac/scripts/pieces-hooty.ts` | [取消写入时保护文件](apps/roam/docs/development-records/2026-12-28-修复取消写入导致文件截断.md)。源码安装、Mac 构建前和独立安装后都修补 `pi-durable 1.12.0` | `write`、`edit` 共用底层文件写入，插件无法控制文件打开后的分块写入 |

- 已经用过的实例会保留原来的起始应用，要在「偏好设置 → 起始应用」里选「编程」。

## 升级上游

只跟正式版本，整版合并，再去掉不要的。先确认使用当前源码的所有 Pi 没有在途任务，分别停机并备份数据目录、相邻的密钥目录和配套插件。`npm run stop` 只管 `.local/dev`。`npm run upstream` 和 `npm run setup` 会检查当前用户从本仓库运行的 Pi 服务和 supervisor，发现仍在运行的实例就停止操作，保留所有进程。直接执行 Git 合并、`npm install` 或 `npm ci` 会绕过脚本检查，整个升级期间不要启动源码实例。

```sh
npm run upstream -- <新版本标签>            # 更新本地 upstream 分支，不碰当前文件
git merge upstream                          # 和我们的改动合并，有冲突就逐个处理
npm install --ignore-scripts                # 底层包跟着换成配套版本，并更新 package-lock.json
npm run setup && npm run check              # 重装、检查，最后看一遍页面
```

`setup` 安装后以及 `check`、`dev`、`apply` 时会按 `apps/roam/package.json` 核对 Chord 和各个 Pi 直接依赖的实际版本。启动和热更新还会在同步插件前核对目标实例的 PID、运行版本和更新状态。逐个启动升级后的实例，核对版本、设备列表和会话。旧进程不会因文件更新而自动切换版本。

- 上游根目录 `package.json` 里的 `typescript`、`@biomejs/biome`、`@types/node` 换了版本时，这里的也要跟着换。
- `upstream` 分支只保留上游内容，导入脚本会清空 Google AI Ultra 的两个上游 OAuth 固定值，避免它们进入历史。合并时保留 Hooty 从服务环境读取客户端配置的实现。
- Google AI Ultra 模型登录需要为本应用配置已获准的 Google 桌面 OAuth 客户端。通过服务的密钥管理工具注入 `HOOTY_GOOGLE_AI_ULTRA_CLIENT_ID` 和 `HOOTY_GOOGLE_AI_ULTRA_CLIENT_SECRET`，重启服务后生效。两个值默认都为空，缺任一项时该模型登录会提示未配置。请勿写入代码、日志或版本库。更换客户端后需重新登录该模型。此配置与 Hooty 云账号登录分开。
- 以下改动已提前采用上游实现。同步新版本时保留 Hooty 的兼容扩展。
  - [`7b169fb99`](https://github.com/earendil-works/pi/commit/7b169fb99184f0e89157807742ed3c215f0daa44) 修复取消本机写入时文件被清空或截断的问题。仅修补 npm 的 `@earendil-works/pi-durable@1.12.0`。升级时先用未打写入补丁的新包通过 `scripts/test/durable-write.test.mjs`，再移除 `finishDurableWrite`、它的调用和 `scripts/test/fix-deps.test.mjs`。保留缺失的源码入口修正和文件行为回归测试。
  - [`99807607b`](https://github.com/earendil-works/pi/commit/99807607b652a36197568751315ed14405b5c9d4) 移除 Widget 顶部版本栏。合并时保留 Hooty 按当前页面地址撤销过期下载确认的逻辑。
  - [`3a25c0bad`](https://github.com/earendil-works/pi/commit/3a25c0bad01b379cd0ac10cd350ee3c0b8a7d1ef)：会话阅读者只能看到系统提示词的字符数。按 `getSystemMessageText` 合并正文和分节后计数。
  - [`c2e4c26cb`](https://github.com/earendil-works/pi/commit/c2e4c26cbe35fb019247e9bf0e651d6d8f353a9c)：AI 要有管理员权限才能删除、移走或停用工具集、设置和指令。关掉“继承”的地方不再收到上层的任何规则，包括智能体互通和插件自己的规则；要用就在那里单独显示。
  - [`e91f707a7`](https://github.com/earendil-works/pi/commit/e91f707a7853839919cf697d57227419dd67a655)：消息底部的扩展点 `MessageFoot`。保留 `author`、`input` 和 `AnswerFoot` 的 `branch` 参数。操作栏在 `plugins/hooty-ui/message-actions.tsx`。
- 已提前适配上游端口转发 v2（[`09062d6db`](https://github.com/earendil-works/pi/commit/09062d6db9f4ba47febe4885626e47c4ee970a6a)）。转发列表和管理入口跟随机器，AI 工具开关单独保留。首次启动时，插件把旧版配置升级到 v2，保留原有工具开关，移除旧的转发管理权限。禁用工具后，能看到机器的用户仍能看见转发列表。升级前请停机备份实例数据，回退时恢复配套的旧版程序和数据。
- 以后同步上游端口改动时，保留 Hooty 的限时分享、密码保护、到期撤销和服务端链接过滤。只有具备机器使用权限的所有者才能管理分享，AI 无法替人分享。
- 上游把组件测试换成了真实浏览器里的 `/v1/testing/component`，没有 `/v1/testing/page` 了。新写的组件测试都用新的。
- 从旧版 Hooty 升到 1.12.0，第一次打开搜索库会在事务里转换中文分隔符，保留归档会话的索引。升级后要检查普通和归档会话的中文搜索。回退时先停实例并保存新增数据，再从升级前的备份恢复配套的搜索库和 WAL。
- Hooty 从 npm 安装依赖，生成文件可能与上游源码仓库不同。如果 `host-bridge/test/build` 或 `html-widgets/test/state-bridge` 报生成内容不一致，在 `apps/roam` 下分别运行 `node --conditions=source plugins/host-bridge/spec/fixture/build.ts` 和 `node --conditions=source plugins/html-widgets/build-state-bridge.ts`，核对差异并复测。

首次启用 `WorkspaceChanges` 前停机备份实例。启动时 Chord 注册 v1 通知队列表和持久任务，无须手动执行 SQL。恢复会话后需要重新交还控制权。回退步骤见[会话清理与消息扩展开发记录](apps/roam/docs/development-records/2026-12-27-跟进会话清理与消息扩展.md)。

### 2026-12-26 升级验证记录

- 端口转发在 1.12.0 上单独适配 v2，沿用原有 AI 工具开关。用临时实例和本地模拟网关从 v1 升级，确认原有工具配置和分享地址保留，非所有者与 AI 收不到分享地址。停止分享后访客请求返回 404，重启后仍然失效。手机和桌面都验证了从 Hooty 云进入本设备设置再返回。
- 消息操作在点击时读取当前进度，减少流式回答期间已发送消息的重复渲染。回退确认期间如果收到了新消息，原确认不会删除它。补测了忙碌禁用和重新确认。修正了已发送消息中 @ 名称过早截断的问题。
- 端口和消息适配没有新增运行时配置或 SQL。Google AI Ultra 的配置见上文。新增的身份和云能力插件只供测试，`scripts/test-node.sh` 按版本建目录以保留测试进程名。整版升级仍需按上文备份数据并核对搜索索引。真实云账号、外部机器和 Windows 构建未在本轮验证。
- macOS 上 `npm run check` 通过。全量回归 13,153 项中 13,096 通过，46 跳过。首页测试缺少机器插件、密码框失焦及临时目录的权限和路径差异导致 11 项失败。修正测试和隔离目录后复跑所有受影响组，234 项全部通过。

## 在新机器上初始化

```sh
npm run setup
```

需要 Git、Bash、rsync、npm 和 Node >= 26.15.1，不需要 Cargo。脚本优先使用 macOS 已安装的 Pi Roam 自带的 Node（可用 `HOOTY_RUNTIME` 指定）。它按 `package-lock.json` 安装依赖，不运行第三方包的安装脚本，再跑一次 `scripts/fix-deps.mjs`：npm 上的 Pi 包写了源码入口却没带源码，不处理的话从源码启动会报找不到文件。

依赖改过后，已经在运行的开发实例要 `npm run stop` 再 `npm run dev` 才会用上，`npm run apply` 不够。

## 桌面外壳

macOS 开发版可以直接编译，需要 Xcode：

```sh
cd apps/roam-mac && xcodebuild -scheme Pi -derivedDataPath build/dd build
```

Windows 版只能在 Windows 上编译，还没有在本仓库里试过；Windows 安装包也还没做：上游的打包脚本要用它自己仓库里的 `packages/`、签名证书和更新地址，要先改成我们的。macOS 已有 GitHub Actions 自动构建和自动更新，见下。

### macOS 发布通道

三个插件的代码检查共用 Pi Roam 的 Biome 规则。界面插件同时使用上游格式，浏览器保留现有格式检查，电脑操作插件仅扫描插件源文件和测试。上游规则覆盖导出接口、入口、断言、变异测试路径、Radius 边界和翻译目录。后续回归还检查会话、消息、模型错误分类、小组件和电脑操作的会话生命周期。

`.github/workflows/mac.yml` 在推送到 `dev`、`main`，提交到 `main` 的 PR 和手动触发时运行只读检查。先用发布时的 Xcode（`apps/roam-mac/scripts/select-xcode.sh` 选定）编译 `Hooty Computer.app`，再执行 `npm run check`，再执行 `bash scripts/test-followup.sh`。本地复现时把 `CHROMIUM_BIN` 设为完整 Chrome for Testing 的可执行文件，把 `HOOTY_CHROMIUM_BIN` 设为应用同版的 `chrome-headless-shell`。更新内置引擎时同时核对工作流里完整版压缩包的 SHA-256。GitHub 的机器核少、界面是英文：少于 8 核时 `npm run check` 等其他检查跑完再开始浏览器测试，一次一个文件，单项时限从 60 秒放宽到 180 秒；测试只认 `data-*` 标记，不认界面文字。

只有 `main` 推送或手动选择 `main` 且检查通过时才会发布。构建前和推送版本标签前，脚本要求检查结果、事件提交、检出提交和远端 `main` 一致。发布版为 `Hooty.app`（`public` 版，`com.hooty.app`），开发版为 `Hooty Dev.app`（`dev` 版，`com.hooty.app.dev`）。发布版内置 Node 26.15.1、Pi Roam 和 Hooty 插件。应用每 4 小时检查 Sparkle 签名的 appcast，自动下载更新，退出或点“Restart to Update”时安装。

- 首次使用前，在终端运行一次 `apps/roam-mac/scripts/setup-mac-channel.sh`：在登录钥匙串里为 `hooty-mac` 生成 Sparkle 密钥，把私钥设成仓库密钥 `SPARKLE_PRIVATE_KEY`、公钥设成仓库变量 `MAC_SPARKLE_PUBLIC_KEY`。私钥不要提交，丢了这个密钥所有已装的 Hooty 都收不到更新。
- 没有 Apple 开发者证书，应用是 ad-hoc 签名的：第一次安装打开时系统会拦截，去“系统设置 → 隐私与安全性”点“仍要打开”。之后的自动更新不再需要这一步。
- 下载地址：每个版本的 GitHub Release（tag `v<版本号>`，例如 `v0.0.2`）里有对应的 `Hooty-<版本号>.dmg` 和更新说明；固定的预发布 `mac` 只保留 `appcast.xml` 作为 Sparkle 的更新源（`https://github.com/openseek-x/Hooty/releases/download/mac/appcast.xml`）。
- 版本号：自动递增。发布时取最近可达的 `v*` tag（还没有版本 tag 时用 `apps/roam-mac/version.txt`）作为当前版本，按 `x.y.z` 递增：`z` 最大 100、`y` 最大 20、`x` 不限，到上限后进位（例如 `0.0.100` 后是 `0.1.0`，`0.20.100` 后是 `1.0.0`）；构建时把下一个版本写进工作区的 `apps/roam-mac/version.txt`，作为应用版本（`CFBundleShortVersionString`）。每次构建的 `CFBundleVersion` 是提交时间到分钟（UTC），Sparkle 按它判断新旧。上传前先为通过检查的提交创建版本标签。上传中断后可在同一提交重试，不会移动已有标签。DMG 上传成功后发布版本，再更新 appcast。与版本匹配的更新说明同时用于 GitHub Release 和应用内更新提示。仓库里的 `version.txt` 是初始版本（当前 `0.0.1`），之后的版本由已发布的 tag 决定。
- 发布前把面向用户的新功能和修复写进 `.github/release-notes/v<版本号>.md`，例如 [v0.0.5](.github/release-notes/v0.0.5.md)。没有对应文案时仅显示版本名，发布流程不再摘录提交标题。
- 手动发布：在 Actions 里运行“macOS 发布”，或在本地 `gh workflow run mac.yml --ref main`。同一个提交重复运行不会重复发布（版本号是提交时间到分钟）。
- 发布中断时，在同一提交上重试。草稿会重新上传 DMG 和配套的签名清单 `appcast.xml`。版本已公开时，只读取原有文件，核验两份签名、构建号、下载地址和长度，再用原清单修复 `mac` 更新源。旧版本缺少签名清单或校验失败时停止，保留现有安装包和更新源。
- 本地复现构建：`node apps/roam-mac/scripts/pieces-hooty.ts --out "$TMPDIR/pieces"`（要用 Node 26.15.1），再在 `apps/roam-mac` 里依次运行 `./scripts/payload.sh "$TMPDIR/pieces"`、`PI_VARIANT=public PI_FEED_URL=… PI_SPARKLE_PUBLIC_KEY=… ./scripts/build-app.sh`、`PI_VARIANT=public DEVELOPMENT_TEAM= CODE_SIGN_IDENTITY= ./scripts/sign-app.sh "build/Hooty.app"`、`PI_VARIANT=public ./scripts/smoke-app.sh "build/Hooty.app"`、`PI_VARIANT=public DEVELOPMENT_TEAM= CODE_SIGN_IDENTITY= ./scripts/dmg.sh "build/Hooty.app"`。
- 应用名和 bundle id 已改成 Hooty 的（发布版 `Hooty` / `com.hooty.app`，本地开发版 `Hooty Dev` / `com.hooty.app.dev`）；发布后再改 bundle id 已装用户就收不到更新。

## 现在做到哪

- 布局和样子已改完。
- 设置都放进了“个人资料”那个弹窗。⌘K 里的“设置”打开的仍是上游的整页设置。
- 会话停下来等你回话时，左边列表仍显示“正在做”的眼睛：上游没有给出“在等人”这个状态，要改功能才行。
- 不登录就是纯本地，完整可用，不会向云端发任何请求。登录入口在设置的“Hooty 云”。云端是单独的服务，不在这个仓库，代码不公开。
- `npm run dev` 默认连本机 `http://127.0.0.1:8480` 的云端，没有也不影响使用。要连别的就在启动前设 `PI_ROAM_RADIUS_GATEWAY` 和 `PI_ROAM_RADIUS_SHELL`。海外默认网关为 `https://gw.hooty.dev`，账号站为 `https://hooty.dev`，远程页面使用 `*.hooty.cc`。海外站支持邮箱验证码登录，首次验证成功后自动注册。可以主动分享项目或会话、创建访客链接、管理团队和发布文件。发布默认仅自己可见。已登录的账号可使用联网搜索和网页读取，两项合计每人每天 100 次、全站每天 5000 次，北京时间零点重置。开启 Hooty 云工具后，搜索词或目标网址会交给 DeepSeek。国内验收网关仍限本人访问。
- 电脑上正在跑的网站可以从别处打开：在对应机器的设置里打开“端口转发”，填入端口，得到只有自己登录后能开的网址；要给别人看，再开一个有截止时间的分享，用密码或公开，随时能停。海外站已支持本机和添加的独立机器。“设置 → Hooty 云 → 端口转发”可直接进入本机设置。分享时限为 1 分钟至 30 天。独立机器只能确认转发编号和端口，换用同一端口运行其他服务前要先停止分享。本机为 Windows 时，网站停过一次就要重新分享。
- 各种语言的界面文案都不写 Radius 了：中文是“Hooty 云”，其他语言是“Hooty Cloud”。把 Hooty 叫作“Pi”的句子、插件页里上游的版本要求和文档名（Pi Roam）还没换，报错详情里的英文原文也还会写 Radius。
- 目前只在手机尺寸的浏览器中完成了受限环境验收，尚未在真实手机上验证公网访问。
- 桌面外壳的默认名称、bundle id 和更新地址已改成 Hooty 自己的；没有 Apple 开发者证书，仍是 ad-hoc 签名。
