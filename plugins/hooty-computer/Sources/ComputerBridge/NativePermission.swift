import AppKit
@preconcurrency import ApplicationServices
import ComputerCore
import OSLog

/// Only invoked for an actual open on the authenticated, foreground-user
/// session. Discovery and preflight never request privileges or display UI.
@MainActor enum NativePermission {
    // Local troubleshooting only. Never include identifiers, task text, UI
    // contents or a raw system response in the diagnostic log.
    static let flow = Logger(subsystem: "local.hooty.ConsentPilot", category: "PermissionFlow")
    static func unlocked() -> Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return session[kCGSessionOnConsoleKey as String] as? Bool == true
            && session[kCGSessionLoginDoneKey as String] as? Bool == true
            && session["CGSSessionScreenIsLocked"] as? Bool != true
            && (session[kCGSessionUserIDKey as String] as? NSNumber)?.uint32Value == geteuid()
    }
    static func request(id: String, name: String, reason: String, valid: () -> Bool) async -> PermissionFlow.Result
    {
        guard PilotChannel.access, PermissionFlow.plain(name, limit: 80), PermissionFlow.plain(reason, limit: 160)
        else { return .outOfScope }
        let systemDeadline = ContinuousClock.now + .seconds(45)
        return await PermissionFlow.run(
            connected: PilotApp.connected, unlocked: unlocked, valid: valid,
            evidence: { SystemAccess.evidence(id) },
            requestSystem: {
                flow.notice("request-system")
                SystemAccess.prompt(id)
            },
            wait: {
                guard ContinuousClock.now < systemDeadline else { return false }
                try? await Task.sleep(for: .milliseconds(250))
                return true
            },
            confirm: {
                let app = NSApplication.shared
                guard app.setActivationPolicy(.accessory) else { return .expired }
                defer { app.setActivationPolicy(.prohibited) }
                let window = PermissionFlow.dialog(name: name, reason: reason)
                flow.notice("show-app-panel")
                let result = await window.present(for: .seconds(75)) { PilotApp.connected() && unlocked() }
                flow.notice("panel-visible=\(window.visibleOnCurrentSpace, privacy: .public)")
                guard unlocked() else { return .locked }
                guard PilotApp.connected() else { return .expired }
                if result == .abort, !window.visibleOnCurrentSpace { return .panelNotVisible }
                switch result {
                case .alertSecondButtonReturn: return .granted
                case .alertFirstButtonReturn: return .declined
                default: return .expired
                }
            })
    }
}
