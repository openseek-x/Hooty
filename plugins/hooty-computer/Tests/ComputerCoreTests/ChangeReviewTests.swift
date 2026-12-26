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
