import AppKit
import ComputerCore

@MainActor enum VisionSmoke {
    static func run() async throws {
        let window = NSWindow(
            contentRect: NSMakeRect(82, 90, 380, 222), styleMask: [.titled, .resizable, .closable],
            backing: .buffered, defer: false)
        window.animationBehavior = .none
        window.isReleasedWhenClosed = false
        window.setAccessibilityIdentifier("draft-a")
        let body = NSTextField(string: "synthetic text, must not appear")
        body.frame = NSMakeRect(16, 44, 348, 25)
        body.setAccessibilityIdentifier("body-draft-a")
        let panel = InteractionPanel(windowID: "draft-a")
        let button = ReceiptButton(windowID: "draft-a")
        let label = NSTextField(labelWithString: "文稿 A")
        label.frame = NSMakeRect(265, 15, 95, 23)
        guard let root = window.contentView else { throw Refusal.stale }
        for v in [body, panel, button, label] as [NSView] { root.addSubview(v) }
        window.initialFirstResponder = panel.normal
        window.makeFirstResponder(window)
        let cover = NSWindow(contentRect: window.frame, styleMask: .borderless, backing: .buffered, defer: false)
        cover.isOpaque = true
        cover.backgroundColor = .magenta
        cover.ignoresMouseEvents = true
        defer {
            window.orderOut(nil)
            cover.orderOut(nil)
        }
        window.orderBack(nil)
        cover.orderBack(nil)
        window.order(.below, relativeTo: cover.windowNumber)
        try await Task.sleep(for: .milliseconds(220))
        let surface = try FixtureSurface(window: window, body: body, panel: panel, button: button)
        let frame = try await surface.capture()
        guard frame.boxes.count == 6, frame.width == 380, let image = NSBitmapImageRep(data: frame.png),
            window.frame == cover.frame
        else { throw Refusal.stale }
        var dark = 0
        var mask: NSColor?
        for box in frame.boxes {
            for y in box.y..<(box.y + box.height) {
                for x in box.x..<(box.x + box.width) {
                    guard let pixel = image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB),
                        min(pixel.redComponent, pixel.blueComponent) - pixel.greenComponent < 0.45
                    else { throw Refusal.outOfScope }
                    if box.masked {
                        if mask == nil { mask = pixel }
                        guard pixel == mask, pixel.redComponent < 0.36, pixel.blueComponent < 0.46 else {
                            throw Refusal.unsupported
                        }
                    } else if pixel.redComponent < 0.75 {
                        dark += 1
                    }
                }
            }
        }
        guard dark > 50 else { throw Refusal.unavailable }
        print(
            "Single-window frame: \(frame.width)x\(frame.height), 6 mapped controls, masked input, overlapping swatch excluded."
        )
        body.stringValue = "replaced synthetic body 🦉"
        // Inject an external state change. Do not run performClick's nested
        // event loop inside this command-line image test.
        panel.normal.state = .off
        panel.priority.state = .on
        try panel.act(.scroll(.down))
        var bounds = window.frame
        bounds.size.width = 540
        window.setFrame(bounds, display: false, animate: false)
        try await Task.sleep(for: .milliseconds(110))
        let changed = try await surface.capture()
        guard changed.width == 540, changed.png != frame.png else { throw Refusal.unavailable }
        print("Second frame after input, selection, scrolling and resize checked.")
        let unknown = NSView(frame: .zero)
        root.addSubview(unknown)
        do {
            _ = try await surface.capture()
            throw Refusal.unavailable
        } catch Refusal.unsupported {}
        unknown.removeFromSuperview()
        let secure = NSSecureTextField(frame: .zero)
        panel.addSubview(secure)
        do {
            _ = try await surface.capture()
            throw Refusal.unavailable
        } catch Refusal.sensitiveField {}
        secure.removeFromSuperview()
        window.addChildWindow(cover, ordered: .above)
        do {
            _ = try await surface.capture()
            throw Refusal.unavailable
        } catch Refusal.unsupported {}
        window.removeChildWindow(cover)
        print("Nested secure field, unrecognized subview and child window denied.")
    }
}
