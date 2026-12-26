// Compile only into the disposable test process, never an installed application.
// There are no selectors, expectations, or view references in this entry point.
import AppKit
import ComputerCore

extension AppDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        Task { @MainActor in
            try? await SurfaceWire.serveLocal()
            NSApp.terminate(nil)
        }
    }
}
