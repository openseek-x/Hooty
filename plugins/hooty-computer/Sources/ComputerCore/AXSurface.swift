import AppKit
@preconcurrency import ApplicationServices

/// One live connection to one approved process. No app-specific selectors,
/// native IDs, coordinates, focus changes, global input, or raw AX at the wire.
@MainActor public final class AXSurface {
    private struct Window {
        let element: AXUIElement
        let size: CGSize
        let minimized: Bool
        func matches(_ other: Self) -> Bool {
            CFEqual(element, other.element) && size == other.size && minimized == other.minimized
        }
    }
    private struct Item {
        let element: AXUIElement
        let parent: Int
        let role, subrole: String
        let capability: Surface.Capabilities
        var label: String?
        var value: Data?
        var checked: Bool?
        var operation: Surface.Operation? {
            switch capability.operation {
            case .fill: return value?.isEmpty == true ? .fill : nil
            case .check: return checked != nil ? .check : nil
            case nil: return nil
            }
        }
        func matches(_ other: Self, includingValue: Bool = true) -> Bool {
            parent == other.parent && role == other.role && subrole == other.subrole
                && capability == other.capability
                && label.map { Data($0.utf8) } == other.label.map { Data($0.utf8) }
                && CFEqual(element, other.element)
                && (!includingValue || (value == other.value && checked == other.checked))
        }
    }
    private struct Pending {
        let id: UUID
        let window: UUID
        let items: [Item]
        let bindings: [UUID: Int]
        let expires: ContinuousClock.Instant
    }
    private var windows: [UUID: Window] = [:]
    private var pending: Pending?
    private var stopped = false
    private var busy = false
    private let verify: @MainActor () throws -> pid_t
    private let pid: pid_t
    private let app: AXUIElement
    private let now: () -> ContinuousClock.Instant

    /// This constructor cannot be pointed at another app. Cross-process use
    /// requires a trusted host to supply a live grant and validate identity.
    public convenience init() throws {
        try self.init(verify: { getpid() })
    }
    package init(
        verify: @escaping @MainActor () throws -> pid_t,
        now: @escaping () -> ContinuousClock.Instant = { .now }
    ) throws {
        let pid = try verify()
        guard pid > 1 else { throw Refusal.outOfScope }
        self.pid = pid
        self.verify = verify
        self.now = now
        app = AXUIElementCreateApplication(pid)
        guard AXUIElementSetMessagingTimeout(app, 0.4) == .success else { throw Refusal.unavailable }
    }
    public func stop() {
        stopped = true
        pending = nil
        windows.removeAll()
    }
    private func check() throws {
        guard !stopped, !Task.isCancelled else { throw Refusal.stopped }
        guard try verify() == pid else { throw Refusal.stale }
    }
    private func enter() throws {
        guard !busy else { throw Refusal.busy }
        busy = true
    }
    private func owned(_ el: AXUIElement) throws {
        var owner: pid_t = 0
        guard AXUIElementGetPid(el, &owner) == .success, owner == pid else { throw Refusal.outOfScope }
    }
    private func read(_ el: AXUIElement, _ key: String, optional: Bool = false) throws -> CFTypeRef? {
        var value: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(el, key as CFString, &value)
        if optional && (result == .attributeUnsupported || result == .noValue) { return nil }
        guard result == .success, let value else { throw Refusal.unavailable }
        return value
    }
    private func elements(_ el: AXUIElement, _ key: String, limit: Int) throws -> [AXUIElement] {
        var count = 0
        guard AXUIElementGetAttributeValueCount(el, key as CFString, &count) == .success,
            count >= 0, count <= limit
        else { throw Refusal.unsupported }
        if count == 0 { return [] }
        var array: CFArray?
        guard AXUIElementCopyAttributeValues(el, key as CFString, 0, count, &array) == .success,
            let group = array as? [AXUIElement], group.count == count
        else { throw Refusal.stale }
        return group
    }
    private func inventory() throws -> [Window] {
        try check()
        var result: [Window] = []
        for el in try elements(app, kAXWindowsAttribute, limit: 16) {
            try owned(el)
            guard !result.contains(where: { CFEqual(el, $0.element) }),
                try read(el, kAXRoleAttribute) as? String == kAXWindowRole,
                try read(el, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole,
                try read(el, kAXModalAttribute) as? Bool == false,
                let minimized = try read(el, kAXMinimizedAttribute) as? Bool,
                let raw = try read(el, kAXSizeAttribute), CFGetTypeID(raw) == AXValueGetTypeID()
            else { throw Refusal.unsupported }
            var size = CGSize.zero
            guard AXValueGetValue(raw as! AXValue, .cgSize, &size), (1...16384).contains(size.width),
                (1...16384).contains(size.height)
            else { throw Refusal.stale }
            result.append(Window(element: el, size: size, minimized: minimized))
        }
        try check()
        return result
    }
    public func list() throws -> [Surface.Window] {
        try enter()
        defer { busy = false }
        pending = nil
        windows.removeAll()
        return try inventory().map { item in
            let id = UUID()
            windows[id] = item
            return Surface.Window(
                ref: id, width: Int(item.size.width), height: Int(item.size.height), minimized: item.minimized)
        }
    }
    private func resolve(_ id: UUID) throws -> AXUIElement {
        guard let target = windows[id], !target.minimized else { throw Refusal.stale }
        let current = try inventory()
        guard current.count == windows.count,
            windows.values.allSatisfy({ previous in current.contains(where: previous.matches) })
        else { throw Refusal.stale }
        return target.element
    }
    private func capabilities(_ el: AXUIElement, role: String, sub: String?) throws -> Surface.Capabilities {
        var enabled: Bool?
        var names = Set<String>()
        var actions = Set<String>()
        var settable: DarwinBoolean = false
        if [kAXTextFieldRole, kAXTextAreaRole, kAXCheckBoxRole].contains(role) {
            var attrs: CFArray?
            guard AXUIElementCopyAttributeNames(el, &attrs) == .success,
                let values = attrs as? [String], values.count <= 256
            else { throw Refusal.unavailable }
            names = Set(values)
            var flag: CFTypeRef?
            switch AXUIElementCopyAttributeValue(el, kAXEnabledAttribute as CFString, &flag) {
            case .attributeUnsupported:
                guard !names.contains(kAXEnabledAttribute) else { throw Refusal.unsupported }
            case .success:
                guard let flag, CFGetTypeID(flag) == CFBooleanGetTypeID(), let bool = flag as? Bool else {
                    throw Refusal.unsupported
                }
                enabled = bool
            default: throw Refusal.unavailable
            }
            if role == kAXCheckBoxRole {
                var raw: CFArray?
                guard AXUIElementCopyActionNames(el, &raw) == .success, let values = raw as? [String] else {
                    throw Refusal.unavailable
                }
                actions = Set(values)
            } else if names.contains(kAXValueAttribute) {
                guard AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable) == .success
                else { throw Refusal.unavailable }
            }
        }
        return try Surface.Capabilities(
            role: role, subrole: sub, enabled: enabled, attributes: names,
            settable: settable.boolValue, actions: actions)
    }
    private func scan(_ id: UUID) throws -> [Item] {
        let root = try resolve(id)
        var items: [Item] = []
        let until = now() + .seconds(3)
        func guardLive() throws {
            guard !stopped, !Task.isCancelled, now() < until else { throw Refusal.stopped }
        }
        func visit(_ el: AXUIElement, parent: Int, depth: Int) throws {
            try guardLive()
            try owned(el)
            guard depth <= 12, items.count < 128, !items.contains(where: { CFEqual(el, $0.element) }),
                let role = try read(el, kAXRoleAttribute) as? String, (parent == -1) == (role == kAXWindowRole)
            else { throw Refusal.unsupported }
            let sub = try read(el, kAXSubroleAttribute, optional: true)
            guard sub == nil || sub is String else { throw Refusal.unsupported }
            let subrole = sub as? String
            if role == "AXSecureTextField" || subrole == "AXSecureTextField" { throw Refusal.sensitiveField }
            let capability = try capabilities(el, role: role, sub: subrole)
            let index = items.count
            items.append(
                Item(element: el, parent: parent, role: role, subrole: subrole ?? "", capability: capability))
            if role == kAXButtonRole, subrole == kAXZoomButtonSubrole {
                guard parent == 0, CFEqual(try read(root, kAXZoomButtonAttribute), el),
                    CFEqual(try read(el, kAXWindowAttribute), root)
                else { throw Refusal.outOfScope }
                return  // System window tiling menu, not app content.
            }
            let children = try elements(el, kAXChildrenAttribute, limit: 128 - items.count)
            guard children.isEmpty || (try? NativeNode.Role.decode(role).container) == true else {
                throw Refusal.unsupported
            }
            for child in children { try visit(child, parent: index, depth: depth + 1) }
        }
        try visit(root, parent: -1, depth: 0)
        // No values or human text in the structural pass, even when a secure
        // field or web area appears after a seemingly ordinary control.
        try check()
        for index in items.indices {
            try guardLive()
            let el = items[index].element
            guard let operation = items[index].capability.operation else { continue }
            guard CFEqual(try read(el, kAXWindowAttribute), root) else { throw Refusal.outOfScope }
            // Query only advertised text labels. Do not pull descriptions,
            // help, URLs or static text into a capability list.
            var raw: CFArray?
            guard AXUIElementCopyAttributeNames(el, &raw) == .success, let attrs = raw as? [String] else {
                throw Refusal.unavailable
            }
            for key in [kAXTitleAttribute, kAXPlaceholderValueAttribute] where attrs.contains(key) {
                if let label = try read(el, key, optional: true) as? String, !label.isEmpty {
                    guard label.utf8.count <= 256,
                        !label.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
                    else { throw Refusal.unsupported }
                    items[index].label = label
                    break
                }
            }
            switch operation {
            case .fill:
                if attrs.contains(kAXNumberOfCharactersAttribute) {
                    guard let count = try read(el, kAXNumberOfCharactersAttribute) as? Int else {
                        throw Refusal.unavailable
                    }
                    guard (0...4096).contains(count) else { throw Refusal.unsupported }
                }
                guard let text = try read(el, kAXValueAttribute) as? String, text.utf8.count <= 16384 else {
                    throw Refusal.unsupported
                }
                items[index].value = Data(text.utf8)
            case .check:
                guard let number = try read(el, kAXValueAttribute) as? NSNumber,
                    [0.0, 1.0].contains(number.doubleValue)
                else { throw Refusal.unsupported }
                items[index].checked = number.boolValue
            }
        }
        try guardLive()
        _ = try resolve(id)
        return items
    }
    public func observe(_ window: UUID) throws -> Surface.Snapshot {
        try enter()
        defer { busy = false }
        pending = nil
        let items = try scan(window)
        var bindings: [UUID: Int] = [:]
        let nodes = items.enumerated().map { index, item in
            let ref = item.operation == nil ? nil : UUID()
            if let ref { bindings[ref] = index }
            return Surface.Node(
                parent: item.parent, role: item.capability.role, label: item.label,
                enabled: item.capability.enabled, empty: item.value?.isEmpty, checked: item.checked,
                operation: item.operation, ref: ref)
        }
        let id = UUID()
        pending = Pending(id: id, window: window, items: items, bindings: bindings, expires: now() + .seconds(30))
        return Surface.Snapshot(window: window, snapshot: id, nodes: nodes)
    }
    public func perform(_ action: Surface.Action, snapshot: UUID, ref: UUID) throws -> Outcome {
        try enter()
        defer { busy = false }
        let receipt = pending
        pending = nil
        try check()
        guard let receipt, receipt.id == snapshot, receipt.expires > now(), let index = receipt.bindings[ref],
            receipt.items[index].operation == action.operation
        else { throw Refusal.stale }
        let before = try scan(receipt.window)
        guard before.count == receipt.items.count,
            before.indices.allSatisfy({ before[$0].matches(receipt.items[$0]) })
        else { throw Refusal.stale }
        let target = before[index].element
        switch action {
        case .fill(let text):
            guard Surface.valid(text) else { throw Refusal.invalidText }
            guard (try read(target, kAXValueAttribute) as? String)?.isEmpty == true else { throw Refusal.stale }
        case .check(let wanted):
            guard before[index].checked != wanted else { throw Refusal.noChange }
            guard let number = try read(target, kAXValueAttribute) as? NSNumber,
                number.doubleValue == (wanted ? 0 : 1)
            else { throw Refusal.stale }
        }
        try check()
        guard now() < receipt.expires else { throw Refusal.stale }
        // No failure below this line is a pre-dispatch refusal or retry signal.
        let result: AXError
        switch action {
        case .fill(let text):
            result = AXUIElementSetAttributeValue(target, kAXValueAttribute as CFString, text as CFString)
        case .check: result = AXUIElementPerformAction(target, kAXPressAction as CFString)
        }
        guard result == .success, let after = try? scan(receipt.window), after.count == before.count,
            after.indices.allSatisfy({ after[$0].matches(before[$0], includingValue: $0 != index) })
        else {
            stop()
            return .deliveryUnknown
        }
        let matched: Bool
        switch action {
        case .fill(let text): matched = after[index].value == Data(text.utf8)
        case .check(let state): matched = after[index].checked == state
        }
        if !matched { stop() }
        return .sent(matched ? .matched : .mismatch)
    }
}
