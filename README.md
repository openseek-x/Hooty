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

**Mac 版需要 Apple 芯片和 macOS 26.2 或更高版本。** 安装包自带浏览器。

1. [下载 Hooty](https://github.com/openseek-x/Hooty/releases/latest)，打开 `.dmg`，将 Hooty 拖入「应用程序」。
2. 打开「设置 → 模型」，用自己的账号或 API 密钥连接模型服务。
3. 新建会话，选择模型和审批模式。希望每次修改文件前都由你确认，就选「每次询问」。

<details>
<summary>macOS 阻止首次打开怎么办？</summary>

当前安装包尚未经过 Apple 公证。请先确认它来自本仓库的发布页，再前往「系统设置 → 隐私与安全性」选择「仍要打开」。

</details>

## 数据和权限

- **本机使用**无需登录 Hooty 云。项目文件和会话保存在你的电脑上。使用在线模型时，对话和任务涉及的文件内容会发送给所选模型服务。
- **工具审批**按会话设置。默认的「智能审批」会对部分高风险命令请求确认，允许直接编辑文件。只想让 Hooty 读文件时，选择「只读模式」。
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

<details>
<summary>对上游的改动</summary>

| Mac 客户端文件（相对 `apps/roam-mac/`） | 改动 | 需要在原生端实现的原因 |
| --- | --- | --- |
| `PiKit/Sources/Window/` 下的 `PiPage.swift`、`PiWindow.swift`、`WindowCover.swift`、`LaunchScreen.swift` | 本机窗口首次加载时显示晨光动画，页面就绪后退场 | 启动时网页插件尚未加载，窗口负责呈现等待与恢复操作 |
| `PiKit/Package.swift`、`PiKit/Sources/Resources/` | 随包提供字标字体子集和许可 | 首帧需要直接读取本地字形 |
| `PiKit/Tests/Window/LaunchScreenTests.swift`、`UITests/Support/PiRoam.swift` | 验证启动状态和实际绘制，按当前命令行输出识别测试服务 | 网页测试覆盖不到 SwiftUI 和 Mac 启动流程 |

</details>

## 许可证

Hooty 客户端采用 [MIT 许可证](LICENSE)。Mac 启动字标的资源圆体子集采用 [SIL OFL 1.1](apps/roam-mac/PiKit/Sources/Resources/OFL.txt)。

## 鸣谢

感谢上游项目 [Pi Roam](https://github.com/earendil-works/pi) 的开发者和贡献者。相关代码遵循 [MIT 许可证](apps/LICENSE)。
