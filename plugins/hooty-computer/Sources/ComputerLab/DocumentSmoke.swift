import AppKit
import ComputerCore

/// In-process AppKit regression; never asks for AX permission, opens another
/// app or interacts with an approval panel. The review closure is a test spy.
@MainActor enum DocumentSmoke {
    static func run() async throws {
        let dir = URL(fileURLWithPath: "/private/tmp/cu-editor-" + UUID().uuidString, isDirectory: true)
        guard mkdir(dir.path, 0o700) == 0 else { throw Refusal.unavailable }
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("Hooty 窗口测试.txt")
        let other = dir.appendingPathComponent("other.txt")
        for file in [url, other] { try Data().write(to: file, options: .withoutOverwriting) }
        var st = stat()
        guard chmod(url.path, 0o600) == 0, lstat(url.path, &st) == 0 else { throw Refusal.unavailable }
        let message = "Hooty 后台写入测试 🦉"
        let document = try BoundDocument(
            url: url, device: st.st_dev, inode: st.st_ino,
            modified: Int64(st.st_mtimespec.tv_sec) * 1_000_000_000 + Int64(st.st_mtimespec.tv_nsec), text: message
        )
        let window = NSWindow(
            contentRect: NSMakeRect(-20000, -20000, 440, 310),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.isReleasedWhenClosed = false
        window.title = url.lastPathComponent
        window.representedURL = other
        let scroll = NSScrollView(frame: NSMakeRect(0, 0, 440, 310))
        scroll.hasVerticalScroller = true
        func field() -> NSTextView {
            let editor = NSTextView(frame: NSMakeRect(0, 0, 430, 300))
            editor.setAccessibilityLabel("Body")
            return editor
        }
        let editor = field()
        scroll.documentView = editor
        window.contentView = scroll
        window.orderFrontRegardless()
        defer { window.orderOut(nil) }
        try await Task.sleep(for: .milliseconds(125))
        let readOnly = try BoundDocument(
            url: url, device: st.st_dev, inode: st.st_ino,
            modified: Int64(st.st_mtimespec.tv_sec) * 1_000_000_000 + Int64(st.st_mtimespec.tv_nsec))
        func inspect(_ status: String, _ step: String) throws {
            let data = try AXSurface.diagnose(verify: { getpid() }, document: readOnly).data
            let raw = String(decoding: data, as: UTF8.self)
            guard
                ![
                    "private/tmp", url.lastPathComponent, "Body", "not empty", "verification code", "snapshot",
                    "\"ref\"", "\"value\"",
                ]
                .contains(where: raw.contains),
                let result = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                result["status"] as? String == status,
                result["step"] as? String == step
            else { throw Refusal.unavailable }
        }
        do {
            _ = try AXSurface.diagnose(verify: { getpid() }, document: document)
            throw Refusal.unavailable
        } catch Refusal.outOfScope {}
        do {
            _ = try AXSurface(verify: { getpid() }, review: { _ in throw Refusal.unavailable }, document: readOnly)
            throw Refusal.unavailable
        } catch Refusal.outOfScope {}
        do {
            _ = try AXSurface.diagnose(verify: { getpid() }, document: readOnly)
            throw Refusal.unavailable
        } catch Refusal.documentIdentity {}
        // Suppress our own window before acquiring any interactive receipt.
        // Never reuse an AX reference across ordering a window out and back in.
        window.orderOut(nil)
        do {
            _ = try AXSurface.diagnose(verify: { getpid() }, document: readOnly)
            throw Refusal.unavailable
        } catch DocumentGate.noWindow {}
        window.orderFrontRegardless()
        let decoy = NSWindow(
            contentRect: NSMakeRect(-20000, -20000, 220, 120), styleMask: [.titled], backing: .buffered,
            defer: false)
        decoy.alphaValue = 0
        decoy.ignoresMouseEvents = true
        decoy.orderFrontRegardless()
        do {
            _ = try AXSurface.diagnose(verify: { getpid() }, document: readOnly)
            throw Refusal.unavailable
        } catch DocumentGate.severalWindows {}
        decoy.orderOut(nil)
        try await Task.sleep(for: .milliseconds(125))
        var count = 0
        let driver = try AXSurface(
            verify: { getpid() },
            review: { change in
                guard change.operation == .fill, change.role == "textArea",
                    change.windowTitle == url.lastPathComponent,
                    change.before.isEmpty, change.after == message
                else { throw Refusal.unavailable }
                count += 1
                switch count {
                case 1: window.representedURL = other
                case 2: throw Refusal.actionDeclined
                case 3: scroll.documentView = field()
                default: throw Refusal.unavailable
                }
            }, document: document)
        defer { driver.stop() }
        guard let id = try driver.list().first?.ref else { throw Refusal.unavailable }
        do {
            _ = try driver.observe(id)
            throw Refusal.unavailable
        } catch Refusal.documentIdentity {}
        window.representedURL = url
        try inspect("compatibleMetadata", "complete")
        editor.setAccessibilityLabel("verification code")
        try inspect("sensitiveField", "description")
        editor.setAccessibilityLabel("Body")
        editor.isEditable = false
        try inspect("documentReadOnly", "writable")
        editor.isEditable = true
        let passive = try AXSurface(verify: { getpid() }, document: readOnly)
        guard let only = try passive.list().first?.ref else { throw Refusal.unavailable }
        do {
            _ = try passive.observe(only)
            throw Refusal.unavailable
        } catch Refusal.outOfScope {}
        do {
            _ = try passive.perform(.fill("not accepted"), snapshot: UUID(), ref: UUID())
            throw Refusal.unavailable
        } catch Refusal.stale {}
        passive.stop()
        guard editor.string.isEmpty, count == 0 else { throw Refusal.stale }
        print(
            "Read-only gates: zero and multiple windows, sensitive and noneditable fields, observation and forged writes refused."
        )
        let extra = NSTextField(string: "")
        window.contentView?.addSubview(extra)
        do {
            _ = try driver.observe(id)
            throw Refusal.unavailable
        } catch Refusal.documentLayout {}
        try inspect("documentLayout", "layout")
        extra.removeFromSuperview()
        let otherEditor = field()
        window.contentView?.addSubview(otherEditor)
        do {
            _ = try driver.observe(id)
            throw Refusal.unavailable
        } catch Refusal.documentEditors {}
        try inspect("documentEditors", "singleEditor")
        otherEditor.removeFromSuperview()
        editor.string = "not empty"
        do {
            _ = try driver.observe(id)
            throw Refusal.unavailable
        } catch Refusal.documentNotEmpty {}
        try inspect("documentNotEmpty", "characterCount")
        guard editor.string == "not empty", count == 0 else { throw Refusal.stale }
        editor.string = ""
        print(
            "Read-only document: identity, callback exclusion, extra control, multiple editors, empty and nonempty without AXValue passed."
        )
        func perform(_ text: String) async throws -> Outcome {
            let frame = try driver.observe(id)
            return try await driver.performReviewed(
                .fill(text), snapshot: frame.snapshot, ref: frame.unique(.fill))
        }
        do {
            _ = try await perform("not requested")
            throw Refusal.unavailable
        } catch Refusal.outOfScope {}
        guard count == 0 else { throw Refusal.unavailable }
        do {
            _ = try await perform(message)
            throw Refusal.unavailable
        } catch Refusal.documentIdentity {}
        window.representedURL = url
        do {
            _ = try await perform(message)
            throw Refusal.unavailable
        } catch Refusal.actionDeclined {}
        do {
            _ = try await perform(message)
            throw Refusal.unavailable
        } catch Refusal.stale {}
        guard count == 3, editor.string.isEmpty, (scroll.documentView as? NSTextView)?.string.isEmpty == true
        else { throw Refusal.unavailable }
        // A new connection must observe the real control again after replacement.
        driver.stop()
        let fresh = try AXSurface(verify: { getpid() }, review: { _ in count += 1 }, document: document)
        defer { fresh.stop() }
        guard let target = try fresh.list().first?.ref else { throw Refusal.unavailable }
        let before = try fresh.observe(target)
        let ref = try before.unique(.fill)
        guard
            try await fresh.performReviewed(.fill(message), snapshot: before.snapshot, ref: ref)
                == .sent(.matched), count == 4,
            (scroll.documentView as? NSTextView)?.string.utf8.elementsEqual(message.utf8) == true
        else { throw Refusal.unavailable }
        do {
            _ = try await fresh.performReviewed(.fill(message), snapshot: before.snapshot, ref: ref)
            throw Refusal.unavailable
        } catch Refusal.stale {}
        let after = try fresh.observe(target)
        guard after.nodes.allSatisfy({ $0.ref == nil }),
            after.nodes.contains(where: { $0.role == "textArea" && $0.empty == false }), count == 4
        else { throw Refusal.unavailable }
        do {
            _ = try fresh.list()
            throw Refusal.unavailable
        } catch Refusal.stale {}
        try document.checkFile()
        print(
            "Bound document: AXDocument, extra control, twin fields, nonempty, wrong text, swapped file or control, decline and replay blocked; one same-field fill, byte readback and no further offer passed."
        )
    }
}
