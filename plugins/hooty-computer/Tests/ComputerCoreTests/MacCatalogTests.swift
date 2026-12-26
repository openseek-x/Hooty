import Foundation
import Testing

@testable import ComputerCore

@Test func catalogIsClosedAndDoesNotExtendFixtureScope() throws {
    #expect(MacApp.allCases.filter(\.launchable) == [.boopLab])
    for raw in [
        "com.apple.TextEdit", "com.apple.Safari", "hooty.browser", "com.apple.systempreferences", "pilot", "notes",
        "Boop", "../Boop.app", "file:///tmp", "boop-lab\n",
    ] {
        #expect(MacApp(rawValue: raw) == nil)
    }
    for id in MacApp.allCases {
        #expect(throws: Refusal.outOfScope) { try Scope.check(target(id.identifier)) }
    }
    for bad in [
        nil, "", "foo", String(repeating: "f", count: 39), String(repeating: "x", count: 40), "a\" or true",
    ] as [String?] {
        #expect(throws: Refusal.outOfScope) { try MacApp.boopLab.requirement(bad) }
    }
    #expect(throws: Refusal.outOfScope) { try MacCatalog.discover(.boopLab) }
}
@Test func catalogDeniesAliasDuplicateAndForgedBundle() throws {
    let fm = FileManager.default
    let base = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(
        UUID().uuidString)
    defer { try? fm.removeItem(at: base) }
    let one = base.appendingPathComponent("Boop.app")
    let other = base.appendingPathComponent("other.app")
    let alias = base.appendingPathComponent("alias.app")
    #expect(throws: MacCatalog.Failure.missing) { try MacCatalog.one([one]) }
    for dir in [one, other] { try fm.createDirectory(at: dir, withIntermediateDirectories: true) }
    #expect(throws: MacCatalog.Failure.ambiguous) { try MacCatalog.one([one, other]) }
    try fm.createSymbolicLink(at: alias, withDestinationURL: one)
    #expect(throws: MacCatalog.Failure.invalid) { try MacCatalog.one([alias]) }
    #expect(try MacCatalog.one([one]) == one)
    let macOS = one.appendingPathComponent("Contents/MacOS")
    try fm.createDirectory(at: macOS, withIntermediateDirectories: true)
    try fm.copyItem(at: URL(fileURLWithPath: "/usr/bin/true"), to: macOS.appendingPathComponent("Boop"))
    #expect(throws: MacCatalog.Failure.invalid) { try MacCatalog.check(.boop, at: one, pin: nil) }
}
@Test func appleSignedCatalogEntryIsOnlyMetadata() throws {
    let identity = try MacCatalog.discover(.textedit)
    #expect(identity.app == .textedit && !identity.app.launchable)
    #expect(throws: MacCatalog.Failure.invalid) { try MacCatalog.check(.boop, at: identity.bundle, pin: nil) }
    #expect(throws: Refusal.stale) { try MacCatalog.validateProcess(identity, pid: getpid()) }
}
