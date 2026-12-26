import AppKit
import ComputerCore

/// An inherited pipe to our bundled fixture only. No network or general-purpose
/// screenshot endpoint; the child cannot accept paths, PIDs, regions or titles.
@MainActor final class FixturePipe {
    private let child = Process()
    private let input = Pipe(), output = Pipe()
    private var instance: NSRunningApplication?
    func launch(_ url: URL) async throws -> NSRunningApplication {
        try PilotChannel.checkBundle()
        let expected = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/ComputerFixture.app")
        guard url.path == expected.path, url.resolvingSymlinksInPath().path == url.path,
            Bundle(url: url)?.bundleIdentifier == Scope.fixtureID
        else { throw Refusal.outOfScope }
        child.executableURL = url.appendingPathComponent("Contents/MacOS/ComputerFixture")
        child.arguments = ["--paired", String(getpid())]
        child.standardInput = input
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        child.environment = ["LANG": "en_US.UTF-8"]
        try child.run()
        let ready = try await receive()
        guard ready == Data("ready".utf8), child.isRunning,
            let app = NSRunningApplication(processIdentifier: child.processIdentifier),
            app.bundleURL?.standardizedFileURL.path == url.path, app.bundleIdentifier == Scope.fixtureID,
            AXFixtureDriver.childStart(app) != nil,
            app.executableURL?.standardizedFileURL.path == child.executableURL?.path
        else { throw Refusal.outOfScope }
        instance = app
        return app
    }
    private func receive() async throws -> Data {
        let handle = output.fileHandleForReading
        return try await Task.detached {
            func exact(_ count: Int) throws -> Data {
                var bytes = Data()
                let deadline = ContinuousClock.now + .seconds(4)
                while bytes.count < count {
                    var event = pollfd(fd: handle.fileDescriptor, events: Int16(POLLIN), revents: 0)
                    guard ContinuousClock.now < deadline, poll(&event, 1, 4000) > 0,
                        let part = try handle.read(upToCount: count - bytes.count), !part.isEmpty
                    else { throw Refusal.unavailable }
                    bytes.append(part)
                }
                return bytes
            }
            let count = try exact(4).reduce(0) { ($0 << 8) + Int($1) }
            guard count > 0, count <= 96000 else { throw Refusal.unavailable }
            return try exact(count)
        }.value
    }
    func capture(_ target: String) async throws -> WindowFrame {
        guard ["draft-a", "draft-b"].contains(target), child.isRunning, let instance, !instance.isTerminated,
            instance.processIdentifier == child.processIdentifier
        else { throw Refusal.stale }
        let nonce = UUID().uuidString
        try input.fileHandleForWriting.write(contentsOf: Data("\(nonce) \(target)\n".utf8))
        let packet = try await receive()
        guard packet.starts(with: nonce.utf8), instance.processIdentifier == child.processIdentifier,
            child.isRunning, !instance.isTerminated
        else { throw Refusal.stale }
        let content = packet.dropFirst(nonce.utf8.count)
        guard !content.isEmpty else { throw Refusal.unsupported }
        let frame = try JSONDecoder().decode(WindowFrame.self, from: content)
        guard frame.target == target else { throw Refusal.stale }
        return frame
    }
    func close() {
        try? input.fileHandleForWriting.close()
        if child.isRunning { child.terminate() }
        instance = nil
    }
}
