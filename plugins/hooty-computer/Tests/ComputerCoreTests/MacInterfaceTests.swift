import Foundation
import Testing

@testable import ComputerCore

@Test func interfaceSourceIsNotAnAppPickerOrExecutablePathAPI() throws {
    for raw in [
        "https://example.com/One.app", "file://other/One.app", "file:///Volumes/Drive/One.app",
        "file:///other/One.app/Contents/Test.app", "file:///usr/bin/true", "file:///Applications/Chromium.app",
        "file:///Applications/Hooty.app", "file:///Applications/SecurityAgent.app",
    ] {
        #expect(!MacInterface.admissibleLocation(URL(string: raw)!))
    }
    for root in ["/Applications/", "/System/Applications/", "/Users/example/Applications/", "/Tools/"] {
        #expect(MacInterface.admissibleLocation(URL(fileURLWithPath: root + "Example.app", isDirectory: true)))
    }
    for intent in MacInterface.Intent.allCases {
        let result = try MacInterface.resolve(for: intent) { type in
            #expect(type == intent.content)
            return []
        }
        #expect(result.isEmpty)
    }
}
@Test func documentMetadataExcludesWebHandlersAndHiddenProcesses() {
    let name = "Example " + UUID().uuidString
    let template: [String: Any] = [
        "CFBundleName": name, "CFBundleExecutable": "Example", "CFBundlePackageType": "APPL",
        "CFBundleDocumentTypes": [["CFBundleTypeRole": "Editor"]],
    ]
    func eligible(_ changes: [String: Any], _ id: String = "org.example.editor") -> Bool {
        MacInterface.eligible(template.merging(changes) { _, new in new }, name: name, identifier: id)
    }
    #expect(eligible([:]))
    for id in [
        "com.hooty.app.dev", "local.hooty.NativePilot", "com.apple.systempreferences", "com.apple.Safari",
        "org.chromium.desktop",
    ] {
        #expect(!eligible([:], id))
    }
    for changes: [String: Any] in [
        ["CFBundleName": "Lookalike"], ["CFBundleExecutable": "../Helper"], ["CFBundleDocumentTypes": []],
        ["LSBackgroundOnly": true], ["LSUIElement": true], ["CFBundleURLTypes": "bad"], ["NSExtension": [:]],
        ["CFBundleURLTypes": [["CFBundleURLSchemes": ["other", "HTTPS"]]]],
    ] {
        #expect(!eligible(changes))
    }
}
@Test func taskBasedResolutionRechecksSignedEditorMetadataOnly() throws {
    // Only the system test target already used by MacCatalogTests. No launch,
    // no profiles or documents, and no installed application enumeration.
    let one = URL(fileURLWithPath: "/System/Applications/TextEdit.app", isDirectory: true)
    let results = try MacInterface.resolve(for: .text) { _ in [one, one] }
    #expect(results.count == 1)
    let candidate = try #require(results.first)
    #expect(candidate.name == "TextEdit")
    try candidate.revalidate()
    #expect(throws: Refusal.outOfScope) { try Scope.check(target("com.apple.TextEdit")) }
}
