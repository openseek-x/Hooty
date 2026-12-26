// Uninstrumented application for external AX testing. No driver, private
// pipe, application-specific AX identifiers, or direct control interface.
import AppKit

@main @MainActor struct FormMain {
    static func main() {
        let form = SurfaceSmoke()
        withExtendedLifetime(form) { NSApp.run() }
    }
}
