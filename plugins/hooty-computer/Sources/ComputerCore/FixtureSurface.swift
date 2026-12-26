import AppKit
@preconcurrency import ScreenCaptureKit

/// Created by the test application's UI factory, never from external window ids.
/// Only a redacted PNG can cross the process boundary. No disk, sound, or display capture.
@MainActor public final class FixtureSurface {
    private let window: NSWindow
    private let root: NSView
    private let body: NSTextField
    private let panel: InteractionPanel
    private let button: ReceiptButton
    private let name: String
    private let original: [ObjectIdentifier]
    public init(window: NSWindow, body: NSTextField, panel: InteractionPanel, button: ReceiptButton) throws {
        guard let root = window.contentView else { throw Refusal.stale }
        let id = window.accessibilityIdentifier()
        guard ["draft-a", "draft-b"].contains(id), type(of: body) == NSTextField.self,
            [body, panel, button].allSatisfy({ $0.superview === root })
        else { throw Refusal.outOfScope }
        self.window = window
        self.root = root
        self.body = body
        self.panel = panel
        self.button = button
        name = id
        original = try Self.hierarchy(root)
    }
    private static func hierarchy(_ root: NSView) throws -> [ObjectIdentifier] {
        var nodes: [ObjectIdentifier] = []
        func visit(_ view: NSView, _ depth: Int) throws {
            guard depth <= 12, nodes.count < 96 else { throw Refusal.unsupported }
            if view is NSSecureTextField { throw Refusal.sensitiveField }
            nodes.append(ObjectIdentifier(view))
            for child in view.subviews { try visit(child, depth + 1) }
        }
        try visit(root, 0)
        return nodes
    }
    private struct Stamp: Equatable {
        let frame: CGRect
        let boxes: [FrameBox]
        let state: InteractionState
        let receipt: Int
        let text: Data
    }
    private func inspect() throws -> Stamp {
        guard window.contentView === root, window.accessibilityIdentifier() == name,
            !window.isMiniaturized, window.attachedSheet == nil, window.sheetParent == nil,
            window.childWindows?.isEmpty != false, NSApp.modalWindow == nil, body.currentEditor() == nil,
            !window.inLiveResize
        else { throw Refusal.unsupported }
        guard try Self.hierarchy(root) == original, root.subviews.count == 4,
            panel.normal.title == "普通", panel.priority.title == "优先", panel.flag.title == "标记",
            button.title == ReceiptButton.label(button.receipt), button.isEnabled, body.isEditable,
            !panel.isHiddenOrHasHiddenAncestor
        else { throw Refusal.unsupported }
        let extra = root.subviews.filter { $0 !== panel && $0 !== body && $0 !== button }
        guard extra.count == 1, let legend = extra.first, panel.reviewedSurface() else {
            throw Refusal.unsupported
        }
        if let label = legend as? NSTextField {
            guard !label.isEditable, label.stringValue == (name == "draft-a" ? "文稿 A" : "文稿 B") else {
                throw Refusal.unsupported
            }
        } else if let stack = legend as? NSStackView {
            guard !window.isVisible, stack.arrangedSubviews.count == 1,
                let label = stack.arrangedSubviews.first as? NSTextField,
                !label.isEditable, label.stringValue == "离线测试"
            else { throw Refusal.unsupported }
        } else {
            throw Refusal.unsupported
        }
        let views: [NativeNode.Binding: NSView] = [
            .body: body, .submit: button, .flag: panel.flag, .normal: panel.normal, .priority: panel.priority,
            .pages: panel.pages,
        ]
        let size = window.frame.size
        let boxes = try NativeNode.Binding.allCases.map { ref in
            guard let view = views[ref], view.window === window,
                view.accessibilityIdentifier() == ref.rawValue + "-" + name,
                !view.isHiddenOrHasHiddenAncestor, view.alphaValue == 1
            else { throw Refusal.stale }
            return try FrameBox(
                ref, topLeft: FrameBox.topLeft(view.convert(view.bounds, to: nil), height: size.height),
                window: size)
        }
        try WindowFrame.validate(boxes, size: size)
        let legendBox = FrameBox.topLeft(legend.convert(legend.bounds, to: nil), height: size.height)
        guard !boxes.contains(where: { $0.rect.intersects(legendBox) }) else { throw Refusal.unsupported }
        return try Stamp(
            frame: window.frame, boxes: boxes, state: panel.state(), receipt: button.receipt,
            text: Data(body.stringValue.utf8))
    }
    /// For rehearsal only: render the existing hidden AppKit view into a bitmap.
    /// This is not an alternative if ScreenCaptureKit refuses a real window.
    public func preview() throws -> WindowFrame {
        guard !window.isVisible else { throw Refusal.unsupported }
        root.layoutSubtreeIfNeeded()
        let before = try inspect()
        let size = window.frame.size
        guard let rep = root.bitmapImageRepForCachingDisplay(in: root.bounds),
            let ctx = CGContext(
                data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw Refusal.unavailable }
        root.cacheDisplay(in: root.bounds, to: rep)
        guard let raw = rep.cgImage, try inspect() == before else { throw Refusal.stale }
        ctx.draw(raw, in: root.convert(root.bounds, to: nil))
        guard let rendered = ctx.makeImage() else { throw Refusal.unavailable }
        return try WindowFrame.redact(rendered, target: name, boxes: before.boxes)
    }
    public func capture() async throws -> WindowFrame {
        guard window.isVisible, let number = UInt32(exactly: window.windowNumber), number > 0 else {
            throw Refusal.stale
        }
        window.displayIfNeeded()
        let before = try inspect()
        let pid = getpid()
        let size = window.frame.size
        let pinned = CaptureIdentity(pid: pid, windowNumber: number, revision: UUID())
        let gate = CaptureGuard(pinned: pinned)
        // During the window server's opening animation even an exact window ID
        // can have transitional bounds. Wait for metadata only. Never rescale
        // mismatched geometry or acquire a second screenshot on a refusal.
        var candidate: SCWindow?
        for step in 0..<9 {
            try Task.checkCancellation()
            guard window.isVisible, window.windowNumber == Int(number), try inspect() == before else {
                throw Refusal.stale
            }
            let source = try await SCShareableContent.currentProcess
            let matches = source.windows.filter { $0.windowID == number }
            guard matches.count == 1, let item = matches.first, item.owningApplication?.processID == pid else {
                throw Refusal.outOfScope
            }
            if item.frame.size == size {
                candidate = item
                break
            }
            if step < 8 { try await Task.sleep(for: .milliseconds(60)) }
        }
        guard let selected = candidate else { throw Refusal.stale }
        let filter = SCContentFilter(desktopIndependentWindow: selected)
        guard filter.includedWindows.count == 1, filter.includedWindows.first?.windowID == number else {
            throw Refusal.outOfScope
        }
        let config = SCStreamConfiguration()
        config.width = Int(size.width)
        config.height = Int(size.height)
        config.showsCursor = false
        config.capturesAudio = false
        config.captureMicrophone = false
        config.includeChildWindows = false
        config.ignoreShadowsSingleWindow = true
        let raw = try await gate.capture(
            inspect: {
                guard self.window.isVisible, NSApp.window(withWindowNumber: Int(number)) === self.window,
                    self.window.windowNumber == Int(number), try self.inspect() == before
                else { throw Refusal.stale }
                return (pinned, .reviewedFixture)
            },
            acquire: { try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) })
        guard raw.width == config.width, raw.height == config.height else { throw Refusal.stale }
        return try WindowFrame.redact(raw, target: name, boxes: before.boxes)
    }
}
