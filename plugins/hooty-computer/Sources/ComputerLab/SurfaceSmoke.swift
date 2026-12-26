import AppKit
import ComputerCore

extension SurfaceSmoke {
    func run() async throws {
        defer { for w in windows { w.orderOut(nil) } }
        var clock = ContinuousClock.now
        let surface = try AXSurface(verify: { getpid() }, now: { clock })
        func rejected(_ why: Refusal, _ action: () throws -> Void) throws {
            do { try action() } catch let e as Refusal where e == why { return }
            throw Refusal.unavailable
        }
        let inventory = try surface.list()
        guard inventory.count == 2, let one = inventory.first(where: { $0.width == 350 })?.ref,
            let two = inventory.first(where: { $0.width == 370 })?.ref
        else { throw Refusal.unavailable }
        let a = try surface.observe(one)
        guard a.nodes.filter({ $0.operation == .fill }).count == 2,
            !a.nodes.contains(where: { $0.role == "button" && $0.ref != nil }),
            !String(decoding: try JSONEncoder().encode(a), as: UTF8.self).contains("preserve-me")
        else { throw Refusal.unavailable }
        try rejected(.unsupported) { _ = try a.unique(.fill) }
        let r = try a.unique(.fill, label: "右栏")
        let other = try surface.observe(two)
        try rejected(.stale) { _ = try surface.perform(.fill("no"), snapshot: other.snapshot, ref: r) }
        let stale = try surface.observe(one)
        fields[0].stringValue = "intervening change"
        try rejected(.stale) {
            _ = try surface.perform(.fill("no"), snapshot: stale.snapshot, ref: stale.unique(.fill, label: "右栏"))
        }
        fields[0].stringValue = ""
        let expired = try surface.observe(one)
        clock += .seconds(31)
        try rejected(.stale) {
            _ = try surface.perform(
                .fill("no"), snapshot: expired.snapshot, ref: expired.unique(.fill, label: "右栏"))
        }
        let fresh = try surface.observe(one)
        let field = try fresh.unique(.fill, label: "右栏")
        let message = "空白填写 · 🦉 e\u{301}"
        guard try surface.perform(.fill(message), snapshot: fresh.snapshot, ref: field) == .sent(.matched),
            fields[1].stringValue.utf8.elementsEqual(message.utf8)
        else { throw Refusal.stale }
        try rejected(.stale) { _ = try surface.perform(.fill("no"), snapshot: fresh.snapshot, ref: field) }
        try await Task.sleep(for: .milliseconds(600))
        let toggles = try surface.observe(one)
        guard
            try surface.perform(.check(true), snapshot: toggles.snapshot, ref: toggles.unique(.check))
                == .sent(.matched),
            flag.state == .on, fields[0].stringValue.isEmpty, fields[2].stringValue.isEmpty,
            preset.stringValue == "preserve-me"
        else { throw Refusal.stale }
        let unchanged = try surface.observe(one)
        try rejected(.noChange) {
            _ = try surface.perform(.check(true), snapshot: unchanged.snapshot, ref: unchanged.unique(.check))
        }
        try await controls(on: surface, window: two)
        windows[1].contentView?.addSubview(locked)
        try rejected(.sensitiveField) { _ = try surface.observe(two) }
        let original = try surface.observe(one)
        let replacement = NSTextField(string: "")
        replacement.placeholderString = fields[0].placeholderString
        replacement.frame = fields[0].frame
        nested.replaceSubview(fields[0], with: replacement)
        try rejected(.stale) {
            _ = try surface.perform(.fill("never"), snapshot: original.snapshot, ref: original.unique(.fill))
        }
        guard replacement.stringValue.isEmpty else { throw Refusal.stale }
        surface.stop()
        try rejected(.stopped) { _ = try surface.list() }
        for window in windows { window.orderOut(nil) }
        try await documentMenu()
        try await nativeEffects()
        print(
            "Surface AX: shuffled form, twin windows, blank fill, toggle, ambiguity, changed sibling, expiry, replay, secure field and same-role replacement passed."
        )
    }
}

@MainActor private final class SampleChoice: NSObject {
    @objc func choose(_ sender: NSButton) {
        for case let peer as NSButton in sender.superview?.subviews ?? [] where peer.target === self {
            peer.state = sender === peer ? .on : .off
        }
    }
}

/// Local list exposing AXSelected, not a cell's body or an implementation ID.
@MainActor private final class SampleRow: NSView {
    var selected = false
    var ignoreWrites = false
    var writes = 0
    override func isAccessibilitySelected() -> Bool { selected }
    override func setAccessibilitySelected(_ value: Bool) {
        writes += 1
        guard !ignoreWrites else { return }
        for case let peer as SampleRow in superview?.subviews ?? [] { peer.selected = false }
        selected = value
    }
    override func isAccessibilitySelectorAllowed(_ selector: Selector) -> Bool {
        selector == #selector(setAccessibilitySelected(_:)) || super.isAccessibilitySelectorAllowed(selector)
    }
}

extension SurfaceSmoke {
    private func controls(on local: AXSurface, window: UUID) async throws {
        let toggle = NSSwitch(frame: NSMakeRect(8, 38, 50, 24))
        toggle.setAccessibilityLabel("显示选项")
        let group = SampleChoice()
        defer { withExtendedLifetime(group) {} }
        let first = NSButton(
            radioButtonWithTitle: "单选甲", target: group, action: #selector(SampleChoice.choose(_:)))
        let second = NSButton(
            radioButtonWithTitle: "单选乙", target: group, action: #selector(SampleChoice.choose(_:)))
        first.state = .on
        first.frame = NSMakeRect(8, 68, 100, 24)
        second.frame = NSMakeRect(8, 96, 100, 24)
        let list = NSView(frame: NSMakeRect(114, 42, 100, 90))
        list.setAccessibilityElement(true)
        list.setAccessibilityRole(.list)
        list.setAccessibilityEnabled(true)
        let rows = [SampleRow(), SampleRow()]
        for (i, row) in rows.enumerated() {
            row.frame = NSMakeRect(0, CGFloat(i * 36), 100, 35)
            row.setAccessibilityElement(true)
            row.setAccessibilityRole(.row)
            row.setAccessibilityLabel("选项 \(i)")
            list.addSubview(row)
        }
        rows[0].selected = true
        let scroll = NSScrollView(frame: NSMakeRect(222, 40, 128, 120))
        scroll.hasVerticalScroller = true
        scroll.scrollerStyle = .legacy
        scroll.documentView = NSView(frame: NSMakeRect(0, 0, 80, 1120))
        let views: [NSView] = [toggle, first, second, list, scroll]
        for view in views { windows[1].contentView?.addSubview(view) }
        defer { for view in views { view.removeFromSuperview() } }
        let snapshot = try local.observe(window)
        guard snapshot.nodes.contains(where: { $0.role == "button" && $0.checked == false }),
            snapshot.nodes.contains(where: { $0.role == "radioButton" && $0.selected == true }),
            snapshot.nodes.contains(where: { $0.role == "row" && $0.selected == false }),
            snapshot.nodes.contains(where: { $0.role == "scrollBar" && $0.position != nil })
        else { throw Refusal.unsupported }
        let result = try local.perform(
            .select, snapshot: snapshot.snapshot, ref: snapshot.unique(.select, label: "单选乙"))
        guard result == .sent(.matched),
            first.state == .off, second.state == .on
        else { throw Refusal.stale }
        rows[1].setAccessibilityLabel("选项 0")
        guard try !local.observe(window).nodes.contains(where: { $0.role == "row" && $0.ref != nil }) else {
            throw Refusal.stale
        }
        rows[1].setAccessibilityLabel("选项 1")
        try await reviewedControls(on: local, window: window, toggle: toggle, rows: rows, scroll: scroll)
        print("Surface AX: switch, radio group, row selection, vertical scroller and one-shot review passed.")
    }

    private func reviewedControls(
        on local: AXSurface, window: UUID, toggle: NSSwitch, rows: [SampleRow], scroll: NSScrollView
    ) async throws {
        var clock = ContinuousClock.now
        var connected = true
        var changes: [Surface.Change] = []
        var respond: @MainActor () throws -> Void = {}
        let driver = try AXSurface(
            verify: {
                guard connected else { throw Refusal.stopped }
                return getpid()
            },
            review: { change in
                changes.append(change)
                await Task.yield()
                try respond()
            }, now: { clock })
        defer { driver.stop() }
        guard let id = try driver.list().first(where: { $0.width == 370 })?.ref else { throw Refusal.stale }
        func act(_ action: Surface.Action, _ op: Surface.Operation, label: String? = nil) async throws -> Outcome {
            let snapshot = try driver.observe(id)
            let ref = try snapshot.unique(op, label: label)
            let count = changes.count
            let outcome = try await driver.performReviewed(action, snapshot: snapshot.snapshot, ref: ref)
            guard changes.count == count + 1, changes.last?.operation == op else { throw Refusal.stale }
            return outcome
        }
        guard try await act(.check(true), .check) == .sent(.matched), toggle.state == .on,
            try await act(.select, .select, label: "选项 1") == .sent(.matched), !rows[0].selected, rows[1].selected
        else { throw Refusal.stale }
        let oldClip = scroll.contentView.bounds.origin
        guard let position = try driver.observe(id).nodes.compactMap(\.position).first,
            try await act(.scroll(position > 50 ? .up : .down), .scroll) == .sent(.matched),
            oldClip != scroll.contentView.bounds.origin
        else { throw Refusal.stale }

        let field = fields[2]
        let old = "原文 e\u{301}"
        defer { field.stringValue = "" }
        guard try await act(.fill(old), .fill) == .sent(.matched), field.stringValue.utf8.elementsEqual(old.utf8),
            try !local.observe(window).nodes.contains(where: { $0.operation == .replace })
        else { throw Refusal.stale }
        let change = Surface.Action.replace("新值")
        let sync = try driver.observe(id)
        do {
            _ = try driver.perform(change, snapshot: sync.snapshot, ref: sync.unique(.replace))
            throw Refusal.unavailable
        } catch Refusal.unsupported {}
        func blocked(_ expected: Refusal, during: @escaping @MainActor () throws -> Void) async throws {
            let snapshot = try driver.observe(id)
            guard !String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self).contains("原文") else {
                throw Refusal.stale
            }
            let ref = try snapshot.unique(.replace)
            let count = changes.count
            respond = during
            defer { respond = {} }
            do {
                _ = try await driver.performReviewed(change, snapshot: snapshot.snapshot, ref: ref)
                throw Refusal.unavailable
            } catch let reason as Refusal where reason == expected {}
            guard changes.count == count + 1, field.stringValue == old else { throw Refusal.unavailable }
            do {
                _ = try await driver.performReviewed(change, snapshot: snapshot.snapshot, ref: ref)
                throw Refusal.unavailable
            } catch let reason as Refusal where reason == .stale || reason == .stopped {}
            guard changes.count == count + 1 else { throw Refusal.unavailable }
        }
        try await blocked(.actionDeclined) { throw Refusal.actionDeclined }
        try await blocked(.stale) { clock += .seconds(31) }
        try await blocked(.stale) { field.stringValue = "原文 é" }
        field.stringValue = old
        try await blocked(.stale) { toggle.state = .off }
        try await blocked(.stale) { self.windows[1].title = "另一窗口" }
        windows[1].title = "同名"
        try await blocked(.stopped) { connected = false }
        connected = true
        guard try await act(change, .replace) == .sent(.matched), let approved = changes.last,
            approved.windowTitle == "同名", approved.role == "textField", approved.label == "对照",
            approved.before.utf8.elementsEqual(old.utf8), approved.after == "新值", field.stringValue == "新值"
        else { throw Refusal.stale }
        field.setAccessibilityLabel("短信验证码")
        do {
            _ = try driver.observe(id)
            throw Refusal.unavailable
        } catch Refusal.sensitiveField {}
        field.setAccessibilityLabel(nil)
        rows[0].ignoreWrites = true
        guard try await act(.select, .select, label: "选项 0") == .sent(.mismatch), rows[0].writes == 1 else {
            throw Refusal.unavailable
        }
        do {
            _ = try driver.list()
            throw Refusal.unavailable
        } catch Refusal.stopped {}
    }
}

/// Synthetic menu in this test process only. Its target cannot open or save
/// a file. No NSDocumentController, keyboard events or foreground activation.
@MainActor private final class SampleDocumentMenu: NSObject, NSMenuDelegate {
    let bar = NSMenu()
    let file = NSMenu(title: "File")
    let entry = NSMenuItem(title: "New", action: #selector(create(_:)), keyEquivalent: "n")
    var windows: [NSWindow] = []
    var presses = 0
    var extra = false
    var tracked = false
    var touchedRecent = false
    enum Reply { case decline, expire, change, approve }
    var reply = Reply.decline
    override init() {
        super.init()
        let application = NSMenuItem()
        application.submenu = NSMenu(title: "Offline")
        bar.addItem(application)
        let header = NSMenuItem(title: "File", action: nil, keyEquivalent: "")
        header.submenu = file
        bar.addItem(header)
        file.autoenablesItems = false
        entry.target = self
        file.addItem(entry)
        let recent = NSMenuItem(title: "Recent", action: nil, keyEquivalent: "")
        recent.submenu = NSMenu(title: "Recent")
        recent.submenu?.delegate = self
        recent.submenu?.addItem(withTitle: "private-filename", action: nil, keyEquivalent: "")
        file.addItem(recent)
        NotificationCenter.default.addObserver(
            self, selector: #selector(tracking), name: NSMenu.didBeginTrackingNotification, object: nil)
    }
    func menuNeedsUpdate(_ menu: NSMenu) { touchedRecent = true }
    @objc private func tracking() { tracked = true }
    @objc fileprivate func create(_ sender: NSMenuItem) {
        presses += 1
        for _ in 0..<(extra ? 2 : 1) {
            let window = NSWindow(
                contentRect: NSMakeRect(-10000, -10000, 300, 180),
                styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
            window.title = "private-title"
            window.alphaValue = 0
            window.ignoresMouseEvents = true
            let editor = NSTextView(frame: NSMakeRect(0, 0, 280, 160))
            editor.setAccessibilityLabel("空白编辑区")
            window.contentView?.addSubview(editor)
            window.makeFirstResponder(window)
            windows.append(window)
            window.orderBack(nil)
        }
    }
}

extension SurfaceSmoke {
    // A standalone, labelled document. The original Boop sample is tested
    // separately without adding a label or patching any of its AX responses.
    @MainActor static func editorService() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let fixture = SampleDocumentMenu()
        fixture.create(fixture.entry)
        Task { @MainActor in
            do { try await SurfaceWire.serveLocal() } catch { exit(1) }
            NSApp.terminate(nil)
        }
        withExtendedLifetime(fixture) { NSApp.run() }
    }
    private func documentMenu() async throws {
        let fixture = SampleDocumentMenu()
        let previous = NSApp.mainMenu
        NSApp.mainMenu = fixture.bar
        defer {
            NSApp.mainMenu = previous
            for window in fixture.windows { window.orderOut(nil) }
        }
        let plain = try AXSurface()
        guard try plain.menu().commands.isEmpty else { throw Refusal.stale }
        plain.stop()
        var reviews = 0
        var clock = ContinuousClock.now
        let driver = try AXSurface(
            verify: { getpid() },
            menuReview: { label in
                guard label == "New" else { throw Refusal.unsupported }
                reviews += 1
                switch fixture.reply {
                case .decline: throw Refusal.actionDeclined
                case .expire: clock += .seconds(31)
                case .change: fixture.entry.title = "New Window"
                case .approve: break
                }
            }, now: { clock })
        defer { driver.stop() }
        func offer() throws -> (UUID, UUID) {
            let snapshot = try driver.menu()
            guard snapshot.commands.count == 1, let command = snapshot.commands.first,
                command.operation == "newDocument", command.label == "New",
                !String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self).contains("private-")
            else { throw Refusal.unsupported }
            return (snapshot.snapshot, command.ref)
        }
        func rejected(_ receipt: (UUID, UUID), _ reason: Refusal) async throws {
            do {
                _ = try await driver.newDocument(snapshot: receipt.0, ref: receipt.1)
                throw Refusal.unavailable
            } catch let error as Refusal where error == reason {}
        }
        let old = try offer()
        _ = try driver.list()
        try await rejected(old, .stale)
        let decline = try offer()
        try await rejected(decline, .actionDeclined)
        try await rejected(decline, .stale)
        let expired = try offer()
        fixture.reply = .expire
        try await rejected(expired, .stale)
        let changed = try offer()
        fixture.reply = .change
        try await rejected(changed, .stale)
        guard try driver.menu().commands.isEmpty else { throw Refusal.stale }
        fixture.entry.title = "New"
        fixture.entry.keyEquivalentModifierMask = [.command, .shift]
        guard try driver.menu().commands.isEmpty else { throw Refusal.stale }
        fixture.entry.keyEquivalentModifierMask = [.command]
        fixture.entry.isEnabled = false
        guard try driver.menu().commands.isEmpty else { throw Refusal.stale }
        fixture.entry.isEnabled = true
        let duplicate = NSMenuItem(title: "File", action: nil, keyEquivalent: "")
        duplicate.submenu = NSMenu(title: "File")
        fixture.bar.addItem(duplicate)
        guard try driver.menu().commands.isEmpty else { throw Refusal.stale }
        fixture.bar.removeItem(duplicate)
        guard reviews == 3, fixture.presses == 0, !fixture.tracked else { throw Refusal.stale }
        fixture.reply = .approve
        try await Task.sleep(for: .milliseconds(50))
        for n in 1...2 {
            let fresh = try offer()
            let result = try await driver.newDocument(snapshot: fresh.0, ref: fresh.1)
            guard case .verified(let created) = result, fixture.windows.count == n, fixture.presses == n,
                reviews == n + 3, !fixture.tracked, !NSApp.isActive
            else { throw Refusal.stale }
            let contents = try driver.observe(created)
            let exact = try contents.unique(.fill)
            guard let newest = fixture.windows.last?.contentView?.subviews.first as? NSTextView,
                try driver.perform(.fill("new-only"), snapshot: contents.snapshot, ref: exact) == .sent(.matched),
                newest.string == "new-only",
                fixture.windows.dropLast().allSatisfy({
                    ($0.contentView?.subviews.first as? NSTextView)?.string == ""
                })
            else { throw Refusal.stale }
            let after = try driver.observe(created)
            guard after.nodes.allSatisfy({ $0.ref == nil && $0.operation == nil }),
                after.nodes.contains(where: { $0.role == "textArea" && $0.empty == false })
            else { throw Refusal.stale }
            newest.string = ""
            if n == 2 {
                let holder = newest.superview!
                newest.removeFromSuperview()
                let alternate = NSTextView(frame: newest.frame)
                alternate.setAccessibilityLabel("空白编辑区")
                holder.addSubview(alternate)
                do {
                    _ = try driver.observe(created)
                    throw Refusal.unavailable
                } catch Refusal.stale {}
                alternate.removeFromSuperview()
                holder.addSubview(newest)
            }
            _ = try driver.list()
            do {
                _ = try driver.observe(created)
                throw Refusal.unavailable
            } catch Refusal.stale {}
            try await rejected(fresh, .stale)
        }
        guard let editor = fixture.windows.first?.contentView?.subviews.first as? NSTextView else {
            throw Refusal.stale
        }
        editor.string = "private-nonempty"
        guard try driver.menu().commands.isEmpty, editor.string == "private-nonempty" else { throw Refusal.stale }
        editor.string = ""
        guard let window = try driver.list().first else { throw Refusal.stale }
        let observed = try driver.observe(window.ref)
        _ = try offer()
        do {
            _ = try driver.perform(.fill("no"), snapshot: observed.snapshot, ref: observed.unique(.fill))
            throw Refusal.unavailable
        } catch Refusal.stale {}
        fixture.extra = true
        let uncertain = try offer()
        guard try await driver.newDocument(snapshot: uncertain.0, ref: uncertain.1) == .deliveryUnknown,
            fixture.presses == 3, !fixture.tracked, !fixture.touchedRecent, !NSApp.isActive
        else { throw Refusal.stale }
        try await rejected(uncertain, .stopped)
        print(
            "Surface AX: reviewed File > New, no tracking or recent items, one shot, stable old editors and extra-window stop passed."
        )
    }
}

/// The only effect here is adding a label in this process. The test has
/// neither a transport nor account, file or network access in its action.
@MainActor private final class OfflineEffectForm: NSObject {
    enum Decision { case decline, expire, mutate, approve }
    let window = NSWindow(
        contentRect: NSMakeRect(-10000, -10000, 420, 210), styleMask: [.titled, .closable, .resizable],
        backing: .buffered, defer: false)
    let object = NSTextField(string: "")
    let body = NSTextField(string: "Synthetic message.")
    let button = NSButton(title: "", target: nil, action: nil)
    let feedback: String?
    var presses = 0
    var changes: [NativeEffect.Change] = []
    var decision = Decision.decline
    var clock = ContinuousClock.now
    init(_ op: NativeEffect.Operation, acknowledge: Bool) {
        let labels: (String, String, String, String, String, String)
        switch op {
        case .send: labels = ("发送消息", "发送", "收件人", "消息正文", "test@example.invalid", "已发送")
        case .publish: labels = ("New Post", "Publish", "Audience", "Post body", "Public", "Published")
        case .delete: labels = ("删除草稿", "删除", "草稿编号", "草稿内容", "D-42", "已删除")
        }
        feedback = acknowledge ? labels.5 : nil
        super.init()
        window.title = labels.0
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.animationBehavior = .none
        object.stringValue = labels.4
        for (field, label) in [(object, labels.2), (body, labels.3)] {
            field.placeholderString = label
            field.setAccessibilityLabel(label)
        }
        button.title = labels.1
        button.target = self
        button.action = #selector(record(_:))
        for (i, view) in ([object, body, button] as [NSView]).shuffled().enumerated() {
            view.frame = NSMakeRect(16, CGFloat(10 + i * 48), 380, 26)
            window.contentView?.addSubview(view)
        }
        window.makeFirstResponder(window)
        window.orderBack(nil)
    }
    @objc private func record(_ sender: NSButton) {
        presses += 1
        sender.isEnabled = false
        if let feedback {
            let status = NSTextField(labelWithString: feedback)
            status.frame = NSMakeRect(16, 158, 360, 24)
            window.contentView?.addSubview(status)
        }
    }
}

extension SurfaceSmoke {
    private func nativeEffects() async throws {
        for operation in [NativeEffect.Operation.send, .publish, .delete] {
            try await exercise(operation, acknowledge: true)
        }
        try await exercise(.send, acknowledge: false)
        print(
            "Surface AX: isolated send, publish, delete, refusal, changed object and missing-receipt stop passed.")
    }
    private func exercise(_ op: NativeEffect.Operation, acknowledge: Bool) async throws {
        let fixture = OfflineEffectForm(op, acknowledge: acknowledge)
        defer { fixture.window.orderOut(nil) }
        let driver = try AXSurface(
            verify: { getpid() },
            effectReview: { change in
                fixture.changes.append(change)
                switch fixture.decision {
                case .decline: throw Refusal.actionDeclined
                case .expire: fixture.clock += .seconds(31)
                case .mutate: fixture.object.stringValue = "other@example.invalid"
                case .approve: break
                }
            }, now: { fixture.clock })
        defer { driver.stop() }
        let windows = try driver.list()
        guard windows.count == 1, let id = windows.first?.ref else { throw Refusal.unsupported }
        func effect() throws -> NativeEffect.Offer { try driver.effect(window: id, operation: op) }
        func commit(_ offer: NativeEffect.Offer) async throws -> NativeEffect.Feedback {
            try await driver.commitEffect(snapshot: offer.snapshot, ref: offer.ref, operation: op)
        }
        func blocked(_ offer: NativeEffect.Offer, _ reason: Refusal) async throws {
            do {
                _ = try await commit(offer)
                throw Refusal.unavailable
            } catch let error as Refusal where error == reason {}
        }
        let original = fixture.object.stringValue
        if op == .send, acknowledge {
            let plain = try AXSurface()
            guard let itsWindow = try plain.list().first?.ref else { throw Refusal.stale }
            do {
                _ = try plain.effect(window: itsWindow, operation: op)
                throw Refusal.unavailable
            } catch Refusal.unsupported {}
            plain.stop()
            let wrong = try effect()
            do {
                _ = try await driver.commitEffect(snapshot: wrong.snapshot, ref: wrong.ref, operation: .delete)
                throw Refusal.unavailable
            } catch Refusal.stale {}
            try await blocked(wrong, .stale)
            let replaced = try effect()
            _ = try driver.observe(id)
            try await blocked(replaced, .stale)
            let declined = try effect()
            try await blocked(declined, .actionDeclined)
            try await blocked(declined, .stale)
            fixture.decision = .expire
            try await blocked(effect(), .stale)
            fixture.decision = .mutate
            try await blocked(effect(), .stale)
            fixture.object.stringValue = original
            guard fixture.changes.count == 3, fixture.presses == 0 else { throw Refusal.stale }
            let extra = NSTextField(labelWithString: "additional content")
            fixture.window.contentView?.addSubview(extra)
            do {
                _ = try effect()
                throw Refusal.unavailable
            } catch Refusal.unsupported {}
            extra.removeFromSuperview()
            fixture.object.stringValue = "a@example.invalid,b@example.invalid"
            do {
                _ = try effect()
                throw Refusal.unavailable
            } catch Refusal.unsupported {}
            fixture.object.stringValue = original
            fixture.body.setAccessibilityLabel("短信验证码")
            do {
                _ = try effect()
                throw Refusal.unavailable
            } catch Refusal.sensitiveField {}
            fixture.body.setAccessibilityLabel(fixture.body.placeholderString)
        }
        fixture.decision = .approve
        let offer = try effect()
        let result = try await commit(offer)
        guard result == (acknowledge ? .interfaceConfirmed : .unknown), fixture.presses == 1,
            let change = fixture.changes.last, change.operation == op.rawValue,
            change.button == fixture.button.title,
            change.windowTitle == fixture.window.title, change.object == original,
            change.content == fixture.body.stringValue,
            !NSApp.isActive
        else { throw Refusal.stale }
        try await blocked(offer, .stopped)
        guard fixture.presses == 1 else { throw Refusal.stale }
    }
}
