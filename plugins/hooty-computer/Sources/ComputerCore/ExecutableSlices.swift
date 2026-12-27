import Darwin
import Foundation
import MachO.dyld.utils
import Security

/// `SecCodeCopyStaticCode` returns the *running* slice. A static lookup of
/// the whole bundle can select a different default, even on a native launch.
/// Pin every verified slice before consent. Never learn a hash from a live
/// process, accept an arbitrary architecture, or rely on an identifier alone.
struct ExecutableSlices: Equatable, Sendable {
    let hashes: Set<Data>
    var binding: String { hashes.map { $0.base64EncodedString() }.sorted().joined(separator: ":") }

    init(primary: Data, slices: [Data]) throws {
        let all = Set(slices)
        guard (1...8).contains(slices.count), all.count == slices.count,
            all.allSatisfy({ $0.count == 20 }), all.contains(primary)
        else { throw MacCatalog.Failure.invalid }
        hashes = all
    }

    static func inspect(
        bundle: URL, file: URL, stamp: stat, condition: String, identifier: String, team: String?, primary: Data
    ) throws -> Self {
        let fd = open(file.path, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW_ANY)
        guard fd >= 0 else { throw MacCatalog.Failure.invalid }
        defer { close(fd) }
        func matches(_ value: stat) -> Bool {
            value.st_mode & S_IFMT == S_IFREG && value.st_dev == stamp.st_dev && value.st_ino == stamp.st_ino
                && value.st_size == stamp.st_size && value.st_ctimespec.tv_sec == stamp.st_ctimespec.tv_sec
                && value.st_ctimespec.tv_nsec == stamp.st_ctimespec.tv_nsec
        }
        var current = stat()
        guard fstat(fd, &current) == 0, matches(current) else { throw MacCatalog.Failure.invalid }
        var offsets: [UInt64] = []
        var invalid = false
        let status = macho_for_each_slice_in_fd(fd) { header, offset, size, stop in
            guard offsets.count < 8, !offsets.contains(offset), size > 0, header.pointee.filetype == MH_EXECUTE
            else {
                invalid = true
                stop.pointee = true
                return
            }
            offsets.append(offset)
        }
        guard status == 0, !invalid, !offsets.isEmpty else { throw MacCatalog.Failure.invalid }
        // A thin executable was already checked in full. For universal code
        // validate each file offset explicitly under the original issuer policy.
        let hashes = try offsets.map { offset -> Data in
            if offsets == [0] { return primary }
            let signed = try MacCatalog.signature(at: bundle, condition: condition, slice: offset)
            guard signed.identifier == identifier,
                signed.info[kSecCodeInfoTeamIdentifier as String] as? String == team,
                signed.plist["CFBundleExecutable"] as? String == file.lastPathComponent,
                let main = signed.info[kSecCodeInfoMainExecutable as String] as? URL,
                main.path.utf8.elementsEqual(file.path.utf8)
            else { throw MacCatalog.Failure.invalid }
            return signed.hash
        }
        guard fstat(fd, &current) == 0, matches(current), lstat(file.path, &current) == 0, matches(current) else {
            throw MacCatalog.Failure.invalid
        }
        return try Self(primary: primary, slices: hashes)
    }
}
