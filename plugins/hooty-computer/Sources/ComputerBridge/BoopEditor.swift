import AppKit
@preconcurrency import ApplicationServices
import ComputerCore

@MainActor final class BoopEditor {
    struct View {
        let window, field, zoom: AXUIElement
        let size: CGSize
        let nodes: [BoopPolicy.Node]
        func matches(_ other: View) -> Bool {
            CFEqual(window, other.window) && CFEqual(field, other.field) && CFEqual(zoom, other.zoom)
                && size == other.size && nodes == other.nodes
        }
    }
    private let process: BoopProcess
    private var origin: View?
    private var pending: (id: UUID, view: View, until: ContinuousClock.Instant)?
    private var expected = ""
    private var attempted = false
    init(_ process: BoopProcess) { self.process = process }
    var text: String { expected }
    func cancel() { pending = nil }
    private func read(_ el: AXUIElement, _ key: String) throws -> CFTypeRef {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, key as CFString, &value) == .success, let value else {
            throw Refusal.unavailable
        }
        return value
    }
    private func verifySubrole(_ el: AXUIElement) throws {
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(el, kAXSubroleAttribute as CFString, &value) {
        case .noValue, .attributeUnsupported: return
        case .success:
            guard let subrole = value as? String, subrole == "AXStandardTextArea" else {
                throw Refusal.sensitiveField
            }
        default: throw Refusal.unsupported
        }
    }
    private func requireWritable(_ field: AXUIElement, hasLineRuler: Bool) throws {
        var raw: CFArray?
        var enabledValue: CFTypeRef?
        var writable: DarwinBoolean = false
        guard AXUIElementCopyAttributeNames(field, &raw) == .success, let names = raw as? [String],
            AXUIElementIsAttributeSettable(field, kAXValueAttribute as CFString, &writable) == .success
        else { throw Refusal.unavailable }
        let enabled: Bool?
        switch AXUIElementCopyAttributeValue(field, kAXEnabledAttribute as CFString, &enabledValue) {
        case .attributeUnsupported: enabled = nil
        case .success:
            guard let enabledValue, CFGetTypeID(enabledValue) == CFBooleanGetTypeID(),
                let flag = enabledValue as? Bool
            else { throw Refusal.unsupported }
            enabled = flag
        default: throw Refusal.unavailable
        }
        try BoopPolicy.requireWritable(
            attributes: Set(names), enabled: enabled, writable: writable.boolValue, hasLineRuler: hasLineRuler)
    }
    private func resolve(_ text: String) throws -> View {
        let pid = try process.requireEditor()
        let app = AXUIElementCreateApplication(pid)
        guard AXUIElementSetMessagingTimeout(app, 0.45) == .success,
            let windows = try read(app, kAXWindowsAttribute) as? [AXUIElement], windows.count == 1,
            let window = windows.first,
            try read(window, kAXRoleAttribute) as? String == kAXWindowRole,
            try read(window, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole,
            try read(window, kAXMinimizedAttribute) as? Bool == false,
            try read(window, kAXModalAttribute) as? Bool == false
        else { throw Refusal.unsupported }
        var size = CGSize.zero
        let raw = try read(window, kAXSizeAttribute)
        guard CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetValue(raw as! AXValue, .cgSize, &size),
            size.width > 0, size.height > 0
        else { throw Refusal.stale }
        var nodes: [BoopPolicy.Node] = []
        var elements: [AXUIElement] = []
        // AXZoomButton has a lazily populated system tiling menu. Bind the
        // button by the standard window attribute, not by role or position.
        // Its menu is not document content and must never be enumerated.
        let zoom = try read(window, kAXZoomButtonAttribute)
        guard CFGetTypeID(zoom) == AXUIElementGetTypeID() else { throw Refusal.unsupported }
        let zoomButton = zoom as! AXUIElement
        var sawZoom = false
        let deadline = ContinuousClock.now + .seconds(2)
        func visit(_ el: AXUIElement, _ parent: Int, _ depth: Int) throws {
            var actual: pid_t = 0
            guard process.connected, ContinuousClock.now < deadline, depth <= 9, nodes.count < 80,
                AXUIElementGetPid(el, &actual) == .success, actual == pid
            else { throw Refusal.stale }
            // Not `contains(where:)`: Xcode 26.6, which builds the release, refuses a closure that captures `el`.
            for seen in elements where CFEqual(seen, el) { throw Refusal.stale }
            guard let role = try read(el, kAXRoleAttribute) as? String else { throw Refusal.stale }
            let index = nodes.count
            if role == kAXTextAreaRole { try verifySubrole(el) }
            nodes.append(.init(role, parent))
            elements.append(el)
            if CFEqual(el, zoomButton) {
                guard !sawZoom, depth == 1, parent == 0, role == kAXButtonRole,
                    try read(el, kAXSubroleAttribute) as? String == kAXZoomButtonSubrole,
                    CFEqual(try read(el, kAXWindowAttribute), window)
                else { throw Refusal.unsupported }
                sawZoom = true
                return
            }
            // Check children even for apparent leaves; in particular a ruler
            // must not hide another editor or any other nested UI.
            var count = 0
            guard AXUIElementGetAttributeValueCount(el, kAXChildrenAttribute as CFString, &count) == .success,
                count >= 0, count <= 80 - elements.count
            else { throw Refusal.unsupported }
            if count == 0 { return }
            var group: CFArray?
            guard
                AXUIElementCopyAttributeValues(el, kAXChildrenAttribute as CFString, 0, count, &group) == .success,
                let children = group as? [AXUIElement], children.count == count
            else { throw Refusal.stale }
            for child in children { try visit(child, index, depth + 1) }
        }
        try visit(window, -1, 0)
        guard sawZoom else { throw Refusal.unsupported }
        let field = elements[try BoopPolicy.editor(in: nodes)]
        let view = View(window: window, field: field, zoom: zoomButton, size: size, nodes: nodes)
        guard origin?.matches(view) != false, try process.requireEditor() == pid else { throw Refusal.stale }
        guard CFEqual(try read(field, kAXWindowAttribute), window) else { throw Refusal.stale }
        try requireWritable(field, hasLineRuler: nodes.contains { $0.role == "AXRuler" })
        guard try read(field, kAXNumberOfCharactersAttribute) as? Int == text.utf16.count,
            let value = try read(field, kAXValueAttribute) as? String
        else { throw Refusal.stale }
        try BoopPolicy.verify(value, expected: text)
        guard try process.requireEditor() == pid else { throw Refusal.stale }
        return view
    }
    func inspect() throws -> UUID? {
        cancel()
        let view = try resolve(expected)
        origin = view
        guard !attempted, expected.isEmpty else { return nil }
        let id = UUID()
        pending = (id, view, .now + .seconds(30))
        return id
    }
    func fill(_ id: UUID, text: String) throws -> Bool {
        let prior = pending
        cancel()
        guard let prior, prior.id == id, prior.until > .now, !attempted, expected.isEmpty else {
            throw Refusal.stale
        }
        guard BoopPolicy.valid(text) else { throw Refusal.invalidText }
        let current = try resolve("")
        guard prior.view.matches(current), try read(current.field, kAXNumberOfCharactersAttribute) as? Int == 0,
            prior.until > .now, process.connected
        else { throw Refusal.stale }
        attempted = true
        // Once AX has been called, any error means unknown delivery. No retry.
        guard
            AXUIElementSetAttributeValue(current.field, kAXValueAttribute as CFString, text as CFString)
                == .success,
            let after = try? resolve(text), current.matches(after)
        else { return false }
        expected = text
        return true
    }
}
