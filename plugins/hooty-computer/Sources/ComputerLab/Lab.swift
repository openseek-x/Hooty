import AppKit
import ComputerCore

@main struct ComputerLab {
    static func main() async {
        if Bundle.main.bundleIdentifier == "local.hooty.ComputerLab" {
            ManualAcceptance.run()
            return
        }
        do {
            switch Array(CommandLine.arguments.dropFirst()) {
            case ["status"]:
                print(
                    "AX permission for this process: \(AXFixtureDriver.accessibilityGranted ? "granted" : "not granted")"
                )
            case ["consent-smoke"]:
                NSApplication.shared.setActivationPolicy(.prohibited)
                NSApplication.shared.finishLaunching()
                let alert = PermissionFlow.dialog(name: "临时测试", reason: "只核验弹窗结构。")
                guard alert.window.level == .modalPanel, alert.window.styleMask.contains(.nonactivatingPanel),
                    !alert.window.hidesOnDeactivate, alert.window.frame.width >= 360,
                    alert.window.frame.height >= 190,
                    alert.window.collectionBehavior.contains([.moveToActiveSpace, .fullScreenAuxiliary]),
                    alert.messageText.contains("临时测试"), alert.informativeText.contains("只核验弹窗结构。"),
                    !alert.window.isVisible, alert.buttons.map(\.title) == ["拒绝", "允许"],
                    !alert.buttons[1].isEnabled, alert.buttons[1].keyEquivalent.isEmpty,
                    alert.window.defaultButtonCell == nil
                else { throw Refusal.stale }
                // Check the real two-button layout and routing, without
                // displaying the panel, clicking it or triggering any action.
                let check = PermissionFlow.dialog(
                    name: "离线编辑器", reason: "本轮验证拒绝路径，请选「拒绝」。如果选择允许，仅检查离线编辑器的窗口，不写入文字。")
                guard let root = check.window.contentView else { throw Refusal.stale }
                root.layoutSubtreeIfNeeded()
                let no = check.buttons[0]
                let yes = check.buttons[1]
                let left = no.convert(no.bounds, to: root)
                let right = yes.convert(yes.bounds, to: root)
                guard no.title == "拒绝", yes.title == "允许", no.target === check, yes.target === check,
                    no.action == NSSelectorFromString("cancel:"), yes.action == NSSelectorFromString("accept:"),
                    no.keyEquivalent == "\u{1b}", yes.keyEquivalent.isEmpty, no.isEnabled, !yes.isEnabled,
                    root.bounds.contains(left), root.bounds.contains(right), !left.intersects(right),
                    left.width >= 70, right.width >= 70, left.height > 15, right.height > 15,
                    !no.isHiddenOrHasHiddenAncestor, !yes.isHiddenOrHasHiddenAncestor, !check.window.isVisible
                else { throw Refusal.stale }
                let remembered = try PermissionFlow.application(
                    name: "编辑器", identifier: "org.example.editor", reason: "检查空白文稿", canRemember: true)
                let once = try PermissionFlow.application(
                    name: "编辑器", identifier: "org.example.editor", reason: "检查空白文稿", canRemember: false)
                let sample = try ChangeReview(
                    name: "编辑器",
                    change: .init(
                        operation: .replace, role: "textArea", label: "草稿",
                        before: String(repeating: "原", count: 300), after: String(repeating: "新", count: 300),
                        windowTitle: "临时窗口"))
                let review = sample.panel()
                guard let content = review.window.contentView,
                    let scroll = content.subviews.compactMap({ $0 as? NSScrollView }).first,
                    let body = scroll.documentView as? NSTextField, body.stringValue == sample.preview,
                    body.frame.height > scroll.contentView.bounds.height, !review.window.isVisible,
                    !remembered.window.isVisible,
                    !once.window.isVisible, once.remember == nil, remembered.remember?.state == .off,
                    !remembered.wantsPersistence,
                    review.remember == nil, review.buttons.map(\.title) == ["拒绝", "仅执行这一次"],
                    !review.buttons[1].isEnabled,
                    review.window.defaultButtonCell == nil, review.window.frame.height < 630
                else { throw Refusal.stale }
                print(
                    "AppKit: one-shot change preview scrolls exact text; remember is opt-in and absent without secure storage."
                )
                print("AppKit: distinct in-bounds cancel/accept controls and selectors. No button invoked.")
                print(
                    "AppKit: native dialog built off-screen, correct identity and purpose, no default approval. No TCC request."
                )
            case ["consent-visible"]:
                // Explicit interactive QA only; never in automatic tests. No
                // permission decision, TCC request, other app lookup or write.
                let app = NSApplication.shared
                app.setActivationPolicy(.prohibited)
                Task { @MainActor in
                    guard app.setActivationPolicy(.accessory) else { exit(1) }
                    let probe = ConsentWindow.displayProbe()
                    guard probe.buttons.map(\.title) == ["关闭"] else { exit(1) }
                    let reply = await probe.present(for: .seconds(3)) { true }
                    guard reply != .alertSecondButtonReturn else { exit(1) }
                    app.setActivationPolicy(.prohibited)
                    print(
                        "AppKit test panel: visibleOnCurrentSpace=\(probe.visibleOnCurrentSpace) active=\(probe.active) size=\(probe.window.frame.size)"
                    )
                    // Check that closing the panel did not terminate the host
                    // when handing back to an asynchronous task.
                    try? await Task.sleep(for: .milliseconds(350))
                    guard probe.visibleOnCurrentSpace, app.modalWindow == nil, !probe.window.isVisible else {
                        exit(1)
                    }
                    print(
                        "Consent display: panel closed and asynchronous continuation alive. No authorization or AX access."
                    )
                    app.terminate(nil)
                }
                app.run()
            case ["image-smoke"]:
                NSApplication.shared.setActivationPolicy(.accessory)
                NSApplication.shared.finishLaunching()
                try await ImageSmoke.run()
                try await VisionSmoke.run()
                print(
                    "ScreenCaptureKit: overlapping local swatches isolated, secure field blocked; no image files.")
            case ["surface-service"], ["surface-smoke"]:
                // AXPress can pump a nested event loop. Run AppKit's real
                // lifecycle rather than relying on a bare async main queue.
                let form = SurfaceSmoke()
                Task { @MainActor in
                    do {
                        if CommandLine.arguments.last == "surface-smoke" {
                            try await form.run()
                        } else {
                            try await SurfaceWire.serveLocal()
                        }
                    } catch {
                        print("Surface check failed: \(error as? Refusal ?? .unavailable)")
                        exit(1)
                    }
                    NSApp.terminate(nil)
                }
                withExtendedLifetime(form) { NSApp.run() }
            case ["local-smoke"]: try await localSmoke()
            default: throw Refusal.unsupported
            }
        } catch {
            print((error as NSError).domain, (error as NSError).code)
            print("ComputerLab failed: \((error as? Refusal) ?? .unavailable)")
            exit(1)
        }
    }
}
