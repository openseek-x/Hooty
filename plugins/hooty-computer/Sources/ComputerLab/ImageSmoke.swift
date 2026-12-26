import AppKit
import ComputerCore
@preconcurrency import ScreenCaptureKit

/// Only the two synthetic swatches created here are eligible for capture. No
/// desktop fallback and no path for callers to provide a foreign window id.
@MainActor enum ImageSmoke {
    private static func swatch(_ color: NSColor) -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 64, y: 64, width: 128, height: 80),
            styleMask: .borderless, backing: .buffered, defer: false)
        window.hasShadow = false
        window.isOpaque = true
        window.isReleasedWhenClosed = false
        window.backgroundColor = color
        window.contentView = NSView(frame: NSRect(x: 0, y: 0, width: 128, height: 80))
        window.ignoresMouseEvents = true
        window.orderBack(nil)
        window.displayIfNeeded()
        return window
    }

    /// Fail closed for any content besides the exact empty view, including
    /// standard and custom secure inputs. Never read their values.
    private static func risk(_ window: NSWindow, root: NSView) -> CaptureRisk {
        guard window.isVisible, window.contentView === root else { return .incomplete }
        guard window.attachedSheet == nil, window.childWindows?.isEmpty != false else { return .modal }
        guard !root.subviews.contains(where: { $0 is NSSecureTextField }) else { return .secureField }
        return root.subviews.isEmpty && type(of: root) == NSView.self ? .reviewedFixture : .unrecognized
    }

    private static func read(_ window: NSWindow) async throws -> CGImage {
        guard let root = window.contentView, let id = UInt32(exactly: window.windowNumber), id > 0 else {
            throw Refusal.stale
        }
        let pid = ProcessInfo.processInfo.processIdentifier
        let revision = UUID()
        let identity = CaptureIdentity(pid: pid, windowNumber: id, revision: revision)
        guard risk(window, root: root) == .reviewedFixture else { throw Refusal.unsupported }
        let source = try await SCShareableContent.currentProcess
        let matches = source.windows.filter { $0.windowID == id && $0.owningApplication?.processID == pid }
        guard matches.count == 1, let target = matches.first else { throw Refusal.outOfScope }
        let filter = SCContentFilter(desktopIndependentWindow: target)
        guard filter.includedWindows.count == 1, filter.includedWindows.first?.windowID == id else {
            throw Refusal.outOfScope
        }
        let config = SCStreamConfiguration()
        config.width = 128
        config.height = 80
        config.showsCursor = false
        config.capturesAudio = false
        config.captureMicrophone = false
        config.includeChildWindows = false
        config.ignoreShadowsSingleWindow = true
        let guardrail = CaptureGuard(pinned: identity)
        return try await guardrail.capture(
            inspect: {
                guard let number = UInt32(exactly: window.windowNumber),
                    NSApp.window(withWindowNumber: Int(number)) === window
                else { throw Refusal.stale }
                return (
                    CaptureIdentity(pid: pid, windowNumber: number, revision: revision), risk(window, root: root)
                )
            },
            acquire: {
                try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            })
    }

    private static func matches(_ image: CGImage, green: Bool) -> Bool {
        guard image.width == 128, image.height == 80 else { return false }
        let rep = NSBitmapImageRep(cgImage: image)
        for x in 3..<(image.width - 3) {
            for y in 3..<(image.height - 3) {
                guard let pixel = rep.colorAt(x: x, y: y)?.usingColorSpace(.sRGB), pixel.alphaComponent > 0.95
                else { return false }
                // Check channel dominance rather than raw bytes: the display profile affects saturated colors.
                let g = pixel.greenComponent - max(pixel.redComponent, pixel.blueComponent) > 0.35
                let m = min(pixel.redComponent, pixel.blueComponent) - pixel.greenComponent > 0.35
                if !(green ? g : m) { return false }
            }
        }
        return true
    }

    static func run() async throws {
        let covered = swatch(.green)
        let cover = swatch(.magenta)
        defer {
            cover.orderOut(nil)
            covered.orderOut(nil)
        }
        covered.order(.below, relativeTo: cover.windowNumber)
        try await Task.sleep(for: .milliseconds(220))
        guard covered.frame == cover.frame, cover.isVisible, covered.isVisible else { throw Refusal.stale }
        let a = try await read(covered)
        let b = try await read(cover)
        guard matches(a, green: true), matches(b, green: false) else { throw Refusal.unavailable }
        covered.contentView?.addSubview(NSSecureTextField(frame: NSRect(x: 2, y: 2, width: 80, height: 24)))
        do {
            _ = try await read(covered)
            throw Refusal.unavailable
        } catch Refusal.unsupported {
            // Denied before invoking ScreenCaptureKit for the protected surface.
        }
    }
}
