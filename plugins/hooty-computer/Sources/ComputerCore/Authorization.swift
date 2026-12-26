import Foundation

/// Not a public initializer: only a trusted host creates execution handles.
/// Neither a conversation id nor a window reference is an application grant.
public struct Run: Equatable, Sendable {
    let id = UUID()
    let target: WindowTarget
}

/// For the signed-in owner UI only. Never put the preview into telemetry or a tool response.
public struct Review: Sendable {
    public let id: UUID
    public let app: String
    public let recipient: String
    public let body: String
}

struct Authorization {
    private struct Pending {
        let id: UUID
        let run: Run
        let form: Form
        let deadline: ContinuousClock.Instant
    }

    // One local owner per host. No global or persistent grants in the test build.
    private var allowed: Set<String> = []
    private var pending: Pending?

    mutating func allow(_ target: WindowTarget) throws {
        try Scope.check(target)
        allowed.insert(target.bundleID)
    }

    mutating func revoke(_ bundle: String) {
        allowed.remove(bundle)
        if pending?.run.target.bundleID == bundle { pending = nil }
    }

    func require(_ target: WindowTarget, systemReady: Bool) throws {
        try Scope.check(target)
        guard systemReady else { throw Refusal.missingSystemPermission }
        guard allowed.contains(target.bundleID) else { throw Refusal.needsApplicationGrant }
    }

    mutating func clearReview() { pending = nil }

    mutating func requestSubmission(_ form: Form, run: Run, now: ContinuousClock.Instant) throws -> Review {
        guard run.target == form.target, let submission = form.submission,
            !submission.recipient.isEmpty, submission.receipt >= 0, submission.receipt < Int.max,
            !form.text.isEmpty
        else { throw Refusal.unsupported }
        let id = UUID()
        pending = Pending(id: id, run: run, form: form, deadline: now + .seconds(60))
        return Review(id: id, app: run.target.bundleID, recipient: submission.recipient, body: form.text)
    }

    /// No new arguments from the model between preview and owner approval.
    mutating func resolve(_ id: UUID, run: Run, approve: Bool, now: ContinuousClock.Instant) throws -> Form? {
        guard let item = pending, item.id == id, item.run == run else { throw Refusal.confirmationExpired }
        pending = nil
        guard now < item.deadline else { throw Refusal.confirmationExpired }
        return approve ? item.form : nil
    }
}
