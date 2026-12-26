import AppKit
import ComputerCore

/// An ordinary foreground editor owned by the test host. We never observe other
/// applications' keystrokes, windows, titles or clipboard contents.
@MainActor final class Witness: NSObject, NSWindowDelegate, NSTextFieldDelegate {
    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 460, height: 192),
        styleMask: [.titled], backing: .buffered, defer: false)
    private let label = NSTextField(wrappingLabelWithString: "")
    private let input = NSTextField(string: "前台输入框 · 用于检查键盘焦点")
    private let button = NSButton(title: "停止测试", target: nil, action: nil)
    private var pointer: NSPoint = .zero
    private var clipboardGeneration = 0
    private var sampling = false
    private var lostFocus = false
    private var inputChanged = false
    private var moved = false
    private var monitor: Task<Void, Never>?
    private var clicked = false
    private var onStop: (() -> Void)?

    func show(stop: @escaping () -> Void) async throws {
        window.delegate = self
        window.title = "Hooty · 后台操作验收"
        window.isReleasedWhenClosed = false
        label.frame = NSRect(x: 24, y: 118, width: 412, height: 54)
        label.font = .systemFont(ofSize: 15, weight: .medium)
        label.stringValue = "接下来约 3 秒，请不要移动鼠标、打字或切换窗口。\n按钮变成「我来接管」后再点。"
        input.frame = NSRect(x: 24, y: 82, width: 412, height: 26)
        input.delegate = self
        button.frame = NSRect(x: 290, y: 18, width: 150, height: 36)
        button.bezelStyle = .rounded
        button.target = self
        button.action = #selector(tap)
        window.contentView?.addSubview(label)
        window.contentView?.addSubview(input)
        window.contentView?.addSubview(button)
        window.center()
        onStop = stop
        // The owner has just clicked Run in this same test application.
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(input)
        try await Task.sleep(for: .milliseconds(1100))
        guard !clicked, NSApp.isActive, window.isKeyWindow, input.currentEditor() != nil else {
            throw Refusal.stopped
        }
        pointer = NSEvent.mouseLocation
        clipboardGeneration = NSPasteboard.general.changeCount
        sampling = true
        monitor = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                self?.sample()
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
    }

    func windowDidResignKey(_ notification: Notification) { if sampling { lostFocus = true } }
    func controlTextDidChange(_ notification: Notification) { if sampling { inputChanged = true } }
    @objc private func tap() {
        guard !clicked else { return }
        clicked = true
        button.isEnabled = false
        onStop?()
    }
    func sample() {
        guard sampling else { return }
        if !NSApp.isActive || !window.isKeyWindow || input.currentEditor() == nil { lostFocus = true }
        if NSEvent.mouseLocation != pointer { moved = true }
    }
    func check() throws {
        sample()
        if clicked { throw Refusal.stopped }
        if lostFocus || inputChanged { throw LabProblem.focusChanged }
    }
    func finishSampling() throws -> Bool {
        try check()
        sampling = false
        monitor?.cancel()
        if clipboardGeneration != NSPasteboard.general.changeCount { throw LabProblem.clipboardChanged }
        return !moved
    }
    func waitForTakeover() async {
        label.stringValue = "请点「我来接管」。\n还有一次测试写入正在等待，接管后它必须被拦下。"
        button.title = "我来接管"
        let deadline = ContinuousClock.now + .seconds(25)
        while !clicked && ContinuousClock.now < deadline && !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(40))
        }
    }
    func assertClicked() throws {
        guard clicked else { throw LabProblem.noClick }
    }
    func close() {
        sampling = false
        monitor?.cancel()
        onStop = nil
        window.orderOut(nil)
    }
}

enum LabProblem: String, Error {
    case focusChanged, clipboardChanged, noClick, wrongValue, lateRead, unexpectedWrite, secureCheck,
        invalidFixture
}
