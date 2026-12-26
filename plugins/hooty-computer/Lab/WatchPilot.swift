// Isolated acceptance witness. No AX, screen capture, clipboard contents, foreground
// app identity, window title, input events, or output of raw positions/counters.
import AppKit
import Darwin

let fixtures = [
    "local.hooty.NativePilot", "local.hooty.SurfaceForm", "local.hooty.SurfaceTest",
    "local.hooty.ComputerFixture", "local.hooty.ComputerPilot", "local.hooty.AppPilot", "local.hooty.BoopOffline",
]
// Optional, bounded pre-roll only for real AX acceptance. Do not start a fixture
// during pointer activity. Never discard a sample once the Worker gets "ready".
if CommandLine.arguments.contains("--quiet-start") {
    let expires = ContinuousClock.now + .seconds(8)
    var baseline = NSEvent.mouseLocation
    var stableSince = ContinuousClock.now
    while ContinuousClock.now - stableSince < .milliseconds(1500) {
        if ContinuousClock.now >= expires {
            report("not-idle")
            exit(2)
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
        let point = NSEvent.mouseLocation
        if point != baseline {
            baseline = point
            stableSince = ContinuousClock.now
        }
    }
}
let startPoint = NSEvent.mouseLocation
let startGeneration = NSPasteboard.general.changeCount
var moved = false
var activated = false
var copied = false
var samples = 0
let deadline = Date(timeIntervalSinceNow: 60)
let focus = NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
) { _ in
    // Do not inspect which app activated. Any switch makes a clean verdict inconclusive.
    MainActor.assumeIsolated { activated = true }
}
func report(_ message: String) { FileHandle.standardOutput.write(Data((message + "\n").utf8)) }
report("ready")
var input = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
repeat {
    samples += 1
    moved = moved || startPoint != NSEvent.mouseLocation
    copied = copied || startGeneration != NSPasteboard.general.changeCount
    activated =
        activated
        || fixtures.contains { id in
            NSRunningApplication.runningApplications(withBundleIdentifier: id).contains { $0.isActive }
        }
    if poll(&input, 1, 0) > 0 { break }
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
} while Date() < deadline
NSWorkspace.shared.notificationCenter.removeObserver(focus)
report("samples=\(samples) appSwitch=\(activated) pointerChanged=\(moved) clipboardChanged=\(copied)")
