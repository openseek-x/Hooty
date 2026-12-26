import Foundation
import Testing

@testable import ComputerCore

@MainActor @Test func nativeSystemPromptIsAnAsynchronousRequestNotAChoice() async {
    typealias Flow = PermissionFlow
    for resolution: Flow.Evidence in [.missing, .broad, .target] {
        var state = Flow.Evidence.missing
        var requests = 0
        var waits = 0
        var confirms = 0
        let outcome = await Flow.run(
            connected: { true }, unlocked: { true }, valid: { true }, evidence: { state },
            requestSystem: { requests += 1 },
            wait: {
                waits += 1
                state = resolution
                return resolution != .missing
            },
            confirm: {
                confirms += 1
                return .granted
            })
        #expect(requests == 1 && waits == 1)
        #expect(confirms == (resolution == .broad ? 1 : 0))
        #expect(outcome == (resolution == .missing ? .missingSystemPermission : .granted))
    }
}
@MainActor @Test func accessCannotOutliveConnectionSessionTargetOrTrust() async {
    for event in ["locked", "cancel", "decline", "identity", "permission", "existing", "scopeChanged"] {
        var attached = true
        var valid = true
        var state: PermissionFlow.Evidence = event == "scopeChanged" ? .target : .broad
        var reads = 0
        let result = await PermissionFlow.run(
            connected: { attached }, unlocked: { event != "locked" }, valid: { valid },
            evidence: {
                reads += 1
                if reads >= 3 && event == "scopeChanged" { state = .broad }
                return state
            }, requestSystem: { Issue.record("unnecessary system prompt") }, wait: { false },
            confirm: {
                switch event {
                case "cancel": attached = false
                case "decline": return .declined
                case "identity": valid = false
                case "permission": state = .missing
                case "existing": break
                default: Issue.record("unexpected app confirmation")
                }
                return .granted
            })
        let expected: PermissionFlow.Result =
            switch event {
            case "cancel": .expired
            case "locked": .locked
            case "decline": .declined
            case "identity": .outOfScope
            case "existing": .granted
            default: .missingSystemPermission
            }
        #expect(result == expected)
    }
}
@Test func nativeConsentTextIsPlainAndBounded() {
    for bad in ["", "\n", " a", "a\rb", "x\u{202e}y", "x\u{2028}y", String(repeating: "a", count: 161)] {
        #expect(!PermissionFlow.plain(bad, limit: 160))
    }
    #expect(PermissionFlow.plain("试填一行并核对。", limit: 160))
}

@MainActor @Test func hiddenNativeConsentIsNotADecision() async {
    let result = await PermissionFlow.run(
        connected: { true }, unlocked: { true }, valid: { true }, evidence: { .broad },
        requestSystem: { Issue.record("unnecessary system prompt") }, wait: { false },
        confirm: { .panelNotVisible })
    #expect(result == .panelNotVisible)
}
