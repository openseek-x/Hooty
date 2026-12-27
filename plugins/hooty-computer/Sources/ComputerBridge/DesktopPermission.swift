import AppKit
import ComputerCore

/// Exists only inside the authenticated Launch Services process. Nothing on
/// the agent wire represents a grant, a decision or a persistence preference.
@MainActor final class DesktopPermission {
    let pin: MacInterface
    private let identity: GrantIdentity
    private let store = GrantStore()
    private var lease: GrantLease?
    private var requested = false
    init(pin: MacInterface, host: String, owner: String) throws {
        self.pin = pin
        identity = try GrantIdentity(host: host, owner: owner, target: pin.identity, name: pin.name)
    }
    private var evidence: PermissionFlow.Evidence { SystemAccess.evidence(pin.applicationID) }
    private var online: Bool { PilotApp.connected() && NativePermission.unlocked() && !Task.isCancelled }
    func require() throws {
        guard online else { throw Refusal.stopped }
        guard let lease else { throw Refusal.permissionRevoked }
        try lease.check(evidence: evidence, current: { try store.current(identity) })
    }
    func authorize(_ reason: String) async -> String {
        guard !requested, PermissionFlow.plain(reason, limit: 160) else { return "outOfScope" }
        requested = true
        let deadline = ContinuousClock.now + .seconds(45)
        var renewed = false
        var remembered: UUID?
        var wantsPersistence = false
        var confirmed = false
        let result = await PermissionFlow.run(
            connected: PilotApp.connected, unlocked: NativePermission.unlocked,
            valid: { (try? self.pin.revalidate()) != nil }, evidence: { self.evidence },
            requestSystem: {
                renewed = true
                SystemAccess.prompt(self.pin.applicationID)
            },
            wait: {
                guard ContinuousClock.now < deadline else { return false }
                try? await Task.sleep(for: .milliseconds(200))
                return !Task.isCancelled
            },
            confirm: {
                #if HOOTY_LOCAL_PREVIEW && HOOTY_DOCUMENT_AUDIT
                    guard self.online,
                        let panel = try? PermissionFlow.application(
                            name: self.pin.name, identifier: self.pin.applicationID,
                            reason: reason, canRemember: false, readOnly: true),
                        NSApp.setActivationPolicy(.accessory)
                    else { return .expired }
                #else
                    let available: Bool
                    do {
                        switch try self.store.decision(self.identity, renewed: renewed) {
                        case .reuse(let generation):
                            remembered = generation
                            return .granted
                        case .prompt(let canRemember): available = canRemember
                        }
                    } catch { return .outOfScope }
                    guard self.online,
                        let panel = try? PermissionFlow.application(
                            name: self.pin.name, identifier: self.pin.applicationID, reason: reason,
                            canRemember: available), NSApp.setActivationPolicy(.accessory)
                    else { return .expired }
                #endif
                defer { NSApp.setActivationPolicy(.prohibited) }
                let response = await panel.present(for: .seconds(75)) { self.online && self.evidence != .missing }
                switch response {
                case .alertFirstButtonReturn: return .declined
                case .alertSecondButtonReturn:
                    confirmed = true
                    wantsPersistence = panel.wantsPersistence
                    return .granted
                default: return panel.visibleOnCurrentSpace ? .expired : .panelNotVisible
                }
            })
        guard result == .granted else { return result.rawValue }
        guard online else { return "expired" }
        do {
            if let remembered {
                lease = .remembered(remembered)
            } else if confirmed && wantsPersistence {
                lease = .remembered(try store.save(identity))
            } else if confirmed {
                lease = .connection
            } else {
                lease = .perTarget
            }
            try require()
            return "granted"
        } catch {
            lease = nil
            return "permissionRevoked"
        }
    }
    func review(_ change: Surface.Change) async throws {
        // Non-committing navigation stays within application permission.
        // A change to a document, a preference or an exclusive selection
        // may sync or cause a side effect. Never infer safety from its label.
        try require()
        if change.operation == .scroll && change.role == "scrollBar" { return }
        try await confirm(ChangeReview(name: pin.name, change: change))
    }
    func confirm(_ change: ChangeReview, for limit: Duration = .seconds(27)) async throws {
        try require()
        try pin.revalidate()
        guard NSApp.setActivationPolicy(.accessory) else { throw Refusal.actionNotVisible }
        defer { NSApp.setActivationPolicy(.prohibited) }
        let panel = change.panel()
        // The original AX receipt, not the dialog, owns the final deadline.
        let result = await panel.present(for: limit) { (try? self.require()) != nil }
        guard result != .alertFirstButtonReturn else { throw Refusal.actionDeclined }
        try require()
        guard panel.visibleOnCurrentSpace else { throw Refusal.actionNotVisible }
        guard result == .alertSecondButtonReturn else { throw Refusal.actionExpired }
        try pin.revalidate()
        try require()
    }
}
