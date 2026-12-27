import AppKit
import ComputerCore

/// 开发用真实任务验收，不经过签名宿主，也不随发行包分发。目标、文字和文件名都是固定的；
/// 需要确认的步骤一律拒绝，因此不会覆盖、删除或发送任何内容。只输出步骤、状态和控件角色。
@MainActor enum LiveAccept {
    static func run(_ args: [String]) async throws {
        guard args.count == 2, ["textedit", "resume", "notes"].contains(args[0]), args[1].allSatisfy(\.isNumber)
        else {
            throw Refusal.unsupported
        }
        let edit = args[0] != "notes"
        let id = edit ? "com.apple.TextEdit" : "com.apple.Notes"
        guard let target = NSRunningApplication.runningApplications(withBundleIdentifier: id).first else {
            print("Live accept: open the app first")
            return
        }
        let surface = try LiveSurface(
            verify: {
                guard !target.isTerminated else { throw Refusal.stale }
                return target.processIdentifier
            },
            review: { step in
                print("Live accept: would ask \(step.risk.rawValue)")
                throw Refusal.actionDeclined
            })
        defer { surface.stop() }
        var known = Set(try surface.list().map(\.ref))
        func act(_ name: String, _ json: String, on view: LiveSurface.View? = nil) async throws -> LiveSurface.View
        {
            let start = ContinuousClock.now
            guard let raw = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else {
                throw Refusal.unsupported
            }
            let result: LiveSurface.Result
            if let view {
                result = try await surface.perform(LiveAction(raw), window: view.window, snapshot: view.snapshot)
            } else {
                result = try await surface.menu(raw["path"] as? [String] ?? [], window: nil)
            }
            try await Task.sleep(for: .milliseconds(400))
            let windows = try surface.list()
            let fresh = windows.first { !known.contains($0.ref) }
            known.formUnion(windows.map(\.ref))
            guard
                let window = fresh ?? windows.first(where: { $0.ref == view?.window })
                    ?? windows.first(where: \.main) ?? windows.first
            else { throw Refusal.unavailable }
            let next = try surface.observe(window.ref)
            let roles = Dictionary(grouping: next.nodes, by: \.role).mapValues(\.count).sorted { $0.key < $1.key }
            print(
                "Live accept: \(name) -> \(result.status.rawValue) windows \(windows.count) new \(fresh != nil) partial \(next.partial) \(roles.map { "\($0.key)=\($0.value)" }.joined(separator: " ")) \(ContinuousClock.now - start)"
            )
            return next
        }
        func first(_ view: LiveSurface.View, _ role: String, _ can: String, _ label: [String]? = nil) throws -> Int
        {
            guard
                let index = view.nodes.firstIndex(where: {
                    $0.role == role && $0.can?.contains(can) == true
                        && (label == nil || label!.contains($0.label ?? ""))
                })
            else {
                print("Live accept: missing \(role) \(can)")
                throw Refusal.unsupported
            }
            return index
        }
        func save(_ panel: LiveSurface.View) async throws {
            let field = try first(panel, "textField", "setText")
            var view = try await act(
                "name", #"{"kind":"setText","ref":\#(field),"text":"Hooty 验收 \#(args[1])"}"#, on: panel)
            view = try await act("desktop", #"{"kind":"key","key":"d","modifiers":["command"]}"#, on: view)
            // 存到哪里以面板显示的位置为准，不能只看按键是否发出。
            func place(_ view: LiveSurface.View) throws -> (index: Int, desktop: Bool) {
                let index = try first(view, "popup", "click", ["位置：", "Where:"])
                return (index, ["桌面", "Desktop"].contains(view.nodes[index].value ?? ""))
            }
            var target = try place(view)
            print("Live accept: shortcut reached desktop \(target.desktop)")
            if !target.desktop {
                view = try await act("places", #"{"kind":"click","ref":\#(target.index)}"#, on: view)
                let item = try first(view, "menuItem", "click", ["桌面", "Desktop"])
                view = try await act("pick", #"{"kind":"click","ref":\#(item)}"#, on: view)
                target = try place(view)
                print("Live accept: menu reached desktop \(target.desktop)")
            }
            guard target.desktop else { throw Refusal.unsupported }
            let button = try first(view, "button", "click", ["保存", "存储", "Save"])
            _ = try await act("confirm", #"{"kind":"click","ref":\#(button)}"#, on: view)
        }
        let text = "Hooty 验收购物清单 \(args[1])\\n牛奶\\n鸡蛋\\n面包 🦉"
        if args[0] == "resume" {
            // 接着上一次停下的存储面板继续，不再新建文稿。
            for window in try surface.list() {
                let view = try surface.observe(window.ref)
                print(
                    "Live accept: window \(window.width)x\(window.height) nodes \(view.nodes.count) partial \(view.partial) sheet \(view.nodes.contains { $0.role == "sheet" })"
                )
                if view.nodes.contains(where: { $0.role == "sheet" }) { return try await save(view) }
            }
            throw Refusal.unavailable
        }
        var view = try await act("new", #"{"kind":"menu","path":["文件","\#(edit ? "新建" : "新建备忘录")"]}"#)
        let editor = try first(view, "textArea", "type")
        view = try await act(
            "write", #"{"kind":"\#(edit ? "setText" : "type")","ref":\#(editor),"text":"\#(text)"}"#, on: view)
        let written = view.nodes.contains { $0.role == "textArea" && $0.value?.contains("鸡蛋") == true }
        print("Live accept: text read back \(written)")
        guard edit, written else { return }
        view = try await act("save", #"{"kind":"key","key":"s","modifiers":["command"]}"#, on: view)
        try await save(view)
    }
}
