import Foundation

/// Only evidence provided by the native host, never a list from the agent. No
/// window titles, paths, or UI text are needed to decide whether we can read.
public enum NativePreflight {
    public enum Status: String, Sendable {
        case missingSystemPermission, nativeHostRequired, appGrantRequired
    }

    // A CLI, terminal or Node child is never a trusted native host. Even if it
    // happens to inherit AX trust this says nothing about the signed app's TCC.
    public static func check(systemReady: Bool, nativeHost: Bool) -> Status {
        guard systemReady else { return .missingSystemPermission }
        guard nativeHost else { return .nativeHostRequired }
        return .appGrantRequired
    }

    struct Instance: Equatable, Sendable {
        let bundleID: String
        let pid: Int32
        let launchedAt: Date
        let bundleURL: URL
        let executableURL: URL
    }

    static func validate(_ target: WindowTarget, expectedBundle: URL, actual: Instance?) throws {
        try Scope.check(target)
        guard let actual,
            actual.pid == target.pid, actual.launchedAt == target.launchedAt,
            actual.bundleID == target.bundleID, expectedBundle.isFileURL,
            expectedBundle.lastPathComponent == "ComputerFixture.app",
            actual.bundleURL.path.utf8.elementsEqual(expectedBundle.path.utf8),
            actual.executableURL.path.utf8.elementsEqual(
                expectedBundle.appendingPathComponent("Contents/MacOS/ComputerFixture").path.utf8)
        else { throw Refusal.stale }
    }

    /// App-specific stable identifiers, *not* a localized title or a position.
    /// If an identifier could not be read, uniqueness has not been established.
    static func windowIndex(for target: WindowTarget, identifiers: [String?]) throws -> Int {
        try Scope.check(target)
        guard identifiers.count <= 4, identifiers.allSatisfy({ $0?.isEmpty == false }) else {
            throw Refusal.unavailable
        }
        let matches = identifiers.indices.filter { identifiers[$0] == target.windowID }
        guard matches.count == 1, let index = matches.first else { throw Refusal.stale }
        return index
    }
}
