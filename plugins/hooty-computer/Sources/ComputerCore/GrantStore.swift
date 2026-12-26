import CryptoKit
import Foundation
import Security

package enum GrantFailure: Error, Equatable {
    case invalidIdentity, invalidRecord, unavailable
}

/// All three digests are supplied by the verified host. A display name is
/// never an account key, and this type isn't decodable from a client message.
package struct GrantIdentity: Equatable, Sendable {
    package let host, owner, target, name: String

    package init(host: String, owner: String, target: String, name: String) throws {
        for value in [host, owner, target] {
            guard value.utf8.count == 64,
                value.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
            else { throw GrantFailure.invalidIdentity }
        }
        guard PermissionFlow.plain(name, limit: 80) else { throw GrantFailure.invalidIdentity }
        self.host = host
        self.owner = owner
        self.target = target
        self.name = name
    }

    fileprivate func account(_ uid: uid_t) -> String {
        let key = Data("\(uid):\(host):\(owner):\(target)".utf8)
        return Data(SHA256.hash(data: key)).base64EncodedString()
    }
}

/// One item per precise identity. The only mutable authorization state is its
/// protected value, not a file, process-local cache or separately stored index.
@MainActor package final class GrantStore {
    private let scope: () throws -> GrantScope
    private let keychain: any GrantKeychain

    package init() {
        scope = GrantScope.live
        keychain = SystemGrantKeychain()
    }

    init(scope: @escaping () throws -> GrantScope, keychain: any GrantKeychain) {
        self.scope = scope
        self.keychain = keychain
    }

    /// Non-mutating capability probe for the consent UI. A subsequent write
    /// may still fail and must not be reported as a remembered grant.
    package func available() -> Bool {
        do {
            _ = try read(scope(), account: nil)
            return true
        } catch { return false }
    }

    /// A one-connection choice after renewing macOS permission must not
    /// silently revive a previous persistent grant on the next task. A host
    /// without a protected group can only offer the one-connection choice.
    package enum Decision: Equatable {
        case prompt(canRemember: Bool)
        case reuse(UUID)
    }
    package func decision(_ identity: GrantIdentity, renewed: Bool) throws -> Decision {
        guard (try? scope()) != nil else { return .prompt(canRemember: false) }
        if renewed {
            try revoke(identity)
        } else if let generation = try current(identity) {
            return .reuse(generation)
        }
        return .prompt(canRemember: available())
    }

    /// Compare this generation again before each use. A new decision for the
    /// same identity must not restore an old connection's authorization.
    package func current(_ identity: GrantIdentity) throws -> UUID? {
        let scope = try scope()
        guard let record = try read(scope, account: identity.account(scope.uid)), record.identity == identity,
            record.identity.name.utf8.elementsEqual(identity.name.utf8)
        else { return nil }
        return record.generation
    }

    /// Only after an explicit native decision to remember. Never read, edit
    /// and rewrite a table: that could resurrect another process's revocations.
    package func save(_ identity: GrantIdentity) throws -> UUID {
        let scope = try scope()
        let account = identity.account(scope.uid)
        let generation = UUID()
        // Identity validation forbids line breaks. Store the binding and the
        // random generation together, in the same atomic SecItem operation.
        let fields = [
            String(scope.uid), identity.host, identity.owner, identity.target, identity.name,
            generation.uuidString,
        ]
        let values: [String: Any] = [
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: Data(fields.joined(separator: "\n").utf8),
        ]
        var item = scope.query(account)
        item.merge(values) { _, new in new }
        var status = keychain.add(item)
        if status == errSecDuplicateItem {
            // If a concurrent revoke won, don't retry the add.
            status = keychain.update(scope.query(account), values)
        }
        guard status == errSecSuccess else { throw GrantFailure.unavailable }
        return generation
    }

    package func revoke(_ identity: GrantIdentity) throws {
        let scope = try scope()
        try remove(scope.query(identity.account(scope.uid)))
    }

    /// One service-scoped delete, including grants from previous signed host
    /// versions. Does not depend on successfully reading each old item.
    package func revokeAll() throws { try remove(scope().query()) }

    private func remove(_ query: [String: Any]) throws {
        let status = keychain.delete(query)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw GrantFailure.unavailable }
    }

    package func entries() throws -> [GrantIdentity] {
        let scope = try scope()
        // Passwords must be fetched individually, not with MatchLimitAll.
        var query = scope.query()
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        query[kSecReturnAttributes as String] = true
        let (status, result) = keychain.copy(query)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess else { throw GrantFailure.unavailable }
        guard let items = result as? [[String: Any]] else { throw GrantFailure.invalidRecord }
        return try items.compactMap { item in
            guard let account = item[kSecAttrAccount as String] as? String else {
                throw GrantFailure.invalidRecord
            }
            // May have been revoked between the two reads.
            return try read(scope, account: account)?.identity
        }.sorted { $0.name < $1.name }
    }

    private func read(_ scope: GrantScope, account: String?) throws -> (identity: GrantIdentity, generation: UUID)?
    {
        var query = scope.query(account)
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnAttributes as String] = true
        query[kSecReturnData as String] = true
        let (status, result) = keychain.copy(query)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw GrantFailure.unavailable }
        guard let item = result as? [String: Any],
            item[kSecAttrAccessGroup as String] as? String == scope.group,
            item[kSecAttrService as String] as? String == scope.service,
            item[kSecAttrSynchronizable as String] as? Bool != true,
            item[kSecAttrAccessible as String] as? String == kSecAttrAccessibleWhenUnlockedThisDeviceOnly
                as String,
            let stored = item[kSecAttrAccount as String] as? String, account == nil || stored == account,
            let data = item[kSecValueData as String] as? Data, data.count <= 1024,
            let value = String(data: data, encoding: .utf8)
        else { throw GrantFailure.invalidRecord }
        let fields = value.components(separatedBy: "\n")
        guard fields.count == 6, fields[0] == String(scope.uid),
            let identity = try? GrantIdentity(
                host: fields[1], owner: fields[2], target: fields[3], name: fields[4]),
            stored == identity.account(scope.uid), let generation = UUID(uuidString: fields[5]),
            generation.uuidString == fields[5], generation.uuid.6 >> 4 == 4, generation.uuid.8 >> 6 == 2
        else { throw GrantFailure.invalidRecord }
        return (identity, generation)
    }
}
