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
