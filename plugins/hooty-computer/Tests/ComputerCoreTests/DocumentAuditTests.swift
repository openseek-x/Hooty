import ApplicationServices
import Foundation
import Testing

@testable import ComputerCore

@Test @MainActor func diagnosticNeverDisclosesUntrustedRoleOrNativeValue() throws {
    let tracer = DocumentAudit()
    tracer.begin("not.a.role/PRIVATE_TEXT", parent: -1)
    tracer.subrole("PRIVATE_ALIAS")
    tracer.metadata(["PRIVATE_NAME"])
    tracer.last(.childrenCount)
    _ = tracer.result(.attributeUnsupported)
    let bytes = try JSONEncoder().encode(tracer.report(.documentChildren))
    let raw = String(decoding: bytes, as: UTF8.self)
    #expect(!raw.contains("PRIVATE"))
    #expect(raw.contains("other"))
    #expect(raw.contains("attributeUnsupported"))
    #expect(raw.contains("documentChildren"))
}
@Test @MainActor func diagnosticReadBoundaryExcludesBodyAndWindowTitle() {
    for key in [
        kAXValueAttribute, kAXSelectedTextAttribute, kAXTitleAttribute, kAXFilenameAttribute, kAXURLAttribute,
        kAXIdentifierAttribute, kAXHelpAttribute,
    ] {
        #expect(!DocumentAudit.readable.contains(key))
    }
    #expect(DocumentAudit.readable.contains(kAXDocumentAttribute))
    #expect(DocumentAudit.readable.contains(kAXNumberOfCharactersAttribute))
}

@Test func singleWindowNeverSelectsFromMultipleOrMinimizedWindows() throws {
    let one = Surface.Window(ref: UUID(), width: 300, height: 150, minimized: false)
    let hidden = Surface.Window(ref: UUID(), width: 300, height: 150, minimized: true)
    #expect(throws: DocumentGate.noWindow) { try DocumentGate.single([]) }
    #expect(throws: DocumentGate.severalWindows) { try DocumentGate.single([hidden, one]) }
    #expect(throws: DocumentGate.minimizedWindow) { try DocumentGate.single([hidden]) }
    #expect(try DocumentGate.single([one]).ref == one.ref)
    let names = Set(DocumentGate.allCases.map(\.rawValue))
    #expect(
        names == [
            "noWindow", "severalWindows", "minimizedWindow", "elementOwner", "editorOwner", "zoomOwner",
            "attributeDenied",
        ])
}
