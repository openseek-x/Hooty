import AppKit
@preconcurrency import ApplicationServices

/// A single semantic command, not a menu browser. Nothing supplied by a
/// peer can name an application, menu, shortcut, title or raw AX action.
package enum DocumentMenu {
    // Only a verified creation can identify a new window, never the
    // first, currently selected, or most recently listed one.
    package enum Creation: Equatable, Sendable {
        case verified(UUID)
        case deliveryUnknown
    }
    package struct Command: Encodable, Sendable {
        package let ref: UUID
        package let operation = "newDocument"
        package let label: String
    }
    package struct Snapshot: Encodable, Sendable {
        package let snapshot: UUID
        package let commands: [Command]
    }
    private static let titles: [String: Set<String>] = [
        "File": ["New", "New Document", "New Blank Document"],
        "文件": ["新建", "新建文稿", "新建文档", "新建空白文稿", "新建空白文档"],
        "檔案": ["新增", "新增文件", "新增空白文件"],
    ]
    static func allowed(_ title: String, under header: String) -> Bool {
        titles[header]?.contains(title) == true
    }
    static func shortcut(character: String?, modifiers: CFTypeRef?, virtualKey: CFTypeRef?) -> Bool {
        // AXMenuItemModifiers.none denotes Command *alone*. AppKit typically
        // supplies no virtual key for a character-based shortcut. Never send it.
        func number(_ raw: CFTypeRef?, equals expected: Int) -> Bool {
            guard let raw, CFGetTypeID(raw) == CFNumberGetTypeID(), let n = raw as? NSNumber else { return false }
            return n.doubleValue == Double(expected)
        }
        return character == "N" && number(modifiers, equals: 0)
            && (virtualKey == nil || number(virtualKey, equals: 45))
    }
    struct Binding {
        let bar, header, menu, item: AXUIElement
        let file, label: String
        let children: [AXUIElement]
        func matches(_ other: Self) -> Bool {
            CFEqual(bar, other.bar) && CFEqual(header, other.header) && CFEqual(menu, other.menu)
                && CFEqual(item, other.item) && file == other.file && label == other.label
                && children.elementsEqual(other.children, by: CFEqual)
        }
    }

    /// Only the File header's immediate children. Read the shortcut first;
    /// do not read other command titles, recent items, or descend into a
    /// submenu. Never press a parent or ask the app to show or track a menu.
    @MainActor static func find(
        in app: AXUIElement, read: (AXUIElement, String, Bool) throws -> CFTypeRef?,
        children: (AXUIElement, String, Int) throws -> [AXUIElement],
        owned: (AXUIElement) throws -> Void, live: () throws -> Void
    ) throws -> Binding? {
        func flag(_ el: AXUIElement, _ attr: String) throws -> Bool {
            guard let raw = try read(el, attr, false) else { throw Refusal.unsupported }
            return try ControlState.binary(raw, booleanOnly: true)
        }
        func verify(_ el: AXUIElement, _ role: String, parent: AXUIElement) throws {
            try live()
            try owned(el)
            guard try read(el, kAXRoleAttribute, false) as? String == role,
                let owner = try read(el, kAXParentAttribute, false), CFEqual(owner, parent)
            else { throw Refusal.outOfScope }
        }
        guard let root = try read(app, kAXMenuBarAttribute, true) else { return nil }
        guard CFGetTypeID(root) == AXUIElementGetTypeID() else { throw Refusal.unsupported }
        let bar = root as! AXUIElement
        try verify(bar, kAXMenuBarRole, parent: app)
        guard try flag(bar, kAXEnabledAttribute), try children(bar, kAXSelectedChildrenAttribute, 0).isEmpty
        else { return nil }
        var header: (AXUIElement, String)?
        for el in try children(bar, kAXChildrenAttribute, 32) {
            try verify(el, kAXMenuBarItemRole, parent: bar)
            guard try !flag(el, kAXSelectedAttribute) else { return nil }
            guard let title = try read(el, kAXTitleAttribute, true) as? String, titles[title] != nil else {
                continue
            }
            guard header == nil else { return nil }
            header = (el, title)
        }
        guard let (head, file) = header, try flag(head, kAXEnabledAttribute),
            let menu = try children(head, kAXChildrenAttribute, 1).first
        else { return nil }
        try verify(menu, kAXMenuRole, parent: head)
        guard try children(menu, kAXSelectedChildrenAttribute, 0).isEmpty else { return nil }
        let entries = try children(menu, kAXChildrenAttribute, 96)
        var hit: AXUIElement?
        for el in entries {
            try verify(el, kAXMenuItemRole, parent: menu)
            guard try read(el, kAXMenuItemCmdCharAttribute, true) as? String == "N",
                shortcut(
                    character: "N", modifiers: try read(el, kAXMenuItemCmdModifiersAttribute, true),
                    virtualKey: try read(el, kAXMenuItemCmdVirtualKeyAttribute, true))
            else { continue }
            // Even a second shortcut with another title is ambiguous. Do not
            // use position, a matching substring or the first enabled item.
            guard hit == nil else { return nil }
            hit = el
        }
        guard let item = hit, try flag(item, kAXEnabledAttribute), try !flag(item, kAXSelectedAttribute),
            try read(item, kAXSubroleAttribute, true) == nil,
            try read(item, kAXMenuItemMarkCharAttribute, true) == nil,
            try read(item, kAXMenuItemCmdGlyphAttribute, true) == nil,
            let primary = try read(item, kAXMenuItemPrimaryUIElementAttribute, true), CFEqual(primary, item),
            try children(item, kAXChildrenAttribute, 0).isEmpty,
            let label = try read(item, kAXTitleAttribute, false) as? String, allowed(label, under: file)
        else { return nil }
        var actions: CFArray?
        guard AXUIElementCopyActionNames(item, &actions) == .success, let names = actions as? [String],
            names.contains(kAXPressAction),
            Set(names).isSubset(of: [kAXPressAction, kAXCancelAction, kAXPickAction])
        else { return nil }
        return Binding(bar: bar, header: head, menu: menu, item: item, file: file, label: label, children: entries)
    }
}
