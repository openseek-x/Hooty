import AppKit
import ComputerCore

protocol ApplicationPin: Equatable {
    var applicationID: String { get }
    var bundle: URL { get }
    var executable: URL { get }
    func verifyRunning(_ pid: pid_t) throws
}

/// A newly opened, independently sandboxed scratch application. Never attach
/// to an existing process, infer identity by title or retry an uncertain open.
@MainActor final class BackgroundApplication<Pin: ApplicationPin> {
    private var application: NSRunningApplication?
    private var pinned: Pin?
    private var launchDate: Date?
    private var lock: Int32 = -1
    private var attempted = false
    private let id: String
    private let load: () throws -> Pin
    init(id: String, load: @escaping () throws -> Pin) {
        self.id = id
        self.load = load
    }
    var connected: Bool { PilotApp.connected() }
    var started: Bool { application != nil }
    private func matching() -> [NSRunningApplication] {
        NSRunningApplication.runningApplications(withBundleIdentifier: id).filter { !$0.isTerminated }
    }
    private func verify(_ app: NSRunningApplication, _ identity: Pin) throws {
        guard !app.isTerminated, app.processIdentifier > 1, app.bundleIdentifier == id,
            app.bundleURL?.standardizedFileURL.path == identity.bundle.path,
            app.executableURL?.standardizedFileURL.path == identity.executable.path,
            app.launchDate != nil
        else { throw Refusal.stale }
        try identity.verifyRunning(app.processIdentifier)
    }
    func requireInstance() throws -> pid_t {
        guard PilotApp.connected(), let app = application, let pinned, app.launchDate == launchDate,
            !app.isActive, app.isFinishedLaunching
        else { throw Refusal.stale }
        try verify(app, pinned)
        let current = matching()
        guard current.count == 1, current.first?.processIdentifier == app.processIdentifier else {
            throw Refusal.stale
        }
        return app.processIdentifier
    }
    func launch() async throws -> Bool {
        if started {
            _ = try requireInstance()
            return false
        }
        guard !attempted, PilotApp.connected() else { throw Refusal.stopped }
        let identity = try load()
        guard identity.applicationID == id else { throw Refusal.outOfScope }
        guard matching().isEmpty else { throw Refusal.busy }
        lock = open(identity.executable.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW)
        guard lock >= 0 else { throw Refusal.outOfScope }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0, matching().isEmpty else {
            unlock()
            throw Refusal.busy
        }
        guard try load() == identity, PilotApp.connected() else {
            unlock()
            throw Refusal.stale
        }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.createsNewApplicationInstance = true
        config.addsToRecentItems = false
        config.promptsUserIfNeeded = false
        config.hidesOthers = false
        config.allowsRunningApplicationSubstitution = false
        attempted = true
        let app: NSRunningApplication
        do {
            app = try await NSWorkspace.shared.openApplication(at: identity.bundle, configuration: config)
            try verify(app, identity)
        } catch { throw LaunchFailure.unknown }
        application = app
        pinned = identity
        launchDate = app.launchDate
        // Wait for the original instance only. There is no second launch on timeout.
        do {
            for _ in 0..<40 {
                guard !app.isTerminated, !app.isActive, PilotApp.connected() else { throw Refusal.stale }
                if app.isFinishedLaunching && matching().count == 1 {
                    _ = try requireInstance()
                    return true
                }
                try await Task.sleep(for: .milliseconds(50))
            }
        } catch { throw LaunchFailure.unknown }
        throw LaunchFailure.unknown
    }
    enum LaunchFailure: Error { case unknown }
    private func unlock() {
        if lock >= 0 {
            Darwin.close(lock)
            lock = -1
        }
    }
    func close() {
        defer {
            application = nil
            pinned = nil
            unlock()
        }
        // No global quit command; this applies only to the dedicated scratch app.
        guard let app = application, let pinned, app.launchDate == launchDate, !app.isActive,
            (try? verify(app, pinned)) != nil
        else { return }
        _ = app.terminate()
    }
}
