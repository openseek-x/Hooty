import AppKit
import ComputerCore
import WebKit

/// 开发用实测，不随发行包分发。用自建的网页窗口验证网页类输入框、长列表和滚轮；
/// `live-count` 只读取指定应用主窗口的控件数量，不输出标题、名称或内容。
@MainActor enum LiveWeb {
    static func fixture() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let window = NSWindow(
            contentRect: NSRect(x: 120, y: 120, width: 700, height: 500), styleMask: [.titled, .closable],
            backing: .buffered, defer: false)
        window.title = "Hooty web fixture"
        let web = WKWebView(frame: window.contentLayoutRect)
        let rows = (0..<900).map { "<button>row \($0)</button><br>" }.joined()
        web.loadHTMLString(
            """
            <body style="margin:0"><div style="height:380px;overflow:auto">\(rows)</div>
            <div id=e contenteditable role=textbox aria-label=message style="height:80px;border:1px solid"
            onkeydown="if(event.key=='Enter'&&!event.shiftKey){this.textContent='SENT';event.preventDefault()}">old text</div></body>
            """, baseURL: nil)
        window.contentView = web
        app.finishLaunching()
        window.orderBack(nil)
        Task {
            try? await Task.sleep(for: .seconds(40))
            exit(0)
        }
        app.run()
    }
    /// 带通知介绍的真实弹窗：按下「继续」后窗口标题会改变，用来核对是否真的没有点下去。
    static func noticeFixture() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let window = NSWindow(
            contentRect: NSRect(x: 160, y: 160, width: 600, height: 420), styleMask: [.titled, .closable],
            backing: .buffered, defer: false)
        window.title = "Hooty notice fixture"
        app.finishLaunching()
        window.orderBack(nil)
        let alert = NSAlert()
        alert.messageText = "不错过每一个提醒事项"
        alert.informativeText = "在提醒事项到期时接收通知。"
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "以后")
        alert.beginSheetModal(for: window) { _ in window.title = "pressed" }
        Task {
            try? await Task.sleep(for: .seconds(20))
            exit(0)
        }
        app.run()
    }
    static func notice() async throws {
        let child = Process()
        child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        child.arguments = ["notice-fixture"]
        try child.run()
        defer { child.terminate() }
        try await Task.sleep(for: .seconds(2))
        guard let app = NSRunningApplication(processIdentifier: child.processIdentifier) else {
            throw Refusal.unavailable
        }
        for step in ["继续", "return", "以后"] {
            var asked = "nothing"
            let live = try LiveSurface(
                verify: { app.processIdentifier },
                review: { change in
                    asked = "\(change.risk.rawValue), notice shown \(change.notice?.contains("接收通知") == true)"
                    throw Refusal.actionDeclined
                })
            defer { live.stop() }
            guard let window = try live.list().first else { throw Refusal.unavailable }
            let view = try live.observe(window.ref)
            var body: [String: Any] = ["kind": "key", "key": "return"]
            if step != "return" {
                guard let index = view.nodes.firstIndex(where: { $0.role == "button" && $0.label == step }) else {
                    throw Refusal.unsupported
                }
                body = ["kind": "click", "ref": index]
            }
            var outcome = "done"
            do {
                _ = try await live.perform(LiveAction(body), window: view.window, snapshot: view.snapshot)
            } catch let refusal as Refusal { outcome = "refused \(refusal)" }
            try await Task.sleep(for: .milliseconds(500))
            let pressed = try live.list().contains { $0.title == "pressed" }
            print("Live notice: \(step) -> \(outcome); asked \(asked); dialog closed \(pressed)")
        }
    }
    private static func surface(_ app: NSRunningApplication, allow: Bool) throws -> LiveSurface {
        try LiveSurface(
            verify: {
                guard !app.isTerminated else { throw Refusal.stale }
                return app.processIdentifier
            },
            review: { step in
                print("Live web: asked \(step.risk.rawValue)")
                guard allow else { throw Refusal.actionDeclined }
            })
    }
    static func count(_ id: String) throws {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: id).first else {
            return print("Live count: not running")
        }
        let live = try surface(app, allow: false)
        defer { live.stop() }
        guard let window = try live.list().first(where: \.main) else { return print("Live count: no window") }
        let start = ContinuousClock.now
        let view = try live.observe(window.ref)
        let inputs = view.nodes.filter { $0.can?.contains("type") == true }.count
        print(
            "Live count: nodes \(view.nodes.count) partial \(view.partial) inputs \(inputs) \(ContinuousClock.now - start)"
        )
    }
    static func run() async throws {
        let child = Process()
        child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        child.arguments = ["web-fixture"]
        try child.run()
        defer { child.terminate() }
        try await Task.sleep(for: .seconds(3))
        guard let app = NSRunningApplication(processIdentifier: child.processIdentifier) else {
            throw Refusal.unavailable
        }
        let live = try surface(app, allow: true)
        defer { live.stop() }
        func look() throws -> LiveSurface.View {
            guard let window = try live.list().first else { throw Refusal.unavailable }
            return try live.observe(window.ref)
        }
        func input(_ view: LiveSurface.View) throws -> Int {
            guard let index = view.nodes.firstIndex(where: { $0.can?.contains("type") == true }) else {
                print("Live web: no input among \(view.nodes.count)")
                throw Refusal.unsupported
            }
            return index
        }
        func act(_ name: String, _ make: (LiveSurface.View) throws -> [String: Any]) async throws {
            let view = try look()
            let body = try make(view)
            do {
                let result = try await live.perform(LiveAction(body), window: view.window, snapshot: view.snapshot)
                print("Live web: \(name) -> \(result.status.rawValue)")
            } catch let refusal as Refusal { print("Live web: \(name) -> refused \(refusal)") }
            let next = try look()
            let first = next.nodes.first { $0.label == "row 0" }?.frame?[1] ?? 0
            print(
                "  nodes \(next.nodes.count) partial \(next.partial) row 0 y \(first) input \(next.nodes[try input(next)].value ?? "-")"
            )
        }
        for _ in 0..<20 {
            if try look().nodes.contains(where: { $0.can?.contains("type") == true }) { break }
            try await Task.sleep(for: .milliseconds(300))
        }
        try await act("setText") { ["kind": "setText", "ref": try input($0), "text": "新内容 🦉"] }
        try await act("two lines") { ["kind": "setText", "ref": try input($0), "text": "第一行\n第二行"] }
        try await act("select") { ["kind": "selectText", "ref": try input($0), "text": "第二行"] }
        try await act("click point") {
            let frame = $0.nodes[try input($0)].frame ?? [0, 0, 0, 0]
            return ["kind": "click", "x": frame[0] + frame[2] / 2, "y": frame[1] + 10]
        }
        try await act("type") { _ in ["kind": "type", "text": "+追加"] }
        try await act("scroll") { view in
            guard let area = view.nodes.firstIndex(where: { $0.can?.contains("scroll") == true }) else {
                throw Refusal.unsupported
            }
            return ["kind": "scroll", "ref": area, "direction": "down"]
        }
    }
}
