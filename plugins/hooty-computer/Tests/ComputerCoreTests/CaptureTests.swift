import AppKit
import Foundation
import Testing

@testable import ComputerCore

@MainActor @Test func unsafeOrAmbiguousNeverCaptures() async throws {
    let id = CaptureIdentity(pid: 10, windowNumber: 32, revision: UUID())
    for risk: CaptureRisk in [.secureField, .modal, .incomplete, .unrecognized] {
        let guardrail = CaptureGuard(pinned: id)
        do {
            _ = try await guardrail.capture(
                inspect: { (id, risk) },
                acquire: {
                    Issue.record("should not have requested pixels")
                    return 1
                })
            Issue.record("released an unsafe image")
        } catch Refusal.unsupported {}
    }
}

@MainActor @Test func postCaptureChangesDiscardImages() async throws {
    let id = CaptureIdentity(pid: 10, windowNumber: 32, revision: UUID())
    let cases: [(CaptureIdentity, CaptureRisk)] = [
        (.init(pid: 11, windowNumber: 32, revision: id.revision), .reviewedFixture),
        (.init(pid: 10, windowNumber: 31, revision: id.revision), .reviewedFixture),
        (.init(pid: 10, windowNumber: 32, revision: UUID()), .reviewedFixture),
        (id, .secureField), (id, .incomplete),
    ]
    for changed in cases {
        let guardrail = CaptureGuard(pinned: id)
        var calls = 0
        do {
            _ = try await guardrail.capture(
                inspect: {
                    calls += 1
                    return calls == 1 ? (id, .reviewedFixture) : changed
                }, acquire: { 1 })
            Issue.record("released a stale image")
        } catch Refusal.unsupported {} catch Refusal.stale {}
        #expect(calls == 2)
    }
}

@MainActor @Test func noCaptureAfterTakeoverOrReplay() async throws {
    let id = CaptureIdentity(pid: 10, windowNumber: 32, revision: UUID())
    let guardrail = CaptureGuard(pinned: id)
    var inspections = 0
    do {
        _ = try await guardrail.capture(
            inspect: {
                inspections += 1
                return (id, .reviewedFixture)
            },
            acquire: {
                guardrail.revoke()
                return 1
            })
        Issue.record("returned image after takeover")
    } catch Refusal.stopped {}
    #expect(inspections == 1)
    let fresh = CaptureGuard(pinned: id)
    let frame = try await fresh.capture(inspect: { (id, .reviewedFixture) }, acquire: { 42 })
    #expect(frame == 42)
    do {
        _ = try await fresh.capture(inspect: { (id, .reviewedFixture) }, acquire: { 43 })
        Issue.record("replayed permit")
    } catch Refusal.stale {}
}

@Test func frameCoordinatesAndRejection() throws {
    let size = CGSize(width: 380, height: 254)
    let rect = FrameBox.topLeft(CGRect(x: 16, y: 44, width: 348, height: 25), height: size.height)
    #expect(rect == CGRect(x: 16, y: 185, width: 348, height: 25))
    let boxes = try NativeNode.Binding.allCases.enumerated().map { i, b in
        try FrameBox(b, topLeft: CGRect(x: i * 40, y: 5, width: 34, height: 14), window: size)
    }
    try WindowFrame.validate(boxes, size: size)
    #expect(throws: Refusal.stale) { try WindowFrame.validate(Array(boxes.dropFirst()), size: size) }
    var overlap = boxes
    overlap[1] = try FrameBox(.submit, topLeft: boxes[0].rect, window: size)
    #expect(throws: Refusal.stale) { try WindowFrame.validate(overlap, size: size) }
    #expect(throws: Refusal.unsupported) {
        try FrameBox(.body, topLeft: CGRect(x: -2, y: 0, width: 40, height: 24), window: size)
    }
    let frame = WindowFrame(target: "draft-a", width: 380, height: 254, boxes: boxes, png: Data([1]))
    let info = try NativeWindow(target: "draft-a", size: size, minimized: false, resizable: true)
    var positions = Dictionary(uniqueKeysWithValues: boxes.map { ($0.ref, $0.rect) })
    try frame.verify(window: info, ax: positions)
    positions["flag"] = boxes[0].rect
    #expect(throws: Refusal.stale) { try frame.verify(window: info, ax: positions) }
}

@MainActor @Test func rawPixelsOutsideApprovedControlsNeverLeave() throws {
    let size = CGSize(width: 260, height: 80)
    let boxes = try NativeNode.Binding.allCases.enumerated().map { i, b in
        try FrameBox(b, topLeft: CGRect(x: 4 + i * 40, y: 7, width: 32, height: 16), window: size)
    }
    let ctx = try #require(
        CGContext(
            data: nil, width: 260, height: 80, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    ctx.setFillColor(red: 1, green: 0, blue: 1, alpha: 1)
    ctx.fill(CGRect(origin: .zero, size: size))
    ctx.setFillColor(red: 0, green: 1, blue: 0, alpha: 1)
    for box in boxes where !box.masked { ctx.fill(FrameBox.topLeft(box.rect, height: size.height)) }
    let result = try WindowFrame.redact(#require(ctx.makeImage()), target: "draft-a", boxes: boxes)
    let image = try #require(NSBitmapImageRep(data: result.png))
    #expect(image.pixelsWide == 260 && image.pixelsHigh == 80)
    for y in 0..<80 {
        for x in 0..<260 {
            let pixel = try #require(image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
            let allowed = boxes.contains { !$0.masked && $0.rect.contains(CGPoint(x: x, y: y)) }
            let green = pixel.greenComponent > pixel.redComponent + 0.4
            if allowed != green || pixel.redComponent > pixel.greenComponent + 0.4 {
                Issue.record("mask outside region or shifted")
                return
            }
        }
    }
}
