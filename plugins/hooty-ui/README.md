# Hooty

只改样子和布局，加上弹窗里的设置。不加工具，也没有自己的数据：设置读写的都是上游原有的条目。

| 文件 | 管什么 |
|---|---|
| `web.tsx` | 入口：登记替换的组件，顶栏标志，输入框里的那一行 |
| `rail.tsx` | 侧边栏的头（标志、收起）和脚（头像菜单、收件箱、设置） |
| `share.tsx` | 会话右上角的“共享” |
| `marks.tsx` | 眼睛：正在做、做完了；以及出错的红色图标 |
| `hint.tsx` | 新会话页输入框里的提示语 |
| `settings.tsx` | 弹窗里的设置：AI（模型、给 AI 的说明、技能、常用提示词、外部工具）和更多（项目设置、高级） |
| `project-settings.tsx` | 一个项目自己的几样，和“单独改过的设置” |
| `settings-parts.tsx` | 上面两个共用的：原地点开条目、返回、同类条目的列表 |
| `note.tsx` | 写给 AI 的说明，停笔就存，第一次写才新建 |
| `settings.module.css` | 弹窗里这些栏目的排版 |
| `messages.ts` | 上面这些的中英文 |
| `theme.module.css` | 颜色、字、圆角（浅色、深色、跟随系统） |
| `shell.module.css` | 侧边栏、顶上、手机标签和抽屉 |
| `chat.module.css` | 新会话、对话、输入框 |
| `pages.module.css` | 看文件、设置、菜单、弹窗、按钮、提问卡 |

## 升级上游后要看的地方

- 样式主要靠 `data-*` 标记找位置。只有这几处没有标记，按类名片段找，上游改名就会失效：`rows_list`、`rows_row`、`rows_heading`、`rows_more`（设置里的行）、`thing_settings_headText`、`plugins_page_headText`（页面标题）、`module_popup`、`side-navigation-module_*`、`input-module_control`、`text-area-module_textarea`、`search-module_root`（组件库）。
- 插件样式比上游先加载，所以整体包在 `:root:root` 里压过上游。
- “设置”这个大标题和“项目”“最近”是用 CSS 写上去的，文字由 `web.tsx` 按语言给。
- 设置弹窗靠上游改过的三处才完整：分组标题（`preferences/contract.web.ts`、`chrome/me-modal-route.tsx`）和项目菜单里的“设置”（`coding/rail-model.ts`）。升级时改动丢了，栏目会全挤进“你的偏好设置”，菜单里会出现两个“设置”。
- `settings.tsx` 里的 `pi.mcp.files` 是写死的名字，上游没有公开这个条目。
- 失效时只是样子退回上游，不影响使用。`npm run check` 的浏览器测试会查到大部分。
