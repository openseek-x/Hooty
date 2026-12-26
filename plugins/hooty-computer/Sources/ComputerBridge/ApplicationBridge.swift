import AppKit
import ComputerCore

/// Separate signed profile and wire from the fixture. A connection is pinned
/// to exactly one reviewed application. Installed apps expose metadata only.
@MainActor final class ApplicationBridge {
    private let process = BoopProcess()
    private lazy var editor = BoopEditor(process)
    private var bound: MacCatalog.Identity?
    private struct Answer: Encodable {
        let status: String
        var id: UUID?
        var text: String?
    }
    private func handle(_ bytes: Data) async throws -> Answer {
        guard PilotChannel.apps, PilotApp.connected(),
            let input = try JSONSerialization.jsonObject(with: bytes) as? [String: String],
            let op = input["op"], let name = input["app"], let app = MacApp(rawValue: name),
            input.count == (op == "fill" ? 4 : 2)
        else { throw Refusal.outOfScope }
        if let bound, bound.app != app { throw Refusal.outOfScope }
        if op != "fill" { editor.cancel() }
        if op == "preflight" && app.launchable {
            return Answer(status: BoopProcess.permitted ? "appGrantRequired" : "missingSystemPermission")
        }
        if op == "discover" {
            let identity = try MacCatalog.discover(app)
            if let bound {
                guard bound == identity else { throw Refusal.stale }
                if process.started {
                    _ = try process.requireInstance()
                    return Answer(status: "already_running")
                }
            }
            bound = identity
            return Answer(status: app.launchable ? "launchable" : "detected")
        }
        guard let bound, bound.app == app, app == .boopLab, try MacCatalog.discover(app) == bound else {
            throw Refusal.outOfScope
        }
        switch op {
        case "launch":
            // Launch Services doesn't need AX. This command never reads a window.
            return Answer(status: try await process.launch() ? "launched" : "already_running")
        case "inspect":
            guard process.started else { throw Refusal.stopped }
            return Answer(status: "observed", id: try editor.inspect(), text: editor.text)
        case "fill":
            guard process.started, let key = input["id"], let id = UUID(uuidString: key), let text = input["text"]
            else { throw Refusal.stale }
            guard try editor.fill(id, text: text) else { return Answer(status: "unknown") }
            return Answer(status: "verified", text: editor.text)
        default: throw Refusal.unsupported
        }
    }
    func serve() async throws {
        defer { process.close() }
        while let line = await Task.detached(operation: { readLine() }).value, line.utf8.count <= 8192 {
            let reply: Answer
            do { reply = try await handle(Data(line.utf8)) } catch BoopProcess.LaunchFailure.unknown {
                reply = Answer(status: "unknown")
            } catch MacCatalog.Failure.missing {
                reply = Answer(status: "not_found")
            } catch MacCatalog.Failure.ambiguous { reply = Answer(status: "ambiguous") } catch MacCatalog.Failure
                .invalid
            { reply = Answer(status: "untrusted") } catch let reason as Refusal {
                reply = Answer(status: String(describing: reason))
            } catch { reply = Answer(status: "unavailable") }
            // Even malformed or out-of-scope requests invalidate a previous
            // observation. Never accept further commands after uncertain delivery.
            if reply.id == nil { editor.cancel() }
            guard PilotApp.connected() else { return }
            var data = try JSONEncoder().encode(reply)
            data.append(10)
            try FileHandle.standardOutput.write(contentsOf: data)
            if reply.status == "unknown" { return }
        }
    }
}
