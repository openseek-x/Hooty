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
