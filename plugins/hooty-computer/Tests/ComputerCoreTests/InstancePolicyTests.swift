import Foundation
import Testing

@testable import ComputerCore

@Test func connectOnlyToUniqueAndUnchangedInstance() throws {
    let now = Date()
    let item = InstancePolicy(pid: 23, launched: now)
    #expect(try InstancePolicy.choose([], launchable: true) == nil)
    #expect(try InstancePolicy.choose([item], launchable: false) == item)
    #expect(throws: Refusal.stale) { try InstancePolicy.choose([item, item], launchable: true) }
    #expect(throws: Refusal.stale) { try InstancePolicy.choose([], launchable: false) }
    #expect(throws: Refusal.stale) { try InstancePolicy.choose([], launchable: true, expecting: item) }
    #expect(throws: Refusal.stale) {
        try InstancePolicy.choose(
            [.init(pid: 23, launched: now.addingTimeInterval(1))], launchable: true, expecting: item)
    }
    #expect(throws: Refusal.stale) {
        try InstancePolicy.choose([.init(pid: 24, launched: now)], launchable: false, expecting: item)
    }
}
@Test func metadataIsFilteredBeforeVerificationAndBindsAnOpaqueIdentity() throws {
    let one = URL(fileURLWithPath: "/System/Applications/TextEdit.app", isDirectory: true)
    let normal = try #require(MacInterface.resolve(for: .text, query: "TextEdit") { _ in [one] }.first)
    let connected = try #require(MacInterface.resolve(for: .named, query: "textedit") { _ in [one] }.first)
    #expect(normal.identity.count == 64 && normal.identity == connected.identity)
    #expect(normal.launchable && connected.launchable)
    #expect(try MacInterface.resolve(for: .text, query: "Unrelated") { _ in [one] }.isEmpty)
    for unsafe in [
        "/bin/true", "\u{202e}Editor", "Hooty", "Safari", "Terminal", "System Settings", "1Password",
        "com.apple.TextEdit",
    ] {
        #expect(throws: Refusal.outOfScope) {
            try MacInterface.resolve(for: .text, query: unsafe) { _ in
                Issue.record("unexpected metadata lookup")
                return []
            }
        }
    }
    #expect(throws: MacCatalog.Failure.ambiguous) {
        try MacInterface.resolve(for: .text) { _ in Array(repeating: one, count: 33) }
    }
}

@MainActor @Test func launchServicesMetadataForSystemEditorOnly() throws {
    let found = try MacInterface.discover(for: .text, query: "TextEdit")
    #expect(found.count == 1)
    let pin = try #require(found.first)
    #expect(pin.applicationID == "com.apple.TextEdit")
    try pin.revalidate()
    #expect(throws: Refusal.outOfScope) { try MacInterface.discover(for: .named) }
}

@Test func namedLookupIsExactMetadataOnlyAndNeverAnArbitraryPath() throws {
    let roots = FileManager.default.urls(for: .applicationDirectory, in: .systemDomainMask).filter {
        $0.path == "/System/Applications"
    }
    let match = try MacInterface.namedBundles("TextEdit", in: roots)
    #expect(match.map(\.lastPathComponent) == ["TextEdit.app"])
    let item = try #require(MacInterface.resolve(for: .named, query: "TextEdit") { _ in match }.first)
    #expect(item.launchable && item.applicationID == "com.apple.TextEdit")
    #expect(!MacInterface.mayLaunch([:]))
    #expect(!MacInterface.mayLaunch(["CFBundleDocumentTypes": [["CFBundleTypeRole": "Viewer"]]]))
    #expect(MacInterface.mayLaunch(["LSApplicationCategoryType": "public.app-category.productivity"]))
    for bad in [
        "com.apple.TextEdit", "/bin/sh", "../TextEdit", "SecurityAgent", "System Settings", "Hooty", "Safari",
        "Terminal", "App.app",
    ] {
        #expect(throws: Refusal.outOfScope) { try MacInterface.namedBundles(bad, in: roots) }
    }
}
