import AppKit

/// Ordinary, offline AppKit controls common to the hidden rehearsal and fixture.
/// The readback is taken from the buttons and the clip view, not from the request.
@MainActor public final class InteractionPanel: NSView {
    public let normal = NSButton(radioButtonWithTitle: "普通", target: nil, action: nil)
    public let priority = NSButton(radioButtonWithTitle: "优先", target: nil, action: nil)
    public let flag = NSButton(checkboxWithTitle: "标记", target: nil, action: nil)
    private let viewport = NSScrollView(frame: NSRect(x: 0, y: 0, width: 316, height: 90))
    public let pages = PageScroller(frame: NSRect(x: 320, y: 0, width: 16, height: 90))
    public init(windowID: String) {
        super.init(frame: NSRect(x: 16, y: 79, width: 348, height: 129))
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        for (index, item) in [("normal", normal), ("priority", priority), ("flag", flag)].enumerated() {
            let (name, button) = item
            button.setAccessibilityIdentifier(name + "-" + windowID)
            button.frame = NSRect(x: index * 104, y: 98, width: 100, height: 24)
            addSubview(button)
        }
        normal.target = self
        normal.action = #selector(choose(_:))
        priority.target = self
        priority.action = #selector(choose(_:))
        normal.state = .on
        viewport.borderType = .noBorder
        viewport.hasVerticalScroller = false
        viewport.hasHorizontalScroller = false
        viewport.verticalScrollElasticity = .none
        let sheet = PageSheet(frame: NSRect(x: 0, y: 0, width: 316, height: 90 * (InteractionState.lastPage + 1)))
        sheet.setAccessibilityElement(true)
        sheet.setAccessibilityRole(.staticText)
        sheet.setAccessibilityLabel("15 行离线示例")
        viewport.documentView = sheet
        viewport.contentView.scroll(to: .zero)
        addSubview(viewport)
        pages.setAccessibilityElement(true)
        pages.setAccessibilityRole(.scrollBar)
        pages.setAccessibilityLabel("离线示例分页")
        pages.setAccessibilityIdentifier("pages-" + windowID)
        pages.scrollerStyle = .legacy
        pages.knobProportion = 1 / Double(InteractionState.lastPage + 1)
        pages.isEnabled = true
        pages.viewport = viewport
        pages.target = self
        pages.action = #selector(move(_:))
        addSubview(pages)
    }
    required init?(coder: NSCoder) { nil }
    @objc private func choose(_ sender: NSButton) {
        normal.state = sender === normal ? .on : .off
        priority.state = sender === priority ? .on : .off
    }
    @objc private func move(_ sender: NSScroller) {
        switch sender.hitPart {
        case .decrementLine, .decrementPage: _ = pages.accessibilityPerformDecrement()
        case .incrementLine, .incrementPage: _ = pages.accessibilityPerformIncrement()
        case .knob, .knobSlot:
            _ = pages.reveal(Int((sender.doubleValue * Double(InteractionState.lastPage)).rounded()))
        default: break
        }
    }
    // The only off-control view in a capture-enabled panel is our own, masked
    // scroll view. Do not accept overlays, replacement views or custom documents.
    func reviewedSurface() -> Bool {
        let expected: [NSView] = [normal, priority, flag, viewport, pages]
        return subviews.count == expected.count && expected.allSatisfy { $0.superview === self }
            && viewport.documentView is PageSheet && viewport.documentView?.subviews.isEmpty == true
    }
    public func state() throws -> InteractionState {
        guard [normal, priority, flag].allSatisfy({ $0.isEnabled && $0.state != .mixed }), pages.isEnabled else {
            throw Refusal.unsupported
        }
        return try InteractionState(
            normal: normal.state == .on, priority: priority.state == .on, checked: flag.state == .on,
            position: pages.position)
    }
    public func act(_ action: Interaction) throws {
        _ = try state().applying(action)
        switch action {
        case .select(let choice): (choice == .normal ? normal : priority).performClick(nil)
        case .setChecked: flag.performClick(nil)
        case .scroll(let direction):
            guard
                direction == .down ? pages.accessibilityPerformIncrement() : pages.accessibilityPerformDecrement()
            else { throw Refusal.unavailable }
        }
    }
}

/// A real NSScroller with page-sized accessibility increments. No wheel events,
/// focus changes or animations. Its value is derived from the visible rectangle.
@MainActor public final class PageScroller: NSScroller {
    fileprivate weak var viewport: NSScrollView?
    fileprivate var position: Double {
        guard let viewport, let sheet = viewport.documentView else { return .nan }
        let clip = viewport.contentView.bounds
        guard sheet.bounds.height > clip.height else { return .nan }
        return Double(clip.minY / (sheet.bounds.height - clip.height))
    }
    public override func accessibilityValue() -> Any? { NSNumber(value: position) }
    public override func accessibilityPerformIncrement() -> Bool { step(1) }
    public override func accessibilityPerformDecrement() -> Bool { step(-1) }
    private func step(_ delta: Int) -> Bool {
        guard let state = try? InteractionState(normal: true, priority: false, checked: false, position: position)
        else { return false }
        return reveal(state.page + delta)
    }
    fileprivate func reveal(_ page: Int) -> Bool {
        guard (0...InteractionState.lastPage).contains(page), let viewport else { return false }
        let clip = viewport.contentView
        clip.scroll(to: NSPoint(x: 0, y: CGFloat(page) * clip.bounds.height))
        viewport.reflectScrolledClipView(clip)
        guard position.isFinite else { return false }
        doubleValue = position
        return abs(position - Double(page) / Double(InteractionState.lastPage)) < 0.0001
    }
}

@MainActor private final class PageSheet: NSView {
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.controlBackgroundColor.setFill()
        dirtyRect.fill()
        for item in 0..<15 {
            let line = "离线测试行  \(item+1)"
            (line as NSString).draw(
                at: NSPoint(x: 10, y: item * 30 + 7),
                withAttributes: [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.labelColor])
        }
    }
}
