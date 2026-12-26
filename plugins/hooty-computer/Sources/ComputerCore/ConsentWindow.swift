import AppKit

/// A branded, app-owned panel. This is not a macOS privacy dialog. No
/// activation, global input hooks, nested runModal loop or other window.
@MainActor package final class ConsentWindow: NSObject {
    package let window: NSPanel
    package let messageText, informativeText: String
    package let buttons: [NSButton]
    package private(set) var visibleOnCurrentSpace = false
    package private(set) var active = false
    private var answer: NSApplication.ModalResponse?
    private var started = false
    private var visible: Bool {
        window.isVisible && window.isOnActiveSpace && window.occlusionState.contains(.visible)
    }

    /// The display probe uses the same panel but has no allow button and
    /// cannot produce a positive decision.
    package static func displayProbe() -> ConsentWindow {
        ConsentWindow(message: "Hooty 弹窗显示测试", detail: "无需授权。不会读取、启动或操作其他应用。此窗口将在 3 秒后自动关闭。", probe: true)
    }
    init(message: String, detail: String, probe: Bool = false) {
        messageText = message
        informativeText = detail
        window = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 416, height: 200), styleMask: [.titled, .nonactivatingPanel],
            backing: .buffered, defer: false)
        let deny = NSButton(title: probe ? "关闭" : "拒绝", target: nil, action: nil)
        let allow = NSButton(title: "允许", target: nil, action: nil)
        buttons = probe ? [deny] : [deny, allow]
        super.init()
        window.title = probe ? "Hooty · 窗口测试" : "Hooty · 应用授权"
        window.hidesOnDeactivate = false
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.becomesKeyOnlyIfNeeded = true
        window.isFloatingPanel = true
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .canJoinAllApplications]
        window.level = .modalPanel
        let heading = NSTextField(wrappingLabelWithString: message)
        heading.font = .boldSystemFont(ofSize: 16)
        let explanation = NSTextField(wrappingLabelWithString: detail)
        explanation.font = .systemFont(ofSize: 13)
        for field in [heading, explanation] {
            field.preferredMaxLayoutWidth = 368
            field.widthAnchor.constraint(equalToConstant: 368).isActive = true
            field.setContentCompressionResistancePriority(.required, for: .vertical)
        }
        deny.target = self
        deny.action = #selector(cancel(_:))
        deny.keyEquivalent = "\u{1b}"
        if !probe {
            allow.isEnabled = false
            allow.target = self
            allow.action = #selector(accept(_:))
        }
        for button in buttons {
            button.bezelStyle = .push
            button.widthAnchor.constraint(greaterThanOrEqualToConstant: 84).isActive = true
        }
        let row = NSStackView(views: buttons)
        row.spacing = 12
        let layout = NSStackView(views: [heading, explanation, row])
        layout.orientation = .vertical
        layout.alignment = .trailing
        layout.spacing = 16
        layout.edgeInsets = NSEdgeInsets(top: 20, left: 24, bottom: 20, right: 24)
        window.setContentSize(layout.fittingSize)
        window.contentView = layout
        window.defaultButtonCell = nil
    }
    @objc private func cancel(_ sender: NSButton) {
        if answer == nil, sender === buttons[0] { answer = .alertFirstButtonReturn }
    }
    @objc private func accept(_ sender: NSButton) {
        guard buttons.count == 2, sender === buttons[1], sender.isEnabled, visible, answer == nil else { return }
        answer = .alertSecondButtonReturn
    }
    package func present(for duration: Duration, valid: @MainActor () -> Bool) async -> NSApplication.ModalResponse
    {
        guard !started, valid(), !Task.isCancelled else { return .abort }
        started = true
        let deadline = ContinuousClock.now + duration
        defer { window.orderOut(nil) }
        window.center()
        window.orderFrontRegardless()
        var since: ContinuousClock.Instant?
        while ContinuousClock.now < deadline, valid(), !Task.isCancelled {
            active = active || NSApp.isActive
            if visible {
                visibleOnCurrentSpace = true
                since = since ?? .now
            } else {
                since = nil
            }
            // A click already in progress when the prompt appears must not
            // accidentally approve. Being visible never approves by itself.
            if buttons.count == 2 {
                buttons[1].isEnabled = since.map { ContinuousClock.now - $0 >= .milliseconds(400) } ?? false
            }
            if let answer {
                if answer == .alertSecondButtonReturn && !visible { return .abort }
                return answer
            }
            try? await Task.sleep(for: .milliseconds(80))
        }
        return .abort
    }
}
