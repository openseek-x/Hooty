// Built in the offline preview only. Ad-hoc executables cannot link a
// separately signed update framework under mandatory library validation.
// There is no update feed for this build. Keep validation ON and link none.
import Foundation
import Observation

@MainActor @Observable public final class Updater {
    public init?(bundle: Bundle) { return nil }
    public let state = UpdateState.unavailable
    public let canCheckForUpdates = false
    public func start() {}
    public func checkForUpdates() {}
    public func restartToUpdate() {}
}
