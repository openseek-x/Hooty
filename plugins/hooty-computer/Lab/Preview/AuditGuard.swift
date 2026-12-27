// The diagnostic helper has exactly one authenticated operation after
// consent. No command loop, text, screen capture, approval callback or launch.
import AppKit
import ComputerCore

@MainActor enum AuditGuard {
    // Distinct from the post-consent window checks in DocumentGate. The
    // caller can never send a stage, reason code, permission or raw AX key.
    enum Block: String, Error { case auditBinding, auditOriginalInstance, auditFile }
    private static let report = URL(fileURLWithPath: PreviewPin.app).deletingLastPathComponent()
        .appendingPathComponent("diagnosis.json")
    // This fixture was opened into a freshly launched background process.
    // Do not follow a document restored by a later instance of the editor.
    private static func existingInstance(_ pin: MacInterface) throws -> pid_t {
        let active = NSRunningApplication.runningApplications(withBundleIdentifier: pin.applicationID).filter {
            !$0.isTerminated
        }
        guard active.count == 1, let target = active.first, !target.isActive,
            target.activationPolicy == .regular, target.isFinishedLaunching,
            target.bundleURL?.path == pin.location.path, let started = target.launchDate,
            abs(started.timeIntervalSince1970 - Double(FillPin.modified) / 1_000_000_000) < 1
        else { throw Refusal.stale }
        return target.processIdentifier
    }
    static func check(_ pin: MacInterface, reason: String) throws -> BoundDocument {
        guard PreviewPin.identifier == "local.hooty.preview4", pin.applicationID == "com.apple.TextEdit",
            pin.location.path == "/System/Applications/TextEdit.app",
            reason == "仅检查已打开的 Hooty 空白测试窗口的控件结构、标签安全性和编辑能力。不读正文，不启动应用，不执行变更。",
            !FileManager.default.fileExists(atPath: report.path)
        else { throw Block.auditBinding }
        do { _ = try existingInstance(pin) } catch { throw Block.auditOriginalInstance }
        do {
            return try BoundDocument(
                url: URL(fileURLWithPath: FillPin.file, isDirectory: false),
                device: FillPin.device, inode: FillPin.inode, modified: FillPin.modified)
        } catch { throw Block.auditFile }
    }
    static func inspect(_ app: UserApplication, _ authority: DesktopPermission, document: BoundDocument)
        async throws -> [Surface.Window]
    {
        try await app.connect(allowLaunch: false)
        guard try existingInstance(app.pin) == app.requireInstance() else { throw Refusal.stale }
        let result: (data: Data, windows: [Surface.Window])
        do { result = try AXSurface.diagnose(verify: app.requireInstance, document: document) } catch let gate
            as DocumentGate
        {
            // Do not release even a fixed window classification after a
            // cancellation, revocation, replaced file or lost process.
            try document.checkFile()
            _ = try app.requireInstance()
            throw gate
        }
        try document.checkFile()
        try authority.require()
        guard result.data.count <= 65536 else { throw Refusal.unsupported }
        let fd = open(report.path, O_WRONLY | O_CLOEXEC | O_CREAT | O_EXCL | O_NOFOLLOW_ANY, 0o600)
        guard fd >= 0 else { throw Refusal.stopped }
        defer { close(fd) }
        guard result.data.withUnsafeBytes({ Darwin.write(fd, $0.baseAddress, $0.count) }) == result.data.count
        else { throw Refusal.unavailable }
        return result.windows
    }
}
