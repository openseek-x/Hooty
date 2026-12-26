import CoreGraphics
import Foundation
import LocalAuthentication
import Security

/// The process, not a browser, a relay or a request, determines this namespace.
struct GrantScope {
    let uid: uid_t
    let group: String
    var service: String { "local.hooty.computer.application-grants.v1.\(uid)" }

    static var unlocked: Bool {
        let uid = geteuid()
        guard uid != 0, getuid() == uid, let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        else { return false }
        return session[kCGSessionOnConsoleKey as String] as? Bool == true
            && session[kCGSessionLoginDoneKey as String] as? Bool == true
            && session["CGSSessionScreenIsLocked"] as? Bool != true
            && (session[kCGSessionUserIDKey as String] as? NSNumber)?.uint32Value == uid
    }

    /// Only the host's application-identifier group, never a shared/default group.
    /// securityd enforces the signed entitlements. An ad hoc build without those
    /// entitlements must not fall back to the file-based login keychain.
    static func live() throws -> Self {
        guard unlocked, let group = applicationGroup else { throw GrantFailure.unavailable }
        return Self(uid: geteuid(), group: group)
    }

    private static let teamKey = "com.apple.developer.team-identifier"
    private static let appKey = "com.apple.application-identifier"
    private static let groupsKey = "keychain-access-groups"

    static func privateGroup(bundle: String, signingID: String?, rights: [String: Any]) -> String? {
        guard signingID == bundle, !bundle.isEmpty,
            let team = rights[teamKey] as? String, !team.isEmpty,
            let group = rights[appKey] as? String, group == team + "." + bundle,
            rights[groupsKey] == nil || rights[groupsKey] as? [String] == [group]
        else { return nil }
        return group
    }

    private static let applicationGroup: String? = {
        var code: SecCode?
        var anchor: SecRequirement?
        guard let task = SecTaskCreateFromSelf(nil), let bundle = Bundle.main.bundleIdentifier,
            let rights = SecTaskCopyValuesForEntitlements(task, [teamKey, appKey, groupsKey] as CFArray, nil)
                as? [String: Any],
            let group = privateGroup(
                bundle: bundle, signingID: SecTaskCopySigningIdentifier(task, nil) as String?, rights: rights),
            SecCodeCopySelf([], &code) == errSecSuccess, let code,
            SecRequirementCreateWithString("anchor apple generic" as CFString, [], &anchor) == errSecSuccess,
            let anchor,
            SecCodeCheckValidity(code, [], anchor) == errSecSuccess
        else { return nil }
        return group
    }()

    func query(_ account: String? = nil) -> [String: Any] {
        // The non-deprecated equivalent of kSecUseAuthenticationUIFail. Use a
        // fresh context on *every* operation, including adds and deletes.
        let context = LAContext()
        context.interactionNotAllowed = true
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseDataProtectionKeychain as String: true,
            kSecUseAuthenticationContext as String: context,
            kSecAttrSynchronizable as String: false,
            kSecAttrAccessGroup as String: group,
            kSecAttrService as String: service,
        ]
        if let account { query[kSecAttrAccount as String] = account }
        return query
    }
}

/// Internal seam for testing the exact queries and error handling without ever
/// touching a real keychain. No alternative storage is selectable by a caller.
@MainActor protocol GrantKeychain {
    func copy(_ query: [String: Any]) -> (OSStatus, Any?)
    func add(_ item: [String: Any]) -> OSStatus
    func update(_ query: [String: Any], _ values: [String: Any]) -> OSStatus
    func delete(_ query: [String: Any]) -> OSStatus
}

struct SystemGrantKeychain: GrantKeychain {
    func copy(_ query: [String: Any]) -> (OSStatus, Any?) {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        return (status, result)
    }
    func add(_ item: [String: Any]) -> OSStatus { SecItemAdd(item as CFDictionary, nil) }
    func update(_ query: [String: Any], _ values: [String: Any]) -> OSStatus {
        SecItemUpdate(query as CFDictionary, values as CFDictionary)
    }
    func delete(_ query: [String: Any]) -> OSStatus { SecItemDelete(query as CFDictionary) }
}
