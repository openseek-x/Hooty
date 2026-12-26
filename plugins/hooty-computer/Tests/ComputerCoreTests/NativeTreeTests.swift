import Foundation
import Testing

@testable import ComputerCore

private typealias Meta = NativeTree.Metadata
private func scan(_ input: [Meta], _ edges: [Int: [Int]]) throws -> NativeTree.Result<Int> {
    try NativeTree.scan(
        0, same: ==, inspect: { input[$0] }, children: { i, _ in edges[i] ?? [] },
        bind: { try NativeTree.fixtureBinding($0, $1, window: "draft-a", paired: true) })
}
private let root = Meta("AXWindow")
private let group = Meta("AXGroup")
private let body = Meta("AXTextField", identifier: "body-draft-a", enabled: true)
private let submit = Meta("AXButton", identifier: "submit-draft-a", enabled: true)
@Test func treeBindsOnlyApprovedControls() throws {
    let result = try scan(
        [
            root, group, body, submit, Meta("AXScrollArea"), Meta("AXTable"), Meta("AXRow"),
            Meta("AXCheckBox", identifier: "PRIVATE", enabled: false),
            Meta("AXButton", identifier: "other", enabled: true),
        ], [0: [1, 4], 1: [2, 3], 4: [5], 5: [6], 6: [7, 8]])
    #expect(result.nodes.map(\.parent) == [-1, 0, 1, 1, 0, 4, 5, 6, 6])
    #expect(result.bindings == [.body: 2, .submit: 3])
    #expect(result.nodes[7].enabled == false)
    let encoded = String(decoding: try JSONEncoder().encode(result.nodes), as: UTF8.self)
    #expect(!encoded.contains("PRIVATE") && !encoded.contains("draft-a"))
}
@Test func treeRejectsUnsafeNodesAndAmbiguity() throws {
    #expect(throws: Refusal.sensitiveField) {
        try scan([root, body, Meta("AXTextField", subrole: "AXSecureTextField")], [0: [1, 2]])
    }
    #expect(throws: Refusal.stale) { try scan([root, body, body], [0: [1, 2]]) }
    for unsafe in [
        Meta("AXSheet"), Meta("AXWebArea"), Meta("AXFoo"), root,
        Meta("AXTextField", identifier: "body-draft-b", enabled: true),
        Meta("AXButton", identifier: "submit-draft-a", enabled: false),
    ] {
        #expect(throws: Refusal.unsupported) { try scan([root, unsafe], [0: [1]]) }
    }
}
@Test func treeRejectsCyclesDepthAndWidth() throws {
    #expect(throws: Refusal.unsupported) { try scan([root, group], [0: [1], 1: [0]]) }
    #expect(throws: Refusal.unsupported) { try scan([root, body], [0: [1, 1]]) }
    #expect(throws: Refusal.unsupported) { try scan([root], [0: Array(1...64)]) }
    let edges = Dictionary(uniqueKeysWithValues: (0..<9).map { ($0, [$0 + 1]) })
    #expect(throws: Refusal.unsupported) { try scan([root] + Array(repeating: group, count: 9), edges) }
}

@Test func windowSetIsDynamicAndUnambiguous() throws {
    func item(_ id: String, _ minimized: Bool = false) throws -> NativeWindow {
        try NativeWindow(target: id, size: CGSize(width: 380, height: 150), minimized: minimized, resizable: true)
    }
    let a = try item("draft-a")
    let b = try item("draft-b", true)
    let allowed: Set<String> = [a.target, b.target]
    #expect(try NativeWindow.inventory([b, a], allowed: allowed) == [a, b])
    #expect(try NativeWindow.inventory([b], allowed: allowed) == [b])
    #expect(throws: Refusal.stale) { try NativeWindow.inventory([a, a], allowed: allowed) }
    #expect(throws: Refusal.stale) { try NativeWindow.inventory([item("other")], allowed: allowed) }
    #expect(throws: Refusal.unsupported) { try b.resized(.wide) }
    #expect(throws: Refusal.noChange) { try a.resized(.compact) }
    #expect(try a.resized(.wide).resized(.compact) == a)
}
