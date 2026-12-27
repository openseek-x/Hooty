// Compiled into the local preview only. Both binaries have the same *public*
// key baked into their text. The corresponding throwaway signing key is never
// saved. A second build, even under the same account, cannot authorize itself
// to an old helper by replacing its parent, plist, runtime or detached receipt.
import CryptoKit
import Darwin
import Foundation
import Security

struct PreviewTrust: Sendable {
    private enum Denied: Error { case invalid }
    let application: URL
    let identifier = "local.hooty.preview2"
    let team = "LOCALTRIAL"  // protocol tag; never used as a macOS Team ID
    let parentHash, nodeHash, helperHash: Data
    let digest: String
    private static let id = "local.hooty.preview2"
    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
    private static func record(_ disk: SecStaticCode, id: String) throws -> Data {
        var info: CFDictionary?
        guard
            SecCodeCopySigningInformation(disk, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess,
            let fields = info as? [String: Any], fields[kSecCodeInfoIdentifier as String] as? String == id,
            let flags = fields[kSecCodeInfoFlags as String] as? UInt32,
            flags & SecCodeSignatureFlags.runtime.rawValue != 0,
            flags & SecCodeSignatureFlags.adhoc.rawValue != 0,
            let hash = fields[kSecCodeInfoUnique as String] as? Data, hash.count == 20
        else { throw Denied.invalid }
        return hash
    }
    private static func disk(_ url: URL, id: String, full: Bool) throws -> Data {
        var code: SecStaticCode?
        guard url.path.utf8.elementsEqual(url.resolvingSymlinksInPath().path.utf8),
            SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code
        else { throw Denied.invalid }
        if full {
            guard
                SecStaticCodeCheckValidity(
                    code, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckNestedCode), nil) == errSecSuccess
            else { throw Denied.invalid }
        }
        return try record(code, id: id)
    }
    private static func live(_ pid: pid_t, id: String, expected: Data) throws {
        guard pid > 1 else { throw Denied.invalid }
        var code: SecCode?
        var linked: SecStaticCode?
        let status =
            pid == getpid()
            ? SecCodeCopySelf([], &code)
            : SecCodeCopyGuestWithAttributes(
                nil, [kSecGuestAttributePid as String: pid] as CFDictionary, [], &code)
        guard status == errSecSuccess, let code, SecCodeCheckValidity(code, [], nil) == errSecSuccess,
            SecCodeCopyStaticCode(code, [], &linked) == errSecSuccess, let linked,
            try record(linked, id: id) == expected
        else { throw Denied.invalid }
    }
    static func inspect() throws -> Self {
        let outer = URL(fileURLWithPath: PreviewPin.app, isDirectory: true)
        let helper = outer.appendingPathComponent("Contents/Helpers/Hooty Computer.app", isDirectory: true)
        let node = outer.appendingPathComponent("Contents/Resources/runtime/node/bin/node")
        let selfPath = Bundle.main.bundleURL.path
        let isMain = selfPath == outer.path
        let localID = isMain ? id : id + ".computer"
        guard getuid() == geteuid(), geteuid() != 0, getuid() == PreviewPin.uid, isMain || selfPath == helper.path,
            Bundle.main.bundleIdentifier == localID,
            let raw = Data(base64Encoded: PreviewPin.key), raw.count == 32
        else { throw Denied.invalid }
        let proof = outer.deletingLastPathComponent().appendingPathComponent("Hooty Preview.binding")
        var st = stat()
        guard lstat(proof.path, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_size == 64, st.st_uid == getuid(),
            st.st_mode & 0o077 == 0, st.st_nlink == 1
        else { throw Denied.invalid }
        let signature = try Data(contentsOf: proof)
        // The app verifies the whole bundle. The helper rechecks its own
        // seal and the exact current parent and Node identities, not just IDs.
        let parentHash = try disk(outer, id: id, full: isMain)
        let helperHash = try disk(helper, id: id + ".computer", full: true)
        let nodeHash = try disk(node, id: id + ".node", full: false)
        let message = Data(
            ("HootyPreview-v1:" + hex(parentHash) + ":" + hex(nodeHash) + ":" + hex(helperHash)).utf8)
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: raw)
        guard key.isValidSignature(signature, for: message) else { throw Denied.invalid }
        try live(getpid(), id: localID, expected: isMain ? parentHash : helperHash)
        return Self(
            application: outer, parentHash: parentHash, nodeHash: nodeHash, helperHash: helperHash,
            digest: hex(Data(SHA256.hash(data: message))))
    }
    func validate(_ pid: pid_t, node: Bool) throws {
        try Self.live(pid, id: node ? identifier + ".node" : identifier, expected: node ? nodeHash : parentHash)
    }
}
