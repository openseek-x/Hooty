import Foundation
import LocalAuthentication
import Security
import Testing

@testable import ComputerCore

/// A shared test double for independent host/manager instances. No SecItem
/// operation, real app identity, user session lookup or prompt in this suite.
@MainActor private final class MemoryGrants: GrantKeychain {
    var items: [[String: Any]] = []
    var failure: OSStatus?
    var beforeUpdate: (() -> Void)?
    var deletes = 0

    func store(uid: uid_t = 501, group: String = "TEAM.local.hooty.test") -> GrantStore {
        GrantStore(scope: { GrantScope(uid: uid, group: group) }, keychain: self)
    }

    private func matching(_ query: [String: Any]) -> [Int] {
        #expect(query[kSecClass as String] as? String == kSecClassGenericPassword as String)
        #expect(query[kSecUseDataProtectionKeychain as String] as? Bool == true)
        #expect(query[kSecAttrSynchronizable as String] as? Bool == false)
        #expect((query[kSecUseAuthenticationContext as String] as? LAContext)?.interactionNotAllowed == true)
        let group = query[kSecAttrAccessGroup as String] as? String
        let service = query[kSecAttrService as String] as? String
        let account = query[kSecAttrAccount as String] as? String
        #expect(group != nil && service != nil)
        return items.indices.filter { index in
            let item = items[index]
            return item[kSecAttrAccessGroup as String] as? String == group
                && item[kSecAttrService as String] as? String == service
                && (account == nil || item[kSecAttrAccount as String] as? String == account)
        }
    }

    func copy(_ query: [String: Any]) -> (OSStatus, Any?) {
        let matches = matching(query)
        if let failure { return (failure, nil) }
        guard let index = matches.first else { return (errSecItemNotFound, nil) }
        #expect(query[kSecReturnAttributes as String] as? Bool == true)
        if query[kSecMatchLimit as String] as? String == kSecMatchLimitAll as String {
            #expect(query[kSecReturnData as String] == nil)
            return (
                errSecSuccess, matches.map { [kSecAttrAccount as String: items[$0][kSecAttrAccount as String]] }
            )
        }
        #expect(query[kSecReturnData as String] as? Bool == true)
        return (errSecSuccess, items[index])
    }

    func add(_ item: [String: Any]) -> OSStatus {
        let matches = matching(item)
        if let failure { return failure }
        guard matches.isEmpty else { return errSecDuplicateItem }
        #expect(
            item[kSecAttrAccessible as String] as? String == kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String
        )
        #expect(item[kSecAttrAccount as String] as? String != nil)
        items.append(item)
        return errSecSuccess
    }

    func update(_ query: [String: Any], _ values: [String: Any]) -> OSStatus {
        beforeUpdate?()
        guard let index = matching(query).first else { return errSecItemNotFound }
        items[index].merge(values) { _, value in value }
        return errSecSuccess
    }

    func delete(_ query: [String: Any]) -> OSStatus {
        let matches = matching(query)
        if let failure { return failure }
        deletes += 1
        for index in matches.reversed() { items.remove(at: index) }
        return matches.isEmpty ? errSecItemNotFound : errSecSuccess
    }
}

private func grant(_ name: String = "测试编辑器", host: String = "a", owner: String = "b", target: String = "c") throws
    -> GrantIdentity
{
    try GrantIdentity(
        host: String(repeating: host, count: 64), owner: String(repeating: owner, count: 64),
        target: String(repeating: target, count: 64), name: name)
}

@Test func grantOnlyUsesTheHostsPrivateApplicationIdentifierGroup() {
    let bundle = "local.hooty.test"
    let group = "TEAM." + bundle
    let groups = "keychain-access-groups"
    var rights: [String: Any] = [
        "com.apple.application-identifier": group,
        "com.apple.developer.team-identifier": "TEAM",
    ]
    #expect(GrantScope.privateGroup(bundle: bundle, signingID: bundle, rights: [:]) == nil)
    #expect(GrantScope.privateGroup(bundle: bundle, signingID: "other", rights: rights) == nil)
    #expect(GrantScope.privateGroup(bundle: bundle, signingID: bundle, rights: rights) == group)
    rights[groups] = [group]
    #expect(GrantScope.privateGroup(bundle: bundle, signingID: bundle, rights: rights) == group)
    rights[groups] = [group, "TEAM.shared"]
    #expect(GrantScope.privateGroup(bundle: bundle, signingID: bundle, rights: rights) == nil)
    rights[groups] = nil
    rights["com.apple.developer.team-identifier"] = "OTHER"
    #expect(GrantScope.privateGroup(bundle: bundle, signingID: bundle, rights: rights) == nil)
}

@Test func grantIdentityRejectsNoncanonicalBindingsAndMisleadingLabels() throws {
    let valid = try grant()
    for digest in [
        "", String(valid.target.dropFirst()), valid.host + "0", valid.host.uppercased(),
        String(repeating: "g", count: 64),
    ] {
        #expect(throws: GrantFailure.invalidIdentity) {
            try GrantIdentity(host: digest, owner: valid.owner, target: valid.target, name: valid.name)
        }
    }
    #expect(throws: GrantFailure.invalidIdentity) { try grant(owner: "G") }
    #expect(throws: GrantFailure.invalidIdentity) { try grant(target: "0a") }
    for name in ["", " A", "A\nB", "A\u{202e}B", String(repeating: "x", count: 81)] {
        #expect(throws: GrantFailure.invalidIdentity) { try grant(name) }
    }
}

@MainActor @Test func grantPersistsOnlyForTheExactUserHostOwnerAndTarget() throws {
    let db = MemoryGrants()
    let first = db.store()
    let second = db.store()
    let app = try grant()
    #expect(first.available())
    #expect(try first.current(app) == nil)
    #expect(db.items.isEmpty)
    let generation = try first.save(app)
    #expect(try second.entries() == [app])
    #expect(try second.current(app) == generation)
    for different in try [grant(host: "0"), grant(owner: "1"), grant(target: "2"), grant("改名")] {
        #expect(try second.current(different) == nil)
    }
    for other in [db.store(uid: 502), db.store(group: "OTHER.local.hooty.test")] {
        #expect(try other.current(app) == nil)
        #expect(try other.entries().isEmpty)
        try other.revokeAll()
        #expect(try first.current(app) == generation)
    }
}

@MainActor @Test func grantRevokeAndRegrantNeverReviveEarlierConnections() throws {
    let db = MemoryGrants()
    let host = db.store()
    let manager = db.store()
    let app = try grant("A")
    let other = try grant("B", target: "3")
    let old = try host.save(app)
    let sibling = try host.save(other)
    let replacement = try host.save(app)
    #expect(replacement != old)
    #expect(try host.current(app) == replacement)
    #expect(try manager.entries() == [app, other])
    try manager.revoke(app)
    try manager.revoke(app)
    #expect(try host.current(app) == nil)
    #expect(try host.current(other) == sibling)
    let fresh = try host.save(app)
    #expect(fresh != old && fresh != replacement)
    #expect(try host.current(app) == fresh)
    let before = db.deletes
    try manager.revokeAll()
    #expect(db.deletes == before + 1)
    #expect(try host.entries().isEmpty)
    #expect(try host.current(other) == nil)
    #expect(try host.save(other) != sibling)
    #expect(try host.current(app) == nil)
}

@MainActor @Test func grantConcurrentRevokeWinsAgainstStaleDuplicateUpdate() throws {
    let db = MemoryGrants()
    let host = db.store()
    let manager = db.store()
    let app = try grant()
    _ = try host.save(app)
    db.beforeUpdate = { try? manager.revokeAll() }
    defer { db.beforeUpdate = nil }
    #expect(throws: GrantFailure.unavailable) { try host.save(app) }
    #expect(try host.current(app) == nil)
    #expect(try host.entries().isEmpty)
}

@MainActor @Test func grantNoCacheOrInsecureFallbackOnMissingEntitlementLockOrKeychainError() throws {
    let db = MemoryGrants()
    let store = db.store()
    let app = try grant()
    let generation = try store.save(app)
    let locked = GrantStore(scope: { throw GrantFailure.unavailable }, keychain: db)
    #expect(!locked.available())
    #expect(throws: GrantFailure.unavailable) { try locked.current(app) }
    for status in [errSecInteractionNotAllowed, errSecMissingEntitlement, errSecAuthFailed, errSecNotAvailable] {
        db.failure = status
        #expect(!store.available())
        #expect(throws: GrantFailure.unavailable) { try store.current(app) }
        #expect(throws: GrantFailure.unavailable) { try store.save(app) }
        #expect(throws: GrantFailure.unavailable) { try store.entries() }
        #expect(throws: GrantFailure.unavailable) { try store.revoke(app) }
        #expect(throws: GrantFailure.unavailable) { try store.revokeAll() }
    }
    db.failure = nil
    #expect(try store.current(app) == generation)  // No successful revoke was claimed.
}

@MainActor @Test func grantRejectsCorruptMismatchedAndWeaklyProtectedItemsButCanClearThem() throws {
    let db = MemoryGrants()
    let store = db.store()
    let app = try grant()
    _ = try store.save(app)
    _ = try store.save(grant(owner: "d"))
    let original = db.items[0]
    db.items[0][kSecValueData as String] = db.items[1][kSecValueData as String]
    #expect(throws: GrantFailure.invalidRecord) { try store.current(app) }
    db.items[0] = original
    db.items[0][kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
    #expect(throws: GrantFailure.invalidRecord) { try store.current(app) }
    db.items[0] = original
    db.items[0][kSecValueData as String] = Data(#"{"allow":true}"#.utf8)
    #expect(!store.available())
    #expect(throws: GrantFailure.invalidRecord) { try store.current(app) }
    #expect(throws: GrantFailure.invalidRecord) { try store.entries() }
    try store.revokeAll()
    #expect(try store.entries().isEmpty)
}

@MainActor @Test func grantRenewingMacPermissionMustForgetTheOldChoiceEvenIfTheNewOneIsDeclined() throws {
    let memory = MemoryGrants()
    let identity = try grant()
    let other = try grant(target: "d")
    let store = memory.store()
    #expect(try store.decision(identity, renewed: false) == .prompt(canRemember: true))
    let original = try store.save(identity)
    let untouched = try store.save(other)
    #expect(try memory.store().decision(identity, renewed: false) == .reuse(original))
    #expect(try memory.store().decision(identity, renewed: true) == .prompt(canRemember: true))
    // The person may decline, or authorize this connection only. Neither
    // choice writes a new generation, and neither resurrects the old one.
    #expect(try memory.store().decision(identity, renewed: false) == .prompt(canRemember: true))
    #expect(try memory.store().current(other) == untouched)
    #expect(throws: Refusal.permissionRevoked) {
        try GrantLease.remembered(original).check(evidence: .broad) { try store.current(identity) }
    }
    memory.failure = errSecInteractionNotAllowed
    #expect(throws: GrantFailure.unavailable) { try store.decision(other, renewed: true) }
    #expect(throws: GrantFailure.unavailable) { try store.decision(other, renewed: false) }
    let absent = GrantStore(scope: { throw GrantFailure.unavailable }, keychain: memory)
    #expect(try absent.decision(other, renewed: false) == .prompt(canRemember: false))
}
