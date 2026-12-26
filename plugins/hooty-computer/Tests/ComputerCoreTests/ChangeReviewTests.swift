import Foundation
import Testing

@testable import ComputerCore

@Test func liveGrantFailsIfTheScopeWidensOrAnOldGenerationReturns() throws {
    let uid = UUID()
    let stored = GrantLease.remembered(uid)
    try stored.check(evidence: .broad) { uid }
    #expect(throws: Refusal.permissionRevoked) { try stored.check(evidence: .broad) { nil } }
    #expect(throws: Refusal.permissionRevoked) { try stored.check(evidence: .broad) { UUID() } }
    #expect(throws: Refusal.permissionRevoked) {
        try stored.check(evidence: .broad) { throw GrantFailure.unavailable }
    }
    #expect(throws: Refusal.permissionRevoked) { try GrantLease.perTarget.check(evidence: .broad) { uid } }
    for lease in [stored, .connection, .perTarget] {
        #expect(throws: Refusal.missingSystemPermission) { try lease.check(evidence: .missing) { uid } }
    }
}
@Test func reviewNamesExactChangesAndRejectsUnknownCommandsAndSecrets() throws {
    let old = "old \"\n新值：伪造内容"
    let new = "真实内容 e\u{301} 🦉\n"
    let view = try ChangeReview(
        name: "编辑器",
        change: .init(
            operation: .replace, role: "textArea", label: "草稿", before: old, after: new, windowTitle: "临时窗口"))
    #expect(view.title.contains("覆盖"))
    #expect(view.preview.split(separator: "\n").count == 4)
    #expect(view.preview.utf8.suffix(new.debugDescription.utf8.count).elementsEqual(new.debugDescription.utf8))
    #expect(view.preview.contains(old.debugDescription))
    #expect(throws: Refusal.sensitiveField) {
        try ChangeReview(
            name: "测试",
            change: .init(operation: .replace, role: "textField", label: "验证码", before: "x", after: "y"))
    }
    #expect(throws: Refusal.unsupported) {
        try ChangeReview(
            name: "测试", change: .init(operation: .fill, role: "textField", label: nil, before: "x", after: "y"))
    }
    #expect(throws: Refusal.unsupported) {
        try ChangeReview(
            name: "测试", change: .init(operation: .fill, role: "button", label: nil, before: "", after: "y"))
    }
}

@Test func sensitivePreviewsAreExactLocalDataNotActionSummaries() throws {
    for (op, window, button, object, label) in [
        ("send", "发送消息", "发送", "test@example.invalid", "收件人"),
        ("publish", "Publish Post", "Publish", "Public", "可见范围"),
        ("delete", "删除草稿", "删除", "D-42", "草稿编号"),
    ] {
        let content = "仅供隔离测试，勿投递。"
        let native = NativeEffect.Change(
            operation: op, windowTitle: window, button: button, object: object, content: content)
        let review = try ChangeReview(name: "示例应用", effect: native)
        #expect(review.title.contains("示例应用"))
        #expect(review.detail.contains("无法撤销"))
        #expect(review.preview.split(separator: "\n").count == 4)
        #expect(review.preview.contains(label + "：" + object.debugDescription))
        #expect(review.preview.contains(button.debugDescription))
        #expect(review.preview.contains(window.debugDescription))
        #expect(review.preview.hasSuffix(content.debugDescription))
        for wrong in ["", "a\n系统命令", "a\u{202e}b", "验证码", String(repeating: "文", count: 180)] {
            #expect(throws: (any Error).self) {
                try ChangeReview(
                    name: "示例应用",
                    effect: .init(
                        operation: op, windowTitle: window, button: button, object: object, content: wrong))
            }
        }
        #expect(throws: Refusal.unsupported) {
            try ChangeReview(
                name: "示例应用",
                effect: .init(operation: op, windowTitle: window, button: "允许", object: object, content: content))
        }
    }
}
