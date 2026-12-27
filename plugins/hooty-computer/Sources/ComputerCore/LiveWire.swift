import Foundation

/// 通用界面的请求通道。对端只能是已核验的 Hooty 服务；它不能传入进程号、路径、授权或确认结果。
@MainActor package enum LiveWire {
    enum Command: Equatable {
        case windows, release
        case observe(UUID)
        case capture(UUID)
        case act(LiveAction, window: UUID, snapshot: UUID)
        case menu([String], window: UUID?)
    }
    private struct Reply: Encodable {
        var status: String
        var windows: [LiveSurface.Window]?
        var view: LiveSurface.View?
        var picture: LiveSurface.Picture?
        var choices: [String]?
        var pressed: Int?
    }
    nonisolated static let requestLimit = 262_144
    static let replyLimit = 1_048_576

    static func decode(_ data: Data) throws -> Command {
        guard let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw Refusal.unsupported
        }
        let keys = Set(raw.keys)
        func id(_ key: String) throws -> UUID {
            guard let text = raw[key] as? String, let id = UUID(uuidString: text) else { throw Refusal.stale }
            return id
        }
        switch raw["op"] as? String {
        case "windows" where keys == ["op"]: return .windows
        case "release" where keys == ["op"]: return .release
        case "observe" where keys == ["op", "window"]: return .observe(try id("window"))
        case "capture" where keys == ["op", "window"]: return .capture(try id("window"))
        case "act" where keys.isSubset(of: ["op", "window", "snapshot", "action"]):
            guard let body = raw["action"] as? [String: Any] else { throw Refusal.unsupported }
            let action = try LiveAction(body)
            if case .menu(let path) = action {
                guard raw["snapshot"] == nil else { throw Refusal.unsupported }
                return .menu(path, window: raw["window"] == nil ? nil : try id("window"))
            }
            return .act(action, window: try id("window"), snapshot: try id("snapshot"))
        default: throw Refusal.unsupported
        }
    }
    private static func handle(_ data: Data, _ connect: () async throws -> LiveSurface) async throws -> Reply {
        let command = try decode(data)
        let surface = try await connect()
        switch command {
        case .windows: return Reply(status: "listed", windows: try surface.list())
        case .release:
            surface.release()
            return Reply(status: "released")
        case .observe(let window): return Reply(status: "observed", view: try surface.observe(window))
        case .capture(let window): return Reply(status: "captured", picture: try await surface.capture(window))
        case .act(let action, let window, let snapshot):
            let result = try await surface.perform(action, window: window, snapshot: snapshot)
            // 面板和提示有出现动画，稍等再让对端读取新界面；选中文字不会引出新界面。
            var pause = 250
            if case .selectText = action { pause = 40 }
            try await Task.sleep(for: .milliseconds(pause))
            return Reply(status: result.status.rawValue, pressed: result.pressed)
        case .menu(let path, let window):
            let result = try await surface.menu(path, window: window)
            if result.choices == nil { try await Task.sleep(for: .milliseconds(250)) }
            return Reply(status: result.choices == nil ? result.status.rawValue : "menu", choices: result.choices)
        }
    }
    /// 界面变化、控件不支持等情况可以重新读取后继续；身份、权限或本人拒绝则关闭连接。
    static func ends(_ refusal: Refusal) -> Bool {
        [.outOfScope, .stopped, .permissionRevoked, .missingSystemPermission].contains(refusal)
    }
    package static func serve(_ connect: () async throws -> LiveSurface) async throws {
        while let line = await Task.detached(operation: {
            SurfaceWire.readFrame(STDIN_FILENO, limit: requestLimit)
        }).value {
            var closing = false
            var answer: Reply
            do { answer = try await handle(line, connect) } catch let refusal as Refusal {
                closing = ends(refusal)
                answer = Reply(status: String(describing: refusal))
            } catch { answer = Reply(status: "unavailable") }
            var data = try JSONEncoder().encode(answer)
            if data.count > replyLimit { data = try JSONEncoder().encode(Reply(status: "unavailable")) }
            data.append(10)
            try FileHandle.standardOutput.write(contentsOf: data)
            if closing { return }
        }
    }
}
