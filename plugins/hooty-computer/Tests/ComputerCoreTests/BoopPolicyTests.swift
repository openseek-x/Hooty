import Foundation
import Testing

@testable import ComputerCore

@Test func boopBindsOnlyOneEditorOutsideChromeAndScriptPicker() throws {
    typealias N = BoopPolicy.Node
    let root = N("AXWindow", -1)
    let scroll = N("AXScrollArea", 0)
    let editor = N("AXTextArea", 1)
    let content = [root, scroll, editor, N("AXScrollBar", 1), N("AXToolbar", 0), N("AXStaticText", 4)]
    #expect(try BoopPolicy.editor(in: content) == 2)
    for invalid in [
        [root, scroll], [root, N("AXTextArea", 0)], [root, scroll, editor, editor],
        [root, N("AXToolbar", 0), N("AXScrollArea", 1), N("AXTextArea", 2)],
        content + [N("AXTextField", 0)], content + [N("AXWebArea", 0)], content + [N("AXSheet", 0)],
        content + [N("AXGroup", 99)], content + Array(repeating: N("AXButton", 0), count: 80),
    ] {
        #expect(throws: Refusal.unsupported) { try BoopPolicy.editor(in: invalid) }
    }
    #expect(throws: Refusal.sensitiveField) { try BoopPolicy.editor(in: content + [N("AXSecureTextField", 0)]) }
}
@Test func boopExactReadbackAndTextLimits() throws {
    #expect(BoopPolicy.valid("临时文本 🦉 e\u{301}\n第二行"))
    for text in ["", "\u{0}", "\u{1B}", String(repeating: "🦉", count: 257)] { #expect(!BoopPolicy.valid(text)) }
    try BoopPolicy.verify("", expected: "")
    #expect(throws: Refusal.stale) { try BoopPolicy.verify("手动修改", expected: "") }
    #expect(throws: Refusal.stale) { try BoopPolicy.verify("é", expected: "e\u{301}") }
}

@Test func boopLineRulerMustBeAnInertSiblingOfTheEditor() throws {
    typealias N = BoopPolicy.Node
    let editor = [
        N("AXWindow", -1), N("AXScrollArea", 0), N("AXTextArea", 1), N("AXScrollBar", 1), N("AXRuler", 1),
    ]
    let chrome = [
        N("AXToolbar", 0), N("AXGroup", 5), N("AXStaticText", 6), N("AXButton", 0), N("AXButton", 0),
        N("AXButton", 0),
    ]
    #expect(try BoopPolicy.editor(in: editor + chrome) == 2)
    for extra in [
        [N("AXRuler", 1)], [N("AXRuler", 0)], [N("AXGroup", 4)], [N("AXTextArea", 4)],
        [N("AXScrollArea", 0)], [N("AXButton", 0), N("AXGroup", 5)],
        [N("AXButton", 0), N("AXGroup", 5), N("AXSecureTextField", 6)],
        [N("AXButton", 0), N("AXGroup", 5), N("AXGroup", 5)],
    ] {
        #expect(throws: Refusal.unsupported) { try BoopPolicy.editor(in: editor + extra) }
    }
    #expect(throws: Refusal.unsupported) {
        try BoopPolicy.editor(in: [N("AXWindow", -1), N("AXRuler", 0), N("AXScrollArea", 0), N("AXTextArea", 2)])
    }
}

@Test func boopAbsentEnabledIsNotDisabledOrFailed() throws {
    let absent: Set<String> = ["AXValue", "AXNumberOfCharacters", "AXSelectedText", "AXSelectedTextRange"]
    let advertised = absent.union(["AXEnabled"])
    try BoopPolicy.requireWritable(attributes: absent, enabled: nil, writable: true, hasLineRuler: true)
    try BoopPolicy.requireWritable(attributes: advertised, enabled: true, writable: true, hasLineRuler: false)
    #expect(throws: Refusal.stale) {
        try BoopPolicy.requireWritable(attributes: advertised, enabled: false, writable: true, hasLineRuler: true)
    }
    for (names, enabled, writable, ruler) in [
        (advertised, nil as Bool?, true, true), (absent, true, true, true), (absent, nil, false, true),
        (absent, nil, true, false), (absent.subtracting(["AXSelectedTextRange"]), nil, true, true),
        (absent.subtracting(["AXNumberOfCharacters"]), nil, true, true), (advertised, true, false, true),
    ] {
        #expect(throws: Refusal.unsupported) {
            try BoopPolicy.requireWritable(
                attributes: names, enabled: enabled, writable: writable, hasLineRuler: ruler)
        }
    }
}
