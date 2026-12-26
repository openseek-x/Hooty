import AppKit

/// The same semantic requests for every surface. No target selection, grant,
/// raw attribute, selector, or action name can be supplied over this channel.
@MainActor public enum SurfaceWire {
    private struct Reply: Encodable {
        let status: String
        var windows: [Surface.Window]?
        var view: Surface.Snapshot?
    }
    private struct Request: Decodable {
        let op: String
        var window, snapshot, ref: UUID?
        var text: String?
        var checked: Bool?
    }
    private static func handle(_ data: Data, on driver: AXSurface) throws -> Reply {
        let call = try JSONDecoder().decode(Request.self, from: data)
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw Refusal.unsupported
        }
        let keys = Set(object.keys)
        let result: Outcome
        switch call.op {
        case "windows" where keys == ["op"]: return Reply(status: "listed", windows: try driver.list())
        case "observe" where keys == ["op", "window"]:
            guard let window = call.window else { throw Refusal.stale }
            return Reply(status: "observed", view: try driver.observe(window))
        case "fill" where keys == ["op", "snapshot", "ref", "text"]:
            guard let id = call.snapshot, let ref = call.ref, let text = call.text else { throw Refusal.stale }
            result = try driver.perform(.fill(text), snapshot: id, ref: ref)
        case "check" where keys == ["op", "snapshot", "ref", "checked"]:
            guard let id = call.snapshot, let ref = call.ref, let checked = call.checked else {
                throw Refusal.stale
            }
            result = try driver.perform(.check(checked), snapshot: id, ref: ref)
        default: throw Refusal.unsupported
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
    nonisolated static func readFrame(_ fd: Int32) -> Data? {
        var bytes = [UInt8](repeating: 0, count: 8194)
        var frame = Data()
        while frame.count <= 8192 {
            let n = Darwin.read(fd, &bytes, bytes.count)
            if n < 0 && errno == EINTR { continue }
            guard n > 0, frame.count + n <= 8193 else { return nil }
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
            do { answer = try handle(line, on: driver) } catch let error as Refusal {
                answer = Reply(status: String(describing: error))
            } catch { answer = Reply(status: "unsupported") }
            var data = try JSONEncoder().encode(answer)
            guard data.count <= 98304 else { return }
            data.append(10)
            try FileHandle.standardOutput.write(contentsOf: data)
            if !["verified", "observed", "listed"].contains(answer.status) { return }
        }
    }
}
