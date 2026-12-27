import AppKit

/// The same semantic requests for every surface. No target selection, grant,
/// raw attribute, selector, or action name can be supplied over this channel.
@MainActor public enum SurfaceWire {
    private struct Reply: Encodable {
        let status: String
        var windows: [Surface.Window]?
        var view: Surface.Snapshot?
        var snapshot: UUID?
        var commands: [DocumentMenu.Command]?
        var windowRef: UUID?
        var ref: UUID?
        var operation: String?
    }
    private struct Request: Decodable {
        let op: String
        var window, snapshot, ref: UUID?
        var text: String?
        var checked: Bool?
        var direction: Surface.Direction?
        var operation: NativeEffect.Operation?
    }
    enum Command: Equatable {
        case windows
        case observe(UUID)
        case menu
        case newDocument(snapshot: UUID, ref: UUID)
        case effect(window: UUID, operation: NativeEffect.Operation)
        case commitEffect(snapshot: UUID, ref: UUID, operation: NativeEffect.Operation)
        case perform(Surface.Action, snapshot: UUID, ref: UUID)
    }
    static func decode(_ data: Data) throws -> Command {
        let call = try JSONDecoder().decode(Request.self, from: data)
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw Refusal.unsupported
        }
        let keys = Set(object.keys)
        let action: Surface.Action
        switch call.op {
        case "windows" where keys == ["op"]: return .windows
        case "menu" where keys == ["op"]: return .menu
        case "newDocument" where keys == ["op", "snapshot", "ref"]:
            guard let id = call.snapshot, let ref = call.ref else { throw Refusal.stale }
            return .newDocument(snapshot: id, ref: ref)
        case "effect" where keys == ["op", "window", "operation"]:
            guard let window = call.window, let operation = call.operation else { throw Refusal.unsupported }
            return .effect(window: window, operation: operation)
        case "commitEffect" where keys == ["op", "snapshot", "ref", "operation"]:
            guard let snapshot = call.snapshot, let ref = call.ref, let operation = call.operation else {
                throw Refusal.stale
            }
            return .commitEffect(snapshot: snapshot, ref: ref, operation: operation)
        case "observe" where keys == ["op", "window"]:
            guard let window = call.window else { throw Refusal.stale }
            return .observe(window)
        case "fill", "replace":
            guard keys == ["op", "snapshot", "ref", "text"], let text = call.text else {
                throw Refusal.unsupported
            }
            action = call.op == "fill" ? .fill(text) : .replace(text)
        case "check" where keys == ["op", "snapshot", "ref", "checked"]:
            guard let checked = call.checked else { throw Refusal.stale }
            action = .check(checked)
        case "select" where keys == ["op", "snapshot", "ref"]:
            action = .select
        case "scroll" where keys == ["op", "snapshot", "ref", "direction"]:
            guard let direction = call.direction else { throw Refusal.unsupported }
            action = .scroll(direction)
        default: throw Refusal.unsupported
        }
        guard let id = call.snapshot, let ref = call.ref else { throw Refusal.stale }
        return .perform(action, snapshot: id, ref: ref)
    }
    private static func handle(_ data: Data, on driver: AXSurface) async throws -> Reply {
        let result: Outcome
        switch try decode(data) {
        case .windows: return Reply(status: "listed", windows: try driver.list())
        case .menu:
            let offer = try driver.menu()
            return Reply(status: "menu", snapshot: offer.snapshot, commands: offer.commands)
        case .newDocument(let id, let ref):
            switch try await driver.newDocument(snapshot: id, ref: ref) {
            case .verified(let created): return Reply(status: "verified", windowRef: created)
            case .deliveryUnknown: return Reply(status: "unknown")
            }
        case .effect(let window, let operation):
            let offer = try driver.effect(window: window, operation: operation)
            return Reply(status: "effect", snapshot: offer.snapshot, ref: offer.ref, operation: offer.operation)
        case .commitEffect(let id, let ref, let operation):
            let feedback = try await driver.commitEffect(snapshot: id, ref: ref, operation: operation)
            return Reply(status: feedback.rawValue)
        case .observe(let window): return Reply(status: "observed", view: try driver.observe(window))
        case .perform(let action, let id, let ref):
            result = try await driver.performReviewed(action, snapshot: id, ref: ref)
        }
        return Reply(status: result == .sent(.matched) ? "verified" : "unknown")
    }
    /// Test transport: launched by the isolated test runner with inherited
    /// stdin/stdout. A local endpoint can never inspect another process.
    public static func serveLocal() async throws {
        signal(SIGPIPE, SIG_IGN)
        let driver = try AXSurface(verify: {
            var poll = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
            guard Darwin.poll(&poll, 1, 0) >= 0, poll.revents & Int16(POLLHUP | POLLERR | POLLNVAL) == 0,
                !NSRunningApplication.current.isActive
            else { throw Refusal.stopped }
            return getpid()
        })
        try await serve(driver)
    }
    // The authenticated peer has at most one command outstanding. Bound
    // memory before decoding, reject malformed UTF-8, incomplete frames and
    // trailing commands instead of implicitly queuing another action.
    nonisolated static func readFrame(_ fd: Int32, limit: Int = 8192) -> Data? {
        var bytes = [UInt8](repeating: 0, count: 8194)
        var frame = Data()
        while frame.count <= limit {
            let n = Darwin.read(fd, &bytes, bytes.count)
            if n < 0 && errno == EINTR { continue }
            guard n > 0, frame.count + n <= limit + 1 else { return nil }
            frame.append(contentsOf: bytes.prefix(n))
            if let end = frame.firstIndex(of: 10) {
                guard end > 0, end == frame.count - 1 else { return nil }
                frame.removeLast()
                guard String(data: frame, encoding: .utf8) != nil else { return nil }
                return frame
            }
        }
        return nil
    }
    package static func serve(_ driver: AXSurface) async throws {
        defer { driver.stop() }
        while let line = await Task.detached(operation: { readFrame(STDIN_FILENO) }).value {
            let answer: Reply
            do { answer = try await handle(line, on: driver) } catch let error as Refusal {
                answer = Reply(status: String(describing: error))
            } catch { answer = Reply(status: "unsupported") }
            var data = try JSONEncoder().encode(answer)
            guard data.count <= 98304 else { return }
            data.append(10)
            try FileHandle.standardOutput.write(contentsOf: data)
            if !["verified", "observed", "listed", "menu", "effect"].contains(answer.status) {
                return
            }
        }
    }
}
