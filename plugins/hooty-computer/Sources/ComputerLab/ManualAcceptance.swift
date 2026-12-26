import AppKit
@preconcurrency import ApplicationServices
import ComputerCore

/// This path is never taken by `check.sh`, Swift tests or `swift run`.
/// It only runs when a person opens the standalone test bundle and agrees.
@MainActor enum ManualAcceptance {
    static func run() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            await show()
            app.terminate(nil)
        }
        app.run()
    }

    private static var events = [String]()
    // Only status codes and elapsed milliseconds. No field values or app/window lists.
    static func record(_ status: String) {
        let path = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("acceptance.status")
        events.append(status)
        try? (events.joined(separator: "\n") + "\n").write(to: path, atomically: true, encoding: .utf8)
    }

    static func show() async {
        record("checking")
        if !AXFixtureDriver.accessibilityGranted {
            let ask = NSAlert()
            ask.messageText = "允许 Hooty Computer Lab 测试辅助功能？"
            ask.informativeText = "只操作自带的测试窗口，不读取个人应用，不需要录屏权限。系统可能授予较宽的辅助功能权限，请在测试后关闭。无需给终端或其他应用授权。"
            ask.addButton(withTitle: "取消")
            ask.addButton(withTitle: "申请权限")
            record("waiting_for_permission_choice")
            guard ask.runModal() == .alertSecondButtonReturn else {
                record("cancelled")
                return
            }
            var options: [String: Any] = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true]
            if #available(macOS 27.3, *) {
                options[kAXTrustedCheckOptionTargetBundleIdentifier as String] = Scope.fixtureID
            }
            _ = AXIsProcessTrustedWithOptions(options as CFDictionary)
            record("waiting_for_macos")
            for _ in 0..<240 {
                if AXFixtureDriver.accessibilityGranted { break }
                try? await Task.sleep(for: .milliseconds(500))
            }
            guard AXFixtureDriver.accessibilityGranted else {
                record("permission_not_granted")
                return
            }
        }
        record("permission_granted_awaiting_test")
        let prompt = NSAlert()
        prompt.messageText = "验证后台输入和接管？"
        prompt.informativeText =
            "仅在自带的测试程序里检查安全输入框并写入 20 次测试文字。开始后约 3 秒内请不要移动鼠标或切换窗口。看到「我来接管」后请点一下。只检查焦点、鼠标有无移动和剪贴板变更计数，不记录按键、位置或剪贴板内容。"
        prompt.addButton(withTitle: "取消")
        prompt.addButton(withTitle: "运行测试")
        guard prompt.runModal() == .alertSecondButtonReturn else {
            record("test_declined")
            return
        }
        record("starting_fixture")
        let result = NSAlert()
        do {
            let stable = try await RealSuite.run()
            let secure = events.contains("secure_field_refused_before_value")
            record(stable && secure ? "suite_passed" : "partial")
            result.messageText = stable && secure ? "后台输入与接管测试通过" : "部分测试需复核"
            result.informativeText = "20 次写入均已回读，第二个窗口未变化，接管后已拦截待发写入。"
            if !stable { result.informativeText += " 检测到鼠标移动，无法判定是否受干扰。" }
            if !secure { result.informativeText += " 安全输入框还需复核。" }
        } catch {
            let code = (error as? LabProblem)?.rawValue ?? String(describing: (error as? Refusal) ?? .unavailable)
            record("failed: \(code)")
            result.messageText = "测试未通过"
            result.informativeText = "未能确认结果，未自动重试写入。状态：\(code)"
        }
        result.informativeText += " 测试结束后，请关闭 Hooty Computer Lab 的辅助功能权限。"
        result.runModal()
    }
}
