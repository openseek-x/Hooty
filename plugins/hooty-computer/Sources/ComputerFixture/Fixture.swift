import AppKit
import ComputerCore
import Security

// Manually launched, offline acceptance target. No menus, links or file access.
@main @MainActor
struct ComputerFixture {
    private static var monitor: DispatchSourceProcess?
    private static func parentAllowed(_ owner: Int32) -> Bool {
        guard owner == getppid(), Bundle.main.bundleIdentifier == Scope.fixtureID else { return false }
        let host = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        var code: SecCode?
        var verified: SecStaticCode?
        var url: CFURL?
        let attrs = [kSecGuestAttributePid as String: owner] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &code) == errSecSuccess, let code,
            SecCodeCheckValidity(code, [], nil) == errSecSuccess,
            SecCodeCopyStaticCode(code, [], &verified) == errSecSuccess, let verified,
            SecCodeCopyPath(verified, [], &url) == errSecSuccess, let url
        else { return false }
        return (url as URL).standardizedFileURL.path == host.standardizedFileURL.path && owner == getppid()
    }
    private static func reply(_ bytes: Data) throws {
        guard bytes.count <= 96000 else { throw Refusal.unavailable }
        var length = UInt32(bytes.count).bigEndian
        let header = withUnsafeBytes(of: &length) { Data($0) }
        try FileHandle.standardOutput.write(contentsOf: header + bytes)
    }
    private static func serve(_ windows: [NSWindow]) async throws {
        try await Task.sleep(for: .milliseconds(200))
        var surfaces: [String: FixtureSurface] = [:]
        for window in windows {
            window.displayIfNeeded()
            guard let views = window.contentView?.subviews,
                let field = views.compactMap({ $0 as? NSTextField }).first(where: { $0.isEditable }),
                let panel = views.compactMap({ $0 as? InteractionPanel }).first,
                let button = views.compactMap({ $0 as? ReceiptButton }).first
            else { throw Refusal.stale }
            surfaces[window.accessibilityIdentifier()] = try FixtureSurface(
                window: window, body: field, panel: panel, button: button)
        }
        try reply(Data("ready".utf8))
        while let line = await Task.detached(operation: { readLine() }).value {
            let parts = line.split(separator: " ")
            guard parts.count == 2, let nonce = UUID(uuidString: String(parts[0])),
                let surface = surfaces[String(parts[1])]
            else { return }
            var packet = Data(nonce.uuidString.utf8)
            do {
                let frame = try await surface.capture()
                packet.append(try JSONEncoder().encode(frame))
            } catch {}  // nonce only means refused; never attach raw errors
            try reply(packet)
        }
    }
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let pilot = CommandLine.arguments.contains("--paired")
        if pilot {
            // Stop our private windows if the host exits abnormally.
            guard CommandLine.arguments.count == 3, let owner = Int32(CommandLine.arguments[2]), owner > 1,
                parentAllowed(owner)
            else {
                return
            }
            let source = DispatchSource.makeProcessSource(identifier: owner, eventMask: .exit, queue: .main)
            source.setEventHandler { NSApplication.shared.terminate(nil) }
            source.resume()
            monitor = source
        }
        let windows = ["draft-a", "draft-b"].enumerated().map { index, name in
            let window = NSWindow(
                contentRect: NSRect(
                    x: 80, y: 80 + index * (pilot ? 284 : 160), width: 380, height: pilot ? 222 : 100),
                styleMask: pilot ? [.titled, .closable, .resizable, .miniaturizable] : [.titled, .closable],
                backing: .buffered, defer: false)
            window.animationBehavior = .none
            window.title = "Hooty · 双窗口测试"
            window.isReleasedWhenClosed = false
            window.setAccessibilityIdentifier(name)
            let field: NSTextField
            if name == "draft-a" && CommandLine.arguments.contains("--protected") {
                field = NSSecureTextField(frame: .zero)
                field.stringValue = "synthetic-only"
            } else {
                field = NSTextField(string: pilot ? "" : "untouched-" + name)
            }
            field.setAccessibilityIdentifier("body-" + name)
            field.frame = NSRect(x: 16, y: 38, width: 348, height: 25)
            window.contentView?.addSubview(field)
            if pilot {
                field.frame.origin.y = 44
                let panel = InteractionPanel(windowID: name)
                window.contentView?.addSubview(panel)
                window.initialFirstResponder = panel.normal
                window.makeFirstResponder(window)
                field.autoresizingMask = [.width]
                window.contentView?.addSubview(ReceiptButton(windowID: name))
                let label = NSTextField(labelWithString: index == 0 ? "文稿 A" : "文稿 B")
                label.frame = NSMakeRect(272, 14, 90, 18)
                window.contentView?.addSubview(label)
            }
            window.orderBack(nil)
            return window
        }
        if pilot {
            signal(SIGPIPE, SIG_IGN)
            Task { @MainActor in
                defer { app.terminate(nil) }
                try? await serve(windows)
            }
        }
        withExtendedLifetime(windows) { app.run() }
    }
}
