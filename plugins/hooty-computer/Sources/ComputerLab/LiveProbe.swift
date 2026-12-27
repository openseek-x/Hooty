import AppKit
import ComputerCore

/// 开发用实测，不随发行包分发。只操作 TextEdit 里由测试新建的文稿：
/// 窗口标题必须以测试文件名开头，所有确认一律拒绝并计数。
/// 只输出状态和数量，不输出标题、标签或正文。
@MainActor enum LiveProbe {
    static func run(_ args: [String]) async throws {
        guard args.count >= 2, args[0].hasPrefix("/private/tmp/hooty-probe."),
            let target = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.TextEdit").first
        else {
            print("Live probe: needs a /private/tmp/hooty-probe.* fixture open in TextEdit and a step list")
            return
        }
        let file = URL(fileURLWithPath: args[0])
        var asked: [String] = []
        let surface = try LiveSurface(
            verify: {
                guard !target.isTerminated else { throw Refusal.stale }
                return target.processIdentifier
            },
            review: { change in
                asked.append(change.risk.rawValue)
                throw Refusal.actionDeclined
            })
        defer { surface.stop() }
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
        for step in args.dropFirst() {
            let start = ContinuousClock.now
            asked = []
            guard
                let window = try surface.list().first(where: {
                    $0.title?.hasPrefix(file.lastPathComponent) == true
                })
            else {
                print("Live probe: fixture window not listed")
                return
            }
            var outcome: String
            do {
                if step == "capture" {
                    let picture = try await surface.capture(window.ref)
                    outcome =
                        "\(picture.width)x\(picture.height) scale \(picture.scale) \(picture.jpeg.count) bytes"
                    try picture.jpeg.write(to: file.deletingLastPathComponent().appendingPathComponent("shot.jpg"))
                } else {
                    let view = try surface.observe(window.ref)
                    guard let editor = view.nodes.firstIndex(where: { $0.role == "textArea" }) else {
                        throw Refusal.stale
                    }
                    let area = view.nodes.firstIndex(where: { $0.role == "scrollArea" }) ?? editor
                    let json = step.replacingOccurrences(of: "\"EDITOR\"", with: String(editor))
                        .replacingOccurrences(of: "\"AREA\"", with: String(area))
                    guard let raw = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
                    else {
                        throw Refusal.unsupported
                    }
                    let result = try await surface.perform(
                        LiveAction(raw), window: window.ref, snapshot: view.snapshot)
                    outcome = "\(result.status.rawValue) choices \(result.choices?.count ?? 0)"
                }
            } catch let refusal as Refusal { outcome = "refused \(refusal)" }
            let editorLength = try surface.observe(window.ref).nodes.first { $0.role == "textArea" }?.value?.count
            let size = try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int
            let kind =
                step.split(separator: "\"").dropFirst(2).first(where: { $0 != ":" }).map(String.init) ?? step
            let same = NSWorkspace.shared.frontmostApplication?.processIdentifier == front
            print(
                "Live probe: \(kind) -> \(outcome); asked \(asked); editor \(editorLength ?? -1) chars; file \(size ?? -1) bytes; front restored \(same); \(ContinuousClock.now - start)"
            )
        }
    }
}
