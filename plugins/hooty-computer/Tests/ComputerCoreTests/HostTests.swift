import Foundation
import Synchronization
import Testing

@testable import ComputerCore

private actor TestDriver: WindowDriver {
    enum Fault { case none, beforeClaim, afterClaim, uncertain, noChange, loseReadback, delayRead }
    private var fault: Fault = .none
    private var resume: CheckedContinuation<Void, Never>?
    private var ready = true
    private var form = draft()
    private(set) var count = 0
    private(set) var reads = 0
    let signal = AsyncStream<Void>.makeStream()

    static func draft(
        _ text: String = "hello", _ destination: String = "local", _ receipt: Int = 0,
        window: WindowTarget = target(), doc: String = "A"
    ) -> Form {
        Form(
            target: window, documentID: doc, fieldID: "body", text: text,
            submission: .init(recipient: destination, receipt: receipt))
    }
    func setForm(_ value: Form) { form = value }
    func setFault(_ value: Fault) { fault = value }
    func removePermission() { ready = false }
    func unblock() {
        resume?.resume()
        resume = nil
    }
    private func pause() async {
        await withCheckedContinuation {
            resume = $0
            signal.continuation.yield(())
        }
    }
    func systemReady() -> Bool { ready }
    func read(_ target: WindowTarget) async throws -> Form {
        reads += 1
        if fault == .delayRead { await pause() }
        if fault == .loseReadback && count > 0 { throw Refusal.unavailable }
        return form
    }
    func perform(_ op: DesktopAction, expecting expected: Form, permit: DispatchPermit) async throws {
        if fault == .beforeClaim { await pause() }
        guard expected == form, ready else { throw Refusal.stale }
        guard permit.claim() else { throw Refusal.stopped }
        count += 1
        if fault == .afterClaim { await pause() }
        if fault == .uncertain { throw Refusal.unavailable }
        if fault == .noChange { return }
        switch op {
        case .resize, .interact: throw Refusal.unsupported
        case .replaceText(let text): form = Self.draft(text)
        case .submit: form = Self.draft(form.text, "local", 1)
        }
    }
}

private func setup() async throws -> (TestDriver, DesktopHost, Run, Snapshot) {
    let driver = TestDriver()
    let host = DesktopHost(driver: driver)
    try await host.allowApp(target())
    let run = try await host.begin(target())
    return (driver, host, run, try await host.observe(run))
}

@Test func authorizationBeforeObservationAndAcrossRuns() async throws {
    let driver = TestDriver()
    let host = DesktopHost(driver: driver)
    await #expect(throws: Refusal.needsApplicationGrant) { try await host.begin(target()) }
    #expect(await driver.reads == 0)
    try await host.allowApp(target())
    let first = try await host.begin(target())
    await #expect(throws: Refusal.busy) { try await host.begin(target()) }
    await host.stop(first)
    let next = try await host.begin(target())
    await #expect(throws: Refusal.stopped) { try await host.observe(first) }
    await host.revokeApp(Scope.fixtureID)
    await #expect(throws: Refusal.stopped) { try await host.observe(next) }
    await #expect(throws: Refusal.needsApplicationGrant) { try await host.begin(target()) }
    #expect(await driver.reads == 0)
}

@Test func verifiedUnicodeAndNoReplay() async throws {
    let (driver, host, run, snapshot) = try await setup()
    let body = "  会议纪要 🦉\n咖啡 e\u{301}  "
    #expect(try await host.replace(body, snapshot: snapshot.id, run: run) == .sent(.matched))
    await #expect(throws: Refusal.stale) { try await host.replace(body, snapshot: snapshot.id, run: run) }
    let result = try await host.observe(run)
    #expect(result.text.utf8.elementsEqual(body.utf8))
    #expect(await driver.count == 1)
}

@Test func sensitiveApprovalChecksAllState() async throws {
    let other = WindowTarget(
        bundleID: Scope.fixtureID, pid: 501, launchedAt: Date(timeIntervalSince1970: 43), windowID: "draft-a")
    for changed in [
        TestDriver.draft("changed"), TestDriver.draft("hello", "other"),
        TestDriver.draft(window: target(window: "draft-b")), TestDriver.draft(doc: "B"),
        TestDriver.draft(window: other),
    ] {
        let (driver, host, run, snapshot) = try await setup()
        let review = try await host.requestSubmission(snapshot: snapshot.id, run: run)
        #expect(await driver.count == 0)
        await driver.setForm(changed)
        await #expect(throws: Refusal.stale) { try await host.decide(review.id, approve: true, run: run) }
        #expect(await driver.count == 0)
    }
}

@Test func approveOnce() async throws {
    let (driver, host, run, snapshot) = try await setup()
    let review = try await host.requestSubmission(snapshot: snapshot.id, run: run)
    #expect(try await host.decide(review.id, approve: true, run: run) == .sent(.matched))
    await #expect(throws: Refusal.confirmationExpired) {
        try await host.decide(review.id, approve: true, run: run)
    }
    #expect(await driver.count == 1)
}

@Test func deadline() async throws {
    let time = Mutex(ContinuousClock.now)
    let driver = TestDriver()
    let host = DesktopHost(driver: driver, now: { time.withLock { $0 } })
    try await host.allowApp(target())
    let run = try await host.begin(target())
    let snapshot = try await host.observe(run)
    time.withLock { $0 += .seconds(31) }
    await #expect(throws: Refusal.stale) { try await host.replace("write", snapshot: snapshot.id, run: run) }
    #expect(await driver.count == 0)
}

@Test func revocationWhileWaitingToWrite() async throws {
    let (driver, host, run, snapshot) = try await setup()
    await driver.setFault(.beforeClaim)
    let pending = Task { try await host.replace("blocked", snapshot: snapshot.id, run: run) }
    var signal = driver.signal.stream.makeAsyncIterator()
    _ = await signal.next()
    await #expect(throws: Refusal.busy) { try await host.replace("race", snapshot: snapshot.id, run: run) }
    await host.revokeApp(Scope.fixtureID)
    await driver.unblock()
    await #expect(throws: Refusal.stopped) { try await pending.value }
    #expect(await driver.count == 0)
}

@Test func takeOverAfterDispatch() async throws {
    let (driver, host, run, snapshot) = try await setup()
    await driver.setFault(.afterClaim)
    let pending = Task { try await host.replace("in flight", snapshot: snapshot.id, run: run) }
    var signal = driver.signal.stream.makeAsyncIterator()
    _ = await signal.next()
    await host.stop(run)
    await #expect(throws: Refusal.busy) { try await host.begin(target()) }
    let readsBefore = await driver.reads
    await driver.unblock()
    #expect(try await pending.value == .sent(.unverified))
    #expect(await driver.reads == readsBefore)
    #expect(await driver.count == 1)
}

@Test func discardLateObservation() async throws {
    let (driver, host, run, _) = try await setup()
    await driver.setFault(.delayRead)
    let pending = Task { try await host.observe(run) }
    var signal = driver.signal.stream.makeAsyncIterator()
    _ = await signal.next()
    await host.stop(run)
    await driver.unblock()
    await #expect(throws: Refusal.stopped) { try await pending.value }
}

@Test func faultsNeverReplay() async throws {
    let cases: [(TestDriver.Fault, Outcome)] = [
        (.noChange, .sent(.mismatch)),
        (.loseReadback, .sent(.unverified)), (.uncertain, .deliveryUnknown),
    ]
    for (fault, outcome) in cases {
        let (driver, host, run, snapshot) = try await setup()
        await driver.setFault(fault)
        #expect(try await host.replace("value", snapshot: snapshot.id, run: run) == outcome)
        await #expect(throws: Refusal.stale) { try await host.replace("value", snapshot: snapshot.id, run: run) }
        #expect(await driver.count == 1)
    }
}

@Test func systemPermissionLost() async throws {
    let (driver, host, run, snapshot) = try await setup()
    await driver.removePermission()
    await #expect(throws: Refusal.missingSystemPermission) {
        try await host.replace("value", snapshot: snapshot.id, run: run)
    }
    #expect(await driver.count == 0)
    await #expect(throws: Refusal.stopped) { try await host.observe(run) }
}

@Test func newObservationInvalidatesApprovalAndOldReferences() async throws {
    let (driver, host, run, original) = try await setup()
    let review = try await host.requestSubmission(snapshot: original.id, run: run)
    let replacement = try await host.observe(run)
    await #expect(throws: Refusal.confirmationExpired) {
        try await host.decide(review.id, approve: true, run: run)
    }
    await #expect(throws: Refusal.stale) {
        try await host.replace("stale", snapshot: original.id, run: run)
    }
    #expect(try await host.replace("fresh", snapshot: replacement.id, run: run) == .sent(.matched))
    #expect(await driver.count == 1)
}

@Test func invalidOrUnchangedInputIsNotSent() async throws {
    let (driver, host, run, _) = try await setup()
    for value in ["", "\u{0}", String(repeating: "字", count: 5_462), "hello"] {
        let snapshot = try await host.observe(run)
        let reason: Refusal = value == "hello" ? .noChange : .invalidText
        await #expect(throws: reason) {
            try await host.replace(value, snapshot: snapshot.id, run: run)
        }
    }
    #expect(await driver.count == 0)
}

@Test func exactFormComparisonUsesBytes() {
    #expect(TestDriver.draft("e\u{301}") != TestDriver.draft("é"))
    #expect(TestDriver.draft("value", "e\u{301}") != TestDriver.draft("value", "é"))
}

@Test func structureChangeInvalidatesPendingOperation() async throws {
    let (driver, host, run, snapshot) = try await setup()
    let f = TestDriver.draft()
    let tree = [NativeNode(parent: -1, role: .window, enabled: nil, ref: nil)]
    await driver.setForm(
        Form(
            target: f.target, documentID: f.documentID, fieldID: f.fieldID, text: f.text, submission: f.submission,
            tree: tree))
    await #expect(throws: Refusal.stale) { try await host.replace("denied", snapshot: snapshot.id, run: run) }
    #expect(await driver.count == 0)
}

@Test func changingAControlInvalidatesApprovalBeforeDispatch() async throws {
    let (driver, host, run, _) = try await setup()
    let f = TestDriver.draft()
    let state = try InteractionState(normal: true, priority: false, checked: false, position: 0)
    func draft(_ value: InteractionState) -> Form {
        Form(
            target: f.target, documentID: f.documentID, fieldID: f.fieldID, text: f.text, submission: f.submission,
            interaction: value)
    }
    await driver.setForm(draft(state))
    let observed = try await host.observe(run)
    let approval = try await host.requestSubmission(snapshot: observed.id, run: run)
    await driver.setForm(draft(try state.applying(.setChecked(true))))
    await #expect(throws: Refusal.stale) { try await host.decide(approval.id, approve: true, run: run) }
    let next = try await host.observe(run)
    await #expect(throws: Refusal.noChange) {
        try await host.interact(.setChecked(true), snapshot: next.id, run: run)
    }
    await #expect(throws: Refusal.stale) { try await host.interact(.scroll(.down), snapshot: next.id, run: run) }
    #expect(await driver.count == 0)
}

@Test func captureConsumesSnapshotEvenOnFailure() async throws {
    let (_, host, run, view) = try await setup()
    await #expect(throws: Refusal.stale) {
        try await host.capture(snapshot: view.id, run: run) { _ in
            Issue.record("no approved geometry")
            throw Refusal.unavailable
        }
    }
    await #expect(throws: Refusal.stale) { try await host.replace("no", snapshot: view.id, run: run) }
}
