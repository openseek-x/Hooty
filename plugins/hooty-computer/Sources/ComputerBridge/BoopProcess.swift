import AppKit
@preconcurrency import ApplicationServices
import ComputerCore

// Legacy N11 target selection only. The launch and lifetime manager is shared.
extension MacCatalog.Identity: ApplicationPin {
    var applicationID: String { app.identifier }
    func verifyRunning(_ pid: pid_t) throws { try MacCatalog.validateProcess(self, pid: pid) }
}
typealias BoopProcess = BackgroundApplication<MacCatalog.Identity>
extension BackgroundApplication where Pin == MacCatalog.Identity {
    convenience init() {
        self.init(id: MacApp.boopLab.identifier, load: { try MacCatalog.discover(.boopLab) })
    }
    static var permitted: Bool {
        if #available(macOS 27.3, *) {
            return AXIsProcessTrustedWithOptions(
                [kAXTrustedCheckOptionTargetBundleIdentifier as String: MacApp.boopLab.identifier] as CFDictionary)
        }
        return AXIsProcessTrusted()
    }
    func requireEditor() throws -> pid_t {
        guard Self.permitted else { throw Refusal.missingSystemPermission }
        return try requireInstance()
    }
}
