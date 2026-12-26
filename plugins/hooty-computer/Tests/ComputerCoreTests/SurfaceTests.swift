import Foundation
import Testing

@testable import ComputerCore

@Test func capabilitiesAreDerivedWithoutApplicationOrIdentifier() throws {
    func op(
        _ role: String, enabled: Bool? = true, settable: Bool = false,
        extra: Set<String> = [], actions: Set<String> = []
    ) throws -> Surface.Operation? {
        try Surface.Capabilities(
            role: role, subrole: nil, enabled: enabled,
            attributes: extra.union(["AXValue"]), settable: settable, actions: actions
        ).operation
    }
    for role in ["AXTextArea", "AXTextField"] {
        #expect(try op(role, settable: true) == .fill)
        #expect(try op(role, enabled: false, settable: true) == nil)
        #expect(try op(role, settable: false) == nil)
        #expect(try op(role, enabled: nil, settable: true) == nil)
    }
    let textView: Set<String> = ["AXSelectedText", "AXSelectedTextRange", "AXNumberOfCharacters"]
    #expect(try op("AXTextArea", enabled: nil, settable: true, extra: textView) == .fill)
    #expect(try op("AXTextArea", enabled: nil, settable: true, extra: textView.union(["AXEnabled"])) == nil)
    #expect(try op("AXCheckBox", actions: ["AXPress"]) == .check)
    #expect(try op("AXCheckBox", enabled: false, actions: ["AXPress"]) == nil)
    #expect(try op("AXCheckBox", actions: []) == nil)
    for role in ["AXButton", "AXLink", "AXImage", "AXStaticText", "AXRuler", "AXPopUpButton"] {
        #expect(try op(role, settable: true, actions: ["AXPress"]) == nil)
    }
}
@Test func unsafeSurfacesNeverAcquireOperations() {
    for (role, subrole) in [
        ("AXTextField", "AXSecureTextField" as String?), ("AXSecureTextField", nil),
        ("AXTextArea", "AXUnexpected"), ("AXWebArea", nil), ("AXSheet", nil), ("AXUnknown", nil),
    ] {
        #expect(throws: Refusal.self) {
            _ = try Surface.Capabilities(
                role: role, subrole: subrole, enabled: true, attributes: ["AXValue"], settable: true,
                actions: ["AXPress"])
        }
    }
    #expect(!Surface.valid(""))
    #expect(!Surface.valid("a\u{0}b"))
    #expect(!Surface.valid(String(repeating: "🦉", count: 257)))
    #expect(Surface.valid("行一 🦉\n行二 e\u{301}"))
}
@Test func dynamicRefsNeverResolveAmbiguityByOrder() throws {
    let ids = [UUID(), UUID(), UUID()]
    let nodes = zip(ids, ["Duplicate", "Duplicate", "Other"]).map { id, label in
        Surface.Node(
            parent: 0, role: "textField", label: label, enabled: true, empty: true, checked: nil, operation: .fill,
            ref: id)
    }
    for order in [nodes, Array(nodes.reversed())] {
        let view = Surface.Snapshot(window: UUID(), snapshot: UUID(), nodes: order)
        #expect(throws: Refusal.unsupported) { try view.unique(.fill) }
        #expect(throws: Refusal.unsupported) { try view.unique(.fill, label: "Duplicate") }
        #expect(throws: Refusal.unsupported) { try view.unique(.check, label: "Other") }
        #expect(try view.unique(.fill, label: "Other") == ids[2])
    }
}
