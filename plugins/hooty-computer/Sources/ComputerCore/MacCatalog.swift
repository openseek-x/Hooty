import Foundation
import Security

/// Closed adapter IDs, not bundle IDs, paths, search strings or user-supplied aliases.
/// The installed applications are discoverable only; their user profiles are off limits.
public enum MacApp: String, CaseIterable, Sendable, Codable {
    case boop, textedit
    case boopLab = "boop-lab"
    public var launchable: Bool { self == .boopLab }
    public var identifier: String {
        switch self {
        case .boop: return "com.okatbest.boop"
        case .textedit: return "com.apple.TextEdit"
        case .boopLab: return "local.hooty.BoopOffline"
        }
    }
    var executable: String { self == .textedit ? "TextEdit" : "Boop" }
    fileprivate func candidates(host: URL) -> [URL] {
        switch self {
        case .textedit: return [URL(fileURLWithPath: "/System/Applications/TextEdit.app")]
        case .boop:
            return [
                URL(fileURLWithPath: "/Applications/Boop.app"),
                FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Boop.app"),
            ]
        case .boopLab: return [host.deletingLastPathComponent().appendingPathComponent("Targets/Boop Offline.app")]
        }
    }
    func requirement(_ pin: String?) throws -> String {
        switch self {
        case .textedit: return "anchor apple and identifier \"com.apple.TextEdit\""
        case .boop:
            return
                "anchor apple generic and certificate leaf[subject.OU] = \"RLZ8XBTX7G\" and identifier \"com.okatbest.boop\""
        case .boopLab:
            guard let pin, pin.utf8.count == 40,
                pin.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
            else { throw Refusal.outOfScope }
            return "identifier \"local.hooty.BoopOffline\" and cdhash H\"\(pin)\""
        }
    }
}

public enum MacCatalog {
    /// Not Codable. Never release native identities or installation paths to a client.
    public struct Identity: Sendable, Equatable {
        public let app: MacApp
        public let bundle: URL
        public let executable: URL
        let device: UInt64
        let inode: UInt64
        let hash: Data
    }
    public enum Failure: Error { case missing, ambiguous, invalid }
    static func one(_ paths: [URL]) throws -> URL {
        var found: [URL] = []
        for url in paths {
            var info = stat()
            if lstat(url.path, &info) != 0 {
                guard errno == ENOENT else { throw Failure.invalid }
                continue
            }
            guard url.isFileURL, info.st_mode & S_IFMT == S_IFDIR,
                url.path.utf8.elementsEqual(url.resolvingSymlinksInPath().standardizedFileURL.path.utf8)
            else { throw Failure.invalid }
            found.append(url)
        }
        guard let first = found.first else { throw Failure.missing }
        guard found.count == 1 else { throw Failure.ambiguous }
        return first
    }
    // Shared signature primitive. Conditions are generated only by the native
    // policies, never from a model-provided name or arbitrary requirement.
    static func signature(at url: URL, condition: String, slice: UInt64? = nil) throws -> (
        info: [String: Any], plist: [String: Any], identifier: String, hash: Data
    ) {
        var code: SecStaticCode?
        var requirement: SecRequirement?
        var info: CFDictionary?
        let flags = SecCSFlags(
            rawValue: (slice == nil ? kSecCSCheckAllArchitectures : 0) | kSecCSCheckNestedCode
                | kSecCSStrictValidate)
        let result: OSStatus
        if let slice {
            let selection =
                [kSecCodeAttributeUniversalFileOffset as String: NSNumber(value: slice)] as CFDictionary
            result = SecStaticCodeCreateWithPathAndAttributes(url as CFURL, [], selection, &code)
        } else {
            result = SecStaticCodeCreateWithPath(url as CFURL, [], &code)
        }
        guard SecRequirementCreateWithString(condition as CFString, [], &requirement) == errSecSuccess,
            let requirement,
            result == errSecSuccess, let code,
            SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess,
            SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess,
            let dict = info as? [String: Any], let identifier = dict[kSecCodeInfoIdentifier as String] as? String,
            !identifier.isEmpty,
            let plist = dict[kSecCodeInfoPList as String] as? [String: Any],
            plist["CFBundleIdentifier"] as? String == identifier,
            plist["CFBundlePackageType"] as? String == "APPL",
            let hash = dict[kSecCodeInfoUnique as String] as? Data, !hash.isEmpty
        else { throw Failure.invalid }
        return (dict, plist, identifier, hash)
    }
    static func check(_ app: MacApp, at url: URL, pin: String?) throws -> Identity {
        let executable = url.appendingPathComponent("Contents/MacOS/" + app.executable)
        var statbuf = stat()
        guard executable.path.utf8.elementsEqual(executable.resolvingSymlinksInPath().path.utf8),
            lstat(executable.path, &statbuf) == 0, statbuf.st_mode & S_IFMT == S_IFREG,
            (statbuf.st_mode & 0o022) == 0, access(executable.path, X_OK) == 0
        else { throw Failure.invalid }
        let signed = try signature(at: url, condition: app.requirement(pin))
        let (dict, plist, hash) = (signed.info, signed.plist, signed.hash)
        guard signed.identifier == app.identifier, plist["CFBundleExecutable"] as? String == app.executable else {
            throw Failure.invalid
        }
        if app == .boopLab {
            guard plist["CFBundleShortVersionString"] as? String == "1.4.0", plist["NSServices"] == nil,
                let entitlements = dict[kSecCodeInfoEntitlementsDict as String] as? [String: Any],
                entitlements.count == 1, entitlements["com.apple.security.app-sandbox"] as? Bool == true
            else { throw Failure.invalid }
        }
        return Identity(
            app: app, bundle: url, executable: executable, device: UInt64(UInt32(bitPattern: statbuf.st_dev)),
            inode: statbuf.st_ino, hash: hash)
    }
    public static func discover(_ app: MacApp) throws -> Identity {
        let host = Bundle.main
        if app == .boopLab && host.bundleIdentifier != "local.hooty.AppPilot" { throw Refusal.outOfScope }
        let url = try one(app.candidates(host: host.bundleURL))
        return try check(app, at: url, pin: host.object(forInfoDictionaryKey: "OfflineBoopCDHash") as? String)
    }
    /// Verify both the on-disk identity and the kernel's running code object.
    public static func validateProcess(_ identity: Identity, pid: pid_t) throws {
        guard identity.app == .boopLab, pid > 1, try discover(.boopLab) == identity else { throw Refusal.stale }
        try validateRunning(bundle: identity.bundle, hash: identity.hash, pid: pid)
    }
    package static func validateRunning(bundle: URL, hash: Data, pid: pid_t) throws {
        try validateRunning(bundle: bundle, hashes: [hash], pid: pid)
    }
    static func validateRunning(bundle: URL, hashes: Set<Data>, pid: pid_t) throws {
        guard pid > 1 else { throw Refusal.stale }
        let attrs = [kSecGuestAttributePid as String: pid] as CFDictionary
        var guest: SecCode?
        var code: SecStaticCode?
        var info: CFDictionary?
        var path: CFURL?
        guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &guest) == errSecSuccess, let guest,
            SecCodeCheckValidity(guest, [], nil) == errSecSuccess,
            SecCodeCopyStaticCode(guest, [], &code) == errSecSuccess, let code,
            SecCodeCopyPath(code, [], &path) == errSecSuccess, let path,
            (path as URL).standardizedFileURL.path == bundle.path,
            SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess,
            let live = (info as? [String: Any])?[kSecCodeInfoUnique as String] as? Data,
            hashes.contains(live)
        else { throw Refusal.stale }
    }
}
