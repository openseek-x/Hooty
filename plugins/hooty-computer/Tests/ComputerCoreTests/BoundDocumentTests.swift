import Darwin
import Foundation
import Testing

@testable import ComputerCore

private func fixture(_ body: (URL, BoundDocument) throws -> Void) throws {
    let directory = URL(fileURLWithPath: "/private/tmp/cu-test-" + UUID().uuidString, isDirectory: true)
    try #require(mkdir(directory.path, 0o700) == 0)
    defer { try? FileManager.default.removeItem(at: directory) }
    let file = directory.appendingPathComponent("blank 空白.txt")
    try Data().write(to: file, options: .withoutOverwriting)
    try #require(chmod(file.path, 0o600) == 0)
    var st = stat()
    try #require(lstat(file.path, &st) == 0)
    let pin = try BoundDocument(
        url: file, device: st.st_dev, inode: st.st_ino,
        modified: Int64(st.st_mtimespec.tv_sec) * 1_000_000_000 + Int64(st.st_mtimespec.tv_nsec),
        text: "Only this 🦉")
    try body(file, pin)
}

@Test func pinRequiresExactLocalDocumentAndNotTitleOrRemoteAlias() throws {
    try fixture { file, pin in
        try pin.check(file as NSURL)
        try pin.check(file.absoluteString as NSString)
        try pin.check(file.path as NSString)
        for value in [
            file.lastPathComponent, file.absoluteString + "#test", file.absoluteString + "?copy=1",
            "file://server" + file.path(percentEncoded: true),
            "file://user@localhost" + file.path(percentEncoded: true),
            "/private/tmp/other/" + file.lastPathComponent,
        ] {
            #expect(throws: Refusal.outOfScope) { try pin.check(value as NSString) }
        }
        #expect(throws: Refusal.outOfScope) { try pin.check(nil) }
    }
}
@Test func refuseReplacedOrAlreadyWrittenTestDocument() throws {
    try fixture { file, pin in
        try Data("bytes".utf8).write(to: file)
        #expect(throws: Refusal.stale) { try pin.check(file as NSURL) }
    }
    try fixture { file, pin in
        try FileManager.default.moveItem(at: file, to: file.appendingPathExtension("old"))
        try Data().write(to: file, options: .withoutOverwriting)
        try #require(chmod(file.path, 0o600) == 0)
        #expect(throws: Refusal.stale) { try pin.check(file as NSURL) }
    }
}
@Test func refuseAliasOrLostPrivacy() throws {
    try fixture { file, pin in
        let other = file.appendingPathExtension("other")
        try #require(link(file.path, other.path) == 0)
        #expect(throws: Refusal.stale) { try pin.checkFile() }
        try #require(unlink(other.path) == 0)
        try pin.checkFile()
        try #require(chmod(file.deletingLastPathComponent().path, 0o755) == 0)
        #expect(throws: Refusal.stale) { try pin.checkFile() }
    }
    try fixture { file, pin in
        let other = file.appendingPathExtension("alias")
        try FileManager.default.moveItem(at: file, to: other)
        try #require(symlink(other.path, file.path) == 0)
        #expect(throws: Refusal.stale) { try pin.checkFile() }
    }
}
