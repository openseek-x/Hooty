// Included only in the independent preview's PiKit. Single-purpose headless
// probes do not enter SwiftUI. Each gets an empty, private HOME, no external
// plugins, no model credentials and no command or target supplied by a caller.
import Darwin
import Foundation

public enum PreviewSession {
    public static func prepare() {
        let args = Array(CommandLine.arguments.dropFirst())
        guard getuid() == geteuid(), geteuid() != 0, Bundle.main.bundleIdentifier == "local.hooty.preview2",
            (try? PreviewTrust.inspect()) != nil
        else { exit(77) }
        if args == ["--preview-check"] || args == ["--preview-inspect"] || args == ["--preview-cli"] {
            let inspect = args == ["--preview-inspect"]
            Task.detached {
                do {
                    let result = try await probe(inspect: inspect, cli: args == ["--preview-cli"])
                    exit(result)
                } catch {
                    print("preview: unavailable")
                    exit(78)
                }
            }
            dispatchMain()
        }
        // The app must not attach to the everyday Pi if opened by accident.
        let home = URL.homeDirectory
        var st = stat()
        guard args == ["--preview-workbench"], home.path == PreviewPin.home,
            ProcessInfo.processInfo.environment["HOME"] == home.path,
            ProcessInfo.processInfo.environment["CFFIXED_USER_HOME"] == home.path,
            ProcessInfo.processInfo.environment["TMPDIR"] == home.path + "/",
            ProcessInfo.processInfo.environment["PI_ROAM_MODEL_CATALOG"] == "offline",
            ProcessInfo.processInfo.environment["PATH"] == "/usr/bin:/bin:/usr/sbin:/sbin",
            getcwd(nil, 0).map({ buffer -> String in
                defer { free(buffer) }
                return String(cString: buffer)
            }) == home.path,
            home.resolvingSymlinksInPath().path == home.path,
            lstat(home.path, &st) == 0, st.st_mode & S_IFMT == S_IFDIR, st.st_uid == getuid(),
            st.st_mode & 0o077 == 0
        else { exit(77) }
    }
    private static func probe(inspect: Bool, cli: Bool) async throws -> Int32 {
        let scratch = URL(fileURLWithPath: "/private/tmp/hp-" + UUID().uuidString.prefix(12), isDirectory: true)
        guard mkdir(scratch.path, 0o700) == 0 else { return 78 }
        defer { try? FileManager.default.removeItem(at: scratch) }
        let payload = Bundle.main.bundleURL.appending(
            path: "Contents/Resources/runtime", directoryHint: .isDirectory)
        let root = scratch.appending(path: "runtime", directoryHint: .isDirectory)
        let copy = try copyRuntime(from: payload, into: root)
        let script = copy.roam.deletingLastPathComponent().deletingLastPathComponent().appending(
            path: "preview.mjs")
        let environment = [
            "HOME": scratch.path, "TMPDIR": scratch.path + "/", "CFFIXED_USER_HOME": scratch.path,
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8", "PI_ROAM_MODEL_CATALOG": "offline",
        ]
        if cli {
            return try await PreviewCLI.run(
                copy: copy, payload: payload, root: root, home: scratch, environment: environment)
        }
        let outcome = try await ChildProcess.run(
            copy.node, [script.path, inspect ? "inspect" : "check"], environment: environment, directory: scratch,
            keepOutput: true, deadline: .seconds(inspect ? 180 : 60),
            computer: { ComputerLaunch.witness(for: copy, payload: payload, root: root) })
        // Only fixed diagnostics may leave this isolated session.
        let markers = [
            "windowBlocked", "windowsUnavailable", "instanceUnavailable",
            "ready", "listed", "inspected", "declined", "missing_system_permission", "panel_not_visible",
            "host_unavailable", "locked", "foreground", "permission_unavailable", "expired", "uncertain",
            "unavailable", "blocked", "no_witness", "worker_failure", "catalog_changed", "not_found",
            "unsupported", "outOfScope", "stopped", "busy", "unknown", "empty", "permissionRevoked", "stale",
        ]
        let lines = String(decoding: outcome.output, as: UTF8.self).split(separator: "\n").map(String.init)
        for line in lines where markers.contains(line) { print("preview: " + line) }
        guard outcome.end == .exited(0), lines.last == (inspect ? "inspected" : "listed") else { return 79 }
        return 0
    }
}
