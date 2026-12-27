import Foundation
import Synchronization

/// Populated by the trusted host, never decoded from a tool argument.
public struct WindowTarget: Equatable, Sendable {
    public let bundleID: String
    public let pid: Int32
    public let launchedAt: Date
    public let windowID: String

    public init(bundleID: String, pid: Int32, launchedAt: Date, windowID: String) {
        self.bundleID = bundleID
        self.pid = pid
        self.launchedAt = launchedAt
        self.windowID = windowID
    }
}

/// This build is deliberately not a general purpose desktop controller.
/// A new target requires a reviewed adapter and an explicit policy change.
public enum Scope {
    public static let fixtureID = "local.hooty.ComputerFixture"
    public static func check(_ target: WindowTarget) throws {
        guard target.bundleID == fixtureID, target.pid > 0,
            ["draft-a", "draft-b"].contains(target.windowID)
        else { throw Refusal.outOfScope }
    }
}

public enum Refusal: Error, Equatable, Sendable {
    case outOfScope, missingSystemPermission, needsApplicationGrant, busy, stopped
    case stale, unsupported, sensitiveField, labelUnavailable, invalidText, noChange, confirmationExpired,
        unavailable
    // Bounded reasons, never AX attributes, labels, paths or native errors.
    case documentIdentity, documentHierarchy, documentChildren, documentRole, documentLayout, documentEditors,
        documentReadOnly, documentLabel, documentNotEmpty, documentValue
    case foreground, actionDeclined, actionExpired, actionNotVisible, permissionRevoked
    // 截图需要的屏幕录制权限，与辅助功能权限分开。
    case missingScreenPermission
    // 要选中的文字在输入框里没有，或出现不止一次。
    case textNotFound, textRepeated
}

public enum DesktopAction: Equatable, Sendable {
    case replaceText(String)
    case resize(WindowPreset)
    case interact(Interaction)
    /// Only a local fixture event in this build. No messaging or network API.
    case submit
}

public struct Submission: Equatable, Sendable {
    public let recipient: String
    public let receipt: Int
    public static func == (lhs: Submission, rhs: Submission) -> Bool {
        lhs.receipt == rhs.receipt && lhs.recipient.utf8.elementsEqual(rhs.recipient.utf8)
    }
    public init(recipient: String, receipt: Int) {
        self.recipient = recipient
        self.receipt = receipt
    }
}

/// Private to the driver/host. Never log a form, draft, or raw AX attributes.
public struct Form: Sendable, Equatable {
    public let target: WindowTarget
    public let documentID: String
    public let fieldID: String
    public let text: String
    public let submission: Submission?
    public let tree: [NativeNode]
    public let window: NativeWindow?
    public let interaction: InteractionState?

    public init(
        target: WindowTarget, documentID: String, fieldID: String, text: String,
        submission: Submission? = nil, tree: [NativeNode] = [], window: NativeWindow? = nil,
        interaction: InteractionState? = nil
    ) {
        self.target = target
        self.documentID = documentID
        self.fieldID = fieldID
        self.text = text
        self.submission = submission
        self.tree = tree
        self.window = window
        self.interaction = interaction
    }

    // Swift String == considers canonical Unicode equivalents equal. Here the precise
    // bytes the owner saw must still be present, including combining marks and spaces.
    public static func == (lhs: Form, rhs: Form) -> Bool {
        lhs.target == rhs.target && lhs.documentID.utf8.elementsEqual(rhs.documentID.utf8)
            && lhs.fieldID.utf8.elementsEqual(rhs.fieldID.utf8) && lhs.text.utf8.elementsEqual(rhs.text.utf8)
            && lhs.submission == rhs.submission && lhs.tree == rhs.tree && lhs.window == rhs.window
            && lhs.interaction == rhs.interaction
    }
}

/// One per dispatch. Revocation and the final admission decision share this lock.
/// Drivers must claim after resolving the exact receiver, just before the OS call.
public final class DispatchPermit: Sendable {
    private enum State { case ready, cancelled, claimed }
    private let state = Mutex(State.ready)
    private let expires: ContinuousClock.Instant
    private let now: @Sendable () -> ContinuousClock.Instant
    init(
        expires: ContinuousClock.Instant = .now + .seconds(5),
        now: @escaping @Sendable () -> ContinuousClock.Instant = { .now }
    ) {
        self.expires = expires
        self.now = now
    }
    // Early check avoids re-reading the window if a queued operation was revoked.
    // The atomic claim immediately before dispatch remains mandatory.
    var pending: Bool { state.withLock { $0 == .ready && !Task.isCancelled && now() < expires } }
    public func claim() -> Bool {
        state.withLock {
            guard $0 == .ready, !Task.isCancelled, now() < expires else { return false }
            $0 = .claimed
            return true
        }
    }
    var claimed: Bool { state.withLock { $0 == .claimed } }
    func revoke() { state.withLock { if $0 == .ready { $0 = .cancelled } } }
}

public protocol WindowDriver: Actor {
    /// Must not request system permissions, raise windows or enumerate other apps.
    func systemReady() -> Bool
    func read(_ target: WindowTarget) async throws -> Form
    /// Revalidate `expected` immediately before claiming. Throw on refusal or uncertain delivery.
    func perform(_ operation: DesktopAction, expecting expected: Form, permit: DispatchPermit) async throws
}
