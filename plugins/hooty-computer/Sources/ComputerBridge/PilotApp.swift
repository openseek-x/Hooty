import AppKit
@preconcurrency import ApplicationServices
import ComputerCore

/// The app is opened interactively only by the person, never as part of a tool call.
@MainActor func showPilotPermission() throws {
    try PilotChannel.checkBundle()
    guard getppid() == 1 else { throw Refusal.outOfScope }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.finishLaunching()
    let alert = NSAlert()
    if PilotChannel.apps ? BoopProcess.permitted : AXFixtureDriver.accessibilityGranted {
        alert.messageText = "原生测试宿主已获得辅助功能权限"
        alert.informativeText =
            PilotChannel.apps ? "只用于独立的 Boop 离线副本。不会启动本人安装的文本编辑器。" : "请运行原生测试。此程序仅处理随附的临时测试文稿。测试后可在系统设置撤销权限。"
        alert.addButton(withTitle: "关闭")
        alert.runModal()
        return
    }
    alert.messageText = PilotChannel.apps ? "要为 Hooty App Pilot 申请辅助功能权限吗？" : "要为 Hooty Computer Pilot 申请辅助功能权限吗？"
    alert.informativeText =
        PilotChannel.apps
        ? "只允许对独立的 Boop 测试副本核验和填写空白编辑器，不读取常用应用。系统授权可能更宽；无需录屏权限。"
        : "仅测试两个临时窗口及其控件。测试应用只对自己的单窗截图，遮挡正文后返回。系统可能授予比测试所需更宽的权限。无需授予终端、Node、编辑器或录屏权限。请在测试后撤销。"
    alert.addButton(withTitle: "取消")
    alert.addButton(withTitle: "申请辅助功能权限")
    guard alert.runModal() == .alertSecondButtonReturn else { return }
    var options: [String: Any] = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true]
    if #available(macOS 27.3, *) {
        options[kAXTrustedCheckOptionTargetBundleIdentifier as String] =
            PilotChannel.apps ? MacApp.boopLab.identifier : Scope.fixtureID
    }
    _ = AXIsProcessTrustedWithOptions(options as CFDictionary)
}

/// Each attached pilot owns exactly one new fixture instance. Never find a target
/// by title, PID supplied by a client, frontmost window, or a global app listing.
@MainActor final class PilotApp {
    private var instance: NSRunningApplication?
    private let pipe = FixturePipe()
    private var drivers: [String: AXFixtureDriver] = [:]
    private var targets: [String: WindowTarget] = [:]
    nonisolated static func connected() -> Bool {
        var byte: UInt8 = 0
        let result = recv(STDIN_FILENO, &byte, 1, MSG_PEEK | MSG_DONTWAIT)
        return result < 0 && errno == EAGAIN
    }
    func open() async throws {
        guard AXFixtureDriver.accessibilityGranted else { throw Refusal.missingSystemPermission }
        guard Self.connected(), instance == nil else { throw Refusal.stopped }
        try PilotChannel.checkBundle()
        let app = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/ComputerFixture.app")
            .standardizedFileURL
        guard app.resolvingSymlinksInPath().path == app.path, Bundle(url: app)?.bundleIdentifier == Scope.fixtureID
        else { throw Refusal.outOfScope }
        let process = try await pipe.launch(app)
        guard process.bundleIdentifier == Scope.fixtureID, process.bundleURL?.standardizedFileURL.path == app.path,
            let started = AXFixtureDriver.childStart(process)
        else { throw Refusal.outOfScope }
        instance = process
        for name in ["draft-a", "draft-b"] {
            let target = WindowTarget(
                bundleID: Scope.fixtureID, pid: process.processIdentifier, launchedAt: started, windowID: name)
            targets[name] = target
            drivers[name] = try AXFixtureDriver(
                target: target, fixtureURL: app, paired: true, connected: Self.connected)
        }
        for _ in 0..<25 {
            guard Self.connected(), !process.isTerminated else { throw Refusal.stopped }
            if let a = drivers["draft-a"], (try? await a.availableWindows()) == ["draft-a", "draft-b"] { return }
            try await Task.sleep(for: .milliseconds(80))
        }
        throw Refusal.unavailable
    }
    func inventory() async throws -> [NativeWindow] {
        guard let driver = drivers["draft-a"] else { throw Refusal.stopped }
        return try await driver.inventory()
    }
    func bind(_ name: String) async throws -> (DesktopHost, Run, [String]) {
        guard let target = targets[name], let driver = drivers[name] else { throw Refusal.outOfScope }
        let host = DesktopHost(driver: driver)
        try await host.allowApp(target)
        let run = try await host.begin(target)
        let windows = try await driver.availableWindows()
        guard windows.contains(name) else { throw Refusal.stale }
        return (host, run, windows)
    }
    func frame(_ expected: Form) async throws -> WindowFrame {
        let id = expected.target.windowID
        guard Self.connected(), let driver = drivers[id], let window = expected.window else {
            throw Refusal.stopped
        }
        let before = try await driver.frameGeometry(expected)
        let result = try await pipe.capture(id)
        guard Self.connected(), try await driver.frameGeometry(expected) == before else { throw Refusal.stale }
        try result.verify(window: window, ax: before)
        return result
    }
    func close() {
        pipe.close()
        instance = nil
        drivers.removeAll()
        targets.removeAll()
    }
}
