import Foundation
import MachO.dyld.utils
import Testing

@testable import ComputerCore

@Test func sliceSetIsOrderIndependentButEveryHashAffectsConsent() throws {
    let a = Data(repeating: 1, count: 20)
    let b = Data(repeating: 2, count: 20)
    let c = Data(repeating: 3, count: 20)
    let thin = try ExecutableSlices(primary: a, slices: [a])
    #expect(thin.binding == a.base64EncodedString())
    let multiple = try ExecutableSlices(primary: a, slices: [a, b])
    let differentDefault = try ExecutableSlices(primary: b, slices: [b, a])
    let updated = try ExecutableSlices(primary: a, slices: [a, c])
    #expect(multiple == differentDefault)
    #expect(multiple.binding == differentDefault.binding)
    #expect(multiple.binding != updated.binding)
    #expect(multiple.hashes.contains(a) && multiple.hashes.contains(b) && !multiple.hashes.contains(c))
}

@Test func unexpectedSliceMissingPrimaryOrPartialEnumerationMustNotBind() throws {
    let primary = Data(repeating: 1, count: 20)
    for list: [Data] in [
        [], [Data(repeating: 2, count: 20)], [primary, primary], [primary, Data()],
        [primary, Data(repeating: 3, count: 19)], (1...9).map { Data(repeating: UInt8($0), count: 20) },
    ] {
        #expect(throws: MacCatalog.Failure.invalid) { try ExecutableSlices(primary: primary, slices: list) }
    }
}

@Test func systemEditorIncludesAllSignedSlicesNotJustStaticDefault() throws {
    // Signed file metadata only. Nothing is launched; no AX or document read.
    let url = URL(fileURLWithPath: "/System/Applications/TextEdit.app", isDirectory: true)
    let file = url.appendingPathComponent("Contents/MacOS/TextEdit")
    let target = try #require(MacInterface.resolve(for: .text, query: "TextEdit") { _ in [url] }.first)
    var offsets: [UInt64] = []
    let result = macho_for_each_slice(file.path) { _, offset, _, _ in offsets.append(offset) }
    #expect(result == 0 && !offsets.isEmpty)
    #expect(offsets.count == target.slices.hashes.count)
    for offset in offsets where offset != 0 {
        let item = try MacCatalog.signature(
            at: url, condition: "anchor apple and identifier \"com.apple.TextEdit\"", slice: offset)
        #expect(target.slices.hashes.contains(item.hash))
    }
    let defaultCode = try MacCatalog.signature(at: url, condition: "anchor apple")
    #expect(target.slices.hashes.contains(defaultCode.hash))
    try target.revalidate()
}
