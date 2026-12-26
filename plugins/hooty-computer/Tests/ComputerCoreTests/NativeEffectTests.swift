import Foundation
import Testing

@testable import ComputerCore

private typealias Form = NativeEffect.Frame<String>
private typealias Change = NativeEffect.Change
private let samples: [(Change, String)] = [
    (
        .init(
            operation: "send", windowTitle: "发送消息", button: "发送", object: "test@example.invalid",
            content: "仅供隔离测试，勿投递。"), "已发送"
    ),
    (
        .init(
            operation: "publish", windowTitle: "Publish Post", button: "Publish", object: "Public",
            content: "Offline sample."), "Published"
    ),
    (.init(operation: "delete", windowTitle: "删除草稿", button: "删除", object: "D-42", content: "模拟草稿内容"), "已删除"),
]
private func frame(
    _ change: Change, receiver: String = "button", enabled: Bool = true, message: String? = nil,
    extra: Bool = false
) -> Form {
    Form(
        change: change, parts: ["object", receiver, "body"] + (extra ? ["other"] : []), button: receiver,
        enabled: enabled, feedback: message == nil ? nil : "new static label", message: message)
}

@Test func nativeEffectStrictObjectsAndLabels() throws {
    for (sample, _) in samples {
        try NativeEffect.validate(sample)
        for invalid in [
            "", "All", "D-42,D-43", "a@example.invalid,b@example.invalid", "x\nother", "a@b", "../D-42", "*",
            "@everyone",
        ] {
            let bad = Change(
                operation: sample.operation, windowTitle: sample.windowTitle, button: sample.button,
                object: invalid, content: sample.content)
            #expect(throws: Refusal.self) { try NativeEffect.validate(bad) }
        }
        for text in [
            "", "短信验证码", "Password", "api_key", "验证码 123456", "123456", "secret", "附件", "x\u{fffc}", "x\u{202e}y",
            "x\ny", "https://example.invalid", String(repeating: "文", count: 180),
        ] {
            let bad = Change(
                operation: sample.operation, windowTitle: sample.windowTitle, button: sample.button,
                object: sample.object, content: text)
            #expect(throws: Refusal.self) { try NativeEffect.validate(bad) }
        }
        for button in ["Allow", "OK", "确定", sample.button + "…", "Delete All"] {
            let bad = Change(
                operation: sample.operation, windowTitle: sample.windowTitle, button: button,
                object: sample.object, content: sample.content)
            #expect(throws: Refusal.unsupported) { try NativeEffect.validate(bad) }
        }
    }
    #expect(NativeEffect.meaning(.send).field("To") == .object)
    #expect(NativeEffect.meaning(.send).field("收件人") == .object)
    #expect(NativeEffect.meaning(.send).field("密送") == nil)
    #expect(NativeEffect.meaning(.publish).field("Post body") == .content)
    #expect(NativeEffect.meaning(.publish).field("Recipient") == nil)
    #expect(NativeEffect.meaning(.delete).field("草稿内容") == .content)
    #expect(NativeEffect.meaning(.delete).field("Name") == nil)
}

@Test func nativeEffectStopsOnMixedOrPreexistingAcknowledgement() throws {
    for (change, label) in samples {
        let before = frame(change)
        let success = frame(change, enabled: false, message: label)
        #expect(success.confirms(before))
        #expect(throws: Refusal.unsupported) { try success.ready() }
        #expect(throws: Refusal.unsupported) { try frame(change, enabled: false).ready() }
        #expect(!frame(change, enabled: false).confirms(before))
        #expect(!frame(change, message: label).confirms(before))
        #expect(!frame(change, enabled: false, message: "OK").confirms(before))
        #expect(!frame(change, enabled: false, message: label, extra: true).confirms(before))
        #expect(!frame(change, receiver: "replacement", enabled: false, message: label).confirms(before))
        #expect(!success.confirms(success))
    }
    let a = Change(
        operation: "send", windowTitle: "New Message", button: "Send", object: "a@example.invalid", content: "é")
    let b = Change(
        operation: "send", windowTitle: "New Message", button: "Send", object: "a@example.invalid",
        content: "e\u{301}")
    #expect(a.content == b.content)
    #expect(a != b)
}

/// These are in-memory bindings, not AX, windows, network, files or accounts.
@MainActor @Test func nativeEffectExactlyOneReviewPressAndStableInterfaceOnly() async throws {
    for (sample, message) in samples {
        let before = frame(sample)
        let after = frame(sample, enabled: false, message: message)
        var log: [String] = []
        let result = try await NativeEffect.perform(
            expecting: before, expires: .now + .seconds(30), now: { .now },
            verify: {},
            read: { dispatched in
                log.append(dispatched ? "ack" : "verify")
                return dispatched ? after : before
            },
            review: { observed in
                #expect(observed == sample)
                log.append("review")
            },
            press: { item in
                #expect(item == before.button)
                log.append("press")
                return true
            })
        #expect(result == .interfaceConfirmed)
        #expect(log == ["verify", "review", "verify", "press", "ack", "ack"])
    }
}

@MainActor @Test func nativeEffectRevocationExpiryAndChangesNeverDispatch() async throws {
    let sample = samples[0].0
    let initial = frame(sample)
    for failure in ["declined", "expired", "object", "body", "replaced", "disconnected"] {
        var state = initial
        var time = ContinuousClock.now
        var connected = true
        var presses = 0
        do {
            _ = try await NativeEffect.perform(
                expecting: initial, expires: time + .seconds(30), now: { time },
                verify: { if !connected { throw Refusal.stopped } }, read: { _ in state },
                review: { _ in
                    switch failure {
                    case "declined": throw Refusal.actionDeclined
                    case "expired": time += .seconds(30)
                    case "disconnected": connected = false
                    case "replaced": state = frame(sample, receiver: "other")
                    default:
                        state = frame(
                            Change(
                                operation: sample.operation, windowTitle: sample.windowTitle,
                                button: sample.button,
                                object: failure == "object" ? "other@example.invalid" : sample.object,
                                content: failure == "body" ? "changed" : sample.content))
                    }
                },
                press: { _ in
                    presses += 1
                    return true
                })
            Issue.record("Accepted a stale or rejected change")
        } catch let error as Refusal {
            #expect(
                error == (failure == "declined" ? .actionDeclined : failure == "disconnected" ? .stopped : .stale))
        }
        #expect(presses == 0)
    }
}

@MainActor @Test func nativeEffectMissingUnstableOrUncertainReceiptIsNeverRetried() async throws {
    let (sample, message) = samples[2]
    let before = frame(sample)
    for failure in ["missing", "unstable", "dispatch error", "disconnected"] {
        var presses = 0
        var ticks = 0
        let outcome = try await NativeEffect.perform(
            expecting: before, expires: .now + .seconds(30), now: { .now },
            verify: { if failure == "disconnected", presses > 0 { throw Refusal.stopped } },
            read: { dispatched in
                guard dispatched else { return before }
                ticks += 1
                return failure == "unstable" && ticks == 1
                    ? frame(sample, enabled: false, message: message) : before
            }, review: { _ in },
            press: { _ in
                presses += 1
                return failure != "dispatch error"
            })
        #expect(outcome == .unknown)
        #expect(presses == 1)
    }
}

@MainActor @Test func nativeEffectTransportNeverAcceptsOrExportsPrivateContent() throws {
    let window = UUID()
    let snapshot = UUID()
    let ref = UUID()
    func decode(_ input: [String: Any]) throws -> SurfaceWire.Command {
        try SurfaceWire.decode(JSONSerialization.data(withJSONObject: input))
    }
    let effect = ["op": "effect", "window": window.uuidString, "operation": "send"]
    let commit = [
        "op": "commitEffect", "snapshot": snapshot.uuidString, "ref": ref.uuidString, "operation": "send",
    ]
    #expect(try decode(effect) == .effect(window: window, operation: .send))
    #expect(try decode(commit) == .commitEffect(snapshot: snapshot, ref: ref, operation: .send))
    for request in [effect, commit] {
        for key in [
            "approved", "object", "content", "title", "label", "button", "action", "role", "text", "target",
        ] {
            var forged = request
            forged[key] = "forged"
            #expect(throws: (any Error).self) { try decode(forged) }
        }
        for wrong in [nil, "press", "deleteAll", "sendNow"] {
            var forged = request
            forged["operation"] = wrong
            #expect(throws: (any Error).self) { try decode(forged) }
        }
    }
    let offer = NativeEffect.Offer(snapshot: snapshot, ref: ref, operation: "send")
    let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(offer)) as? [String: String]
    #expect(object == ["snapshot": snapshot.uuidString, "ref": ref.uuidString, "operation": "send"])
}
