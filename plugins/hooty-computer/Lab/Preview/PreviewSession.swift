// Included only in the independent preview's PiKit. Single-purpose headless
// probes do not enter SwiftUI. Each gets an empty, private HOME, no external
// plugins, no model credentials and no command or target supplied by a caller.
import Darwin
import Foundation

public enum PreviewSession {
    public static func prepare() {
        let args = Array(CommandLine.arguments.dropFirst())
        guard getuid() == geteuid(), geteuid() != 0, Bundle.main.bundleIdentifier == PreviewPin.identifier,
            (try? PreviewTrust.inspect()) != nil
        else { exit(77) }
        let command: String
        switch PreviewPin.identifier {
        case "local.hooty.preview2": command = "--preview-inspect"
        case "local.hooty.preview3": command = "--preview-fill"
        case "local.hooty.preview4": command = "--preview-audit"
        default: exit(77)
        }
        if args == ["--preview-check"] || args == ["--preview-cli"]
            || args == [command]
        {
            let mode = String(args[0].dropFirst("--preview-".count))
            Task.detached {
                do {
                    let result = try await probe(mode)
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
        guard PreviewPin.identifier == "local.hooty.preview2", args == ["--preview-workbench"],
            home.path == PreviewPin.home,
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
    private static func probe(_ mode: String) async throws -> Int32 {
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
        if mode == "cli" {
            return try await PreviewCLI.run(
                copy: copy, payload: payload, root: root, home: scratch, environment: environment)
        }
        let outcome = try await ChildProcess.run(
            copy.node, [script.path, mode], environment: environment, directory: scratch,
            keepOutput: true, deadline: .seconds(mode == "fill" ? 250 : mode == "check" ? 60 : 180),
            computer: { ComputerLaunch.witness(for: copy, payload: payload, root: root) })
        // Only fixed diagnostics may leave this isolated session.
        let markers = [
            "auditDiscovery", "auditBinding", "auditOriginalInstance", "auditFile", "auditAuthority",
            "auditAttachment",
            "noWindow", "severalWindows", "minimizedWindow", "elementOwner", "zoomOwner", "editorOwner",
            "attributeDenied",
            "documentIdentity", "documentHierarchy", "documentChildren", "documentRole", "documentLayout",
            "documentEditors", "documentReadOnly", "documentLabel", "documentNotEmpty", "documentValue",
            "labelUnavailable", "sensitiveField", "interface_changed", "actionExpired", "actionDeclined",
            "actionNotVisible", "no_selection", "verified_fill", "postcheck_failed", "wrong_window", "no_editor",
            "windowBlocked", "windowsUnavailable", "instanceUnavailable",
            "ready", "listed", "inspected", "diagnosed", "declined", "missing_system_permission",
            "panel_not_visible",
            "host_unavailable", "locked", "foreground", "permission_unavailable", "expired", "uncertain",
            "unavailable", "blocked", "no_witness", "worker_failure", "catalog_changed", "not_found",
            "unsupported", "outOfScope", "stopped", "busy", "unknown", "empty", "permissionRevoked", "stale",
        ]
        let lines = String(decoding: outcome.output, as: UTF8.self).split(separator: "\n").map(String.init)
        for line in lines where markers.contains(line) { print("preview: " + line) }
        let expected = ["check": "listed", "fill": "verified_fill", "inspect": "inspected", "audit": "diagnosed"]
        guard outcome.end == .exited(0), let marker = expected[mode], lines.last == marker
        else { return 79 }
        return 0
    }
}
