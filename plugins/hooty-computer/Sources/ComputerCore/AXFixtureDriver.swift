import AppKit
import ApplicationServices

/// macOS reference implementation for the two-window *test fixture only*.
/// No process discovery, focus changes, clipboard access, screen images or key events.
public actor AXFixtureDriver: WindowDriver {
    private let applicationURL: URL
    private let pinned: WindowTarget
    private let paired: Bool
    private let connected: @Sendable () -> Bool
    private struct Resolved {
        let window: AXUIElement
        let field: AXUIElement
        let button: AXUIElement?
        let form: Form
        let bindings: [NativeNode.Binding: AXUIElement]
    }
    private var previous: Resolved?

    public init(
        target: WindowTarget, fixtureURL: URL, paired: Bool = false,
        connected: @escaping @Sendable () -> Bool = { true }
    ) throws {
        self.paired = paired
        self.connected = connected
        try Scope.check(target)
        guard fixtureURL.isFileURL, fixtureURL.lastPathComponent == "ComputerFixture.app" else {
            throw Refusal.outOfScope
        }
        applicationURL = fixtureURL.resolvingSymlinksInPath().standardizedFileURL
        pinned = target
    }

    public nonisolated static var accessibilityGranted: Bool {
        if #available(macOS 27.3, *) {
            return AXIsProcessTrustedWithOptions(
                [kAXTrustedCheckOptionTargetBundleIdentifier as String: Scope.fixtureID] as CFDictionary)
        }
        return AXIsProcessTrusted()
    }
    public func systemReady() -> Bool { Self.accessibilityGranted }

    /// Launch Services may not provide launchDate for a directly spawned child.
    /// Pin its kernel start time and direct parent instead; never inspect arbitrary PIDs.
    public nonisolated static func childStart(_ app: NSRunningApplication) -> Date? {
        guard app.bundleIdentifier == Scope.fixtureID, !app.isTerminated else { return nil }
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(app.processIdentifier, PROC_PIDTBSDINFO, 0, &info, size) == size,
            info.pbi_ppid == UInt32(getpid()), info.pbi_pid == UInt32(app.processIdentifier),
            info.pbi_start_tvsec > 0
        else { return nil }
        return Date(
            timeIntervalSince1970: Double(info.pbi_start_tvsec) + Double(info.pbi_start_tvusec) / 1_000_000)
    }
    private func checkInstance(_ target: WindowTarget) throws {
        guard connected() else { throw Refusal.stopped }
        guard target == pinned else { throw Refusal.outOfScope }
        guard systemReady() else { throw Refusal.missingSystemPermission }
        guard let app = NSRunningApplication(processIdentifier: target.pid),
            !app.isTerminated, let bundleID = app.bundleIdentifier,
            let start = paired ? Self.childStart(app) : app.launchDate, let bundle = app.bundleURL,
            let executable = app.executableURL
        else { throw Refusal.stale }
        let instance = NativePreflight.Instance(
            bundleID: bundleID, pid: app.processIdentifier, launchedAt: start,
            bundleURL: bundle.resolvingSymlinksInPath().standardizedFileURL,
            executableURL: executable.resolvingSymlinksInPath().standardizedFileURL)
        try NativePreflight.validate(target, expectedBundle: applicationURL, actual: instance)
    }

    private func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef {
        var result: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success,
            let result
        else { throw Refusal.unavailable }
        return result
    }

    private func owned(_ element: AXUIElement) throws {
        var pid: pid_t = 0
        guard AXUIElementGetPid(element, &pid) == .success, pid == pinned.pid else { throw Refusal.outOfScope }
    }

    private func identify(_ element: AXUIElement) -> String? {
        (try? attribute(element, kAXIdentifierAttribute)) as? String
    }

    // Only this app's window identifiers. Do not touch other apps, titles or unselected field values.
    private func windows(_ target: WindowTarget) throws -> ([AXUIElement], [String?]) {
        try checkInstance(target)
        let app = AXUIElementCreateApplication(target.pid)
        guard AXUIElementSetMessagingTimeout(app, 0.5) == .success,
            let windows = try attribute(app, kAXWindowsAttribute) as? [AXUIElement], windows.count <= 4
        else { throw Refusal.unavailable }
        for candidate in windows { try owned(candidate) }
        return (windows, windows.map(identify))
    }
    private func details(_ window: AXUIElement, id: String) throws -> NativeWindow {
        guard try attribute(window, kAXRoleAttribute) as? String == kAXWindowRole,
            let minimized = try attribute(window, kAXMinimizedAttribute) as? Bool
        else { throw Refusal.unsupported }
        let raw = try attribute(window, kAXSizeAttribute)
        guard CFGetTypeID(raw) == AXValueGetTypeID() else { throw Refusal.unsupported }
        var size = CGSize.zero
        var editable: DarwinBoolean = false
        guard AXValueGetValue(raw as! AXValue, .cgSize, &size) else { throw Refusal.unsupported }
        let canSize =
            AXUIElementIsAttributeSettable(window, kAXSizeAttribute as CFString, &editable) == .success
            && editable.boolValue
        return try NativeWindow(target: id, size: size, minimized: minimized, resizable: canSize)
    }
    public func inventory() throws -> [NativeWindow] {
        let (items, ids) = try windows(pinned)
        let info = try items.indices.map { i in
            guard let id = ids[i], ["draft-a", "draft-b"].contains(id) else { throw Refusal.stale }
            return try details(items[i], id: id)
        }
        try checkInstance(pinned)
        return try NativeWindow.inventory(info, allowed: ["draft-a", "draft-b"])
    }
    public func availableWindows() throws -> [String] { try inventory().map(\.target) }
    private func interactionState(_ bindings: [NativeNode.Binding: AXUIElement]) throws -> InteractionState {
        func number(_ ref: NativeNode.Binding) throws -> Double {
            guard let element = bindings[ref], let raw = try attribute(element, kAXValueAttribute) as? NSNumber
            else { throw Refusal.unsupported }
            return raw.doubleValue
        }
        func binary(_ ref: NativeNode.Binding) throws -> Bool {
            let value = try number(ref)
            guard value == 0 || value == 1 else { throw Refusal.stale }
            return value == 1
        }
        return try InteractionState(
            normal: binary(.normal), priority: binary(.priority), checked: binary(.flag), position: number(.pages))
    }

    private func receiver(_ op: Interaction, bindings: [NativeNode.Binding: AXUIElement]) throws -> (
        AXUIElement, CFString
    ) {
        let ref: NativeNode.Binding
        let action: String
        switch op {
        case .select(let value):
            ref = value == .normal ? .normal : .priority
            action = kAXPressAction
        case .setChecked:
            ref = .flag
            action = kAXPressAction
        case .scroll(let direction):
            ref = .pages
            action = direction == .up ? kAXDecrementAction : kAXIncrementAction
        }
        var names: CFArray?
        guard let element = bindings[ref], AXUIElementCopyActionNames(element, &names) == .success,
            let supported = names as? [String], supported.contains(action)
        else { throw Refusal.unsupported }
        return (element, action as CFString)
    }

    private func resolve(_ target: WindowTarget) throws -> Resolved {
        let (windows, ids) = try windows(target)
        let index = try NativePreflight.windowIndex(for: target, identifiers: ids)
        let window = windows[index]
        guard try attribute(window, kAXRoleAttribute) as? String == kAXWindowRole,
            try attribute(window, kAXMinimizedAttribute) as? Bool == false
        else { throw Refusal.unsupported }
        let info = paired ? try details(window, id: target.windowID) : nil
        let fieldID = "body-" + target.windowID
        let deadline = ContinuousClock.now + .seconds(2)
        let tree = try NativeTree.scan(
            window, same: { CFEqual($0, $1) },
            inspect: { element in
                guard connected(), ContinuousClock.now < deadline else { throw Refusal.stopped }
                try owned(element)
                guard let role = try attribute(element, kAXRoleAttribute) as? String else {
                    throw Refusal.unsupported
                }
                var sub: String?
                if role == kAXTextFieldRole || role == kAXTextAreaRole {
                    var raw: CFTypeRef?
                    switch AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &raw) {
                    case .attributeUnsupported, .noValue: break
                    case .success:
                        guard let value = raw as? String else { throw Refusal.unsupported }
                        sub = value
                    default: throw Refusal.unsupported
                    }
                }
                let id = identify(element)
                if paired && role == kAXButtonRole && id != "submit-" + target.windowID {
                    let chrome = try attribute(element, kAXSubroleAttribute) as? String
                    guard
                        ["AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"].contains(
                            chrome ?? "")
                    else { throw Refusal.unsupported }
                }
                let enabled = (try? attribute(element, kAXEnabledAttribute)) as? Bool
                return NativeTree.Metadata(role, subrole: sub, identifier: id, enabled: enabled)
            },
            children: { element, limit in
                var count: CFIndex = 0
                guard
                    AXUIElementGetAttributeValueCount(element, kAXChildrenAttribute as CFString, &count)
                        == .success, count >= 0, count <= limit
                else { throw Refusal.unsupported }
                if count == 0 { return [] }
                var raw: CFArray?
                guard
                    AXUIElementCopyAttributeValues(element, kAXChildrenAttribute as CFString, 0, count, &raw)
                        == .success,
                    let values = raw as? [AXUIElement], values.count == count
                else { throw Refusal.stale }
                return values
            }, bind: { try NativeTree.fixtureBinding($0, $1, window: target.windowID, paired: paired) })
        guard let field = tree.bindings[.body] else { throw Refusal.stale }
        let boundButton = tree.bindings[.submit]
        var submission: Submission?
        if paired {
            guard let button = boundButton,
                try attribute(button, kAXEnabledAttribute) as? Bool == true,
                let title = try attribute(button, kAXTitleAttribute) as? String
            else { throw Refusal.unsupported }
            submission = Submission(recipient: "offline-inbox", receipt: try ReceiptButton.parse(title))
        }
        if let previous {
            if paired {
                for ref in NativeNode.Binding.allCases {
                    guard let old = previous.bindings[ref], let now = tree.bindings[ref], CFEqual(old, now) else {
                        throw Refusal.stale
                    }
                }
            }
            guard CFEqual(previous.window, window), CFEqual(previous.field, field) else { throw Refusal.stale }
        }
        let state = paired ? try interactionState(tree.bindings) : nil
        var editable: DarwinBoolean = false
        guard try attribute(field, kAXEnabledAttribute) as? Bool == true,
            AXUIElementIsAttributeSettable(field, kAXValueAttribute as CFString, &editable) == .success,
            editable.boolValue,
            let value = try attribute(field, kAXValueAttribute) as? String
        else { throw Refusal.unsupported }
        try checkInstance(target)
        return Resolved(
            window: window, field: field, button: boundButton,
            form: Form(
                target: target, documentID: target.windowID, fieldID: fieldID, text: value, submission: submission,
                tree: tree.nodes, window: info, interaction: state), bindings: tree.bindings
        )
    }

    public func frameGeometry(_ expected: Form) throws -> [String: CGRect] {
        guard paired, previous != nil else { throw Refusal.unsupported }
        let resolved = try resolve(expected.target)
        guard resolved.form == expected else { throw Refusal.stale }
        func origin(_ element: AXUIElement) throws -> CGPoint {
            let raw = try attribute(element, kAXPositionAttribute)
            var result = CGPoint.zero
            guard CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetValue(raw as! AXValue, .cgPoint, &result),
                result.x.isFinite, result.y.isFinite
            else { throw Refusal.unsupported }
            return result
        }
        let top = try origin(resolved.window)
        var positions: [String: CGRect] = [:]
        for ref in NativeNode.Binding.allCases {
            guard let element = resolved.bindings[ref] else { throw Refusal.stale }
            let point = try origin(element)
            let raw = try attribute(element, kAXSizeAttribute)
            var size = CGSize.zero
            guard CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetValue(raw as! AXValue, .cgSize, &size) else {
                throw Refusal.unsupported
            }
            positions[ref.rawValue] = CGRect(
                x: point.x - top.x, y: point.y - top.y, width: size.width, height: size.height)
        }
        try checkInstance(expected.target)
        return positions
    }
    public func read(_ target: WindowTarget) async throws -> Form {
        let resolved = try resolve(target)
        previous = resolved
        return resolved.form
    }

    public func perform(_ operation: DesktopAction, expecting expected: Form, permit: DispatchPermit) async throws
    {
        guard previous != nil, permit.pending else { throw Refusal.stopped }
        let current = try resolve(expected.target)
        guard current.form == expected else { throw Refusal.stale }
        let result: AXError
        switch operation {
        case .interact(let action):
            guard paired, let state = expected.interaction else { throw Refusal.unsupported }
            _ = try state.applying(action)
            let (control, selector) = try receiver(action, bindings: current.bindings)
            // Re-read every semantic state after checking action support, before
            // claiming the once-only dispatch. Never send a blind toggle.
            guard try interactionState(current.bindings) == state else { throw Refusal.stale }
            try checkInstance(expected.target)
            guard connected(), permit.claim() else { throw Refusal.stopped }
            result = AXUIElementPerformAction(control, selector)
        case .resize(let preset):
            guard paired, let info = expected.window else { throw Refusal.unsupported }
            let desired = try info.resized(preset)
            var size = CGSize(width: desired.width, height: desired.height)
            guard let value = AXValueCreate(.cgSize, &size) else { throw Refusal.unsupported }
            guard connected(), permit.claim() else { throw Refusal.stopped }
            result = AXUIElementSetAttributeValue(current.window, kAXSizeAttribute as CFString, value)
        case .replaceText(let text):
            guard connected(), permit.claim() else { throw Refusal.stopped }
            result = AXUIElementSetAttributeValue(current.field, kAXValueAttribute as CFString, text as CFString)
        case .submit:
            guard paired, let button = current.button, expected.submission != nil else {
                throw Refusal.unsupported
            }
            guard connected(), permit.claim() else { throw Refusal.stopped }
            result = AXUIElementPerformAction(button, kAXPressAction as CFString)
        }
        guard result == .success else { throw Refusal.unavailable }  // no replay after claim
        if case .interact = operation {
            for _ in 0..<10 {
                try checkInstance(expected.target)
                if try interactionState(current.bindings) != expected.interaction { break }
                try await Task.sleep(for: .milliseconds(25))
            }
        }
        if case .resize = operation {
            for _ in 0..<8 {
                try checkInstance(expected.target)
                if try details(current.window, id: expected.target.windowID) != expected.window { break }
                try await Task.sleep(for: .milliseconds(25))
            }
        }
        // AppKit may acknowledge AXPress before its action runs. Only read the same
        // UI for a short period; never dispatch again on timeout or mismatch.
        if case .submit = operation, let before = expected.submission {
            for _ in 0..<8 {
                let after = try resolve(expected.target).form
                if after.submission?.receipt != before.receipt || after != expected { break }
                try await Task.sleep(for: .milliseconds(25))
            }
        }
    }
}
