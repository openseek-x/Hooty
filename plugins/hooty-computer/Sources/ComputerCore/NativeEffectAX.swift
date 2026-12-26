import AppKit
@preconcurrency import ApplicationServices

extension NativeEffect {
    /// No generic press capability. Only this private-to-core binding retains
    /// the actual AX elements, presentation and control identity for comparison.
    struct Part: Equatable {
        let element: AXUIElement
        let role: String
        let subrole: String?
        let names, actions: Set<String>
        let labels: [String: Data]
        let frame: CGRect
        let enabled: Bool?
        static func == (a: Self, b: Self) -> Bool {
            CFEqual(a.element, b.element) && a.role == b.role && a.subrole == b.subrole
                && a.names == b.names && a.actions == b.actions && a.labels == b.labels
                && a.frame == b.frame && a.enabled == b.enabled
        }
    }

    /// A single, flat, visible form. Do not search descendants or infer field
    /// meanings by order. First check the complete structure and secondary
    /// labels; only then read the two strictly bounded plaintext fields.
    @MainActor static func observe(
        _ operation: Operation, in root: AXUIElement, afterDispatch: Bool,
        read: (AXUIElement, String, Bool) throws -> CFTypeRef?,
        children: (AXUIElement, String, Int) throws -> [AXUIElement],
        owned: (AXUIElement) throws -> Void, live: () throws -> Void
    ) throws -> Frame<Part> {
        func required(_ el: AXUIElement, _ key: String) throws -> CFTypeRef {
            guard let raw = try read(el, key, false) else { throw Refusal.unsupported }
            return raw
        }
        func flag(_ el: AXUIElement, _ key: String) throws -> Bool {
            try ControlState.binary(required(el, key), booleanOnly: true)
        }
        func bounds(_ el: AXUIElement) throws -> CGRect {
            let p = try required(el, kAXPositionAttribute)
            let s = try required(el, kAXSizeAttribute)
            var origin = CGPoint.zero
            var size = CGSize.zero
            guard CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID(),
                AXValueGetValue(p as! AXValue, .cgPoint, &origin), AXValueGetValue(s as! AXValue, .cgSize, &size),
                origin.x.isFinite, origin.y.isFinite, (4...16384).contains(size.width),
                (4...16384).contains(size.height)
            else { throw Refusal.unsupported }
            return CGRect(origin: origin, size: size)
        }
        func attributes(_ el: AXUIElement) throws -> Set<String> {
            var raw: CFArray?
            guard AXUIElementCopyAttributeNames(el, &raw) == .success, let keys = raw as? [String],
                keys.count <= 128
            else { throw Refusal.unsupported }
            return Set(keys)
        }
        func actions(_ el: AXUIElement) throws -> Set<String> {
            var raw: CFArray?
            guard AXUIElementCopyActionNames(el, &raw) == .success, let names = raw as? [String], names.count <= 8
            else { throw Refusal.unsupported }
            return Set(names)
        }
        func text(_ part: Part, limit: Int) throws -> String {
            let el = part.element
            try live()
            let sub = try read(el, kAXSubroleAttribute, true)
            guard sub == nil || sub is String, sub as? String == part.subrole,
                try required(el, kAXRoleAttribute) as? String == part.role,
                CFEqual(try required(el, kAXWindowAttribute), root),
                try attributes(el) == part.names, try labels(el, part.names) == part.labels
            else { throw Refusal.stale }
            let raw = try required(el, kAXNumberOfCharactersAttribute)
            guard CFGetTypeID(raw) == CFNumberGetTypeID(), let n = raw as? Int, (1...limit).contains(n),
                let value = try required(el, kAXValueAttribute) as? String,
                value.utf16.count == n, value.utf8.count <= limit
            else { throw Refusal.unsupported }
            return value
        }
        func labels(_ el: AXUIElement, _ names: Set<String>) throws -> [String: Data] {
            var values: [String: Data] = [:]
            for key in [kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXTitleAttribute]
            where names.contains(key) {
                guard let raw = try read(el, key, true) else { continue }
                guard let label = raw as? String, PermissionFlow.plain(label, limit: 48) else {
                    throw Refusal.unsupported
                }
                guard !ControlLabels.sensitive(label) else { throw Refusal.sensitiveField }
                values[key] = Data(label.utf8)
            }
            return values
        }
        try live()
        let meaning = meaning(operation)
        guard try !flag(root, kAXModalAttribute), try !flag(root, kAXMinimizedAttribute),
            try !flag(root, kAXFocusedAttribute), try read(root, kAXDefaultButtonAttribute, true) == nil,
            try read(root, kAXCancelButtonAttribute, true) == nil,
            let title = try required(root, kAXTitleAttribute) as? String, meaning.windows.contains(title)
        else { throw Refusal.unsupported }
        let heading = try required(root, kAXTitleUIElementAttribute)
        let window = try bounds(root)
        let chrome = [
            kAXCloseButtonSubrole: kAXCloseButtonAttribute, kAXZoomButtonSubrole: kAXZoomButtonAttribute,
            kAXMinimizeButtonSubrole: kAXMinimizeButtonAttribute,
            kAXFullScreenButtonSubrole: kAXFullScreenButtonAttribute,
        ]
        var parts: [Part] = []
        var hasHeading = false
        var fields: [Field: Part] = [:]
        var button: Part?
        var feedback: Part?
        var buttonTitle: String?
        var enabled = false
        var occupied: [CGRect] = []
        let entries = try children(root, kAXChildrenAttribute, 9)
        for (i, el) in entries.enumerated() {
            try live()
            try owned(el)
            let raw = try read(el, kAXSubroleAttribute, true)
            guard raw == nil || raw is String, let role = try required(el, kAXRoleAttribute) as? String,
                CFEqual(try required(el, kAXWindowAttribute), root),
                CFEqual(try required(el, kAXParentAttribute), root),
                !entries[..<i].contains(where: { CFEqual($0, el) })
            else { throw Refusal.unsupported }
            let sub = raw as? String
            if role == "AXSecureTextField" || sub == kAXSecureTextFieldSubrole { throw Refusal.sensitiveField }
            let names = try attributes(el)
            let offered = try actions(el)
            // A subrole string is not enough to exempt an application button.
            if role == kAXButtonRole, let sub, let key = chrome[sub] {
                guard CFEqual(try required(root, key), el) else { throw Refusal.unsupported }
                parts.append(
                    Part(
                        element: el, role: role, subrole: sub, names: names, actions: offered,
                        labels: [:], frame: .null, enabled: try flag(el, kAXEnabledAttribute)))
                continue
            }
            guard try children(el, kAXChildrenAttribute, 0).isEmpty else { throw Refusal.unsupported }
            if CFEqual(heading, el) {
                // AppKit can regenerate its title-bar accessibility proxy
                // when a subview is added. Bind the window itself, its live
                // AXTitleUIElement relation and the title's exact bytes.
                guard !hasHeading, role == kAXStaticTextRole, sub == nil, offered.isEmpty,
                    let caption = try required(el, kAXValueAttribute) as? String,
                    caption.utf8.elementsEqual(title.utf8)
                else { throw Refusal.unsupported }
                hasHeading = true
                parts.append(
                    Part(
                        element: root, role: role, subrole: sub, names: names, actions: offered,
                        labels: [kAXTitleAttribute: Data(title.utf8)], frame: try bounds(el), enabled: nil))
                continue
            }
            guard
                role == kAXButtonRole || role == kAXTextFieldRole || (afterDispatch && role == kAXStaticTextRole),
                names.isDisjoint(with: [kAXTitleUIElementAttribute, "AXCustomActions", "AXURL"]),
                try read(el, kAXHelpAttribute, true) == nil
            else { throw Refusal.unsupported }
            let frame = try bounds(el)
            guard window.contains(frame), !occupied.contains(where: frame.intersects) else {
                throw Refusal.unsupported
            }
            occupied.append(frame)
            let metadata = try labels(el, names)
            let isEnabled = try flag(el, kAXEnabledAttribute)
            let node = Part(
                element: el, role: role, subrole: sub, names: names,
                actions: role == kAXButtonRole ? [] : offered, labels: metadata, frame: frame,
                enabled: role == kAXButtonRole ? nil : isEnabled)
            switch role {
            case kAXButtonRole:
                guard button == nil, sub == nil, !names.contains(kAXValueAttribute),
                    offered == [kAXPressAction] || (!isEnabled && offered.isEmpty),
                    let label = metadata[kAXTitleAttribute], let value = String(data: label, encoding: .utf8),
                    metadata.values.allSatisfy({ $0 == label }), meaning.receipts[value] != nil
                else { throw Refusal.unsupported }
                button = node
                buttonTitle = value
                enabled = isEnabled
            case kAXTextFieldRole:
                var settable: DarwinBoolean = false
                guard isEnabled, sub == nil || sub == "AXStandardTextField",
                    names.isSuperset(of: [kAXValueAttribute, kAXNumberOfCharactersAttribute]),
                    offered.isSubset(of: [kAXShowMenuAction, kAXConfirmAction]),
                    AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable) == .success,
                    settable.boolValue, let primary = metadata[kAXDescriptionAttribute],
                    let kind = meaning.field(String(decoding: primary, as: UTF8.self)),
                    metadata.values.allSatisfy({ meaning.field(String(decoding: $0, as: UTF8.self)) == kind }),
                    fields.updateValue(node, forKey: kind) == nil
                else { throw Refusal.unsupported }
            case kAXStaticTextRole:
                var settable: DarwinBoolean = false
                guard feedback == nil, sub == nil, offered.isEmpty, metadata.isEmpty,
                    AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable) == .success,
                    !settable.boolValue
                else { throw Refusal.unsupported }
                feedback = node
                continue
            default: throw Refusal.unsupported
            }
            parts.append(node)
        }
        guard hasHeading, let object = fields[.object], let body = fields[.content], let button, let buttonTitle,
            enabled != afterDispatch, (feedback != nil) == afterDispatch
        else { throw Refusal.unsupported }
        let change = Change(
            operation: operation.rawValue, windowTitle: title, button: buttonTitle,
            object: try text(object, limit: 96), content: try text(body, limit: 512))
        try validate(change)
        let message = try feedback.map { try text($0, limit: 16) }
        try live()
        return Frame(
            change: change, parts: parts, button: button, enabled: enabled, feedback: feedback, message: message)
    }
}
