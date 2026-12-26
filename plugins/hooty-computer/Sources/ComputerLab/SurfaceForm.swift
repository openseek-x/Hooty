import AppKit

/// A test application, not an adapter. The AX engine receives no references to
/// its views. No AX identifiers; identical window titles and shuffled fields.
@MainActor final class SurfaceSmoke {
    let windows: [NSWindow]
    let fields: [NSTextField]
    let flag = NSButton(checkboxWithTitle: "选项", target: nil, action: nil)
    let disabled = NSTextField(string: "")
    let preset = NSTextField(string: "preserve-me")
    let locked = NSSecureTextField(string: "never-return-this")
    let nested = NSView(frame: NSMakeRect(0, 0, 346, 170))
    init(isolated: Bool = false) {
        let app = NSApplication.shared
        app.setActivationPolicy(isolated ? .prohibited : .accessory)
        windows = (0..<2).map { i in
            let win = NSWindow(
                contentRect: NSMakeRect(60, CGFloat(80 + 240 * i), CGFloat(350 + i * 20), 180),
                styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
            win.isReleasedWhenClosed = false
            win.animationBehavior = .none
            if isolated {
                win.alphaValue = 0
                win.ignoresMouseEvents = true
            }
            win.title = "同名"
            win.makeFirstResponder(win)
            return win
        }
        fields = ["左栏", "右栏", "对照"].map { name in
            let field = NSTextField(string: "")
            field.placeholderString = name
            return field
        }
        windows[0].contentView?.addSubview(nested)
        disabled.isEnabled = false
        let button = NSButton(title: "提交", target: nil, action: nil)
        for (i, v) in ([fields[0], fields[1], preset, disabled, flag, button] as [NSView]).shuffled().enumerated()
        {
            v.frame = NSMakeRect(8, CGFloat(8 + i * 26), 310, 24)
            nested.addSubview(v)
        }
        fields[2].frame = NSMakeRect(8, 8, 280, 24)
        windows[1].contentView?.addSubview(fields[2])
        locked.frame = NSMakeRect(8, 40, 280, 24)
        for window in windows {
            window.makeFirstResponder(window)
            window.orderBack(nil)
        }
    }
}
