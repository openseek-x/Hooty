import Foundation
import Testing

@testable import ComputerCore

@Test func systemAndAppAreSeparate() throws {
    var auth = Authorization()
    #expect(throws: Refusal.missingSystemPermission) { try auth.require(target(), systemReady: false) }
    #expect(throws: Refusal.needsApplicationGrant) { try auth.require(target(), systemReady: true) }
    try auth.allow(target())
    try auth.require(target(window: "draft-b"), systemReady: true)
    #expect(throws: Refusal.missingSystemPermission) { try auth.require(target(), systemReady: false) }
    #expect(throws: Refusal.outOfScope) { try auth.allow(target("com.apple.Terminal")) }
    auth.revoke(Scope.fixtureID)
    #expect(throws: Refusal.needsApplicationGrant) { try auth.require(target(), systemReady: true) }
}

@Test func exactActionOnce() throws {
    let form = Form(
        target: target(), documentID: "doc", fieldID: "body", text: "你好 🦉",
        submission: Submission(recipient: "test-only", receipt: 0))
    var auth = Authorization()
    try auth.allow(form.target)
    let run = Run(target: form.target)
    let now = ContinuousClock.now
    let review = try auth.requestSubmission(form, run: run, now: now)
    #expect(review.recipient == "test-only")
    #expect(review.body == form.text)
    #expect(throws: Refusal.confirmationExpired) {
        try auth.resolve(review.id, run: Run(target: target()), approve: true, now: now)
    }
    #expect(try auth.resolve(review.id, run: run, approve: true, now: now) == form)
    #expect(throws: Refusal.confirmationExpired) { try auth.resolve(review.id, run: run, approve: true, now: now) }
    let expired = try auth.requestSubmission(form, run: run, now: now)
    #expect(throws: Refusal.confirmationExpired) {
        try auth.resolve(expired.id, run: run, approve: true, now: now + .seconds(60))
    }
    let denied = try auth.requestSubmission(form, run: run, now: now)
    #expect(try auth.resolve(denied.id, run: run, approve: false, now: now) == nil)
    #expect(throws: Refusal.confirmationExpired) { try auth.resolve(denied.id, run: run, approve: true, now: now) }
    let revoked = try auth.requestSubmission(form, run: run, now: now)
    auth.revoke(Scope.fixtureID)
    #expect(throws: Refusal.confirmationExpired) {
        try auth.resolve(revoked.id, run: run, approve: true, now: now)
    }
}
