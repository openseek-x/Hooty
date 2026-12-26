import Foundation

/// A signed app is not a specific running instance. Refuse to choose by
/// position, foreground status or the first window when more than one exists.
package struct InstancePolicy: Equatable, Sendable {
    package let pid: pid_t
    package let launched: Date
    package init(pid: pid_t, launched: Date) {
        self.pid = pid
        self.launched = launched
    }
    package static func choose(_ instances: [Self], launchable: Bool, expecting: Self? = nil) throws -> Self? {
        if instances.isEmpty, launchable, expecting == nil { return nil }
        guard instances.count == 1, let instance = instances.first, instance.pid > 1,
            expecting == nil || expecting == instance
        else { throw Refusal.stale }
        return instance
    }
}
