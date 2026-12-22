# Hooty

基于 Pi Roam 的 AI 工作平台。界面优先用独立插件实现，插件做不到或硬绕更麻烦的地方才小改 `apps/roam/`。当前是源码开发环境，不是独立发行的桌面客户端。

## 本机预览

```sh
npm run dev      # 启动独立实例，或给已运行的实例生成新的本机登录链接
npm run status   # 查看端口、版本和进程
npm run apply    # 编辑 plugins/hooty-ui 后同步并热加载
npm run check    # 插件检查、类型检查、组件测试、浏览器测试、格式检查，并列出相对上游改过的文件
npm run stop     # 只停止 Hooty 开发实例
```

打开 `npm run dev` 输出的 `Open` 链接，进去就是新会话，直接输入任务。该链接具有所有者权限，勿分享或提交。预览工作台不需要配置模型；发送真实任务需在开发实例内添加模型。不要将该实例暴露到公网。

## 目录

- `apps/roam/`：[Pi 官方仓库](https://github.com/earendil-works/pi)里的 Pi Roam，正式版本 `v1.11.0`（`968e93846beaa5c881d32ed95dd8b7be072e323f`），加了下面列的改动。它的底层包（`pi-durable`、`pi-ai`、`chord` 等）从 npm 安装，版本和它配套，不在本仓库里。
- `apps/roam-mac/`、`apps/roam-windows/`：同一版本的 macOS 和 Windows 桌面外壳，目前和上游一字不差，名称、图标、签名和更新地址都还是 Pi 的。
- `apps/LICENSE`：上面三个目录的 MIT 许可证，版权归上游。
- `plugins/hooty-ui/`：Hooty 的界面插件，每个文件管什么见它自己的 [README](plugins/hooty-ui/README.md)。`test/pages.test.ts`（布局）和 `test/settings.test.ts`（设置）在临时实例和真实浏览器里把电脑和手机各走一遍，不调用真实模型。
- `branding/`：Hooty 字标、猫头鹰、应用图标的原始素材。插件里用的猫头鹰和眼睛是按它重画的 SVG。
- `.local/dev/`：开发实例的独立配置、登录凭据、数据库、日志与运行用插件副本，已忽略。不要编辑此处的插件，`apply` 会覆盖生成副本。独立实例并不是文件系统沙箱，授权后的工具仍然以本机用户运行。

## 对上游的改动

`npm run check` 最后会列出全部改动。每处只改必要的几行，不重构、不挪文件、不改内部包名。

| 文件（`apps/roam/` 下） | 改了什么 | 为什么不用插件 |
|---|---|---|
| `plugins/home/server.ts` | 全新安装默认打开新会话 | 上游只允许在没设置过时占位，插件抢不过自带首页 |
| `plugins/coding/rail-sections.tsx` | 侧边栏先列项目，再列会话 | 列表顺序写死，用样式调会和键盘顺序对不上 |
| `plugins/coding/rail-new.tsx` | 按钮写“新会话”，不写“新建” | 没有替换点，上游另有现成的词 |
| `plugins/coding/session-area.tsx` | 电脑上对话的标签写会话名，不写“聊天” | 标题写死在组件里 |
| `plugins/preferences/contract.web.ts`、`plugins/chrome/me-modal-route.tsx` | “个人资料”弹窗的栏目可以分组 | 插件能加栏目，但只能排进“你的偏好设置”一组 |
| `plugins/coding/rail-model.ts` | 插件给的菜单项和自带的同名时，用插件的 | 不改的话项目菜单里会有两个“设置” |
| `plugins/coding/pane-commands.tsx` | ⌘K 里去掉“显示所有条目” | 命令由上游登记，插件去不掉 |
| `plugins/coding/test/mutations.ts`、`test/things/mutations.ts` | 两条测试规则跟着上面的改动更新 | 上游提交前会检查 |
| `src/things/names.ts` | 自带条目（技能、备份等）跟着界面语言显示 | 存的是英文名，界面上没有替换点 |
| `plugins/translations/catalogs/zh-Hans`、`zh-Hant` | 把中文改得更口语、更好懂 | 插件只能整份替换文案，不能只改几条 |

- 已经用过的实例会保留原来的起始应用，要在「偏好设置 → 起始应用」里选「编程」。

## 升级上游

只跟正式版本，整版合并，再去掉不要的；每次只挑几处合，以后会越来越难合。先停止开发实例并备份 `.local/dev/`，然后：

```sh
npm run upstream -- <新版本标签>            # 把上游原版记到本地 upstream 分支，不碰当前文件
git merge upstream                          # 和我们的改动合并，有冲突就逐个处理
npm install --ignore-scripts                # 底层包跟着换成配套版本，并更新 package-lock.json
npm run setup && npm run check              # 重装、检查，最后看一遍页面
```

- 上游根目录 `package.json` 里的 `typescript`、`@biomejs/biome`、`@types/node` 换了版本时，这里的也要跟着换。
- `upstream` 分支只放上游原版，不要在上面改东西。

## 在新机器上初始化

```sh
npm run setup
```

需要 Git、Bash、rsync、npm 和 Node >= 26.15.1，不需要 Cargo。脚本优先使用 macOS 已安装的 Pi Roam 自带的 Node（可用 `HOOTY_RUNTIME` 指定）。它按 `package-lock.json` 安装依赖，不运行第三方包的安装脚本，再跑一次 `scripts/fix-deps.mjs`：npm 上的 Pi 包写了源码入口却没带源码，不处理的话从源码启动会报找不到文件。

## 桌面外壳

macOS 开发版可以直接编译，需要 Xcode：

```sh
cd apps/roam-mac && xcodebuild -scheme Pi -derivedDataPath build/dd build
```

Windows 版只能在 Windows 上编译，还没有在本仓库里试过。两个平台的正式安装包也还没做：上游的打包脚本要用它自己仓库里的 `packages/`、签名证书和更新地址，要先改成我们的。

## 现在做到哪

- 布局和样子已改完。
- 设置都放进了“个人资料”那个弹窗。⌘K 里的“设置”打开的仍是上游的整页设置。
- 会话停下来等你回话时，左边列表仍显示“正在做”的眼睛：上游没有给出“在等人”这个状态，要改功能才行。
- 设置里的备份、公开网址、Radius、本设备还在；Radius 仍是上游的远端服务。
- 桌面外壳的名称、图标、签名、更新地址和远端服务都还没换。
