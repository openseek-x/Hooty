import AppKit
import ComputerCore

/// AppKit controls in this process, never shown. This exercises a real macOS text
/// field without pretending to validate cross-process AX or system permissions.
@MainActor
private final class Controls {
    let target = WindowTarget(
        bundleID: Scope.fixtureID, pid: ProcessInfo.processInfo.processIdentifier,
        launchedAt: Date(), windowID: "draft-a")
    let windows: [NSWindow]
    let fields: [NSTextField]
    var changes = 0
    init() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let names = ["draft-a", "draft-b"]
        windows = names.map { name in
            let window = NSWindow(
                contentRect: NSMakeRect(0, 0, 360, 96), styleMask: [.titled],
                backing: .buffered, defer: true)
            window.title = "identical title"
            window.setAccessibilityIdentifier(name)
            return window
        }
        fields = names.map { name in
            let field = NSTextField(string: "untouched-" + name)
            field.setAccessibilityIdentifier("body-" + name)
            return field
        }
        for (window, field) in zip(windows, fields) { window.contentView?.addSubview(field) }
    }

    func read(_ selected: WindowTarget) throws -> Form {
        let fieldID = fields[0].accessibilityIdentifier()
        guard selected == target, let window = windows.first,
            window.accessibilityIdentifier() == selected.windowID, fields[0].window === window,
            fieldID == "body-draft-a",
            let value = fields[0].accessibilityValue()
        else { throw Refusal.stale }
        return Form(target: selected, documentID: selected.windowID, fieldID: fieldID, text: value)
    }

    func replace(_ value: String, expected: Form, permit: DispatchPermit) throws {
        guard try read(expected.target) == expected else { throw Refusal.stale }
        guard permit.claim() else { throw Refusal.stopped }
        fields[0].stringValue = value  // AppKit-side edit; verification reads accessibilityValue.
        changes += 1
    }
}

private actor InProcessDriver: WindowDriver {
    let controls: Controls
    init(_ controls: Controls) { self.controls = controls }
    func systemReady() -> Bool { true }  // local controls, not a TCC grant
    func read(_ target: WindowTarget) async throws -> Form { try await controls.read(target) }
    func perform(_ op: DesktopAction, expecting expected: Form, permit: DispatchPermit) async throws {
        guard case .replaceText(let text) = op else { throw Refusal.unsupported }
        try await controls.replace(text, expected: expected, permit: permit)
    }
}

@MainActor func localSmoke() async throws {
    let controls = Controls()
    let host = DesktopHost(driver: InProcessDriver(controls))
    let target = controls.target
    try await host.allowApp(target)
    let run = try await host.begin(target)
    for round in 1...20 {
        let text = "  中文测试 🦉 e\u{301} 第\(round)轮  "
        let observation = try await host.observe(run)
        let result = try await host.replace(text, snapshot: observation.id, run: run)
        guard result == .sent(.matched), controls.fields[0].stringValue.utf8.elementsEqual(text.utf8),
            controls.fields[1].stringValue == "untouched-draft-b", controls.changes == round,
            controls.windows.allSatisfy({ !$0.isVisible })
        else { throw Refusal.unavailable }
    }
    let stale = try await host.observe(run)
    controls.fields[0].stringValue = "manual edit"
    do {
        _ = try await host.replace("must not land", snapshot: stale.id, run: run)
        throw Refusal.unavailable
    } catch Refusal.stale {
        // Manual changes invalidate the current snapshot.
    }
    await host.stop(run)
    guard controls.fields[0].stringValue == "manual edit", controls.changes == 20 else {
        throw Refusal.unavailable
    }
    print("AppKit (in process): 20/20 exact replacements, decoy intact, stale write refused. No visible windows.")
}
