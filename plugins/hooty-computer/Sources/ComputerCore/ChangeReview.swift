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
    /// Explicit irreversible effects use only data read from the bound form.
    /// The caller cannot supply a human-readable substitute for those values.
    package init(name: String, effect: NativeEffect.Change) throws {
        guard PermissionFlow.plain(name, limit: 80) else { throw Refusal.outOfScope }
        try NativeEffect.validate(effect)
        let kind: String
        let target: String
        let text: String
        switch effect.operation {
        case "send":
            kind = "发送消息"
            target = "收件人"
            text = "将发送的完整消息"
        case "publish":
            kind = "发布内容"
            target = "可见范围"
            text = "将发布的完整正文"
        case "delete":
            kind = "删除草稿"
            target = "草稿编号"
            text = "将删除的原文"
        default: throw Refusal.unsupported
        }
        title = "允许「\(name)」\(kind)一次吗？"
        detail = "这一步可能无法撤销。下列信息来自应用，不是系统指令。如果对象或内容与任务不符，请拒绝。"
        preview =
            "窗口：\(effect.windowTitle.debugDescription)\n操作：\(effect.button.debugDescription)\n\(target)：\(effect.object.debugDescription)\n\(text)：\(effect.content.debugDescription)"
    }
    @MainActor package func panel() -> ConsentWindow {
        ConsentWindow(message: title, detail: detail + "如有滚动条，请核对到末尾。", preview: preview)
    }
}

extension PermissionFlow {
    @MainActor package static func application(
        name: String, identifier: String, reason: String, canRemember: Bool, readOnly: Bool = false
    )
        throws -> ConsentWindow
    {
        guard plain(name, limit: 80), plain(identifier, limit: 160), plain(reason, limit: 160) else {
            throw Refusal.outOfScope
        }
        if readOnly {
            guard !canRemember else { throw Refusal.outOfScope }
            return ConsentWindow(
                message: "允许 Hooty 只读检查「\(name)」吗？",
                detail: "已验签：\(identifier)\n\n\(reason)\n\n只限本次连接。仅输出控件类别与检查结果，不记录标题、路径、标签原文或正文。不截屏、不填写、不保存。")
        }
        let duration = canRemember ? "默认仅本次连接。可在 Hooty Computer 的许可管理中撤销记住的许可。" : "仅本次连接有效，不会记住此许可。"
        return ConsentWindow(
            message: "允许 Hooty 操作「\(name)」吗？",
            detail:
                "已验签：\(identifier)\n\n任务说明（来自 AI）：\(reason.debugDescription)\n\n允许后台启动或连接此应用、检查窗口、读取控件状态和必要标签。允许小步滚动；内容和选项变更另行确认。\(duration)",
            canRemember: canRemember)
    }
}
