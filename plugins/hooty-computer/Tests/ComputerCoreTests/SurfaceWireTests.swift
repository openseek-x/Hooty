import Foundation
import Testing

@testable import ComputerCore

@Test func nativePipeBoundsTheFrameBeforeDecoding() throws {
    func frame(_ bytes: Data) throws -> Data? {
        let p = Pipe()
        defer { try? p.fileHandleForReading.close() }
        try p.fileHandleForWriting.write(contentsOf: bytes)
        try p.fileHandleForWriting.close()
        return SurfaceWire.readFrame(p.fileHandleForReading.fileDescriptor)
    }
    let max = Data(repeating: 65, count: 8192)
    #expect(try frame(max + Data([10])) == max)
    #expect(try frame(max + Data([65, 10])) == nil)
    #expect(try frame(Data([0xff, 10])) == nil)
    #expect(try frame(Data([10])) == nil)
    #expect(try frame(Data("{}".utf8)) == nil)
    #expect(try frame(Data("{}\n{}\n".utf8)) == nil)
    #expect(try frame(Data("{\"op\":\"windows\"}\n".utf8)) == Data("{\"op\":\"windows\"}".utf8))
}
