import Foundation
import Testing

@testable import ComputerCore

@Test func noImplicitSystemOrApplicationGrant() {
    #expect(NativePreflight.check(systemReady: false, nativeHost: true) == .missingSystemPermission)
    #expect(NativePreflight.check(systemReady: true, nativeHost: false) == .nativeHostRequired)
    #expect(NativePreflight.check(systemReady: true, nativeHost: true) == .appGrantRequired)
}

@Test func exactWindowNoTitleOrFirstWindowFallback() throws {
    let t = target()
    #expect(try NativePreflight.windowIndex(for: t, identifiers: ["draft-b", "draft-a"]) == 1)
    #expect(try NativePreflight.windowIndex(for: t, identifiers: ["draft-a", "draft-b"]) == 0)
    for ids: [String?] in [[], ["draft-b"], ["draft-a", "draft-a"], ["同名窗口", "同名窗口"]] {
        #expect(throws: Refusal.stale) { try NativePreflight.windowIndex(for: t, identifiers: ids) }
    }
    for ids: [String?] in [[nil, "draft-a"], ["", "draft-a"], ["1", "2", "3", "4", "draft-a"]] {
        #expect(throws: Refusal.unavailable) { try NativePreflight.windowIndex(for: t, identifiers: ids) }
    }
    #expect(throws: Refusal.outOfScope) {
        try NativePreflight.windowIndex(for: target("com.apple.Safari"), identifiers: ["draft-a"])
    }
}

@Test func sameNameDifferentInstanceFailsClosed() throws {
    let t = target()
    let app = URL(fileURLWithPath: "/test/ComputerFixture.app")
    func instance(_ pid: Int32 = 501, _ base: URL? = nil, _ executable: String = "ComputerFixture")
        -> NativePreflight.Instance
    {
        NativePreflight.Instance(
            bundleID: t.bundleID, pid: pid, launchedAt: t.launchedAt, bundleURL: base ?? app,
            executableURL: app.appendingPathComponent("Contents/MacOS/" + executable))
    }
    try NativePreflight.validate(t, expectedBundle: app, actual: instance())
    for candidate in [
        instance(502), instance(501, URL(fileURLWithPath: "/other/ComputerFixture.app")),
        instance(501, nil, "other"), nil,
    ] {
        #expect(throws: Refusal.stale) { try NativePreflight.validate(t, expectedBundle: app, actual: candidate) }
    }
}

@Test func receiptOnlyAcceptsAnExactOfflineButton() throws {
    for count in [0, 1, 32, 9999] {
        #expect(try ReceiptButton.parse(ReceiptButton.label(count)) == count)
    }
    for bad in ["发送 · 0", "模拟提交 · -1", "模拟提交 · 01", "模拟提交 · 3 ", "模拟提交 · 3\u{202e}", "Submit"] {
        #expect(throws: Refusal.unsupported) { try ReceiptButton.parse(bad) }
    }
}
