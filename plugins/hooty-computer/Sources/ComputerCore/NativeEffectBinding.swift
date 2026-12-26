import Foundation

extension NativeEffect {
    /// The button's enabled flag and one *new* acknowledgement are the only
    /// allowed changes. The whole form, including old text, must remain bound.
    struct Frame<Part: Equatable>: Equatable {
        let change: Change
        let parts: [Part]
        let button: Part
        let enabled: Bool
        let feedback: Part?
        let message: String?

        func ready() throws {
            try NativeEffect.validate(change)
            guard enabled, feedback == nil, message == nil, parts.contains(button) else {
                throw Refusal.unsupported
            }
        }
        func confirms(_ old: Self) -> Bool {
            guard let operation = Operation(rawValue: old.change.operation), let feedback, let message,
                !old.parts.contains(feedback), !enabled, old.enabled, old.feedback == nil, old.message == nil,
                parts == old.parts, button == old.button, change == old.change
            else { return false }
            return NativeEffect.meaning(operation).receipts[change.button] == message
        }
    }

    /// Single dispatch boundary. Failed or ambiguous delivery is terminal,
    /// including cancellation or loss of authority while reading the receipt.
    @MainActor static func perform<Part: Equatable>(
        expecting before: Frame<Part>, expires: ContinuousClock.Instant, now: () -> ContinuousClock.Instant,
        verify: () throws -> Void, read: (_ afterDispatch: Bool) throws -> Frame<Part>,
        review: @MainActor (Change) async throws -> Void, press: (Part) -> Bool
    ) async throws -> Feedback {
        func check() throws {
            guard !Task.isCancelled else { throw Refusal.stopped }
            try verify()
            guard now() < expires else { throw Refusal.stale }
        }
        func current() throws -> Frame<Part> {
            try check()
            let frame = try read(false)
            guard frame == before else { throw Refusal.stale }
            try check()
            return frame
        }
        try before.ready()
        let preview = try current()
        try await review(preview.change)
        try await Task.sleep(for: .milliseconds(25))
        let exact = try current()
        guard press(exact.button) else { return .unknown }
        do {
            try await Task.sleep(for: .milliseconds(80))
            try verify()
            let first = try read(true)
            guard first.confirms(before) else { return .unknown }
            try await Task.sleep(for: .milliseconds(120))
            try verify()
            guard try read(true) == first else { return .unknown }
            try verify()
            return .interfaceConfirmed
        } catch { return .unknown }
    }
}
