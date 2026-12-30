# Changelog

## [0.8.6]

- 群聊和共享机 Bot 使用按发起人和请求隔离的临时浏览器。已有登录页和移交给其他任务的标签不可复用。回合结束时归还控制权。

## [0.8.5] — 开发预览

- 修复高分屏上滚动后首次点击偶尔落空的问题。重启画面采集时保留当前缩放，确保按下与松开指向同一位置。

## [0.8.4] — 开发预览

- 修复前进或后退从缓存恢复页面后，标题空白、加载状态不结束及导航按钮未更新的问题。
- 网页统一使用工作区顶部标签栏。起始页搜索、普通链接、历史记录和书签在当前页打开，右键新开和独立弹窗显示在顶部。修复恢复旧会话时多出空白浏览器标签的问题。
- 拖动分隔条时连续调整网页宽度，横向收窄时保留字号，减少画面缩放和位置跳动。
- 修复高分屏滚动、输入时画面不更新的问题，校准鼠标与元素点击位置，缩短滚动后首次点击的显示延迟。新标签默认使用低延迟 JPEG，可在「画面与声音」中切换到 WebRTC。
- 书签、历史、浏览环境、管理统计与文档正文按需订阅，切换页面时撤下旧内容，下载列表跟随实时连接。
- 永久移除人员时收回共享并清理其个人与命名环境。保留归档会话关联的浏览数据。

## [0.8.3] — development preview

- Fix a crash when the macOS client opens the system print panel. Give each PDF operation its own print info and check its print session before running it. No default printer is required. This fix is in the native client, not the Pi server.
- Send the sharp still again when the video repeats an unchanged frame. The page no longer stays blurred after it settles.
- Ask for the picture again when Chromium refuses it while it swaps pages. The live view no longer stays on "Connecting" after a navigation.
- Keep a pane resize that arrives while Chromium takes a screenshot. The page no longer stays at the old size with a frozen picture.

## [0.8.2] — development preview

- Pass the platform modifiers, virtual A key and Blink Select All command through the live view. Carry the pressed button on drag moves.
- Add a local context menu for the active page, including selection, links and printing. Cmd/Ctrl+P uses the current document's print layout; saving or showing the macOS print panel requires a separate click.
- Improve source JPEG quality and refresh settled WebRTC pictures without re-encoding them as video. Discard stale refreshes and skip congested sockets.
- Remove the rail's separate browser session creator. Open the browser beside an existing conversation instead.

## [0.8.1] — development preview

- Refresh the tab label when a site updates its title without navigating. Coalesce changes, recheck the active document and avoid extra history writes or control changes.

## [0.8.0] — development preview

- Ship Hooty's browser and a pinned Chromium Headless Shell in the macOS arm64 runtime. No separate user download, update channel or browser manager. The optional Chrome bridge is still off by default.
- Package only the reviewed engine tree and sign its native code. Resolve it from this running app snapshot, verify the engine files and negotiated version, and never silently fall back to a system browser. External executables remain a source-development option.
- Exercise the signed app copy in a clean home: verify the real protocol, read and click a page, then capture a JPEG. Test integrity failures, isolation between app versions and return to the previous runtime. No profile downgrade or notarization guarantee.

## [0.7.0] — development preview

- Create and rename up to 12 named environments per owner on this machine. Keep logins, history preferences, visits, bookmarks and processes separate. Reuse the selected environment for new tabs; never change the agent's temporary open policy.
- Stop without forgetting persistent logins. Require a matching name to delete an environment, and refuse while another session has open tabs or retained downloads. Protect against overlapping opens, stale identities and linked profile directories.
- Add an opt-in local Chrome preview with a separately installed MV3 extension. One paired panel, one user-selected live tab, read-only unless the user separately opts into clicks and scrolling. No agent integration, cookie import, port listener or reconnect.
- Test identity retention, concurrent access, real MV3 frames and revocation, plus a local folder backup and pull into a fresh server store. Store distribution, full cloud restore and extension security review remain outstanding.

## [0.6.0] — development preview

- Select text by region on a stable viewport snapshot or preview a bounded main-document quote. Reject stale, private, shared, delegated and recognized sensitive pages.
- Insert removable native quote chips and optional questions into exactly the current session and conversation, without sending or granting browser access. Allow explicit cropped JPEG attachments with boxes, arrows and undo.
- Show an independent, switchable Hooty pointer over verified targets, remeasure after reflow, and keep the last 12 sanitized steps in tab memory. Never relay this overlay to a shared device.
- Exercise real Composer drafts and uploads, isolation checks, target geometry after layout changes, interruptions and private reset.

## [0.5.0] — development preview

- Pause per-viewer capture on hidden surfaces; stop the cast with no audience. Wait for JPEG display acknowledgements and coalesce pending frames independently per socket.
- Negotiate local receive-only WebRTC on owner-controlled personal pages over the existing signed socket. Keep input on the original control channel. Switch after a real decoded frame, with automatic or manual JPEG fallback.
- Offer opt-in same-origin media element audio with separate detection, unmute and mute controls. No system audio, microphone, DRM support or remote media sharing.
- Exercise real Chromium peer connections, privacy changes, loss of WebRTC, live drawing, media controls and a local audio/flash alignment fixture.

## [0.4.0] — development preview

- Run a supervised local engine per profile. Negotiate a private IPC channel, filter commands and events, lock profile directories, flush Chromium before shutdown and release the task proxy on exit.
- Scope worker operations to the active Durable run. Revoke on run end, worker loss and expiry; retire unused temporary pages and preserve manual handoffs briefly.
- Add local browser and data controls, including personal profile usage, process state, HTTP cache, cookies, reset, bookmarks, history and session downloads.
- Pair a single owner device on an already approved HTTPS host. Allow live view or control for one tab, never the local library or file APIs. No cloud relay or automatic reconnect.

## [0.3.0]

- Start a private browsing session directly from the rail, without a configured model or sending a message.
- Add per-tab 50–200% zoom, full-screen mode, and submit-only address bar search with a choice of three engines.
- Isolate downloads by GUID, enforce size and extension limits, show progress, cancel, save via an authenticated local attachment, and remove isolated copies.
- Stop sensitive agent actions for a time-limited, single-use approval. High-risk steps require manual handling. Confirm selected uploads before sending.
- Test zoomed input, fullscreen restoration, concurrent approvals and actual download transfers on Pi Roam 1.12.

## [0.2.0]

- Add local history and bookmarks, filtering, removal, history controls, and reopening links in a new tab.
- Highlight and navigate page text in place. Add pane shortcuts for find, address, bookmark and takeover.
- Keep private and temporary pages out of the library. Restrict agent history navigation to never-handed-off task tabs.

## [0.1.0]

- First browser pane, CDP host, per-profile Chromium processes, control handoff, agent tools and policy checks.
