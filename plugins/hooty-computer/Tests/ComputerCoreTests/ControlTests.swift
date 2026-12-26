import Foundation
import Testing

@testable import ComputerCore

private func control(
    _ role: String, subrole: String? = nil, enabled: Bool? = true, attributes: Set<String> = ["AXValue"],
    settable: Bool = false, actions: Set<String> = ["AXPress"], parent: Surface.Capabilities? = nil
) throws -> Surface.Capabilities {
    try Surface.Capabilities(
        role: role, subrole: subrole, enabled: enabled, attributes: attributes, settable: settable,
        actions: actions, parent: parent)
}

@Test func controlOffersRequireExplicitSemanticsAndRealCapabilities() throws {
    for role in ["AXCheckBox", "AXButton"] {
        for subtype in ["AXToggle", "AXSwitch"] {
            #expect(try control(role, subrole: subtype).operation == .check)
            #expect(try control(role, subrole: subtype, enabled: nil).operation == nil)
            #expect(try control(role, subrole: subtype, attributes: []).operation == nil)
            #expect(try control(role, subrole: subtype, actions: []).operation == nil)
        }
    }
    for subrole in [nil, "AXCloseButton", "AXUnknown"] {
        #expect(try control("AXButton", subrole: subrole, settable: true).operation == nil)
    }
    #expect(try control("AXRadioButton").operation == .select)
    #expect(try control("AXRadioButton", actions: []).operation == nil)
    #expect(try control("AXRadioButton", enabled: false).operation == nil)
    #expect(try control("AXRadioButton", attributes: ["AXSelected"]).operation == nil)
    let attrs: Set<String> = ["AXOrientation", "AXValue"]
    #expect(try control("AXScrollBar", attributes: attrs, settable: true, actions: []).operation == .scroll)
    #expect(try control("AXScrollBar", attributes: attrs, actions: ["AXIncrement"]).operation == nil)
    #expect(try control("AXScrollBar", settable: true).operation == nil)
    #expect(try control("AXSlider", attributes: attrs, settable: true).operation == nil)
}

@Test func controlRowsNeedAListAndWritableSelectedAttribute() throws {
    for role in ["AXList", "AXTable"] {
        let parent = try control(role)
        let row = try control(
            "AXRow", subrole: "AXTableRow", enabled: nil, attributes: ["AXSelected"], settable: true,
            actions: [], parent: parent)
        #expect(row.operation == .select)
        #expect(row.enabled == true)
        #expect(try control("AXRow", settable: true, parent: parent).operation == nil)
        #expect(try control("AXRow", attributes: ["AXSelected"], parent: parent).operation == nil)
        #expect(
            try control("AXRow", enabled: false, attributes: ["AXSelected"], settable: true, parent: parent)
                .operation == nil)
        #expect(
            try control(
                "AXRow", enabled: nil, attributes: ["AXEnabled", "AXSelected"], settable: true, parent: parent
            ).operation == nil)
    }
    for parent in try [nil, control("AXGroup"), control("AXTable", enabled: false)] {
        #expect(try control("AXRow", attributes: ["AXSelected"], settable: true, parent: parent).operation == nil)
    }
}

@Test func controlReadbackRejectsMixedStatesAndBlindMovement() throws {
    #expect(try ControlState.binary(kCFBooleanTrue, booleanOnly: true))
    #expect(try !ControlState.binary(NSNumber(value: 0)))
    #expect(throws: Refusal.unsupported) { try ControlState.binary(NSNumber(value: 1), booleanOnly: true) }
    for value in [NSNumber(value: -1), NSNumber(value: 0.5), NSNumber(value: 2)] {
        #expect(throws: Refusal.unsupported) { try ControlState.binary(value) }
    }
    for value in [-1.0, 1.01, .infinity, .nan] {
        #expect(throws: Refusal.unsupported) { try ControlState.normalized(NSNumber(value: value)) }
    }
    #expect(throws: Refusal.unsupported) { try ControlState.normalized(kCFBooleanTrue) }
    #expect(throws: Refusal.noChange) { try ControlState.checked(true).applying(.check(true), reviewed: true) }
    #expect(throws: Refusal.noChange) { try ControlState.selected(true).applying(.select, reviewed: false) }
    #expect(throws: Refusal.noChange) { try ControlState.scroll(0).applying(.scroll(.up), reviewed: true) }
    #expect(throws: Refusal.noChange) { try ControlState.scroll(1).applying(.scroll(.down), reviewed: false) }
    let movement = try ControlState.scroll(0.5).applying(.scroll(.down), reviewed: true)
    #expect(movement.preview == "60%")
    #expect(movement.verifies(.scroll(0.601)))
    #expect(!movement.verifies(.scroll(0.65)))
    #expect(!movement.verifies(.scroll(0.5)))
    #expect(try ControlState.scroll(0.04).applying(.scroll(.up), reviewed: false).position == 0)
}

@Test func controlOverwriteRequiresSmallExactTextAndNativeReview() throws {
    let empty = ControlState.text(Data())
    let plain = ControlState.text(Data("é".utf8))
    let long = ControlState.text(Data(repeating: 65, count: 1025))
    #expect(empty.offer(.fill, reviewed: true) == .fill)
    #expect(plain.offer(.fill, reviewed: false) == nil)
    #expect(plain.offer(.fill, reviewed: true) == .replace)
    #expect(plain.offer(nil, reviewed: true) == nil)
    #expect(long.offer(.fill, reviewed: true) == nil)
    #expect(throws: Refusal.unsupported) { try plain.applying(.fill("X"), reviewed: true) }
    #expect(throws: Refusal.unsupported) { try plain.applying(.replace("X"), reviewed: false) }
    #expect(throws: Refusal.unsupported) { try empty.applying(.replace("X"), reviewed: true) }
    #expect(throws: Refusal.unsupported) { try long.applying(.replace("X"), reviewed: true) }
    #expect(throws: Refusal.noChange) { try plain.applying(.replace("é"), reviewed: true) }
    for invalid in ["", "a\u{0}b", "a\u{202e}b", String(repeating: "x", count: 1025)] {
        #expect(throws: Refusal.invalidText) { try plain.applying(.replace(invalid), reviewed: true) }
    }
    let changed = try plain.applying(.replace("e\u{301}"), reviewed: true)
    #expect(!plain.verifies(changed))
    #expect(changed.preview.utf8.elementsEqual("e\u{301}".utf8))
}

@Test func controlLabelsCheckSecondaryChannelsAndBindExactBytes() throws {
    var labels = ControlLabels()
    try labels.add("输入", key: "AXTitle", visible: true)
    for label in ["密码", "短信验证 码", "ＰＡＳＳＷＯＲＤ", "One-time code", "Verification Code", "OTP", "PIN", "api-key"] {
        #expect(throws: Refusal.sensitiveField) { try labels.add(label, key: "AXDescription", visible: false) }
    }
    var other = labels
    try labels.add("é", key: "AXDescription", visible: false)
    try other.add("e\u{301}", key: "AXDescription", visible: false)
    #expect(labels.label == other.label)
    #expect(labels != other)
    for text in ["https://example.invalid/", "x@example.invalid", String(repeating: "a", count: 100)] {
        var hidden = ControlLabels()
        try hidden.add(text, key: "AXTitle", visible: true)
        #expect(hidden.label == nil)
    }
}

@MainActor @Test func controlWireOnlyAdmitsExactSemanticActions() throws {
    let id = UUID()
    let ref = UUID()
    func decode(_ op: String, _ fields: [String: Any] = [:]) throws -> SurfaceWire.Command {
        var object = fields
        object["op"] = op
        object["snapshot"] = id.uuidString
        object["ref"] = ref.uuidString
        return try SurfaceWire.decode(JSONSerialization.data(withJSONObject: object))
    }
    #expect(try decode("select") == .perform(.select, snapshot: id, ref: ref))
    #expect(try decode("scroll", ["direction": "up"]) == .perform(.scroll(.up), snapshot: id, ref: ref))
    #expect(try decode("scroll", ["direction": "down"]) == .perform(.scroll(.down), snapshot: id, ref: ref))
    #expect(try decode("replace", ["text": "新"]) == .perform(.replace("新"), snapshot: id, ref: ref))
    #expect(try decode("check", ["checked": true]) == .perform(.check(true), snapshot: id, ref: ref))
    for key in ["selected", "checked", "direction", "text", "role", "approved", "review", "target"] {
        #expect(throws: (any Error).self) { try decode("select", [key: NSNull()]) }
    }
    #expect(throws: (any Error).self) { try decode("press") }
    #expect(throws: (any Error).self) { try decode("scroll", ["direction": "left"]) }
    #expect(throws: (any Error).self) { try decode("scroll", ["direction": "up", "count": 2]) }
    #expect(throws: (any Error).self) { try decode("replace", ["text": "新", "approved": true]) }
    #expect(throws: (any Error).self) { try decode("check", ["checked": 1]) }
}
