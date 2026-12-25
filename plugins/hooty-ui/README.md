# Hooty

样子和布局、弹窗里的设置，再加五件事：AI 运行危险命令前先问、把文件发布成链接、侧边栏写明“等你回话”、做完发通知、定时任务。

设置里自己的数据只有一条：“AI 运行命令或发布前”选的是哪一档。其他设置读写的都是上游原有的条目；通知开关存在浏览器里。定时任务另有两张自己的表（任务、运行记录），存在插件的数据目录里。

| 文件 | 管什么 |
|---|---|
| `web.tsx` | 入口：登记替换的组件，顶栏标志，输入框里的那一行 |
| `rail.tsx` | 侧边栏的头（标志、收起）和脚（头像菜单、收件箱、设置） |
| `share.tsx` | 会话右上角的“共享” |
| `marks.tsx` | 眼睛：正在做、做完了；以及出错的红色图标 |
| `hint.tsx` | 新会话页输入框里的提示语 |
| `settings.tsx` | 弹窗里的设置：AI（模型、给 AI 的说明、技能、常用提示词、外部工具）和更多（项目设置、Hooty 云、高级） |
| `project-settings.tsx` | 一个项目自己的几样，和“单独改过的设置” |
| `settings-parts.tsx` | 上面两个共用的：原地点开条目、返回、同类条目的列表 |
| `note.tsx` | 写给 AI 的说明，停笔就存，第一次写才新建 |
| `settings.module.css` | 弹窗里这些栏目的排版 |
| `guard-rules.ts` | 哪些命令要先问（删除、管理员权限、发到网上……），纯文本判断 |
| `worker.ts` | 会话进程的入口：装上那道关和发布的工具 |
| `ask-first.ts` | 那道关：拦在 AI 动手之前，停下来等答复 |
| `ask-command.ts`、`ask-publish.ts` | 什么时候要问：命令（直接跑的、脚本里跑的、往终端里敲的都管）、公开发布 |
| `publishing.ts`、`publishing-server.ts` | 发布：两边共用的约定；服务端替会话找云端要票据，登录令牌不进会话 |
| `publish-tools.ts` | 给 AI 的两个工具：发布、看发过哪些 |
| `publish-files.ts`、`publish-notes.ts` | 挑出能发的文件；提醒 AI 发出去后会用不了的写法 |
| `publish-card.tsx` | 对话里那张带链接的卡片 |
| `guard.ts`、`server.ts` | 那一档设置和审批请求的定义；只有主人能改，AI 改不了 |
| `approval.tsx` | 问的那两张卡片：命令、公开发布 |
| `search-cards.ts` | 联网搜索和读网页在对话步骤里显示成“搜索了…”“读了…” |
| `preferences.tsx` | “偏好设置”里的“确认和通知”一组；以后零散的开关也加在这里，不另开一栏 |
| `waiting.tsx` | 从收件箱读出哪些会话在等人回话，画在侧边栏行尾，也给通知用 |
| `notify.tsx`、`notify-*.ts`、`recent-sessions.ts` | 做完、出错、等回话时的系统通知 |
| `schedule.tsx`、`schedule.module.css` | 定时任务页：侧边栏入口（“新会话”下面）、画在编码应用主区域里的任务列表、新建/修改、运行记录 |
| `schedule.ts` | 定时任务两边共用的约定：页面对象、字段和限制、定时任务页的事物种类与视图编号 |
| `schedule-frequency.ts` | 频率选项和 cron 互转：每小时、每天、工作日、每周、每月、自定义 |
| `schedule-cron.ts` | cron 解析、按任务时区算下一次运行时间 |
| `schedule-server.ts` | 定时任务的两张表和调度循环：占住计划时间、到点发消息、错过和跳过 |
| `back-in.ts` | 手机远程打开时，浏览器清了数据后自己重新登录、回到原来的页面 |
| `messages.ts` | 上面这些的中英文 |
| `theme.module.css` | 颜色、字、圆角（浅色、深色、跟随系统） |
| `shell.module.css` | 侧边栏、顶上、手机标签和抽屉 |
| `chat.module.css` | 新会话、对话、输入框 |
| `pages.module.css` | 看文件、设置、菜单、弹窗、按钮、提问卡 |

## 命令确认管到哪里

- 默认只问危险的，设置里可以改成每条都问或不问。AI 改文件不问。
- 它防的是手滑，不是沙箱：命令去跑一个事先写好的脚本，脚本里做了什么看不到。
- 读不到设置时按默认的那一档；请求过期或被关掉，命令就不跑。

## 发布成链接

- 登录了 Hooty 云、云端开了、设置里的开关开着，AI 才有这两个工具。
- 默认只有自己能看。要让所有人都能看时先问，只有主人能答应。
- 点开头的文件、`node_modules`、快捷方式不传；有私钥就整个不发。别的密码、密钥认不出来。

## 通知的条件

- 要在每个浏览器里各开一次，页面得开着。Mac 应用和手机浏览器发不了。
- 正看着那个会话就不发；开着几个标签页也只发一条。

## 升级上游后要看的地方

- 侧边栏行尾的标记靠上游改过的三处（`coding/contract.web.ts`、`coding/web.tsx`、`coding/session-rows.tsx`）才能替换。升级时丢了，类型检查会报错。

- 样式主要靠 `data-*` 标记找位置。只有这几处没有标记，按类名片段找，上游改名就会失效：`rows_list`、`rows_row`、`rows_heading`、`rows_more`（设置里的行）、`thing_settings_headText`、`plugins_page_headText`（页面标题）、`module_popup`、`side-navigation-module_*`、`input-module_control`、`text-area-module_textarea`、`search-module_root`（组件库）。
- 插件样式比上游先加载，所以整体包在 `:root:root` 里压过上游。
- “设置”这个大标题和“项目”“最近”是用 CSS 写上去的，文字由 `web.tsx` 按语言给。
- “去管理”和发布要用 `plugins/radius/contract.server.ts` 里多公开的 `shellOf`。升级时丢了，类型检查会报错。
- 设置弹窗靠上游改过的三处才完整：分组标题（`preferences/contract.web.ts`、`chrome/me-modal-route.tsx`）和项目菜单里的“设置”（`coding/rail-model.ts`）。升级时改动丢了，栏目会全挤进“你的偏好设置”，菜单里会出现两个“设置”。
- `settings.tsx` 里的 `pi.mcp.files` 是写死的名字，上游没有公开这个条目。
- 失效时只是样子退回上游，不影响使用。`npm run check` 的浏览器测试会查到大部分。
