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
        let role: String
        let subrole: String?
        let capability: Surface.Capabilities
        let attributes: Set<String>
        var labels = ControlLabels()
        var title: Data?  // root only, never encoded
        var state: ControlState?
        var operation: Surface.Operation?

        func matches(_ other: Self, includingValue: Bool = true) -> Bool {
            parent == other.parent && role == other.role && subrole == other.subrole
                && capability == other.capability && attributes == other.attributes
                && labels == other.labels && title == other.title && CFEqual(element, other.element)
                && (!includingValue || state == other.state)
        }
        func sibling(of target: Self) -> Bool {
            parent == target.parent && role == target.role
        }
        var allowedInEditor: Bool {
            switch role {
            case kAXWindowRole, kAXGroupRole, kAXScrollAreaRole, kAXValueIndicatorRole, kAXStaticTextRole,
                "AXRuler", "AXGrowArea":
                return true
            case kAXTextAreaRole, kAXScrollBarRole:
                return !attributes.contains(kAXTitleAttribute) && !attributes.contains(kAXTitleUIElementAttribute)
            case kAXButtonRole:
                return [
                    kAXCloseButtonSubrole, kAXZoomButtonSubrole, kAXMinimizeButtonSubrole,
                    kAXFullScreenButtonSubrole, "AXIncrementArrow", "AXDecrementArrow", "AXIncrementPage",
                    "AXDecrementPage",
                ].contains(subrole)
            default: return false
            }
        }
    }
    private struct Pending {
        let id: UUID
        let window: UUID
        let items: [Item]
        let bindings: [UUID: Int]
        let expires: ContinuousClock.Instant
    }
    private struct Plan {
        let receipt: Pending
        let index: Int
        let desired: ControlState
    }
    private var windows: [UUID: Window] = [:]
    // Window identity alone is insufficient. If the original blank text view
    // disappears (even for another blank view) never transfer the offer.
    private var createdEditor: (id: UUID, field: Item, written: Bool)?
    // A file-bound editor is never chosen from a window title or array order.
    private let document: BoundDocument?
    private let audit: DocumentAudit?
    private var originalField: Item?
    private var filled = false
    private var pending: Pending?
    private var expiryTask: Task<Void, Never>?
    private var pendingMenu: MenuReceipt? { didSet { expire(pendingMenu?.id) } }
    private var pendingEffect: EffectReceipt? { didSet { expire(pendingEffect?.offer.snapshot) } }
    private func expire(_ id: UUID?) {
        // Release the target-only observers and any private preview even
        // when the authenticated connection remains open but goes idle.
        expiryTask?.cancel()
        expiryTask = nil
        guard let id else { return }
        expiryTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
            if self?.pendingMenu?.id == id { self?.pendingMenu = nil }
            if self?.pendingEffect?.offer.snapshot == id { self?.pendingEffect = nil }
        }
    }
    private var stopped = false
    private var busy = false
    private let verify: @MainActor () throws -> pid_t
    private let review: (@MainActor (Surface.Change) async throws -> Void)?
    private let menuReview: (@MainActor (String) async throws -> Void)?
    private let effectReview: (@MainActor (NativeEffect.Change) async throws -> Void)?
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
        review: (@MainActor (Surface.Change) async throws -> Void)? = nil,
        menuReview: (@MainActor (String) async throws -> Void)? = nil,
        effectReview: (@MainActor (NativeEffect.Change) async throws -> Void)? = nil,
        document: BoundDocument? = nil,
        now: @escaping () -> ContinuousClock.Instant = { .now }
    ) throws {
        if let document {
            guard (review != nil) == (document.text != nil), menuReview == nil, effectReview == nil else {
                throw Refusal.outOfScope
            }
            try document.checkFile()
        }
        self.document = document
        self.audit = document != nil && document?.text == nil ? DocumentAudit() : nil
        let pid = try verify()
        guard pid > 1 else { throw Refusal.outOfScope }
        self.pid = pid
        self.verify = verify
        self.review = review
        self.menuReview = menuReview
        self.effectReview = effectReview
        self.now = now
        app = AXUIElementCreateApplication(pid)
        guard AXUIElementSetMessagingTimeout(app, 0.4) == .success else { throw Refusal.unavailable }
    }
    public func stop() {
        stopped = true
        originalField = nil
        createdEditor = nil
        pending = nil
        pendingMenu = nil
        pendingEffect = nil
        windows.removeAll()
    }
    private func check() throws {
        guard !stopped, !Task.isCancelled else { throw Refusal.stopped }
        guard try verify() == pid else { throw Refusal.stale }
    }
    private func enter() throws {
        guard !busy else { throw Refusal.busy }
        busy = true
        pendingMenu = nil
        pendingEffect = nil
    }
    // The interactive driver keeps its original terminal outOfScope result.
    // Only the single-shot, read-only diagnostic distinguishes failed guards.
    private func denied(_ gate: DocumentGate) throws -> Never {
        guard audit != nil else { throw Refusal.outOfScope }
        throw gate
    }
    private func owned(_ el: AXUIElement) throws {
        var owner: pid_t = 0
        guard AXUIElementGetPid(el, &owner) == .success, owner == pid else { try denied(.elementOwner) }
    }
    private func read(_ el: AXUIElement, _ key: String, optional: Bool = false) throws -> CFTypeRef? {
        if let audit, !DocumentAudit.readable.contains(key) {
            audit.at(.forbiddenRead)
            throw DocumentGate.attributeDenied
        }
        var value: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(el, key as CFString, &value)
        if result != .success && !(optional && (result == .attributeUnsupported || result == .noValue)) {
            _ = audit?.result(result)
        }
        if optional && (result == .attributeUnsupported || result == .noValue) { return nil }
        guard result == .success, let value else { throw Refusal.unavailable }
        return value
    }
    private func elements(_ el: AXUIElement, _ key: String, limit: Int) throws -> [AXUIElement] {
        var count = 0
        if audit != nil && key != kAXWindowsAttribute && key != kAXChildrenAttribute {
            throw DocumentGate.attributeDenied
        }
        let status = AXUIElementGetAttributeValueCount(el, key as CFString, &count)
        _ = audit?.result(status)
        if audit != nil, key == kAXWindowsAttribute, status == .success {
            if count > 1 { throw DocumentGate.severalWindows }
            if count == 0 { throw DocumentGate.noWindow }
        }
        guard status == .success, count >= 0, count <= limit
        else { throw Refusal.unsupported }
        if key == kAXChildrenAttribute { audit?.childCount(count) }
        if count == 0 { return [] }
        if key == kAXChildrenAttribute { audit?.last(.childrenList) }
        var array: CFArray?
        let copy = AXUIElementCopyAttributeValues(el, key as CFString, 0, count, &array)
        _ = audit?.result(copy)
        guard copy == .success,
            let group = array as? [AXUIElement], group.count == count
        else { throw Refusal.stale }
        return group
    }
    private func inventory() throws -> [Window] {
        try check()
        var result: [Window] = []
        // A bound diagnostic must not even enumerate another window's metadata.
        for el in try elements(app, kAXWindowsAttribute, limit: audit == nil ? 16 : 1) {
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
        if document != nil, !windows.isEmpty { throw Refusal.stale }
        windows.removeAll()
        createdEditor = nil
        return try inventory().map { item in
            let id = UUID()
            windows[id] = item
            return Surface.Window(
                ref: id, width: Int(item.size.width), height: Int(item.size.height), minimized: item.minimized)
        }
    }
    private func resolve(_ id: UUID) throws -> AXUIElement {
        guard let target = windows[id], !target.minimized else { throw Refusal.stale }
        audit?.at(.inventory)
        let current = try inventory()
        guard current.count == windows.count,
            windows.values.allSatisfy({ previous in current.contains(where: previous.matches) })
        else { throw Refusal.stale }
        if document != nil {
            guard current.count == 1 else { throw Refusal.outOfScope }
            try checkDocument(target.element)
        }
        return target.element
    }
    private func checkDocument(_ root: AXUIElement) throws {
        guard let document else { return }
        audit?.at(.identity)
        try check()
        do { try document.check(read(root, kAXDocumentAttribute)) } catch Refusal.outOfScope {
            throw Refusal.documentIdentity
        } catch Refusal.unavailable { throw Refusal.documentIdentity }
    }
    /// Preserve the cause of a refusal without disclosing even the name of
    /// a control. Keep the generic surface's semantics and all security,
    /// interruption, revocation and post-dispatch paths unchanged.
    private func classify<T>(_ phase: Refusal, _ body: () throws -> T) throws -> T {
        do { return try body() } catch Refusal.unsupported where document != nil { throw phase } catch Refusal
            .unavailable where document != nil
        { throw phase }
    }
    private func item(
        _ el: AXUIElement, role: String, sub: String?, parent: Int, container: Surface.Capabilities?
    ) throws -> Item {
        var enabled: Bool?
        var names = Set<String>()
        var actions = Set<String>()
        var settable: DarwinBoolean = false
        let toggle = role == kAXButtonRole && (sub == kAXToggleSubrole || sub == kAXSwitchSubrole)
        if toggle
            || [
                kAXTextFieldRole, kAXTextAreaRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXRowRole,
                kAXTableRole, kAXListRole, kAXScrollBarRole,
            ].contains(role)
        {
            var attrs: CFArray?
            audit?.last(.attributes)
            let status = AXUIElementCopyAttributeNames(el, &attrs)
            _ = audit?.result(status)
            guard status == .success,
                let values = attrs as? [String], values.count <= 256
            else { throw Refusal.unavailable }
            names = Set(values)
            audit?.metadata(names)
            audit?.last(.enabled)
            var flag: CFTypeRef?
            let state = AXUIElementCopyAttributeValue(el, kAXEnabledAttribute as CFString, &flag)
            _ = audit?.result(state)
            switch state {
            case .attributeUnsupported:
                guard !names.contains(kAXEnabledAttribute) else { throw Refusal.unsupported }
            case .success:
                guard let flag else { throw Refusal.unsupported }
                enabled = try ControlState.binary(flag, booleanOnly: true)
            default: throw Refusal.unavailable
            }
            if toggle || role == kAXCheckBoxRole || role == kAXRadioButtonRole {
                var raw: CFArray?
                audit?.last(.actions)
                let result = AXUIElementCopyActionNames(el, &raw)
                _ = audit?.result(result)
                guard result == .success, let values = raw as? [String],
                    values.count <= 64
                else { throw Refusal.unavailable }
                actions = Set(values)
            } else if [kAXTextFieldRole, kAXTextAreaRole, kAXRowRole, kAXScrollBarRole].contains(role) {
                let key = role == kAXRowRole ? kAXSelectedAttribute : kAXValueAttribute
                if names.contains(key) {
                    audit?.last(.settable)
                    let result = AXUIElementIsAttributeSettable(el, key as CFString, &settable)
                    _ = audit?.result(result)
                    guard result == .success
                    else { throw Refusal.unavailable }
                }
            }
        } else if let audit {
            // Attribute names only. Never copy the value of a passive node.
            var raw: CFArray?
            if AXUIElementCopyAttributeNames(el, &raw) == .success, let values = raw as? [String],
                values.count <= 256
            {
                audit.metadata(Set(values))
            }
        }
        audit?.last(.capability)
        let capability = try Surface.Capabilities(
            role: role, subrole: sub, enabled: enabled, attributes: names,
            settable: settable.boolValue, actions: actions, parent: container)
        audit?.capability(enabled, settable.boolValue, capability.operation == .fill)
        return Item(
            element: el, parent: parent, role: role, subrole: sub, capability: capability, attributes: names)
    }

    private func labels(_ item: Item) throws -> ControlLabels {
        var labels = ControlLabels()
        let field = item.role == kAXTextFieldRole || item.role == kAXTextAreaRole
        // AXDescription is AppKit's accessibilityLabel. On text inputs it is
        // checked as a secondary sensitive-field signal, never published.
        let keys =
            field
            ? [kAXTitleAttribute, kAXPlaceholderValueAttribute, kAXDescriptionAttribute]
            : [kAXTitleAttribute, kAXDescriptionAttribute]
        for key in keys where item.attributes.contains(key) {
            // AppKit sometimes advertises AXDescription on an unlabelled
            // editor and then returns .failure rather than .noValue. A failed
            // read cannot establish that the field has no sensitive label.
            audit?.mark(key == kAXDescriptionAttribute ? .description : .placeholder)
            let raw: CFTypeRef?
            do { raw = try read(item.element, key, optional: true) } catch Refusal.unavailable {
                throw Refusal.labelUnavailable
            }
            guard let raw else { continue }
            guard let text = raw as? String else { throw Refusal.unsupported }
            try labels.add(text, key: key, visible: !field || key != kAXDescriptionAttribute)
        }
        return labels
    }
    private func value(_ item: Item, blankEditor: Bool = false) throws -> ControlState? {
        let el = item.element
        func required(_ key: String) throws -> CFTypeRef {
            guard let value = try read(el, key) else { throw Refusal.unavailable }
            return value
        }
        // Even read-only selections are relevant: selecting another item
        // can deselect a sibling, and we must account for that in readback.
        if item.role == kAXRowRole, item.attributes.contains(kAXSelectedAttribute) {
            return .selected(try ControlState.binary(required(kAXSelectedAttribute), booleanOnly: true))
        }
        if item.role == kAXRadioButtonRole, item.attributes.contains(kAXValueAttribute) {
            return .selected(try ControlState.binary(required(kAXValueAttribute)))
        }
        switch item.capability.operation {
        case .fill:
            // A role or label may have changed since the structural pass.
            guard try required(kAXRoleAttribute) as? String == item.role,
                try read(el, kAXSubroleAttribute, optional: true) as? String == item.subrole,
                try labels(item) == item.labels
            else { throw Refusal.stale }
            var length: Int?
            if item.attributes.contains(kAXNumberOfCharactersAttribute) {
                let raw = try required(kAXNumberOfCharactersAttribute)
                guard CFGetTypeID(raw) == CFNumberGetTypeID(), let count = raw as? Int,
                    (0...4096).contains(count)
                else { throw Refusal.unsupported }
                if blankEditor && count != 0 {
                    throw document == nil ? Refusal.unsupported : Refusal.documentNotEmpty
                }
                length = count
            }
            guard let text = try required(kAXValueAttribute) as? String, text.utf8.count <= 16384,
                length == nil || length == text.utf16.count
            else { throw Refusal.unsupported }
            return .text(Data(text.utf8))
        case .check:
            return .checked(try ControlState.binary(required(kAXValueAttribute)))
        case .scroll:
            guard try required(kAXOrientationAttribute) as? String == kAXVerticalOrientationValue else {
                return nil
            }
            for (key, endpoint) in [(kAXMinValueAttribute, 0.0), (kAXMaxValueAttribute, 1.0)]
            where item.attributes.contains(key) {
                guard try ControlState.normalized(required(key)) == endpoint else { return nil }
            }
            return .scroll(try ControlState.normalized(required(kAXValueAttribute)))
        case .select, .replace, nil: return nil
        }
    }
    private func scan(_ id: UUID) throws -> [Item] {
        if let createdEditor, id != createdEditor.id { throw Refusal.stale }
        let items = try scan(root: resolve(id), blankEditor: false)
        _ = try resolve(id)
        return items
    }
    private func scan(root: AXUIElement, blankEditor: Bool) throws -> [Item] {
        var items: [Item] = []
        let until = now() + .seconds(3)
        func guardLive() throws {
            guard !stopped, !Task.isCancelled, now() < until else { throw Refusal.stopped }
        }
        func visit(_ el: AXUIElement, parent: Int, depth: Int) throws {
            audit?.at(.bounds)
            try guardLive()
            try owned(el)
            guard depth <= 12, items.count < 128, !items.contains(where: { CFEqual(el, $0.element) }),
                let role = try read(el, kAXRoleAttribute) as? String, (parent == -1) == (role == kAXWindowRole)
            else { throw Refusal.unsupported }
            audit?.begin(role, parent: parent)
            let sub = try read(el, kAXSubroleAttribute, optional: true)
            guard sub == nil || sub is String else { throw Refusal.unsupported }
            let subrole = sub as? String
            audit?.subrole(subrole)
            audit?.last(.role)
            if role == "AXSecureTextField" || subrole == kAXSecureTextFieldSubrole { throw Refusal.sensitiveField }
            let container = parent < 0 ? nil : items[parent].capability
            if container?.role == "scrollBar" {
                // NSScroller has private indicator/arrow children. Account for
                // each in the binding, but never grant or publish a button.
                guard
                    role == kAXValueIndicatorRole
                        || (role == kAXButtonRole
                            && ["AXIncrementArrow", "AXDecrementArrow", "AXIncrementPage", "AXDecrementPage"]
                                .contains(subrole))
                else { throw Refusal.unsupported }
            }
            let index = items.count
            let next = try classify(.documentRole) {
                try item(el, role: role, sub: subrole, parent: parent, container: container)
            }
            items.append(next)
            if role == kAXButtonRole, subrole == kAXZoomButtonSubrole {
                guard parent == 0, CFEqual(try read(root, kAXZoomButtonAttribute), el),
                    CFEqual(try read(el, kAXWindowAttribute), root)
                else { try denied(.zoomOwner) }
                return  // System window tiling menu, not app content.
            }
            audit?.last(.childrenCount)
            let children = try classify(.documentChildren) {
                try elements(el, kAXChildrenAttribute, limit: 128 - items.count)
            }
            audit?.last(.unexpectedContainer)
            guard
                children.isEmpty || role == kAXScrollBarRole
                    || NativeNode.Role(rawValue: next.capability.role)?.container == true
            else { throw Refusal.unsupported }
            for child in children { try visit(child, parent: index, depth: depth + 1) }
        }
        try classify(.documentHierarchy) { try visit(root, parent: -1, depth: 0) }
        // First rule out secure subroles, web areas and unexpected containers;
        // then screen *all* labels before asking for any AXValue.
        try check()
        let binding = blankEditor ? nil : createdEditor
        if let binding {
            let fields = items.filter { $0.role == kAXTextAreaRole }
            guard items.allSatisfy({ $0.allowedInEditor }), fields.count == 1, let field = fields.first,
                CFEqual(field.element, binding.field.element)
            else { throw Refusal.stale }
        }
        if let document {
            // Ordinary document windows can have a non-interactive proxy icon.
            // No fields, controls or value readers except the single editor.
            let editors = items.filter { $0.role == kAXTextAreaRole }
            if let bad = items.firstIndex(where: {
                !$0.allowedInEditor && !($0.parent == 0 && $0.role == kAXImageRole)
            }) {
                audit?.at(.layout, bad)
                throw Refusal.documentLayout
            }
            audit?.at(.singleEditor)
            guard editors.count == 1, let editor = editors.first else { throw Refusal.documentEditors }
            audit?.at(.writable, items.firstIndex(where: { $0.role == kAXTextAreaRole }))
            guard editor.capability.operation == .fill, editor.attributes.contains(kAXNumberOfCharactersAttribute)
            else { throw Refusal.documentReadOnly }
            try checkDocument(root)
            items[0].title = Data(document.url.lastPathComponent.utf8)
        } else if blankEditor {
            // No document names, titles, URL, proxy, static text, or old
            // draft bodies are needed for a blank-document postcondition.
            guard items.allSatisfy({ $0.allowedInEditor }),
                items.filter({ $0.role == kAXTextAreaRole }).count == 1,
                let editor = items.first(where: { $0.role == kAXTextAreaRole }),
                editor.capability.operation == .fill,
                editor.attributes.contains(kAXNumberOfCharactersAttribute)
            else { throw Refusal.unsupported }
        } else if review != nil, let raw = try read(root, kAXTitleAttribute, optional: true) {
            guard let title = raw as? String, title.utf8.count <= 256,
                title.isEmpty || PermissionFlow.plain(title, limit: 128)
            else { throw Refusal.unsupported }
            guard !ControlLabels.sensitive(title) else { throw Refusal.sensitiveField }
            items[0].title = Data(title.utf8)
        }
        for i in items.indices {
            try guardLive()
            let node = items[i]
            if document != nil && node.role != kAXTextAreaRole { continue }
            guard
                node.capability.operation != nil
                    || [kAXTextFieldRole, kAXTextAreaRole, kAXRadioButtonRole, kAXRowRole].contains(node.role)
            else { continue }
            audit?.at(.label, i)
            guard CFEqual(try read(node.element, kAXWindowAttribute), root) else { try denied(.editorOwner) }
            if node.role == kAXRowRole || node.role == kAXRadioButtonRole {
                guard CFEqual(try read(node.element, kAXParentAttribute), items[node.parent].element)
                else { throw Refusal.outOfScope }
            }
            items[i].labels = try classify(.documentLabel) { try labels(node) }
        }
        try check()
        for i in items.indices {
            try guardLive()
            if let binding, items[i].role == kAXTextAreaRole,
                !items[i].matches(binding.field, includingValue: false)
            {
                throw Refusal.stale
            }
            if let document {
                guard items[i].role == kAXTextAreaRole else { continue }
                if let originalField, !items[i].matches(originalField, includingValue: false) {
                    throw Refusal.stale
                }
                try checkDocument(root)
                if let audit {
                    audit.at(.characterCount, i)
                    let number = try classify(.documentValue) {
                        try read(items[i].element, kAXNumberOfCharactersAttribute)
                    }
                    guard let raw = number,
                        CFGetTypeID(raw) == CFNumberGetTypeID(), let count = raw as? Int, count >= 0
                    else { throw Refusal.documentValue }
                    guard count == 0 else { throw Refusal.documentNotEmpty }
                    return []  // No AXValue, no offer and no receipt, not even for the empty string.
                }
                guard let text = document.text else { throw Refusal.outOfScope }
                let expected = filled ? Data(text.utf8) : Data()
                let state = try classify(.documentValue) { try value(items[i], blankEditor: !filled) }
                guard state == .text(expected) else { throw Refusal.stale }
                items[i].state = state
                if originalField == nil { originalField = items[i] }
            } else {
                items[i].state = try value(items[i], blankEditor: blankEditor || binding?.written == false)
            }
        }
        for i in items.indices {
            let node = items[i]
            let offered = node.state?.offer(node.capability.operation, reviewed: review != nil)
            if document != nil {
                if filled || node.role != kAXTextAreaRole { continue }
                guard offered == .fill else { throw Refusal.stale }
            }
            if let binding {
                if binding.written || node.role != kAXTextAreaRole { continue }
                guard offered == .fill else { throw Refusal.stale }
            }
            if offered == .select {
                let peers = items.filter { $0.sibling(of: node) }
                guard peers.allSatisfy({ $0.state?.selected != nil }),
                    peers.filter({ $0.state?.selected == true }).count <= 1,
                    node.role != kAXRowRole || node.labels.label != nil,
                    peers.filter({ $0.labels.label == node.labels.label }).count == 1
                else { continue }
            }
            items[i].operation = offered
        }
        try guardLive()
        return items
    }
    /// No transport loop or executable snapshot. Only the private host receives
    /// the fixed vocabulary report. Discard partial data on loss of permission,
    /// a different file, a different window, cancellation or a stale process.
    package static func diagnose(verify: @escaping @MainActor () throws -> pid_t, document: BoundDocument) throws
        -> (data: Data, windows: [Surface.Window])
    {
        guard document.text == nil else { throw Refusal.outOfScope }
        let driver = try AXSurface(verify: verify, document: document)
        defer { driver.stop() }
        let windows = try driver.list()
        let window = try DocumentGate.single(windows)
        guard let audit = driver.audit else { throw Refusal.outOfScope }
        let report: DocumentAudit.Report
        do {
            _ = try driver.scan(window.ref)
            audit.at(.complete)
            report = audit.report(nil)
        } catch let cause as Refusal {
            switch cause {
            case .documentHierarchy, .documentChildren, .documentRole, .documentLayout, .documentEditors,
                .documentReadOnly, .documentLabel, .documentNotEmpty, .documentValue, .labelUnavailable,
                .sensitiveField:
                report = audit.report(cause)
                _ = try driver.resolve(window.ref)
            default: throw cause
            }
        }
        try driver.check()
        return (try JSONEncoder().encode(report), windows)
    }
    public func observe(_ window: UUID) throws -> Surface.Snapshot {
        guard audit == nil else { throw Refusal.outOfScope }
        try enter()
        defer { busy = false }
        pending = nil
        let items = try scan(window)
        var bindings: [UUID: Int] = [:]
        var positions = [-1: -1]
        var nodes: [Surface.Node] = []
        for (index, item) in items.enumerated() {
            if item.parent >= 0, items[item.parent].role == kAXScrollBarRole { continue }
            guard let parent = positions[item.parent] else { throw Refusal.unsupported }
            positions[index] = nodes.count
            let ref = item.operation == nil ? nil : UUID()
            if let ref { bindings[ref] = index }
            nodes.append(
                Surface.Node(
                    parent: parent, role: item.capability.role, label: item.labels.label,
                    enabled: item.capability.enabled, empty: item.state?.empty, checked: item.state?.checked,
                    selected: item.state?.selected, position: item.state?.position,
                    operation: item.operation, ref: ref))
        }
        let id = UUID()
        pending = Pending(id: id, window: window, items: items, bindings: bindings, expires: now() + .seconds(30))
        return Surface.Snapshot(window: window, snapshot: id, nodes: nodes)
    }

    private func consume(_ action: Surface.Action, snapshot: UUID, ref: UUID) throws -> Plan {
        let receipt = pending
        pending = nil
        try check()
        guard let receipt, receipt.id == snapshot, receipt.expires > now(), let index = receipt.bindings[ref],
            receipt.items[index].operation == action.operation, let state = receipt.items[index].state
        else { throw Refusal.stale }
        if let document {
            guard !filled, let expected = document.text, case .fill(let text) = action,
                text.utf8.elementsEqual(expected.utf8)
            else { throw Refusal.outOfScope }
        }
        return Plan(receipt: receipt, index: index, desired: try state.applying(action, reviewed: review != nil))
    }
    private func validate(_ plan: Plan) throws -> Item {
        let receipt = plan.receipt
        try check()
        guard now() < receipt.expires else { throw Refusal.stale }
        let current = try scan(receipt.window)
        guard current.count == receipt.items.count,
            current.indices.allSatisfy({ current[$0].matches(receipt.items[$0]) })
        else { throw Refusal.stale }
        let target = current[plan.index]
        let state = try classify(.documentValue) { try value(target, blankEditor: document != nil) }
        guard state == target.state else { throw Refusal.stale }
        try check()
        guard now() < receipt.expires else { throw Refusal.stale }
        return target
    }
    /// Synchronous entry point for an isolated, unreviewed test profile only.
    public func perform(_ action: Surface.Action, snapshot: UUID, ref: UUID) throws -> Outcome {
        try enter()
        defer { busy = false }
        guard review == nil else {
            pending = nil
            throw Refusal.unsupported
        }
        let plan = try consume(action, snapshot: snapshot, ref: ref)
        return try dispatch(plan)
    }
    package func performReviewed(_ action: Surface.Action, snapshot: UUID, ref: UUID) async throws -> Outcome {
        guard let review else { return try perform(action, snapshot: snapshot, ref: ref) }
        try enter()
        defer { busy = false }
        // Consume before suspending. Reentrant commands cannot substitute
        // a different observation; stop() and revocation remain effective.
        let plan = try consume(action, snapshot: snapshot, ref: ref)
        let item = try validate(plan)
        guard let before = item.state else { throw Refusal.stale }
        try await review(
            Surface.Change(
                operation: action.operation, role: item.capability.role, label: item.labels.label,
                before: before.preview, after: plan.desired.preview,
                windowTitle: plan.receipt.items[0].title.map { String(decoding: $0, as: UTF8.self) }))
        return try dispatch(plan)
    }
    private func dispatch(_ plan: Plan) throws -> Outcome {
        // Full re-scan after approval; no suspension or credential reuse
        // between final admission and the single targeted OS call.
        let target = try validate(plan)
        if let createdEditor {
            guard !createdEditor.written, plan.receipt.window == createdEditor.id, target.operation == .fill,
                CFEqual(target.element, createdEditor.field.element)
            else { throw Refusal.stale }
            self.createdEditor?.written = true
        }
        if document != nil {
            guard !filled, let originalField, target.matches(originalField), target.operation == .fill,
                let window = windows[plan.receipt.window]
            else { throw Refusal.stale }
            try checkDocument(window.element)
            guard now() < plan.receipt.expires else { throw Refusal.stale }
            filled = true
        }
        let result: AXError
        switch plan.desired {
        case .text:
            result = AXUIElementSetAttributeValue(
                target.element, kAXValueAttribute as CFString, plan.desired.preview as CFString)
        case .selected where target.role == kAXRowRole:
            result = AXUIElementSetAttributeValue(target.element, kAXSelectedAttribute as CFString, kCFBooleanTrue)
        case .checked, .selected:
            result = AXUIElementPerformAction(target.element, kAXPressAction as CFString)
        case .scroll(let value):
            result = AXUIElementSetAttributeValue(
                target.element, kAXValueAttribute as CFString, NSNumber(value: value))
        }
        // No failure below this line is a pre-dispatch refusal or retry signal.
        let before = plan.receipt.items
        guard result == .success, let after = try? scan(plan.receipt.window), after.count == before.count,
            after.indices.allSatisfy({ after[$0].matches(before[$0], includingValue: false) })
        else {
            stop()
            return .deliveryUnknown
        }
        let matched = after.indices.allSatisfy { i in
            if i == plan.index { return plan.desired.verifies(after[i].state) }
            // Exclusive selection may turn off the previously selected
            // direct peer. Nothing else, including unrelated groups, may move.
            if plan.desired == .selected(true), before[i].sibling(of: target) {
                return after[i].state == .selected(false)
            }
            return after[i].state == before[i].state
        }
        if !matched { stop() }
        return .sent(matched ? .matched : .mismatch)
    }
}

extension AXSurface {
    private struct Editor {
        let window: Window
        let origin: CGPoint
        let items: [Item]
        func matches(_ other: Self) -> Bool {
            window.matches(other.window) && origin == other.origin
                && items.elementsEqual(other.items) { $0.matches($1) }
        }
    }
    private struct MenuReceipt {
        let id, ref: UUID
        let command: DocumentMenu.Binding
        let editors: [Editor]
        let watch: DocumentMenuWatch
        let expires: ContinuousClock.Instant
    }
    private func background(_ watch: DocumentMenuWatch? = nil) throws {
        try check()
        try watch?.check()
        guard let active = try read(app, kAXFrontmostAttribute),
            try !ControlState.binary(active, booleanOnly: true)
        else { throw Refusal.foreground }
        guard let hidden = try read(app, kAXHiddenAttribute),
            try !ControlState.binary(hidden, booleanOnly: true)
        else { throw Refusal.unsupported }
    }
    private func command(_ watch: DocumentMenuWatch) throws -> DocumentMenu.Binding? {
        try background(watch)
        let deadline = now() + .seconds(3)
        let binding = try DocumentMenu.find(in: app, read: read, children: elements, owned: owned) {
            guard !self.stopped, !Task.isCancelled, self.now() < deadline else { throw Refusal.stopped }
            try watch.check()
        }
        try background(watch)
        return binding
    }
    /// Conservative profile: no pre-existing windows, or only ordinary blank
    /// editors. A nonempty old document cannot be proven unchanged without
    /// reading its contents. Do not offer the command in that case.
    private func editors(_ watch: DocumentMenuWatch) throws -> [Editor] {
        let baseline = try inventory()
        let deadline = now() + .seconds(3)
        let frames = try baseline.map { window in
            try watch.check()
            var origin = CGPoint.zero
            guard !window.minimized, now() < deadline,
                let raw = try read(window.element, kAXPositionAttribute), CFGetTypeID(raw) == AXValueGetTypeID(),
                AXValueGetValue(raw as! AXValue, .cgPoint, &origin), origin.x.isFinite, origin.y.isFinite
            else { throw Refusal.unsupported }
            return Editor(window: window, origin: origin, items: try scan(root: window.element, blankEditor: true))
        }
        let current = try inventory()
        guard current.count == baseline.count, now() < deadline,
            baseline.allSatisfy({ current.contains(where: $0.matches) })
        else { throw Refusal.stale }
        try background(watch)
        return frames
    }
    package func menu() throws -> DocumentMenu.Snapshot {
        guard document == nil else { throw Refusal.outOfScope }
        try enter()
        defer { busy = false }
        pending = nil
        windows.removeAll()
        createdEditor = nil
        try check()
        let id = UUID()
        let empty = DocumentMenu.Snapshot(snapshot: id, commands: [])
        guard menuReview != nil else { return empty }
        do {
            try background()
            let watch = try DocumentMenuWatch(app: app, pid: pid)
            guard let binding = try command(watch) else { return empty }
            let previous = try editors(watch)
            guard previous.count < 16 else { return empty }
            for editor in previous {
                guard let field = editor.items.first(where: { $0.role == kAXTextAreaRole }) else { return empty }
                try watch.protect(window: editor.window.element, field: field.element)
            }
            try background(watch)
            let ref = UUID()
            pendingMenu = MenuReceipt(
                id: id, ref: ref, command: binding, editors: previous, watch: watch, expires: now() + .seconds(30))
            return DocumentMenu.Snapshot(snapshot: id, commands: [.init(ref: ref, label: binding.label)])
        } catch Refusal.unsupported {
            // No usable menu, missing observer support or unsuitable windows.
            return empty
        }
    }
    private func validate(_ receipt: MenuReceipt) throws -> AXUIElement {
        try background(receipt.watch)
        guard now() < receipt.expires else { throw Refusal.stale }
        let current = try editors(receipt.watch)
        guard current.count == receipt.editors.count,
            receipt.editors.allSatisfy({ current.contains(where: $0.matches) }),
            let binding = try command(receipt.watch), binding.matches(receipt.command),
            now() < receipt.expires
        else { throw Refusal.stale }
        return binding.item
    }
    package func newDocument(snapshot: UUID, ref: UUID) async throws -> DocumentMenu.Creation {
        let receipt = pendingMenu
        try enter()  // consumes the menu receipt, even for an invalid or refused request
        defer { busy = false }
        pending = nil
        windows.removeAll()
        try check()
        guard let receipt, receipt.id == snapshot, receipt.ref == ref, let menuReview else { throw Refusal.stale }
        _ = try validate(receipt)
        try await menuReview(receipt.command.label)
        // Drain notifications delivered during native review before the
        // final synchronous identity, command and old-window checks.
        try await Task.sleep(for: .milliseconds(25))
        let item = try validate(receipt)
        try receipt.watch.willDispatch()
        let status = AXUIElementPerformAction(item, kAXPressAction as CFString)
        // AXPress can acknowledge before the command runs. Wait only for
        // observations. Never invoke the command twice or touch a new window.
        do {
            guard status == .success else { throw Refusal.unavailable }
            for _ in 0..<20 where receipt.watch.created == nil {
                try await Task.sleep(for: .milliseconds(40))
                try background(receipt.watch)
            }
            guard let newWindow = receipt.watch.created else { throw Refusal.stale }
            let after = try editors(receipt.watch)
            guard after.count == receipt.editors.count + 1,
                receipt.editors.allSatisfy({ after.contains(where: $0.matches) }),
                !receipt.editors.contains(where: { CFEqual($0.window.element, newWindow) }),
                after.contains(where: { CFEqual($0.window.element, newWindow) })
            else { throw Refusal.stale }
            try await Task.sleep(for: .milliseconds(150))
            let stable = try editors(receipt.watch)
            guard stable.count == after.count, after.allSatisfy({ stable.contains(where: $0.matches) })
            else { throw Refusal.stale }
            try await Task.sleep(for: .milliseconds(25))
            try background(receipt.watch)
            // Account for the entire inventory for subsequent revalidation,
            // but export only the window the creation notification identified.
            // A relist deliberately invalidates this reference.
            var created: UUID?
            for frame in stable {
                let id = UUID()
                windows[id] = frame.window
                if CFEqual(frame.window.element, newWindow) {
                    guard created == nil else { throw Refusal.stale }
                    created = id
                }
            }
            guard let created, CFEqual(try resolve(created), newWindow),
                let editor = stable.first(where: { CFEqual($0.window.element, newWindow) }),
                let field = editor.items.first(where: { $0.role == kAXTextAreaRole }), field.operation == .fill
            else { throw Refusal.stale }
            createdEditor = (created, field, false)
            try background(receipt.watch)
            return .verified(created)
        } catch {
            stop()
            return .deliveryUnknown
        }
    }
}

extension AXSurface {
    private struct EffectReceipt {
        let offer: NativeEffect.Offer
        let window: UUID
        let frame: NativeEffect.Frame<NativeEffect.Part>
        let watches: [DocumentMenuWatch]
        let expires: ContinuousClock.Instant
    }
    private func effectFrame(
        _ window: UUID, operation: NativeEffect.Operation, afterDispatch: Bool
    ) throws -> NativeEffect.Frame<NativeEffect.Part> {
        guard windows.count == 1 else { throw Refusal.unsupported }
        try background()
        let root = try resolve(window)
        let deadline = now() + .seconds(2)
        let frame = try NativeEffect.observe(
            operation, in: root, afterDispatch: afterDispatch,
            read: read, children: elements, owned: owned
        ) {
            guard !self.stopped, !Task.isCancelled, self.now() < deadline else { throw Refusal.stopped }
        }
        _ = try resolve(window)
        try background()
        return frame
    }
    package func effect(window: UUID, operation: NativeEffect.Operation) throws -> NativeEffect.Offer {
        try enter()
        defer { busy = false }
        pending = nil
        try check()
        guard effectReview != nil, windows.count == 1 else { throw Refusal.unsupported }
        let root = try resolve(window)
        let watch = try DocumentMenuWatch(app: app, pid: pid)
        let frame = try effectFrame(window, operation: operation, afterDispatch: false)
        try frame.ready()
        // Keep both fields immutable, including transient changes during the
        // prompt. Any new window, sheet, activation or menu also invalidates.
        let fields = frame.parts.filter { $0.role == kAXTextFieldRole }
        guard fields.count == 2 else { throw Refusal.unsupported }
        let other = try DocumentMenuWatch(app: app, pid: pid)
        try watch.protect(window: root, field: fields[0].element)
        try other.protect(window: root, field: fields[1].element)
        try background(watch)
        try other.check()
        let offer = NativeEffect.Offer(snapshot: UUID(), ref: UUID(), operation: operation.rawValue)
        pendingEffect = EffectReceipt(
            offer: offer, window: window, frame: frame, watches: [watch, other],
            expires: now() + .seconds(30))
        return offer
    }
    package func commitEffect(snapshot: UUID, ref: UUID, operation: NativeEffect.Operation) async throws
        -> NativeEffect.Feedback
    {
        let ticket = pendingEffect
        try enter()  // consume every kind of ticket before any suspension
        defer { busy = false }
        pending = nil
        try check()
        guard let effectReview, let ticket, ticket.offer.snapshot == snapshot, ticket.offer.ref == ref,
            ticket.offer.operation == operation.rawValue
        else { throw Refusal.stale }
        let result = try await NativeEffect.perform(
            expecting: ticket.frame, expires: ticket.expires, now: now,
            verify: {
                try self.background()
                for watch in ticket.watches { try watch.check() }
            },
            read: { after in
                try self.effectFrame(ticket.window, operation: operation, afterDispatch: after)
            }, review: effectReview,
            press: { button in
                AXUIElementPerformAction(button.element, kAXPressAction as CFString) == .success
            })
        // A confirmed external effect is terminal too: require a new connection.
        stop()
        return result
    }
}
