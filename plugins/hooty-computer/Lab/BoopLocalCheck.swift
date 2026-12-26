// Compiled only in a disposable Boop copy, never in the target or signed Pilot.
// Exercise the real adapter and AXUIElement APIs with the current process as
// the only possible target. No IPC, external PID, prompt, or output of values.
import AppKit
import ComputerCore

@MainActor final class BoopProcess {
    var connected: Bool {
        Bundle.main.bundleIdentifier == "local.hooty.BoopLocalCheck" && !NSApp.isActive
    }
    func requireEditor() throws -> pid_t {
        guard connected else { throw Refusal.outOfScope }
        return getpid()
    }
}

extension AppDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        Task { @MainActor in
            do {
                try await Task.sleep(for: .milliseconds(300))
                try await self.runCheck()
                print(
                    "Boop self AX: blank, conflict, Unicode write, replay, exact readback and changed text passed."
                )
                NSApp.terminate(nil)
            } catch {
                print("Boop self AX: rejected: \(error as? Refusal ?? .unavailable)")
                exit(1)
            }
        }
    }

    @MainActor private func runCheck() async throws {
        let adapter = BoopEditor(BoopProcess())
        let view = editor.contentTextView
        func expectStale(_ operation: () throws -> Void) throws {
            do { try operation() } catch Refusal.stale { return }
            throw Refusal.unavailable
        }
        guard view.string.isEmpty, let first = try adapter.inspect() else { throw Refusal.stale }
        // Let AppKit finish creating any deferred accessibility elements. A
        // same-turn round trip alone can miss changes in window chrome.
        try await Task.sleep(for: .milliseconds(600))
        guard let old = try adapter.inspect(), old != first else { throw Refusal.stale }
        // These changes are made exclusively by the test target to its own
        // scratch view. The adapter must never replace or return these values.
        view.string = "conflict"
        try expectStale { _ = try adapter.fill(old, text: "never") }
        guard view.string == "conflict", adapter.text.isEmpty else { throw Refusal.stale }
        view.string = ""
        try expectStale { _ = try adapter.fill(old, text: "never") }
        let message = "Hooty · 离线测试 🦉 e\u{301}\n第二行"
        guard let fresh = try adapter.inspect(), old != fresh else { throw Refusal.stale }
        try await Task.sleep(for: .milliseconds(500))
        guard try adapter.fill(fresh, text: message),
            view.string.utf8.elementsEqual(message.utf8)
        else { throw Refusal.stale }
        try expectStale { _ = try adapter.fill(fresh, text: "duplicate") }
        try await Task.sleep(for: .milliseconds(600))
        guard try adapter.inspect() == nil, adapter.text.utf8.elementsEqual(message.utf8),
            view.string.utf8.elementsEqual(message.utf8)
        else { throw Refusal.stale }
        view.string = message.replacingOccurrences(of: "第二行", with: "已改变")
        try expectStale { _ = try adapter.inspect() }
        guard adapter.text.utf8.elementsEqual(message.utf8) else { throw Refusal.stale }
    }
}
