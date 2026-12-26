import AppKit

/// Only a verified host can supply these observations. An asynchronous AX
/// prompt isn't a decision. Never infer refusal from its immediate return.
package enum PermissionFlow {
    package enum Evidence { case missing, broad, target }
    package enum Result: String {
        case granted, declined, missingSystemPermission, locked, expired, panelNotVisible, outOfScope
    }
    package static func plain(_ s: String, limit: Int) -> Bool {
        guard !s.isEmpty, s == s.trimmingCharacters(in: .whitespacesAndNewlines), s.utf16.count <= limit else {
            return false
        }
        return s.unicodeScalars.allSatisfy { scalar in
            switch scalar.properties.generalCategory {
            case .control, .format, .lineSeparator, .paragraphSeparator: return false
            default: return true
            }
        }
    }
    @MainActor package static func run(
        connected: () -> Bool, unlocked: () -> Bool, valid: () -> Bool,
        evidence: () -> Evidence, requestSystem: () -> Void,
        wait: () async -> Bool, confirm: () async -> Result
    ) async -> Result {
        func blocked() -> Result? {
            if !connected() { return .expired }
            if !unlocked() { return .locked }
            if !valid() { return .outOfScope }
            return nil
        }
        if let issue = blocked() { return issue }
        if evidence() == .missing {
            requestSystem()
            while evidence() == .missing {
                guard connected() else { return .expired }
                guard unlocked() else { return .locked }
                guard await wait() else { return .missingSystemPermission }
            }
        }
        if let issue = blocked() { return issue }
        let permission = evidence()
        switch permission {
        case .missing: return .missingSystemPermission
        case .target: break  // Explicit per-target system permission, not global AX.
        case .broad:
            let result = await confirm()
            guard result == .granted else { return result }
        }
        if let issue = blocked() { return issue }
        let final = evidence()
        guard final != .missing, permission != .target || final == .target else { return .missingSystemPermission }
        return .granted
    }

    /// Branded application consent, NOT a macOS TCC prompt. The identity is
    /// supplied by the native registry, never a string chosen by the model.
    @MainActor package static func dialog(name: String, reason: String) -> ConsentWindow {
        ConsentWindow(
            message: "允许 Hooty 操作「\(name)」吗？",
            detail:
                "Hooty 应用授权 · 隔离测试\n\n用途：\(reason)\n\n允许在本次测试连接中后台打开该应用、查看控件、填写空白输入框和勾选选项。不会保存、发送或删除内容。关闭测试连接后失效。")
    }
}
