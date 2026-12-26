import Foundation

/// Never persisted by the worker; a fresh live lease is issued on every
/// connection. Losing the system permission, owner, or generation is terminal.
package enum GrantLease: Equatable {
    case perTarget, connection
    case remembered(UUID)
    package func check(evidence: PermissionFlow.Evidence, current: () throws -> UUID?) throws {
        guard evidence != .missing else { throw Refusal.missingSystemPermission }
        switch self {
        case .perTarget: guard evidence == .target else { throw Refusal.permissionRevoked }
        case .connection: break
        case .remembered(let generation):
            guard (try? current()) == generation else { throw Refusal.permissionRevoked }
        }
    }
}
