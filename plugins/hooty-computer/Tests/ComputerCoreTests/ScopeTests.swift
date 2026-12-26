import Foundation
import Testing

@testable import ComputerCore

func target(_ bundle: String = Scope.fixtureID, window: String = "draft-a", pid: Int32 = 501) -> WindowTarget {
    .init(bundleID: bundle, pid: pid, launchedAt: Date(timeIntervalSince1970: 42), windowID: window)
}

@Test func denyByDefault() throws {
    try Scope.check(target())
    for bundle in [
        "", "com.apple.Safari", "com.google.Chrome", "org.chromium.Chromium",
        "com.apple.Terminal", "hooty", "local.hooty.ComputerFixture.other",
    ] {
        #expect(throws: Refusal.outOfScope) { try Scope.check(target(bundle)) }
    }
    #expect(throws: Refusal.outOfScope) { try Scope.check(target(window: "permission")) }
    #expect(throws: Refusal.outOfScope) { try Scope.check(target(pid: 0)) }
}

@Test func permitIsOneShot() {
    let permit = DispatchPermit()
    #expect(permit.claim())
    #expect(!permit.claim())
    let another = DispatchPermit()
    another.revoke()
    #expect(!another.claim())
}
