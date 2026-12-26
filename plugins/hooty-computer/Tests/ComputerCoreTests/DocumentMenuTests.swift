import Foundation
import Testing

@testable import ComputerCore

@Test func documentMenuOnlyAdmitsTheNarrowDocumentVocabulary() {
    for (header, label) in [
        ("File", "New"), ("File", "New Document"), ("文件", "新建"), ("文件", "新建空白文稿"), ("檔案", "新增文件"),
    ] {
        #expect(DocumentMenu.allowed(label, under: header))
    }
    for (header, label) in [
        ("Edit", "New"), ("Open Recent", "New"), ("新建", "新建"), ("File", "新建"),
        ("File", "New Window"), ("File", "New…"), ("File", "New Message"), ("File", "New from Template"),
        ("File", "New\u{200b}"), ("文件", "新建标签页"), ("文件", "新建…"), ("文件", "新建文稿 "), ("文件", "删除"),
    ] {
        #expect(!DocumentMenu.allowed(label, under: header))
    }
}

@Test func documentMenuShortcutIsCommandNOnly() {
    #expect(DocumentMenu.shortcut(character: "N", modifiers: NSNumber(value: 0), virtualKey: nil))
    #expect(DocumentMenu.shortcut(character: "N", modifiers: NSNumber(value: 0), virtualKey: NSNumber(value: 45)))
    for modifiers: CFTypeRef? in [
        nil, kCFBooleanFalse, NSNumber(value: 1), NSNumber(value: 2), NSNumber(value: 4), NSNumber(value: 8),
        NSNumber(value: -1),
    ] {
        #expect(!DocumentMenu.shortcut(character: "N", modifiers: modifiers, virtualKey: nil))
    }
    for value in [nil, "n", "O", "Ｎ", "NN", "N\u{0}"] {
        #expect(!DocumentMenu.shortcut(character: value, modifiers: NSNumber(value: 0), virtualKey: nil))
    }
    #expect(!DocumentMenu.shortcut(character: "N", modifiers: NSNumber(value: 0), virtualKey: NSNumber(value: 46)))
}

@MainActor @Test func documentMenuWireCannotChooseACommandOrApproveIt() throws {
    let snapshot = UUID()
    let ref = UUID()
    func decode(_ form: [String: Any]) throws -> SurfaceWire.Command {
        try SurfaceWire.decode(JSONSerialization.data(withJSONObject: form))
    }
    let request: [String: Any] = ["op": "newDocument", "snapshot": snapshot.uuidString, "ref": ref.uuidString]
    #expect(try decode(["op": "menu"]) == .menu)
    #expect(try decode(request) == .newDocument(snapshot: snapshot, ref: ref))
    #expect(throws: (any Error).self) { try decode(["op": "newDocument", "ref": ref.uuidString]) }
    #expect(throws: (any Error).self) {
        try decode(["op": "press", "snapshot": snapshot.uuidString, "ref": ref.uuidString])
    }
    for key in [
        "menu", "item", "shortcut", "title", "label", "approval", "approved", "path", "action", "text", "window",
    ] {
        var forged = request
        forged[key] = "N"
        #expect(throws: (any Error).self) { try decode(forged) }
        #expect(throws: (any Error).self) { try decode(["op": "menu", key: NSNull()]) }
    }
    let command = DocumentMenu.Command(ref: ref, label: "新建")
    let response = DocumentMenu.Snapshot(snapshot: snapshot, commands: [command])
    let body = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(response)) as? [String: Any])
    #expect(Set(body.keys) == ["snapshot", "commands"])
    let entries = try #require(body["commands"] as? [[String: String]])
    #expect(entries == [["ref": ref.uuidString, "operation": "newDocument", "label": "新建"]])
}
