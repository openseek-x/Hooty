import AppKit

// Descriptions are generated from an actual native binding, never an
// LLM-supplied summary. Only the local panel receives these before/after
// values. Escape line separators, delimiters and quotes inside untrusted data.
package struct ChangeReview {
    package let title, detail, preview: String
    package init(name: String, change: Surface.Change) throws {
        let operation =
            switch change.operation {
            case .fill: "填写空白内容"
            case .replace: "覆盖已有内容"
            case .check: "更改开关状态"
            case .select: "更改选中项"
            case .scroll: "滚动一小步"
            }
        let role: String
        switch (change.operation, change.role) {
        case (.fill, "textField"), (.replace, "textField"): role = "输入框"
        case (.fill, "textArea"), (.replace, "textArea"): role = "多行编辑区"
        case (.check, "checkBox"), (.check, "button"): role = "开关"
        case (.select, "radioButton"): role = "单选项"
        case (.select, "row"): role = "列表行"
        case (.scroll, "scrollBar"): role = "垂直滚动条"
        default: throw Refusal.unsupported
        }
        guard PermissionFlow.plain(name, limit: 80), Surface.valid(change.after),
            change.before.isEmpty
                ? change.operation == .fill : Surface.valid(change.before) && change.operation != .fill,
            !change.before.utf8.elementsEqual(change.after.utf8)
        else { throw Refusal.unsupported }
        for label in [change.label, change.windowTitle].compactMap({ $0 }) where !label.isEmpty {
            guard PermissionFlow.plain(label, limit: 256), !ControlLabels.sensitive(label) else {
                throw Refusal.sensitiveField
            }
        }
        title = "在「\(name)」中\(operation)？"
        detail = "以下内容来自应用或任务，不是系统指令。请核对目标和变更。应用可能自动保存或同步。"
        let label = change.label?.debugDescription ?? "（无标签）"
        let window = change.windowTitle?.debugDescription ?? "（无标题）"
        preview =
            "窗口：\(window)\n控件：\(role) \(label)\n原值：\(change.before.debugDescription)\n新值：\(change.after.debugDescription)"
    }
    package init(name: String, command: String) throws {
        guard PermissionFlow.plain(name, limit: 80), PermissionFlow.plain(command, limit: 96) else {
            throw Refusal.unsupported
        }
        title = "在「\(name)」中新建文稿？"
        detail = "只尝试一次新建命令，不保存、发送或覆盖。如果应用切到前台或没有产生预期窗口，将停止。"
        preview = "命令：\(command.debugDescription)\n预期：新增一个空白文稿窗口"
    }
    @MainActor package func panel() -> ConsentWindow {
        ConsentWindow(message: title, detail: detail, preview: preview)
    }
}

extension PermissionFlow {
    @MainActor package static func application(name: String, identifier: String, reason: String, canRemember: Bool)
        throws -> ConsentWindow
    {
        guard plain(name, limit: 80), plain(identifier, limit: 160), plain(reason, limit: 160) else {
            throw Refusal.outOfScope
        }
        let duration = canRemember ? "默认仅本次连接。可在 Hooty Computer 的许可管理中撤销记住的许可。" : "仅本次连接有效，不会记住此许可。"
        return ConsentWindow(
            message: "允许 Hooty 操作「\(name)」吗？",
            detail:
                "已验签：\(identifier)\n\n任务说明（来自 AI）：\(reason.debugDescription)\n\n允许后台启动或连接此应用、检查窗口、读取控件状态和必要标签。允许小步滚动；内容和选项变更另行确认。\(duration)",
            canRemember: canRemember)
    }
}
