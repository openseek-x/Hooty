#!/bin/bash
# Only for a Developer ID distribution build, before signing the Computer helper.
# Use a private, physical staging directory. Sign and embed the SAME staged profile
# checked here. The output must not exist. No identity lookups, downloads or fallback.
set -euo pipefail
umask 077
if [ "$#" != 4 ] && [ "$#" != 5 ]; then
	echo 'usage: computer-entitlements.sh <profile> <team> <bundle-id.computer> <new plist> [identity SHA-1]' >&2
	exit 1
fi

exec /usr/bin/xcrun swift - "$@" <<'SWIFT'
import CryptoKit
import Darwin
import Foundation
import Security

func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data("computer-entitlements: \(reason)\n".utf8))
    exit(1)
}

let args = CommandLine.arguments
let profile = args[1], team = args[2], bundle = args[3], output = args[4]
let identity = args.count == 6 ? args[5] : nil
let app = team + "." + bundle
let appKey = "com.apple.application-identifier", teamKey = "com.apple.developer.team-identifier"
let now = Date()
guard team.range(of: #"\A[A-Z0-9]{10}\z"#, options: .regularExpression) != nil,
      bundle.range(of: #"\A[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\.computer\z"#, options: .regularExpression) != nil,
      identity == nil || identity?.range(of: #"\A[0-9a-fA-F]{40}\z"#, options: .regularExpression) != nil
else { fail("invalid team, Computer bundle identifier or signing identity") }

func readProfile() -> Data {
    guard profile.hasSuffix(".provisionprofile") || profile.hasSuffix(".mobileprovision") else {
        fail("expected .provisionprofile or .mobileprovision")
    }
    let fd = open(profile, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
    var st = stat()
    guard fd >= 0, fstat(fd, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_nlink == 1,
          st.st_size > 0, st.st_size <= 4 * 1024 * 1024 else { fail("expected a single regular unlinked profile") }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    guard let data = try? file.read(upToCount: Int(st.st_size) + 1), data.count == st.st_size else {
        fail("could not read profile")
    }
    return data
}

// Limit CMSDecoder to one complete DER SignedData envelope with inline, primitive
// id-data. Reject encrypted/nested content BEFORE a decoder could look for a key.
// This framing check does not authenticate anything; Security verifies the CMS.
struct DER {
    var bytes: Data
    mutating func take(_ tag: UInt8) -> DER {
        guard bytes.popFirst() == tag, let first = bytes.popFirst() else { fail("invalid CMS envelope") }
        var length = Int(first)
        if first >= 128 {
            guard (129...132).contains(first), bytes.first != 0 else { fail("invalid CMS envelope") }
            length = 0
            for _ in 128..<first {
                guard let byte = bytes.popFirst() else { fail("invalid CMS envelope") }
                length = length * 256 + Int(byte)
            }
            guard length >= 128 else { fail("invalid CMS envelope") }
        }
        guard bytes.count >= length else { fail("invalid CMS envelope") }
        defer { bytes = bytes.dropFirst(length) }
        return DER(bytes: bytes.prefix(length))
    }
}

func inlineData(_ data: Data) -> Data {
    let pkcs7 = Data([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07])
    var envelope = DER(bytes: data)
    var info = envelope.take(0x30)
    guard envelope.bytes.isEmpty, info.take(6).bytes == pkcs7 + [2] else { fail("expected SignedData") }
    var wrapper = info.take(0xa0)
    var signed = wrapper.take(0x30)
    _ = signed.take(2)     // version
    _ = signed.take(0x31)  // digestAlgorithms
    var content = signed.take(0x30)
    guard info.bytes.isEmpty, wrapper.bytes.isEmpty, content.take(6).bytes == pkcs7 + [1] else {
        fail("expected inline CMS data")
    }
    var body = content.take(0xa0)
    let value = body.take(4).bytes
    guard content.bytes.isEmpty, body.bytes.isEmpty, !value.isEmpty else { fail("invalid CMS content") }
    return value
}

func hex<D: Digest>(_ digest: D) -> String { digest.map { String(format: "%02x", $0) }.joined() }

// SHA-256 of Apple's production Apple Root CA, G2 and G3 DER certificates.
// Never extend the trust set with a profile-supplied or locally installed root.
let rootPins = [
    "b0b1730ecbc7ff4505142c49f1295e6eda6bcaed7e2c68c5be91b5a11001f024",
    "c2b9b042dd57830e7d117dac55ac8ae19407d38e41d88f3215bc3a890444a050",
    "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179",
]
func isAppleRoot(_ cert: SecCertificate) -> Bool {
    rootPins.contains(hex(SHA256.hash(data: SecCertificateCopyData(cert) as Data)))
}
let anchors: [SecCertificate] = {
    var all: CFArray?
    guard SecTrustCopyAnchorCertificates(&all) == errSecSuccess, let roots = all as? [SecCertificate] else {
        fail("cannot obtain system anchors")
    }
    return roots.filter(isAppleRoot)
}()

func hasMarker(_ cert: SecCertificate, _ oid: String) -> Bool {
    let fields = SecCertificateCopyValues(cert, [oid] as CFArray, nil) as? [String: Any]
    return fields?[oid] != nil
}

func trustedIssuer(_ trust: SecTrust, of leaf: SecCertificate) -> SecCertificate? {
    var result = SecTrustResultType.invalid
    guard !anchors.isEmpty,
          SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
          SecTrustSetAnchorCertificates(trust, anchors as CFArray) == errSecSuccess,
          SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
          SecTrustSetVerifyDate(trust, now as CFDate) == errSecSuccess,
          SecTrustEvaluateWithError(trust, nil),
          SecTrustGetTrustResult(trust, &result) == errSecSuccess, result == .unspecified,
          let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], chain.count >= 3,
          CFEqual(chain[0], leaf), isAppleRoot(chain[chain.count - 1]) else { return nil }
    return chain[1]
}

func verifiedPayload(_ data: Data) -> Data {
    let inline = inlineData(data)
    var decoder: CMSDecoder?
    guard CMSDecoderCreate(&decoder) == errSecSuccess, let decoder,
          data.withUnsafeBytes({ CMSDecoderUpdateMessage(decoder, $0.baseAddress!, $0.count) }) == errSecSuccess,
          CMSDecoderFinalizeMessage(decoder) == errSecSuccess else { fail("cannot decode CMS") }
    var count = 0
    var status = CMSSignerStatus.unsigned
    var trust: SecTrust?
    var signer: SecCertificate?
    // false defers trust to trustedIssuer so network access is disabled before
    // evaluation. Success of the function alone is NOT a valid signature.
    guard CMSDecoderGetNumSigners(decoder, &count) == errSecSuccess, count == 1,
          CMSDecoderCopySignerStatus(decoder, 0, SecPolicyCreateBasicX509(), false, &status, &trust, nil) == errSecSuccess,
          status == .valid, let trust,
          CMSDecoderCopySignerCert(decoder, 0, &signer) == errSecSuccess, let signer else {
        fail("invalid CMS signature")
    }
    // SDK Security/oidsbase.h APPLE_EXTENSION_PROVISIONING_PROFILE_SIGNING:
    // a macOS profile-signing *extension*, not a CN, EKU text, or developer cert.
    guard trustedIssuer(trust, of: signer) != nil, hasMarker(signer, "1.2.840.113635.100.4.11") else {
        fail("untrusted macOS provisioning profile signer")
    }
    var payload: CFData?
    guard CMSDecoderCopyContent(decoder, &payload) == errSecSuccess, let payload, payload as Data == inline else {
        fail("CMS payload mismatch")
    }
    return payload as Data
}

func validDeveloper(_ data: Data) -> Bool {
    // SHA-1 here identifies the exact codesign identity; it is not the trust check.
    if let identity, hex(Insecure.SHA1.hash(data: data)) != identity.lowercased() { return false }
    var trust: SecTrust?
    let subject = kSecOIDX509V1SubjectName as String
    guard let cert = SecCertificateCreateWithData(nil, data as CFData),
          hasMarker(cert, "1.2.840.113635.100.6.1.13"),
          let details = SecCertificateCopyValues(cert, [subject] as CFArray, nil) as? [String: [String: Any]],
          let fields = details[subject]?[kSecPropertyKeyValue as String] as? [[String: Any]],
          SecTrustCreateWithCertificates(cert, SecPolicyCreateBasicX509(), &trust) == errSecSuccess, let trust,
          let issuer = trustedIssuer(trust, of: cert), hasMarker(issuer, "1.2.840.113635.100.6.2.6") else { return false }
    let units = fields.filter { $0[kSecPropertyKeyLabel as String] as? String == kSecOIDOrganizationalUnitName as String }
    return units.count == 1 && units[0][kSecPropertyKeyValue as String] as? String == team
}

func flag(_ value: Any?, _ expected: Bool) -> Bool {
    guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return false }
    return n.boolValue == expected
}

func hasWildcard(_ value: Any) -> Bool {
    if let text = value as? String { return text.contains("*") || text.contains("?") }
    if let items = value as? [Any] { return items.contains(where: hasWildcard) }
    if let map = value as? [String: Any] { return map.contains { hasWildcard($0.key) || hasWildcard($0.value) } }
    return false
}

func distribution(_ p: [String: Any]) -> Bool {
    guard let created = p["CreationDate"] as? Date, let expires = p["ExpirationDate"] as? Date,
          created <= now, now < expires,
          p["Platform"] as? [String] == ["OSX"], flag(p["ProvisionsAllDevices"], true), p["ProvisionedDevices"] == nil,
          p["TeamIdentifier"] as? [String] == [team], p["ApplicationIdentifierPrefix"] as? [String] == [team],
          let ent = p["Entitlements"] as? [String: Any], ent[teamKey] as? String == team,
          ent[appKey] as? String == app, ent["application-identifier"] == nil || ent["application-identifier"] as? String == app
    else { return false }
    for key in ["get-task-allow", "com.apple.security.get-task-allow", "com.apple.security.cs.debugger", "beta-reports-active"] {
        guard ent[key] == nil || flag(ent[key], false) else { return false }
    }
    if let raw = ent["keychain-access-groups"] {
        guard let groups = raw as? [String], groups == [app] || groups == [team + ".*"] else { return false }
    }
    return !hasWildcard(ent.filter { $0.key != "keychain-access-groups" })
}

func checkedEntitlements(_ payload: Data) -> Data {
    guard let p = try? PropertyListSerialization.propertyList(from: payload, format: nil) as? [String: Any],
          distribution(p) else { fail("not a current macOS distribution profile for this team and Computer app") }
    guard let certificates = p["DeveloperCertificates"] as? [Data], certificates.contains(where: validDeveloper) else {
        fail("no matching trusted Developer ID Application certificate")
    }
    // Deliberately don't copy the profile's entitlements, not even its allowed groups.
    guard let plist = try? PropertyListSerialization.data(fromPropertyList: [teamKey: team, appKey: app], format: .xml, options: 0)
    else { fail("cannot encode entitlements") }
    return plist
}

func publish(_ plist: Data) throws {
    let path = output as NSString
    let parent = path.deletingLastPathComponent
    let dir = open(parent.isEmpty ? "." : parent, O_DIRECTORY | O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC)
    guard dir >= 0 else { fail("expected an unlinked output directory") }
    defer { close(dir) }
    let temporary = ".computer-" + UUID().uuidString
    let fd = openat(dir, temporary, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard fd >= 0 else { fail("cannot stage entitlements") }
    defer { unlinkat(dir, temporary, 0) }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    try file.write(contentsOf: plist)
    try file.close()
    guard renameatx_np(dir, temporary, dir, path.lastPathComponent, UInt32(RENAME_EXCL)) == 0 else {
        throw CocoaError(.fileWriteUnknown)
    }
}

do { try publish(checkedEntitlements(verifiedPayload(readProfile()))) }
catch { fail("cannot create new entitlements file") }
SWIFT
