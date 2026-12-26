import Foundation

/// The window server's number is not a durable identity. The host assigns a new
/// revision whenever the document, UI, window owner or permission changes.
public struct CaptureIdentity: Sendable, Equatable {
    public let pid: Int32
    public let windowNumber: UInt32
    public let revision: UUID
    public init(pid: Int32, windowNumber: UInt32, revision: UUID) {
        self.pid = pid
        self.windowNumber = windowNumber
        self.revision = revision
    }
}

public enum CaptureRisk: Sendable {
    case reviewedFixture, secureField, modal, incomplete, unrecognized
}

/// A single-use permit. Pass in only authoritative observations, never model data.
/// No pixels can leave this closure until ownership and scope have been rechecked.
@MainActor public final class CaptureGuard {
    private let pinned: CaptureIdentity
    private var used = false
    private var revoked = false

    public init(pinned: CaptureIdentity) { self.pinned = pinned }
    public func revoke() { revoked = true }

    private func validate(_ state: (CaptureIdentity, CaptureRisk)) throws {
        guard !revoked, !Task.isCancelled else { throw Refusal.stopped }
        guard pinned.pid > 0, pinned.windowNumber != 0, state.0 == pinned else { throw Refusal.stale }
        guard state.1 == .reviewedFixture else { throw Refusal.unsupported }
    }

    public func capture<Frame>(
        inspect: () throws -> (CaptureIdentity, CaptureRisk),
        acquire: @MainActor () async throws -> Frame
    ) async throws -> Frame {
        guard !used else { throw Refusal.stale }
        used = true
        try validate(inspect())
        let frame = try await acquire()
        guard !revoked, !Task.isCancelled else { throw Refusal.stopped }
        try validate(inspect())
        return frame
    }
}
