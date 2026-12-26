import Foundation

public struct Snapshot: Sendable {
    public let id: UUID
    public let text: String
    public let canSubmit: Bool
    public let receipt: Int?
    public let tree: [NativeNode]
    public let window: NativeWindow?
    public let interaction: InteractionState?
}

public enum Effect: Equatable, Sendable {
    case matched, mismatch, unverified
}

/// A thrown Refusal means no dispatch. Never turn unknown delivery into a retry.
public enum Outcome: Equatable, Sendable {
    case declined
    case sent(Effect)
    case deliveryUnknown
}

/// One instance for the local device. Calls from the agent are restricted to
/// observe/replace/requestSubmission. All other methods belong to the host.
public actor DesktopHost {
    private struct Observation {
        let id = UUID()
        let form: Form
        let expires: ContinuousClock.Instant
    }

    private let driver: any WindowDriver
    private let now: @Sendable () -> ContinuousClock.Instant
    private var auth = Authorization()
    private var active: Run?
    private var latest: Observation?
    private var busy = false
    private var pendingPermit: DispatchPermit?

    public init(driver: any WindowDriver, now: @escaping @Sendable () -> ContinuousClock.Instant = { .now }) {
        self.driver = driver
        self.now = now
    }

    public func allowApp(_ target: WindowTarget) throws { try auth.allow(target) }
    public func revokeApp(_ bundle: String) {
        auth.revoke(bundle)
        if let run = active, run.target.bundleID == bundle { stop(run) }
    }

    public func begin(_ target: WindowTarget) async throws -> Run {
        try Scope.check(target)
        guard !busy, active == nil else { throw Refusal.busy }
        busy = true
        defer { busy = false }
        let ready = await driver.systemReady()
        try Task.checkCancellation()
        try auth.require(target, systemReady: ready)
        let run = Run(target: target)
        active = run
        return run
    }

    /// Stop/revoke bypass the busy flag. Keep the device busy until in-flight work drains.
    public func stop(_ run: Run) {
        guard run == active else { return }
        pendingPermit?.revoke()
        latest = nil
        auth.clearReview()
        active = nil
    }

    public func observe(_ run: Run) async throws -> Snapshot {
        try enter(run)
        defer { busy = false }
        latest = nil
        auth.clearReview()
        try await check(run)
        let form = try await driver.read(run.target)
        try await check(run)
        guard form.target == run.target else { throw Refusal.stale }
        guard !form.documentID.isEmpty, !form.fieldID.isEmpty,
            form.text.utf8.count <= 16_384
        else { throw Refusal.unsupported }
        let observed = Observation(form: form, expires: now() + .seconds(30))
        latest = observed
        return Snapshot(
            id: observed.id, text: form.text, canSubmit: form.submission != nil, receipt: form.submission?.receipt,
            tree: form.tree, window: form.window, interaction: form.interaction)
    }

    // The capture task receives only the exact reviewed form, never a PID or URL
    // from the client. A capture consumes the observation even when it fails.
    public func capture(snapshot: UUID, run: Run, acquire: @Sendable (Form) async throws -> WindowFrame)
        async throws -> WindowFrame
    {
        try enter(run)
        defer { busy = false }
        let observation = try consume(snapshot)
        let expected = observation.form
        try await check(run)
        guard let window = expected.window, !window.minimized, window.target == run.target.windowID,
            expected.target == run.target, try await driver.read(run.target) == expected
        else { throw Refusal.stale }
        try await check(run)
        guard now() < observation.expires else { throw Refusal.stale }
        let frame = try await acquire(expected)
        try await check(run)
        guard try await driver.read(run.target) == expected, frame.target == window.target,
            frame.width == window.width, frame.height == window.height
        else { throw Refusal.stale }
        try await check(run)
        guard now() < observation.expires else { throw Refusal.stale }
        return frame
    }

    public func replace(_ text: String, snapshot: UUID, run: Run) async throws -> Outcome {
        try enter(run)
        defer { busy = false }
        let observed = try consume(snapshot)
        guard !text.isEmpty, text.utf8.count <= 16_384, !text.utf8.contains(0) else { throw Refusal.invalidText }
        guard !observed.form.text.utf8.elementsEqual(text.utf8) else { throw Refusal.noChange }
        return try await execute(.replaceText(text), run: run, form: observed.form, expires: observed.expires)
    }

    public func interact(_ action: Interaction, snapshot: UUID, run: Run) async throws -> Outcome {
        try enter(run)
        defer { busy = false }
        let observed = try consume(snapshot)
        guard let state = observed.form.interaction else { throw Refusal.unsupported }
        _ = try state.applying(action)
        return try await execute(.interact(action), run: run, form: observed.form, expires: observed.expires)
    }

    public func resize(_ preset: WindowPreset, snapshot: UUID, run: Run) async throws -> Outcome {
        try enter(run)
        defer { busy = false }
        let observed = try consume(snapshot)
        guard let info = observed.form.window, info.target == run.target.windowID else {
            throw Refusal.unsupported
        }
        _ = try info.resized(preset)
        return try await execute(.resize(preset), run: run, form: observed.form, expires: observed.expires)
    }

    public func requestSubmission(snapshot: UUID, run: Run) async throws -> Review {
        try enter(run)
        defer { busy = false }
        try await check(run)
        let observed = try consume(snapshot)
        return try auth.requestSubmission(observed.form, run: run, now: now())
    }

    public func decide(_ id: UUID, approve: Bool, run: Run) async throws -> Outcome {
        try enter(run)
        defer { busy = false }
        guard let form = try auth.resolve(id, run: run, approve: approve, now: now()) else { return .declined }
        return try await execute(.submit, run: run, form: form, expires: now() + .seconds(5))
    }

    private func enter(_ run: Run) throws {
        guard active == run else { throw Refusal.stopped }
        guard !busy else { throw Refusal.busy }
        busy = true
    }

    private func check(_ run: Run) async throws {
        guard active == run else { throw Refusal.stopped }
        let ready = await driver.systemReady()
        guard active == run, !Task.isCancelled else { throw Refusal.stopped }
        if !ready { stop(run) }
        try auth.require(run.target, systemReady: ready)
    }

    private func consume(_ id: UUID) throws -> Observation {
        guard let value = latest, value.id == id else { throw Refusal.stale }
        latest = nil
        guard now() < value.expires else { throw Refusal.stale }
        return value
    }

    private func execute(_ op: DesktopAction, run: Run, form: Form, expires: ContinuousClock.Instant) async throws
        -> Outcome
    {
        try await check(run)
        guard form.target == run.target, try await driver.read(run.target) == form else { throw Refusal.stale }
        try await check(run)
        guard now() < expires else { throw Refusal.stale }
        let permit = DispatchPermit(expires: expires, now: now)
        pendingPermit = permit
        defer {
            permit.revoke()
            pendingPermit = nil
        }
        do {
            try await driver.perform(op, expecting: form, permit: permit)
        } catch {
            if permit.claimed { return .deliveryUnknown }
            throw (error as? Refusal) ?? Refusal.unavailable
        }
        guard permit.claimed else { throw Refusal.unavailable }
        do {
            try await check(run)
            let after = try await driver.read(run.target)
            try await check(run)
            guard after.target == form.target, after.documentID == form.documentID,
                after.fieldID == form.fieldID, after.tree == form.tree
            else { return .sent(.unverified) }
            switch op {
            case .interact(let action):
                guard let state = form.interaction, after.interaction == (try state.applying(action)),
                    after.window == form.window, after.submission == form.submission,
                    after.text.utf8.elementsEqual(form.text.utf8)
                else { return .sent(.unverified) }
                return .sent(.matched)
            case .resize(let preset):
                guard after.interaction == form.interaction, let window = form.window,
                    after.window == (try window.resized(preset)),
                    after.text.utf8.elementsEqual(form.text.utf8), after.submission == form.submission
                else { return .sent(.unverified) }
                return .sent(.matched)
            case .replaceText(let value):
                guard after.interaction == form.interaction, after.window == form.window,
                    after.submission == form.submission
                else {
                    return .sent(.unverified)
                }
                return .sent(after.text.utf8.elementsEqual(value.utf8) ? .matched : .mismatch)
            case .submit:
                guard after.interaction == form.interaction, after.window == form.window,
                    let before = form.submission, let receipt = after.submission,
                    receipt.recipient.utf8.elementsEqual(before.recipient.utf8),
                    after.text.utf8.elementsEqual(form.text.utf8)
                else { return .sent(.unverified) }
                return .sent(receipt.receipt == before.receipt + 1 ? .matched : .unverified)
            }
        } catch {
            return .sent(.unverified)
        }
    }
}
