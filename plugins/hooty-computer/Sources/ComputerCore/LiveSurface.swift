import AppKit
@preconcurrency import ApplicationServices
import Security

/// 已获本人授权的单个应用的通用界面。与 AXSurface 的区别：不认识的控件只降级为只读节点，
/// 不会让整个窗口不可用。密码类字段始终不读值、不发引用。
@MainActor package final class LiveSurface {
    package struct Window: Encodable, Sendable {
        package let ref: UUID
        package let title: String?
        package let width, height: Int
        package let minimized, main: Bool
    }
    package struct Node: Encodable, Sendable {
        package let parent: Int
        package let role: String
        package let label, value: String?
        package let enabled, focused, on, secure, truncated: Bool?
        /// 相对窗口左上角，单位为点：x、y、宽、高。
        package let frame: [Int]?
        /// 可执行的操作；引用就是节点在本次快照里的序号。
        package let can: [String]?
        func under(_ parent: Int) -> Node {
            Node(
                parent: parent, role: role, label: label, value: value, enabled: enabled, focused: focused, on: on,
                secure: secure, truncated: truncated, frame: frame, can: can)
        }
    }
    package struct View: Encodable, Sendable {
        package let window, snapshot: UUID
        package let nodes: [Node]
        /// 超出节点、深度或时间上限，只返回了一部分。
        package let partial: Bool
    }
    struct Element {
        let element: AXUIElement
        let role: String
        let labels: [String]
        let can: Set<String>
    }
    struct Limits {
        var nodes = 1500
        /// 已经读到这么多控件时，不再补读屏幕外的内容。
        var hidden = 500
        var depth = 40
        var text = 2000
        var total = 24000
        var time = Duration.seconds(4)
    }
    struct Receipt {
        let id, window: UUID
        let elements: [Int: Element]
        let expires: ContinuousClock.Instant
    }

    let pid: pid_t
    let app: AXUIElement
    let verify: @MainActor () throws -> pid_t
    private let limits: Limits
    private(set) var windows: [UUID: AXUIElement] = [:]
    var receipt: Receipt?
    private(set) var stopped = false
    /// 本次连接里由 Hooty 写入的内容，再次修改时不算覆盖用户内容。
    var written: [AXUIElement: String] = [:]
    /// 高风险操作必须由本机弹窗确认；没有确认通道时一律拒绝。
    let review: @MainActor (ActionReview) async throws -> Void
    /// 沙盒应用的打开和保存面板由系统服务进程绘制，只信任经 Apple 签名的这一个服务。
    private var panelServices: [pid_t: Bool] = [:]

    package convenience init(
        verify: @escaping @MainActor () throws -> pid_t,
        review: @escaping @MainActor (ActionReview) async throws -> Void = { _ in throw Refusal.actionDeclined }
    ) throws {
        try self.init(verify: verify, review: review, limits: Limits())
    }
    init(
        verify: @escaping @MainActor () throws -> pid_t,
        review: @escaping @MainActor (ActionReview) async throws -> Void, limits: Limits
    ) throws {
        self.review = review
        let pid = try verify()
        guard pid > 1 else { throw Refusal.outOfScope }
        self.pid = pid
        self.verify = verify
        self.limits = limits
        app = AXUIElementCreateApplication(pid)
        guard AXUIElementSetMessagingTimeout(app, 1.5) == .success else { throw Refusal.unavailable }
    }
    package func stop() {
        release()
        windows.removeAll()
        stopped = true
    }
    /// 一轮任务结束：作废快照。窗口引用保留，下一轮不必重新列出；使用前仍会核对窗口还在。
    package func release() { receipt = nil }
    func check() throws {
        guard !stopped, !Task.isCancelled else { throw Refusal.stopped }
        guard try verify() == pid else { throw Refusal.stale }
    }

    // MARK: 读取

    static func copy(_ el: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(el, key as CFString, &value) == .success ? value : nil
    }
    static func element(_ raw: CFTypeRef?) -> AXUIElement? {
        guard let raw, CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        return (raw as! AXUIElement)
    }
    private static func geometry(_ raw: CFTypeRef?, _ type: AXValueType) -> CGPoint? {
        guard let raw, CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
        let value = raw as! AXValue
        guard AXValueGetType(value) == type else { return nil }
        if type == .cgPoint {
            var point = CGPoint.zero
            return AXValueGetValue(value, type, &point) ? point : nil
        }
        var size = CGSize.zero
        return AXValueGetValue(value, type, &size) ? CGPoint(x: size.width, y: size.height) : nil
    }
    static func frame(_ el: AXUIElement) -> CGRect? {
        rect(copy(el, kAXPositionAttribute), copy(el, kAXSizeAttribute))
    }
    private static func rect(_ position: CFTypeRef?, _ size: CFTypeRef?) -> CGRect? {
        guard let origin = geometry(position, .cgPoint), let extent = geometry(size, .cgSize),
            [origin.x, origin.y, extent.x, extent.y].allSatisfy({ $0.isFinite && abs($0) <= 100_000 }),
            extent.x >= 0, extent.y >= 0
        else { return nil }
        return CGRect(x: origin.x, y: origin.y, width: extent.x, height: extent.y)
    }
    /// 界面文字是不可信数据：去掉控制和格式字符，并限制长度。
    static func clean(_ text: String, limit: Int, multiline: Bool = false) -> (text: String, cut: Bool) {
        var out = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            if out.count >= limit { return (String(out), true) }
            switch scalar.properties.generalCategory {
            case .control where multiline && scalar.value == 10: out.append(scalar)
            case .control, .lineSeparator, .paragraphSeparator: out.append(" ")
            // 保留表情符号的连接符，去掉可能伪造显示顺序的其他格式字符。
            case .format where scalar.value != 0x200D: continue
            default: out.append(scalar)
            }
        }
        return (String(out), false)
    }
    func owned(_ el: AXUIElement) -> Bool {
        var owner: pid_t = 0
        guard AXUIElementGetPid(el, &owner) == .success, owner > 1 else { return false }
        if owner == pid { return true }
        if let known = panelServices[owner] { return known }
        let trusted = Self.isPanelService(owner)
        panelServices[owner] = trusted
        return trusted
    }
    private static func isPanelService(_ pid: pid_t) -> Bool {
        var code: SecCode?
        var rule: SecRequirement?
        let text = "anchor apple and identifier \"com.apple.appkit.xpc.openAndSavePanelService\""
        let attrs = [kSecGuestAttributePid as String: pid] as CFDictionary
        guard SecRequirementCreateWithString(text as CFString, [], &rule) == errSecSuccess, let rule,
            SecCodeCopyGuestWithAttributes(nil, attrs, [], &code) == errSecSuccess, let code
        else { return false }
        return SecCodeCheckValidity(code, [], rule) == errSecSuccess
    }

    // MARK: 窗口

    /// 应用在另一个桌面或你正全屏使用其他应用时，AXWindows 会是空的，
    /// 但主窗口和焦点窗口仍然可读，所以三处一起取并去重。
    private func currentWindows() throws -> [AXUIElement] {
        var raw: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &raw)
        guard [.success, .noValue, .attributeUnsupported].contains(status) else { throw Refusal.unavailable }
        var found = (raw as? [AXUIElement]) ?? []
        for key in [kAXMainWindowAttribute, kAXFocusedWindowAttribute] {
            if let el = Self.element(Self.copy(app, key)) { found.append(el) }
        }
        var unique: [AXUIElement] = []
        for el in found where owned(el) && !unique.contains(where: { CFEqual($0, el) }) {
            guard Self.copy(el, kAXRoleAttribute) as? String == kAXWindowRole else { continue }
            unique.append(el)
            if unique.count == 32 { break }
        }
        return unique
    }
    package func list() throws -> [Window] {
        try check()
        let main = Self.element(Self.copy(app, kAXMainWindowAttribute))
        var next: [UUID: AXUIElement] = [:]
        let rows = try currentWindows().map { el in
            // 同一个窗口沿用原来的引用，重新列出不会让后续步骤指错窗口。
            let ref = windows.first(where: { CFEqual($0.value, el) })?.key ?? UUID()
            next[ref] = el
            let size = Self.frame(el)?.size ?? .zero
            let title = (Self.copy(el, kAXTitleAttribute) as? String).map { Self.clean($0, limit: 200).text }
            return Window(
                ref: ref, title: title?.isEmpty == false ? title : nil, width: Int(size.width),
                height: Int(size.height), minimized: Self.copy(el, kAXMinimizedAttribute) as? Bool ?? false,
                main: main.map { CFEqual($0, el) } ?? false)
        }
        windows = next
        if let receipt, next[receipt.window] == nil { self.receipt = nil }
        try check()
        return rows
    }
    func window(_ ref: UUID) throws -> AXUIElement {
        try check()
        guard let el = windows[ref], try currentWindows().contains(where: { CFEqual($0, el) }) else {
            throw Refusal.stale
        }
        return el
    }

    // MARK: 控件树

    private static let names: [String: String] = [
        "AXWindow": "window", "AXSheet": "sheet", "AXDrawer": "drawer", "AXPopover": "popover",
        "AXGroup": "group", "AXScrollArea": "scrollArea", "AXSplitGroup": "splitGroup", "AXToolbar": "toolbar",
        "AXTabGroup": "tabGroup", "AXRadioGroup": "radioGroup", "AXList": "list", "AXTable": "table",
        "AXOutline": "outline", "AXBrowser": "browser", "AXRow": "row", "AXColumn": "column", "AXCell": "cell",
        "AXTextField": "textField", "AXTextArea": "textArea", "AXComboBox": "comboBox", "AXButton": "button",
        "AXMenuButton": "menuButton", "AXPopUpButton": "popup", "AXCheckBox": "checkBox",
        "AXRadioButton": "radioButton", "AXDisclosureTriangle": "disclosure", "AXSlider": "slider",
        "AXIncrementor": "stepper", "AXScrollBar": "scrollBar", "AXLink": "link", "AXImage": "image",
        "AXStaticText": "text", "AXHeading": "heading", "AXWebArea": "webArea", "AXMenu": "menu",
        "AXMenuItem": "menuItem", "AXMenuBarItem": "menuBarItem", "AXColorWell": "colorWell",
        "AXDateTimeArea": "dateTime", "AXProgressIndicator": "progress",
    ]
    static let editable: Set<String> = [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole]
    private static let readable = editable.union([
        kAXStaticTextRole, "AXHeading", kAXPopUpButtonRole, kAXSliderRole, "AXDateTimeArea",
        kAXProgressIndicatorRole, kAXValueIndicatorRole,
    ])
    private static let toggles: Set<String> = [
        kAXCheckBoxRole, kAXRadioButtonRole, kAXDisclosureTriangleRole, kAXButtonRole,
    ]
    static let pressActions = [kAXPressAction, kAXPickAction, kAXConfirmAction, "AXOpen"]
    private static let selectable: Set<String> = [
        kAXRowRole, kAXCellRole, kAXImageRole, kAXStaticTextRole, kAXGroupRole,
    ]
    private static let structure: Set<String> = [kAXWindowRole, kAXSplitterRole, "AXRuler", kAXGrowAreaRole]
    /// 先取结构和标签；是否为密码字段确定以后，才单独读取内容。
    private static let keys =
        [
            kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
            kAXPlaceholderValueAttribute, kAXEnabledAttribute, kAXFocusedAttribute, kAXPositionAttribute,
            kAXSizeAttribute, kAXChildrenAttribute, kAXSelectedAttribute, kAXTitleUIElementAttribute,
        ] as [String]

    static func secure(role: String, subrole: String?, labels: [String]) -> Bool {
        role == "AXSecureTextField" || subrole == kAXSecureTextFieldSubrole
            || (editable.contains(role) && labels.contains(where: ControlLabels.sensitive))
    }
    private static func attributes(_ el: AXUIElement) -> [CFTypeRef?]? {
        var raw: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(el, keys as CFArray, [], &raw) == .success,
            let values = raw as? [AnyObject], values.count == keys.count
        else { return nil }
        return values.map { value in
            let item = value as CFTypeRef
            if CFGetTypeID(item) == AXValueGetTypeID(), AXValueGetType(item as! AXValue) == .axError { return nil }
            return CFGetTypeID(item) == CFNullGetTypeID() ? nil : item
        }
    }
    /// 控件自己的标题优先，其次是辅助功能描述、占位文字和关联的标题控件。
    private func labels(_ el: AXUIElement, _ raw: [CFTypeRef?]) -> [String] {
        var found = [raw[2], raw[3], raw[4]].compactMap { $0 as? String }.filter { !$0.isEmpty }
        if let titled = Self.element(raw[11]), owned(titled) {
            for key in [kAXValueAttribute, kAXTitleAttribute] {
                if let text = Self.copy(titled, key) as? String, !text.isEmpty { found.append(text) }
            }
        }
        return found
    }
    /// 操作前重新读取，确认引用仍指向刚才看到的同一个控件。
    struct Live {
        let role: String
        let subrole: String?
        let labels: [String]
        let enabled, secure: Bool
    }
    func current(_ el: AXUIElement) -> Live? {
        guard owned(el), let raw = Self.attributes(el), let role = raw[0] as? String else { return nil }
        let subrole = raw[1] as? String
        let labels = labels(el, raw)
        return Live(
            role: role, subrole: subrole, labels: labels, enabled: raw[5] as? Bool != false,
            secure: Self.secure(role: role, subrole: subrole, labels: labels))
    }
    private static func offers(_ el: AXUIElement, role: String, actions: Set<String>, writes: Bool) -> [String] {
        var can: [String] = []
        if !actions.isDisjoint(with: pressActions) { can.append("click") }
        if writes { can.append("setText") }
        if editable.contains(role) { can.append("type") }
        if selectable.contains(role), settable(el, kAXSelectedAttribute) { can.append("select") }
        if role == kAXScrollAreaRole || role == "AXWebArea" { can.append("scroll") }
        if actions.contains(kAXShowMenuAction) { can.append("contextMenu") }
        if actions.contains(kAXIncrementAction) { can.append("adjust") }
        return can
    }
    /// 长列表只读当前看得见的行，其余的滚动后再读。
    private static func visible(_ el: AXUIElement, role: String) -> [AXUIElement]? {
        guard [kAXTableRole, kAXOutlineRole, kAXListRole].contains(role) else { return nil }
        let key = role == kAXListRole ? kAXVisibleChildrenAttribute : kAXVisibleRowsAttribute
        guard let rows = copy(el, key) as? [AXUIElement], !rows.isEmpty else { return nil }
        return rows
    }
    static func actions(_ el: AXUIElement) -> Set<String> {
        var raw: CFArray?
        guard AXUIElementCopyActionNames(el, &raw) == .success, let names = raw as? [String] else { return [] }
        return Set(names.prefix(32))
    }
    static func settable(_ el: AXUIElement, _ key: String) -> Bool {
        var flag: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(el, key as CFString, &flag) == .success && flag.boolValue
    }

    /// 没有大小的控件可能只是容器，不能据此判断看不见。
    static func outside(_ box: CGRect, _ clip: CGRect) -> Bool {
        box.width > 0 && box.height > 0 && !box.intersects(clip)
    }
    package func observe(_ ref: UUID) throws -> View {
        receipt = nil
        let root = try window(ref)
        let origin = Self.frame(root)?.origin ?? .zero
        let deadline = ContinuousClock.now + limits.time
        var nodes: [Node] = []
        var bound: [Int: Element] = [:]
        var visited = Set<AXUIElement>()
        var remaining = limits.total
        var partial = false

        var order = LiveOrder()
        // 滚动区域以外的内容先放一边，避免长列表占满额度，读不到真正显示的部分。
        var hidden: [(el: AXUIElement, parent: Int, depth: Int, order: Int)] = []

        func visit(_ el: AXUIElement, parent: Int, depth: Int, place: Int, clip: CGRect?, late: Bool = false) {
            guard nodes.count < limits.nodes, depth <= limits.depth, ContinuousClock.now < deadline, !stopped
            else {
                partial = true
                return
            }
            guard visited.insert(el).inserted, owned(el), let raw = Self.attributes(el),
                let role = raw[0] as? String
            else { return }
            let box = Self.rect(raw[7], raw[8])
            if !late, let clip, let box, Self.outside(box, clip) {
                visited.remove(el)
                hidden.append((el, parent, depth, place))
                return
            }
            let subrole = raw[1] as? String
            let labels = labels(el, raw)
            let secure = Self.secure(role: role, subrole: subrole, labels: labels)
            let label = labels.first.map { Self.clean($0, limit: 200).text }
            let enabled = raw[5] as? Bool
            var value: String?
            var cut = false
            var on: Bool?
            if !secure, Self.readable.contains(role), let content = Self.copy(el, kAXValueAttribute) {
                let text = (content as? String) ?? (content as? NSNumber)?.stringValue
                if let text, remaining > 0 {
                    let part = Self.clean(text, limit: min(limits.text, remaining), multiline: true)
                    remaining -= part.text.unicodeScalars.count
                    value = part.text
                    cut = part.cut
                } else if text != nil {
                    cut = true
                }
            } else if Self.toggles.contains(role), let state = Self.copy(el, kAXValueAttribute) as? NSNumber {
                on = state.boolValue
            }
            if on == nil, let selected = raw[10] as? Bool, role != kAXStaticTextRole { on = selected }

            let actions = secure || Self.structure.contains(role) ? [] : Self.actions(el)
            let writes = !secure && Self.editable.contains(role) && Self.settable(el, kAXValueAttribute)
            let can =
                secure || enabled == false ? [] : Self.offers(el, role: role, actions: actions, writes: writes)
            let index = nodes.count
            if !can.isEmpty { bound[index] = Element(element: el, role: role, labels: labels, can: Set(can)) }
            order.add(index, parent: parent, order: place)
            let frame = box.map {
                [$0.minX - origin.x, $0.minY - origin.y, $0.width, $0.height].map { Int($0.rounded()) }
            }
            nodes.append(
                Node(
                    parent: parent, role: Self.names[role] ?? "other",
                    label: label?.isEmpty == false ? label : nil,
                    value: value, enabled: enabled == false ? false : nil,
                    focused: raw[6] as? Bool == true ? true : nil, on: on, secure: secure ? true : nil,
                    truncated: cut ? true : nil, frame: frame, can: can.isEmpty ? nil : can))
            // 密码字段和滚动条内部没有可用内容；缩放按钮下面是系统窗口菜单。
            if secure || role == kAXScrollBarRole || (role == kAXButtonRole && depth == 1) { return }
            var inner = clip
            if [kAXSheetRole, "AXPopover", kAXMenuRole].contains(role) {
                // 面板和菜单浮在滚动区域上方，不受它裁剪。
                inner = nil
            } else if [kAXScrollAreaRole, "AXWebArea"].contains(role), let box, box.width > 0, box.height > 0 {
                inner = clip.map { $0.intersection(box) } ?? box
            }
            for (place, child) in (Self.visible(el, role: role) ?? (raw[9] as? [AXUIElement]) ?? []).enumerated() {
                visit(child, parent: index, depth: depth + 1, place: place, clip: inner, late: late)
            }
        }
        visit(root, parent: -1, depth: 0, place: 0, clip: nil)
        for rest in hidden {
            guard nodes.count < limits.hidden else {
                partial = true
                break
            }
            visit(rest.el, parent: rest.parent, depth: rest.depth, place: rest.order, clip: nil, late: true)
        }
        let sorted = order.preorder()
        let moved = Dictionary(uniqueKeysWithValues: sorted.enumerated().map { ($1, $0) })
        nodes = sorted.map { nodes[$0].under(moved[nodes[$0].parent] ?? -1) }
        bound = Dictionary(uniqueKeysWithValues: bound.map { (moved[$0.key]!, $0.value) })
        try check()
        guard !nodes.isEmpty else { throw Refusal.unavailable }
        let id = UUID()
        receipt = Receipt(id: id, window: ref, elements: bound, expires: .now + .seconds(120))
        return View(window: ref, snapshot: id, nodes: nodes, partial: partial)
    }
}
