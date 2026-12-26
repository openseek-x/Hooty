import AppKit
import Foundation
import Testing

@testable import ComputerCore

private func initial() throws -> InteractionState {
    try InteractionState(normal: true, priority: false, checked: false, position: 0)
}
@Test func exactSelectionAndExplicitCheckState() throws {
    let before = try initial()
    #expect(throws: Refusal.noChange) { try before.applying(.select(.normal)) }
    #expect(throws: Refusal.noChange) { try before.applying(.setChecked(false)) }
    let after = try before.applying(.select(.priority)).applying(.setChecked(true))
    #expect(after.checked && after.selection == .priority && after.page == 0)
    #expect(try after.applying(.select(.normal)).applying(.setChecked(false)) == before)
}
@Test func pageEdgesAndMixedControlValuesRefused() throws {
    var state = try initial()
    #expect(throws: Refusal.noChange) { try state.applying(.scroll(.up)) }
    for i in 1...4 {
        state = try state.applying(.scroll(.down))
        #expect(state.page == i)
    }
    #expect(throws: Refusal.noChange) { try state.applying(.scroll(.down)) }
    for _ in 1...4 { state = try state.applying(.scroll(.up)) }
    #expect(try state == initial())
    for bad in [Double.nan, -1.0, 0.2, 1.1, Double.infinity] {
        #expect(throws: Refusal.stale) {
            try InteractionState(normal: true, priority: false, checked: true, position: bad)
        }
    }
    for value in [true, false] {
        #expect(throws: Refusal.stale) {
            try InteractionState(normal: value, priority: value, checked: false, position: 0)
        }
    }
}
@Test func onlyWindowBoundSemanticControlsAreWritable() throws {
    for ref in NativeNode.Binding.allCases {
        let name = ref.rawValue + "-draft-a"
        #expect(try NativeTree.fixtureBinding(ref.role, name, window: "draft-a", paired: true) == ref)
        #expect(throws: Refusal.unsupported) {
            try NativeTree.fixtureBinding(.label, name, window: "draft-a", paired: true)
        }
        if ref != .body {
            #expect(try NativeTree.fixtureBinding(ref.role, name, window: "draft-b", paired: true) == nil)
        }
    }
}

@MainActor @Test func appKitActualClipViewAndButtons() throws {
    _ = NSApplication.shared.setActivationPolicy(.prohibited)
    let panel = InteractionPanel(windowID: "draft-a")
    let viewport = try #require(panel.subviews.compactMap { $0 as? NSScrollView }.first)
    let start = try panel.state()
    #expect(start.page == 0 && !start.checked && start.selection == .normal)
    try panel.act(.select(.priority))
    try panel.act(.setChecked(true))
    #expect(panel.priority.state == .on && panel.normal.state == .off && panel.flag.state == .on)
    #expect(throws: Refusal.noChange) { try panel.act(.setChecked(true)) }
    for i in 1...4 {
        try panel.act(.scroll(.down))
        #expect(try panel.state().page == i)
        #expect(viewport.documentVisibleRect.minY == CGFloat(90 * i))
        #expect((panel.pages.accessibilityValue() as? NSNumber)?.doubleValue == Double(i) / 4)
    }
    #expect(!panel.pages.accessibilityPerformIncrement())
    for _ in 1...4 { try panel.act(.scroll(.up)) }
    try panel.act(.select(.normal))
    try panel.act(.setChecked(false))
    #expect(try panel.state() == start)
    viewport.contentView.scroll(to: NSPoint(x: 0, y: 42))
    #expect(throws: Refusal.stale) { try panel.state() }
}
