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
