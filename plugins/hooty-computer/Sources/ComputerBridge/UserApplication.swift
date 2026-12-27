import AppKit
import ComputerCore

/// Unlike BackgroundApplication, the person, not the host, owns this process.
/// Never send a quit, reopen event, URL or command line. Never choose a window
/// or force a foreground program into the background to make a check pass.
@MainActor final class UserApplication {
    let pin: MacInterface
    let permitted: @MainActor () throws -> Void
    private var bound: InstancePolicy?
    private var attempted = false
    /// 通用操作允许目标在前台；旧的只读和单文稿试用仍要求目标留在后台。
    private let mayBeActive: Bool
    init(pin: MacInterface, mayBeActive: Bool = false, permitted: @escaping @MainActor () throws -> Void) {
        self.pin = pin
        self.mayBeActive = mayBeActive
        self.permitted = permitted
    }
    private func identity(_ app: NSRunningApplication) throws -> InstancePolicy {
        guard !app.isTerminated, app.bundleIdentifier == pin.applicationID,
            app.bundleURL?.standardizedFileURL.path == pin.location.path,
            let launched = app.launchDate, app.processIdentifier > 1
        else { throw Refusal.stale }
        return InstancePolicy(pid: app.processIdentifier, launched: launched)
    }
    private func live() throws -> [NSRunningApplication] {
        try permitted()
        return NSRunningApplication.runningApplications(withBundleIdentifier: pin.applicationID).filter {
            !$0.isTerminated
        }
    }
    func requireInstance() throws -> pid_t {
        guard let bound else { throw Refusal.stale }
        let apps = try live()
        _ = try InstancePolicy.choose(apps.map(identity), launchable: false, expecting: bound)
        guard let app = apps.first, app.isFinishedLaunching, app.activationPolicy == .regular else {
            throw Refusal.stale
        }
        guard mayBeActive || !app.isActive else { throw Refusal.foreground }
        try pin.verifyRunning(bound.pid)
        try permitted()
        guard !app.isTerminated, mayBeActive || !app.isActive, app.launchDate == bound.launched else {
            throw Refusal.stale
        }
        return bound.pid
    }
    /// 你退出应用后重新打开时，已有的应用授权仍然有效，只需重新绑定新的进程。
    var running: Bool {
        guard let bound, let app = NSRunningApplication(processIdentifier: bound.pid) else { return false }
        return !app.isTerminated && app.launchDate == bound.launched
    }
    /// 应用开着但没有窗口时，相当于点一下程序坞图标，但不切到前台。
    /// 文稿类应用不这样做：那会弹出打开面板或多建一份文稿，它们可以直接用菜单新建。
    func reopen() async throws {
        _ = try requireInstance()
        let types = Bundle(url: pin.location)?.object(forInfoDictionaryKey: "CFBundleDocumentTypes")
        guard !((types as? [[String: Any]]) ?? []).contains(where: { $0["NSDocumentClass"] != nil }) else {
            return
        }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.createsNewApplicationInstance = false
        config.addsToRecentItems = false
        config.promptsUserIfNeeded = false
        config.allowsRunningApplicationSubstitution = false
        _ = try await NSWorkspace.shared.openApplication(at: pin.location, configuration: config)
        _ = try requireInstance()
    }
    enum OpenFailure: Error { case unknown }
    func connect(allowLaunch: Bool = true) async throws {
        guard !attempted else { throw Refusal.stopped }
        attempted = true
        try pin.revalidate()
        let running = try live()
        if let already = try InstancePolicy.choose(
            running.map(identity), launchable: allowLaunch && pin.launchable)
        {
            bound = already
            _ = try requireInstance()
            return
        }
        // A read-only follow-up never starts or reopens a missing application.
        guard allowLaunch else { throw Refusal.stale }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.createsNewApplicationInstance = false
        config.addsToRecentItems = false
        config.promptsUserIfNeeded = false
        config.hidesOthers = false
        config.allowsRunningApplicationSubstitution = false
        guard try live().isEmpty else { throw Refusal.stale }
        do {
            let app = try await NSWorkspace.shared.openApplication(at: pin.location, configuration: config)
            bound = try identity(app)
            for _ in 0..<50 {
                try permitted()
                guard !app.isTerminated else { throw Refusal.stale }
                if app.isFinishedLaunching {
                    try pin.revalidate()
                    _ = try requireInstance()
                    return
                }
                try await Task.sleep(for: .milliseconds(50))
            }
        } catch let refusal as Refusal { throw refusal } catch { throw OpenFailure.unknown }
        throw OpenFailure.unknown
    }
}
