import AppKit
@preconcurrency import ApplicationServices

/// 操作层。AX 返回成功不代表真的生效，所以能回读的都回读；
/// 读不到明确结果时报告 sent，由调用方看新的界面判断，绝不自动重做。
extension LiveSurface {
    package enum Status: String, Encodable, Sendable { case verified, sent, listed }
    package struct Result: Sendable {
        package let status: Status
        package var choices: [String]?
        /// 连续按键提前停下时，实际按了几次。
        package var pressed: Int?
        init(_ status: Status, choices: [String]? = nil, pressed: Int? = nil) {
            self.status = status
            self.choices = choices
            self.pressed = pressed
        }
    }

    /// 快照只能用一次。执行后界面可能已变，必须重新读取再继续。
    package func perform(_ action: LiveAction, window ref: UUID, snapshot: UUID) async throws -> Result {
        // 菜单按标题查找，不依赖快照里的控件引用。
        if case .menu(let path) = action {
            self.receipt = nil
            return try await menu(path, window: ref)
        }
        guard let receipt, receipt.id == snapshot, receipt.window == ref, .now < receipt.expires else {
            self.receipt = nil
            throw Refusal.stale
        }
        self.receipt = nil
        let root = try window(ref)
        try await yieldToUser()
        let guardian = LiveFrontGuard(pid)
        defer { guardian.finish() }
        switch action {
        case .click(.ref(let index), let double):
            let target = try bind(receipt, index, "click")
            // 系统没有「双击」辅助操作；AXOpen 就是双击的含义。
            if double {
                guard Self.actions(target.element).contains("AXOpen") else { throw Refusal.unsupported }
                try await approve(press: target, in: root)
                return try press(target.element, ["AXOpen"])
            }
            try await approve(press: target, in: root)
            return try press(target.element, Self.pressActions)
        case .click(.point(let x, let y), let double):
            return try await click(CGPoint(x: x, y: y), double: double, in: root)
        case .contextMenu(let index):
            return try press(bind(receipt, index, "contextMenu").element, [kAXShowMenuAction])
        case .setText(let index, let text):
            return try await write(text, to: bind(receipt, index, "setText"), in: root)
        case .type(let index, let text):
            let target = try index.map { try bind(receipt, $0, "type") }
            return try await type(text, into: target, in: root)
        case .key(let key, let times): return try await send(key, times: times, in: root)
        case .selectText(let index, let text, let occurrence):
            return try await choose(text, occurrence, in: bind(receipt, index, "type").element)
        case .scroll(let index, let direction, let pages):
            return try await scroll(bind(receipt, index, "scroll").element, direction, pages: pages, in: root)
        case .select(let index):
            let target = try bind(receipt, index, "select")
            try set(target.element, kAXSelectedAttribute, kCFBooleanTrue)
            return Result(Self.copy(target.element, kAXSelectedAttribute) as? Bool == true ? .verified : .sent)
        case .adjust(let index, let up):
            let target = try bind(receipt, index, "adjust")
            let before = Self.copy(target.element, kAXValueAttribute) as? NSNumber
            _ = try press(target.element, [up ? kAXIncrementAction : kAXDecrementAction])
            let after = Self.copy(target.element, kAXValueAttribute) as? NSNumber
            return Result(before != nil && after != nil && before != after ? .verified : .sent)
        case .menu: throw Refusal.unsupported
        }
    }

    /// 应用刚启动时可能一个窗口都没有，新建文稿只能走菜单，所以窗口可以省略。
    package func menu(_ path: [String], window ref: UUID?) async throws -> Result {
        let root = try ref.map { try window($0) }
        try check()
        try await yieldToUser()
        let guardian = LiveFrontGuard(pid)
        defer { guardian.finish() }
        return try await choose(path, in: root)
    }

    // MARK: 核对

    private func bind(_ receipt: Receipt, _ index: Int, _ operation: String) throws -> Element {
        guard let target = receipt.elements[index], target.can.contains(operation) else {
            throw Refusal.unsupported
        }
        try confirm(target)
        return target
    }
    /// 引用必须仍指向刚才看到的控件：角色和名称都没变，可用，且不是密码框。
    private func confirm(_ target: Element) throws {
        try check()
        guard let now = current(target.element) else { throw Refusal.stale }
        guard !now.secure else { throw Refusal.sensitiveField }
        guard now.role == target.role, now.labels == target.labels, now.enabled else { throw Refusal.stale }
    }
    private func title(_ root: AXUIElement?) -> String? {
        root.flatMap { Self.copy($0, kAXTitleAttribute) as? String }.map { Self.clean($0, limit: 120).text }
    }
    private func ask(
        _ risk: ActionRisk, _ control: String?, in root: AXUIElement?, before: String? = nil, after: String? = nil,
        at el: AXUIElement? = nil
    ) async throws {
        let notice = el.map { dialog(around: $0).texts.joined(separator: "\n") } ?? ""
        try await review(
            ActionReview(
                risk: risk, window: title(root), control: control.map { Self.clean($0, limit: 200).text },
                before: before, after: after, notice: notice.isEmpty ? nil : Self.clean(notice, limit: 2000).text))
        // 刚点过确认按钮；隔开一会儿，才不会把应用自己跳出来误认为是你点的。
        try await Task.sleep(for: .milliseconds(450))
        try check()
    }
    private func approve(press target: Element, in root: AXUIElement) async throws {
        guard let risk = pressRisk(target.element, role: target.role, labels: target.labels) else { return }
        try await ask(risk, target.labels.first, in: root, at: target.element)
        try confirm(target)
    }
    /// 选中一行、打开一个弹出菜单本身没有后果；会触发动作的控件才判断风险。
    private func pressRisk(_ el: AXUIElement, role: String, labels: [String]) -> ActionRisk? {
        guard ![kAXRowRole, kAXCellRole, kAXPopUpButtonRole, kAXDisclosureTriangleRole].contains(role) else {
            return nil
        }
        var named = labels
        for key in [kAXHelpAttribute, kAXIdentifierAttribute] {
            if let text = Self.copy(el, key) as? String, !text.isEmpty { named.append(text) }
        }
        // 关闭、最小化和全屏按钮没有标题，由系统的子角色说明用途。
        let titleBar = [
            kAXCloseButtonSubrole, kAXMinimizeButtonSubrole, kAXZoomButtonSubrole, kAXFullScreenButtonSubrole,
        ]
        if let subrole = Self.copy(el, kAXSubroleAttribute) as? String, titleBar.contains(subrole) { return nil }
        let risk = ActionRisk.press(labels: named, dialog: dialog(around: el).texts)
        // 图片、文字之类没有名称很常见，只有按钮才因为没有名称而需要确认。
        if risk == .unlabeled, ![kAXButtonRole, kAXMenuItemRole, "AXLink"].contains(role) { return nil }
        return risk
    }
    /// 控件所在的对话框或面板；普通窗口返回空，避免把正文误当成提示文字。
    private func dialog(around el: AXUIElement) -> (texts: [String], buttons: [String]) {
        var next: AXUIElement? = el
        var container: AXUIElement?
        for _ in 0..<30 {
            guard let node = next, owned(node) else { break }
            let role = Self.copy(node, kAXRoleAttribute) as? String
            let subrole = Self.copy(node, kAXSubroleAttribute) as? String
            if role == kAXSheetRole
                || (role == kAXWindowRole && [kAXDialogSubrole, kAXSystemDialogSubrole].contains(subrole))
            {
                container = node
                break
            }
            if role == kAXWindowRole { break }
            next = Self.element(Self.copy(node, kAXParentAttribute))
        }
        guard let container else { return ([], []) }
        var texts: [String] = []
        var buttons: [String] = []
        var queue = [container]
        var seen = 0
        while !queue.isEmpty, seen < 80 {
            let node = queue.removeFirst()
            seen += 1
            switch Self.copy(node, kAXRoleAttribute) as? String {
            case kAXStaticTextRole:
                if let text = Self.copy(node, kAXValueAttribute) as? String { texts.append(text) }
            case kAXButtonRole:
                if let text = Self.copy(node, kAXTitleAttribute) as? String { buttons.append(text) }
            default: queue += (Self.copy(node, kAXChildrenAttribute) as? [AXUIElement]) ?? []
            }
        }
        return (texts, buttons)
    }

    // MARK: 点击

    private func press(_ el: AXUIElement, _ wanted: [String]) throws -> Result {
        let offered = Self.actions(el)
        guard let name = wanted.first(where: offered.contains) else { throw Refusal.unsupported }
        // 打开菜单或弹窗时，目标应用要等界面结束才应答；超时不代表没有执行。
        let status = AXUIElementPerformAction(el, name as CFString)
        guard status == .success || status == .cannotComplete else { throw Refusal.unavailable }
        return Result(.sent)
    }
    private func set(_ el: AXUIElement, _ key: String, _ value: CFTypeRef) throws {
        let status = AXUIElementSetAttributeValue(el, key as CFString, value)
        guard status == .success || status == .cannotComplete else { throw Refusal.unsupported }
    }
    /// 坐标以窗口左上角为原点。先确认那里确实是本窗口的控件，能用辅助操作就不发鼠标事件。
    private func click(_ point: CGPoint, double: Bool, in root: AXUIElement) async throws -> Result {
        guard let frame = Self.frame(root), CGRect(origin: .zero, size: frame.size).contains(point) else {
            throw Refusal.unsupported
        }
        let screen = CGPoint(x: frame.minX + point.x, y: frame.minY + point.y)
        func probe() -> AXUIElement? {
            var found: AXUIElement?
            guard AXUIElementCopyElementAtPosition(app, Float(screen.x), Float(screen.y), &found) == .success,
                let found, owned(found), belongs(found, to: root)
            else { return nil }
            return found
        }
        // 网页类应用第一次常返回上一次的旧结果，连续两次一致才算数。
        func hit() async throws -> AXUIElement {
            var last: AXUIElement?
            var missing = 0
            while missing < 4 {
                let found = probe()
                if let found, let last, CFEqual(found, last) { return found }
                last = found
                missing += 1
                try await Task.sleep(for: .milliseconds(40))
            }
            // 窗口在另一个桌面时系统查不到，改为按控件位置查找。
            guard let found = element(at: screen, in: root) else { throw Refusal.stale }
            return found
        }
        let target = try await hit()
        guard let live = current(target) else { throw Refusal.stale }
        guard !live.secure else { throw Refusal.sensitiveField }
        guard live.enabled else { throw Refusal.unsupported }
        // 画布类界面的点位没有名称可判断，但整块都是内容区；只有按钮类控件才判断风险。
        if let risk = pressRisk(target, role: live.role, labels: live.labels) {
            try await ask(risk, live.labels.first, in: root, at: target)
            guard CFEqual(try await hit(), target), current(target)?.labels == live.labels else {
                throw Refusal.stale
            }
        }
        // 输入框要靠真实点击才能放置光标，其余控件能用辅助操作就不发鼠标事件。
        if !double, !Self.editable.contains(live.role), !Self.actions(target).isDisjoint(with: Self.pressActions) {
            return try press(target, Self.pressActions)
        }
        guard let window = LiveFocus.window(of: target) ?? LiveFocus.window(of: root) else {
            throw Refusal.unavailable
        }
        return try await activated(root) {
            guard Self.frame(root) == frame, CFEqual(try await hit(), target) else { throw Refusal.stale }
            for count in 1...(double ? 2 : 1) {
                for kind in [CGEventType.leftMouseDown, .leftMouseUp] {
                    guard let event = LiveFocus.pointer(kind, at: screen, window: window, count: count) else {
                        throw Refusal.unavailable
                    }
                    event.postToPid(self.owner(target))
                    try await Task.sleep(for: .milliseconds(25))
                }
            }
            // 有的网页输入框收到点击后不取得焦点，补上一次。
            if Self.editable.contains(live.role),
                try await !self.settles({ try self.focused().map { CFEqual($0.element, target) } ?? false })
            {
                _ = AXUIElementSetAttributeValue(target, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            }
            return Result(.sent)
        }
    }
    /// 找出覆盖这个点的最内层控件。几个可点击的控件重叠时分不清谁在上面，宁可不点。
    private func element(at point: CGPoint, in root: AXUIElement) -> AXUIElement? {
        var leaves: [AXUIElement] = []
        var seen = 0
        func visit(_ el: AXUIElement, _ depth: Int) -> Bool {
            seen += 1
            guard seen < 3000, depth < 60, owned(el) else { return false }
            let box = Self.frame(el)
            if let box, box.width > 0, box.height > 0, !box.contains(point) { return false }
            var inside = false
            for child in (Self.copy(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
            where visit(child, depth + 1) {
                inside = true
            }
            if inside { return true }
            guard let box, box.contains(point) else { return false }
            leaves.append(el)
            return true
        }
        guard visit(root, 0), seen < 3000 else { return nil }
        let active = leaves.filter { !Self.actions($0).isDisjoint(with: Self.pressActions) }
        return active.count > 1 ? nil : active.first ?? leaves.last
    }
    /// 点一下输入框中间；中间不是这个输入框时不点，以免点到别的控件。
    private func tap(_ el: AXUIElement, in root: AXUIElement) async throws {
        guard let box = Self.frame(el), let frame = Self.frame(root),
            let window = LiveFocus.window(of: el) ?? LiveFocus.window(of: root)
        else { return }
        let area = box.intersection(frame)
        let middle = CGPoint(x: area.midX, y: area.midY)
        guard area.width >= 1, area.height >= 1, let found = element(at: middle, in: root),
            belongs(found, to: el)
        else { return }
        for kind in [CGEventType.leftMouseDown, .leftMouseUp] {
            guard let event = LiveFocus.pointer(kind, at: middle, window: window, count: 1) else { return }
            event.postToPid(owner(el))
            try await Task.sleep(for: .milliseconds(25))
        }
    }
    /// 存储面板由系统服务进程绘制，事件要发给真正拥有控件的进程；`owned` 已核对过它的身份。
    private func owner(_ el: AXUIElement) -> pid_t {
        var found: pid_t = 0
        return owned(el) && AXUIElementGetPid(el, &found) == .success ? found : pid
    }
    private func belongs(_ el: AXUIElement, to root: AXUIElement) -> Bool {
        var next: AXUIElement? = el
        for _ in 0..<60 {
            guard let node = next else { return false }
            if CFEqual(node, root) { return true }
            next = Self.element(Self.copy(node, kAXParentAttribute))
        }
        return false
    }

    // MARK: 文字

    private func text(_ el: AXUIElement) -> String? { Self.copy(el, kAXValueAttribute) as? String }
    /// 有些输入框会把换行规范化，或在末尾自动补一个换行。
    static func same(_ a: String?, _ b: String) -> Bool {
        guard let a else { return false }
        func plain(_ s: String) -> String {
            s.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
                .trimmingCharacters(in: .newlines)
        }
        return plain(a) == plain(b)
    }
    /// 只向上找到最近的面板或窗口为止。
    private func isFileName(_ el: AXUIElement) -> Bool {
        let control = Self.copy(el, kAXIdentifierAttribute) as? String
        var next: AXUIElement? = el
        for _ in 0..<30 {
            guard let node = next, owned(node) else { return false }
            let role = Self.copy(node, kAXRoleAttribute) as? String
            if role == kAXSheetRole || role == kAXWindowRole {
                return ActionRisk.isFileName(
                    control: control, panel: Self.copy(node, kAXIdentifierAttribute) as? String)
            }
            next = Self.element(Self.copy(node, kAXParentAttribute))
        }
        return false
    }
    private func write(_ text: String, to target: Element, in root: AXUIElement) async throws -> Result {
        let el = target.element
        let before = self.text(el)
        if before == text { return Result(.verified) }
        if let risk = ActionRisk.write(before: before, after: text, own: written[el]), !isFileName(el) {
            try await ask(risk, target.labels.first, in: root, before: before, after: text)
            try confirm(target)
            guard self.text(el) == before else { throw Refusal.stale }
        }
        // 只追加时插入新增部分，保留原有的格式、图片和附件。
        var inserted = false
        if let before, !before.isEmpty, before != written[el] {
            if text.hasPrefix(before) {
                inserted = insert(String(text.dropFirst(before.count)), at: before.utf16.count, in: el)
            } else if text.hasSuffix(before) {
                inserted = insert(String(text.dropLast(before.count)), at: 0, in: el)
            }
            // 插入失败时不改用整段写入，以免丢掉原有格式。
            if !inserted, text.hasPrefix(before) || text.hasSuffix(before) { throw Refusal.unsupported }
        }
        if !inserted { try set(el, kAXValueAttribute, text as CFString) }
        let ok = try await settles { Self.same(self.text(el), text) }
        if ok { written[el] = self.text(el) }
        // 网页类输入框常接受设值却没有任何变化；确认内容原样未动，才改用选中后输入。
        if !ok, !inserted, self.text(el) == before {
            return try await retype(text, over: before, in: target, root)
        }
        return Result(ok ? .verified : .sent)
    }
    private func retype(
        _ text: String, over before: String?, in target: Element, _ root: AXUIElement
    ) async throws -> Result {
        let el = target.element
        if text.contains("\n"), let live = current(el), returnSends(live, in: root) {
            try await ask(.send, target.labels.first, in: root, after: text)
        }
        guard let result = try await replace(text, over: before, in: el, root) else { throw Refusal.unsupported }
        return result
    }
    /// 没能选中全部原文时返回 nil，此时内容没有改动。
    private func replace(
        _ text: String, over before: String?, in el: AXUIElement, _ root: AXUIElement
    ) async throws -> Result? {
        try await activated(root) {
            // 网页窗口刚激活时焦点会晚一点才生效。聚焦和全选都不改内容，可以重试。
            var ready = false
            for _ in 0..<2 where !ready {
                _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                guard try await self.settles({ try self.focused().map { CFEqual($0.element, el) } ?? false })
                else {
                    // 窗口还没把键盘交给网页区域时，像人一样先点一下输入框。
                    try await self.tap(el, in: root)
                    continue
                }
                guard let before, !before.isEmpty else {
                    ready = true
                    break
                }
                @MainActor func chosen() -> Bool {
                    Self.same(Self.copy(el, kAXSelectedTextAttribute) as? String, before)
                }
                var all = CFRange(location: 0, length: before.utf16.count)
                if let range = AXValueCreate(.cfRange, &all) {
                    _ = AXUIElementSetAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, range)
                    ready = try await self.settles { chosen() }
                }
                if !ready { try self.postKey(0, .maskCommand) }
                // 没有确实选中全部原文就不输入，避免新旧内容混在一起。
                ready = try await self.settles { chosen() }
            }
            guard ready else { return nil }
            guard self.text(el) == before else { throw Refusal.stale }
            try self.postText(text)
            let ok = try await self.settles { Self.same(self.text(el), text) }
            if ok { self.written[el] = self.text(el) }
            return Result(ok ? .verified : .sent)
        }
    }
    private func postKey(_ code: CGKeyCode, _ flags: CGEventFlags) throws {
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else {
                throw Refusal.unavailable
            }
            event.flags = flags
            event.postToPid(pid)
        }
    }
    /// 换行一律用 Shift-回车：聊天类输入框里单独的回车会直接发送。
    private func postText(_ text: String) throws {
        for (line, part) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            if line > 0 { try postKey(36, .maskShift) }
            let units = Array(part.utf16)
            var start = 0
            while start < units.count {
                try check()
                var end = min(start + 16, units.count)
                // 不拆开一个表情符号的前后两半。
                if end < units.count, UTF16.isTrailSurrogate(units[end]) { end -= 1 }
                for down in [true, false] {
                    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) else {
                        throw Refusal.unavailable
                    }
                    let piece = Array(units[start..<end])
                    event.flags = []
                    event.keyboardSetUnicodeString(stringLength: piece.count, unicodeString: piece)
                    event.postToPid(pid)
                }
                start = end
            }
        }
    }
    private func insert(_ part: String, at offset: Int, in el: AXUIElement) -> Bool {
        var range = CFRange(location: offset, length: 0)
        guard let value = AXValueCreate(.cfRange, &range), Self.settable(el, kAXSelectedTextAttribute),
            AXUIElementSetAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, value) == .success
        else { return false }
        return AXUIElementSetAttributeValue(el, kAXSelectedTextAttribute as CFString, part as CFString) == .success
    }
    private func focused() throws -> (element: AXUIElement, live: Live)? {
        guard let el = Self.element(Self.copy(app, kAXFocusedUIElementAttribute)), let live = current(el) else {
            return nil
        }
        guard !live.secure else { throw Refusal.sensitiveField }
        return (el, live)
    }
    private func type(_ text: String, into target: Element?, in root: AXUIElement) async throws -> Result {
        func place() async throws -> (element: AXUIElement, live: Live)? {
            if let target {
                _ = AXUIElementSetAttributeValue(target.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            }
            var found: (element: AXUIElement, live: Live)?
            // 刚点击过输入框时，焦点要稍后才会更新。
            _ = try await settles {
                found = try self.focused().flatMap { focus in
                    guard self.belongs(focus.element, to: root), Self.editable.contains(focus.live.role),
                        target.map({ CFEqual(focus.element, $0.element) }) ?? true
                    else { return nil }
                    return focus
                }
                return found != nil
            }
            return found
        }
        // 网页类窗口不活动时不报告焦点，激活后再找一次。
        var spot = try await place()
        if spot == nil { spot = try await activated(root) { try await place() } }
        guard let (el, live) = spot else { throw Refusal.unsupported }
        // 选中了用户的文字再输入，等于覆盖那一段。
        let before = self.text(el)
        let selection = Self.copy(el, kAXSelectedTextAttribute) as? String
        if let selection, !selection.isEmpty, before == nil || before != written[el], !isFileName(el) {
            try await ask(.overwrite, live.labels.first, in: root, before: selection, after: text)
            guard Self.copy(el, kAXSelectedTextAttribute) as? String == selection else { throw Refusal.stale }
        }
        let own = before == nil || before == "" || before == written[el]
        if Self.settable(el, kAXSelectedTextAttribute) {
            try set(el, kAXSelectedTextAttribute, text as CFString)
            if try await settles({ self.text(el) != before && self.text(el)?.contains(text) == true }) {
                if own { written[el] = self.text(el) }
                return Result(.verified)
            }
            // 已经改变但内容对不上时不再补发按键，避免重复输入。
            guard self.text(el) == before else { return Result(.sent) }
        }
        // 按键方式输入换行时，聊天应用可能直接把消息发出去。
        if text.contains("\n"), returnSends(live, in: root) {
            try await ask(.send, live.labels.first, in: root, after: text)
        }
        let ok = try await activated(root) {
            guard
                try await self.settles({ try self.focused().map { CFEqual($0.element, el) } ?? false }),
                self.text(el) == before
            else { throw Refusal.stale }
            try self.postText(text)
            return try await self.settles { self.text(el) != before && self.text(el)?.contains(text) == true }
        }
        if ok, own { written[el] = self.text(el) }
        return Result(ok ? .verified : .sent)
    }

    // MARK: 按键

    /// 聊天和办公沟通类应用里，回车通常就是发送。
    private func returnSends(_ live: Live, in root: AXUIElement) -> Bool {
        guard Self.editable.contains(live.role) else { return false }
        let category =
            NSRunningApplication(processIdentifier: pid)?.bundleURL
            .flatMap(Bundle.init(url:))?.object(forInfoDictionaryKey: "LSApplicationCategoryType") as? String
        return ["public.app-category.social-networking", "public.app-category.business"].contains(category)
    }
    private func risk(of key: LiveKey, in root: AXUIElement) throws -> (ActionRisk, String?)? {
        if let risk = key.risk { return (risk, key.described) }
        let focus = try focused()
        if key.name == "return" || key.name == "space" {
            // 回车会按下默认按钮，空格会按下当前焦点按钮。
            let container = focus?.element ?? root
            let button =
                key.name == "return"
                ? Self.element(Self.copy(root, kAXDefaultButtonAttribute)) ?? focus?.element : focus?.element
            if let button, let live = current(button), live.role == kAXButtonRole,
                let risk = pressRisk(button, role: live.role, labels: live.labels)
            {
                return (risk, live.labels.first)
            }
            if key.name == "return",
                let hit = ActionRisk.press(labels: ["ok"], dialog: dialog(around: container).texts)
            {
                return (hit, key.described)
            }
            if key.name == "return", let live = focus?.live, returnSends(live, in: root) {
                return (.send, live.labels.first)
            }
        }
        if key.deletes {
            guard let focus, Self.editable.contains(focus.live.role) else { return (.delete, key.described) }
            let value = text(focus.element)
            return value == "" || (value != nil && value == written[focus.element])
                ? nil : (.delete, focus.live.labels.first)
        }
        // 存储提示里 Command-D 是「不存储」，存储面板里则是前往桌面。
        if key.command, key.name == "d",
            dialog(around: focus?.element ?? root).buttons.contains(where: { ActionRisk.classify($0) == .discard })
        {
            return (.discard, key.described)
        }
        return nil
    }
    private func send(_ key: LiveKey, times: Int, in root: AXUIElement) async throws -> Result {
        guard let window = Self.element(Self.copy(app, kAXFocusedWindowAttribute)) else { throw Refusal.stale }
        guard CFEqual(window, root) || belongs(window, to: root) else { throw Refusal.stale }
        // 列表里连续删除会波及没看过的项目，只能一次一项；输入框里则先确认总次数。
        if times > 1, key.deletes, try !(focused().map({ Self.editable.contains($0.live.role) }) ?? false) {
            throw Refusal.unsupported
        }
        if let (risk, control) = try risk(of: key, in: root) {
            let name = times == 1 ? control : "\(control ?? key.described)（\(key.described) × \(times)）"
            try await ask(risk, name, in: root, at: focused()?.element ?? root)
        }
        var pressed = 0
        try await activated(root) {
            let start = try self.focused()?.element
            while pressed < times {
                // 每次按键前都重新核对；中途换了窗口、进了密码框或有了新风险就停下，并如实报告按了几次。
                if pressed > 0 {
                    try await Task.sleep(for: .milliseconds(15))
                    try self.check()
                    guard self.steady(key, from: start, in: root) else { break }
                }
                try self.postKey(key.code, key.flags)
                pressed += 1
            }
            // 应用要在仍处于活动状态时处理完排队的按键。
            if pressed > 1 { try await Task.sleep(for: .milliseconds(pressed * 4)) }
        }
        let own = try focused().flatMap { written[$0.element] == nil ? nil : $0.element }
        if let own, key.deletes {
            try await Task.sleep(for: .milliseconds(120))
            written[own] = text(own)
        }
        return Result(.sent, pressed: pressed < times ? pressed : nil)
    }
    private func steady(_ key: LiveKey, from start: AXUIElement?, in root: AXUIElement) -> Bool {
        guard let window = Self.element(Self.copy(app, kAXFocusedWindowAttribute)),
            CFEqual(window, root) || belongs(window, to: root), let focus = try? focused()
        else { return false }
        // 连续删除时内容一直在变，只要还在同一个输入框里，就仍在开始时确认过的范围内。
        if key.deletes { return start.map { CFEqual($0, focus.element) } ?? false }
        do { return try risk(of: key, in: root) == nil } catch { return false }
    }
    /// 选区按 UTF-16 计数。没给出第几处时必须只出现一次，不替模型猜。
    static func range(of text: String, _ occurrence: Int?, in value: String) throws -> NSRange {
        let whole = value as NSString
        var found: [NSRange] = []
        var from = 0
        while from < whole.length, found.count < (occurrence ?? 2) {
            let hit = whole.range(
                of: text, options: .literal, range: NSRange(location: from, length: whole.length - from))
            guard hit.location != NSNotFound else { break }
            found.append(hit)
            from = NSMaxRange(hit)
        }
        if let occurrence {
            guard found.count == occurrence else { throw Refusal.textNotFound }
        } else if found.count > 1 {
            throw Refusal.textRepeated
        }
        guard let last = found.last else { throw Refusal.textNotFound }
        return last
    }
    /// 选中文字不改内容，也不需要激活应用；读回选区一致才算完成。
    private func choose(_ text: String, _ occurrence: Int?, in el: AXUIElement) async throws -> Result {
        guard let value = self.text(el) else { throw Refusal.unsupported }
        let place = try Self.range(of: text, occurrence, in: value)
        var range = CFRange(location: place.location, length: place.length)
        guard let wanted = AXValueCreate(.cfRange, &range) else { throw Refusal.unavailable }
        _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        try set(el, kAXSelectedTextRangeAttribute, wanted)
        // 只比文字不够：同样的文字可能有好几处，位置也要一致。
        let ok = try await settles {
            guard Self.copy(el, kAXSelectedTextAttribute) as? String == text,
                let now = Self.copy(el, kAXSelectedTextRangeAttribute), CFGetTypeID(now) == AXValueGetTypeID()
            else { return false }
            return CFEqual(now, wanted)
        }
        guard ok else { throw Refusal.unsupported }
        return Result(.verified)
    }

    // MARK: 滚动

    private func scroll(
        _ el: AXUIElement, _ way: LiveAction.Direction, pages: Int, in root: AXUIElement
    ) async throws -> Result {
        let vertical = way == .up || way == .down
        let bar = Self.element(
            Self.copy(el, vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute))
        func position() -> Double? { bar.flatMap { Self.copy($0, kAXValueAttribute) as? NSNumber }?.doubleValue }
        let before = position()
        let name = [
            LiveAction.Direction.up: "AXScrollUpByPage", .down: "AXScrollDownByPage", .left: "AXScrollLeftByPage",
            .right: "AXScrollRightByPage",
        ][way]!
        // 有的应用列出了翻页操作却不能执行；第一页就失败时换下一种方式，不会重复滚动。
        if Self.actions(el).contains(name), (try? press(el, [name])) != nil {
            for page in 0..<pages where page > 0 { _ = try press(el, [name]) }
        } else if let bar, let before, Self.settable(bar, kAXValueAttribute) {
            let step = 0.1 * Double(pages) * (way == .down || way == .right ? 1 : -1)
            try set(bar, kAXValueAttribute, NSNumber(value: min(1, max(0, before + step))))
        } else {
            // 网页类区域没有滚动操作，改为向这个窗口发送滚轮事件。
            guard let box = Self.frame(el), let frame = Self.frame(root),
                let window = LiveFocus.window(of: el) ?? LiveFocus.window(of: root)
            else { throw Refusal.unsupported }
            let area = box.intersection(frame)
            guard area.width >= 1, area.height >= 1 else { throw Refusal.unsupported }
            if let result = try await reveal(el, way, pages: pages, area: area) { return result }
            let step =
                Int32((vertical ? area.height : area.width) * 0.8) * (way == .down || way == .right ? -1 : 1)
            for _ in 0..<pages {
                guard
                    let event = LiveFocus.wheel(
                        at: CGPoint(x: area.midX, y: area.midY), window: window, x: vertical ? 0 : step,
                        y: vertical ? step : 0)
                else { throw Refusal.unavailable }
                event.postToPid(owner(el))
                try await Task.sleep(for: .milliseconds(60))
            }
        }
        let after = position()
        return Result(before != nil && after != nil && before != after ? .verified : .sent)
    }

    /// 网页类区域：让大约一页以外的控件滚到可见处。没有合适的控件时返回 nil。
    private func reveal(
        _ el: AXUIElement, _ way: LiveAction.Direction, pages: Int, area: CGRect
    ) async throws -> Result? {
        let distance = CGFloat(pages) * 0.8
        let goal: CGPoint
        switch way {
        case .down: goal = CGPoint(x: area.midX, y: area.maxY + area.height * distance)
        case .up: goal = CGPoint(x: area.midX, y: area.minY - area.height * distance)
        case .right: goal = CGPoint(x: area.maxX + area.width * distance, y: area.midY)
        case .left: goal = CGPoint(x: area.minX - area.width * distance, y: area.midY)
        }
        var best: (el: AXUIElement, frame: CGRect, gap: CGFloat)?
        var queue = [el]
        var next = 0
        while next < queue.count, next < 3000 {
            let node = queue[next]
            next += 1
            queue += ((Self.copy(node, kAXChildrenAttribute) as? [AXUIElement]) ?? []).filter(owned)
            guard next > 1, let box = Self.frame(node), box.width > 0, box.height > 0 else { continue }
            let beyond: Bool
            let gap: CGFloat
            switch way {
            case .down: (beyond, gap) = (box.minY >= area.maxY, abs(box.maxY - goal.y))
            case .up: (beyond, gap) = (box.maxY <= area.minY, abs(box.minY - goal.y))
            case .right: (beyond, gap) = (box.minX >= area.maxX, abs(box.maxX - goal.x))
            case .left: (beyond, gap) = (box.maxX <= area.minX, abs(box.minX - goal.x))
            }
            if beyond, gap < best?.gap ?? .infinity { best = (node, box, gap) }
        }
        guard let best, Self.actions(best.el).contains("AXScrollToVisible") else { return nil }
        _ = AXUIElementPerformAction(best.el, "AXScrollToVisible" as CFString)
        return try await settles { Self.frame(best.el) != best.frame } ? Result(.verified) : nil
    }

    // MARK: 菜单

    static func sameTitle(_ a: String, _ b: String) -> Bool {
        func plain(_ s: String) -> String {
            s.replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "")
                .trimmingCharacters(in: .whitespaces).precomposedStringWithCanonicalMapping
        }
        return plain(a) == plain(b)
    }
    private func children(_ el: AXUIElement) -> [AXUIElement] {
        ((Self.copy(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []).filter(owned)
    }
    private func submenu(_ el: AXUIElement) -> AXUIElement? {
        children(el).first { Self.copy($0, kAXRoleAttribute) as? String == kAXMenuRole }
    }
    /// 不提供苹果菜单和「服务」：它们会影响整台电脑或其他应用。
    private func entries(_ level: AXUIElement, top: Bool) -> [(title: String, element: AXUIElement)] {
        children(level).dropFirst(top ? 1 : 0).prefix(200).compactMap { el in
            guard let title = Self.copy(el, kAXTitleAttribute) as? String, !title.isEmpty,
                !["服务", "Services"].contains(title)
            else { return nil }
            return (title, el)
        }
    }
    private func choose(_ path: [String], in root: AXUIElement?) async throws -> Result {
        try await activated(root) {
            guard let bar = Self.element(Self.copy(self.app, kAXMenuBarAttribute)) else {
                throw Refusal.unavailable
            }
            var level = bar
            var target: AXUIElement?
            for (depth, name) in path.enumerated() {
                let rows = self.entries(level, top: depth == 0)
                let matches = rows.filter { Self.sameTitle($0.title, name) }
                guard matches.count == 1 else {
                    return Result(.listed, choices: rows.map { Self.clean($0.title, limit: 120).text })
                }
                target = matches[0].element
                if let next = self.submenu(matches[0].element) {
                    level = next
                    if depth == path.count - 1 {
                        let rows = self.entries(next, top: false)
                        return Result(.listed, choices: rows.map { Self.clean($0.title, limit: 120).text })
                    }
                } else if depth < path.count - 1 {
                    throw Refusal.unsupported
                }
            }
            guard let target, let title = Self.copy(target, kAXTitleAttribute) as? String else {
                throw Refusal.stale
            }
            let modifiers = (Self.copy(target, kAXMenuItemCmdModifiersAttribute) as? NSNumber)?.intValue
            if let character = Self.copy(target, kAXMenuItemCmdCharAttribute) as? String,
                ["c", "x", "v"].contains(character.lowercased()), modifiers.map({ $0 & 8 == 0 }) ?? true
            {
                throw Refusal.unsupported
            }
            // 应用刚变为活动状态，菜单项的可用状态会晚一点更新。
            guard try await self.settles({ Self.copy(target, kAXEnabledAttribute) as? Bool != false }) else {
                throw Refusal.unsupported
            }
            if let risk = ActionRisk.press(labels: [title]) {
                try await self.ask(risk, path.joined(separator: " → "), in: root)
                guard Self.copy(target, kAXTitleAttribute) as? String == title else { throw Refusal.stale }
            }
            return try self.press(target, [kAXPressAction])
        }
    }

    // MARK: 激活与等待

    private func settles(_ done: () throws -> Bool) async throws -> Bool {
        for _ in 0..<12 {
            if try done() { return true }
            try await Task.sleep(for: .milliseconds(50))
        }
        return try done()
    }
    private static func idle() -> Double {
        // 只看实体键盘和鼠标，不把自己发出的事件算进来。
        [CGEventType.keyDown, .leftMouseDown, .rightMouseDown, .scrollWheel].map {
            CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0)
        }.min() ?? 0
    }
    /// 目标应用是否真的在前台；`active` 则是它自己是否认为处于活动状态。
    var frontmost: Bool { LiveFocus.isFront(pid) }
    private var active: Bool { Self.copy(app, kAXFrontmostAttribute) as? Bool == true }
    /// 你正在这个应用里打字或点击时先等一等，不和你抢。
    private func yieldToUser() async throws {
        guard frontmost else { return }
        for _ in 0..<50 {
            if Self.idle() >= 0.8 { return }
            try await Task.sleep(for: .milliseconds(100))
            try check()
        }
        throw Refusal.foreground
    }
    /// 面板打开时，键盘焦点在面板自己的窗口上。
    private func keyWindow(_ root: AXUIElement?) -> CGWindowID? {
        guard let root else { return nil }
        if let focus = Self.element(Self.copy(app, kAXFocusedWindowAttribute)), belongs(focus, to: root),
            let id = LiveFocus.window(of: focus)
        {
            return id
        }
        return LiveFocus.window(of: root)
    }
    /// 只让目标窗口在应用内部变为活动状态，做完一步就恢复。系统前台、窗口顺序和鼠标都不变。
    func activated<T>(_ root: AXUIElement?, _ body: () async throws -> T) async throws -> T {
        try await yieldToUser()
        let target = keyWindow(root)
        if frontmost {
            // 你正在用这个应用的另一个窗口时，做完后把键盘焦点还给那个窗口。
            let old = Self.element(Self.copy(app, kAXFocusedWindowAttribute)).flatMap(LiveFocus.window(of:))
            defer { if let old, old != target, frontmost { _ = LiveFocus.makeKey(pid, window: old) } }
            if let target, target != old {
                guard LiveFocus.makeKey(pid, window: target) else { throw Refusal.unavailable }
            }
            try await Task.sleep(for: .milliseconds(60))
            try check()
            return try await body()
        }
        guard LiveFocus.setActive(true, pid, window: target) else { throw Refusal.unavailable }
        // 期间如果你自己切到了这个应用，就不再改动它的状态。
        defer { if !frontmost { _ = LiveFocus.setActive(false, pid, window: target) } }
        guard try await settles({ self.active }) else { throw Refusal.unavailable }
        if let target {
            // 从没用过的窗口第一次可能收不到，确认它取得键盘焦点；仍不行就由后面的核对决定能否继续。
            for _ in 0..<3 {
                guard LiveFocus.makeKey(pid, window: target) else { throw Refusal.unavailable }
                let ready = try await settles {
                    Self.element(Self.copy(self.app, kAXFocusedWindowAttribute)).flatMap(LiveFocus.window(of:))
                        == target && Self.copy(self.app, kAXFocusedUIElementAttribute) != nil
                }
                if ready { break }
            }
        }
        try await Task.sleep(for: .milliseconds(80))
        try check()
        let result = try await body()
        try await Task.sleep(for: .milliseconds(120))
        return result
    }
}
