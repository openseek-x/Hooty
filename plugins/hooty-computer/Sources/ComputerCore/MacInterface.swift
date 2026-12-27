import AppKit
import CryptoKit
import Security
import UniformTypeIdentifiers

/// Task-oriented, metadata-only. A host supplies URLs from macOS, never the
/// model. No application enumeration, window title, document URL or PID on the
/// agent wire. This type deliberately cannot start or control an application.
package struct MacInterface: Equatable, Sendable {
    package enum Intent: String, CaseIterable, Sendable {
        case text, richText, spreadsheet, presentation, image, pdf, named
        var content: UTType {
            switch self {
            case .text: .plainText
            case .richText: .rtf
            case .named: .applicationBundle
            case .spreadsheet: .spreadsheet
            case .presentation: .presentation
            case .image: .image
            case .pdf: .pdf
            }
        }
    }
    // An explicit application name is a filter, never an executable path or
    // a Launch Services identifier. For an already running app, do not need
    // a document association. Only signed, matching metadata leaves the Mac.
    @MainActor package static func discover(for intent: Intent, query: String? = nil) throws -> [Self] {
        if let query, !safeComponent(query) || excluded(query) { throw Refusal.outOfScope }
        if intent == .named {
            guard let query else { throw Refusal.outOfScope }
            let running = NSWorkspace.shared.runningApplications.compactMap { app -> URL? in
                guard !app.isTerminated, app.activationPolicy == .regular, let path = app.bundleURL,
                    sameName(path, query)
                else { return nil }
                return path
            }
            // Probe only the exact bundle name. No recursive scan, recent-item
            // query, launch, or enumeration of the Applications directories.
            let roots = FileManager.default.urls(
                for: .applicationDirectory, in: [.systemDomainMask, .localDomainMask, .userDomainMask])
            let matches = try namedBundles(query, in: roots)
            let candidates = try resolve(for: intent, query: query) { _ in running + matches }
            return candidates.filter { candidate in
                candidate.mayStart || running.contains { $0.path == candidate.location.path }
            }
        }
        return try resolve(for: intent, query: query) { NSWorkspace.shared.urlsForApplications(toOpen: $0) }
    }
    static func namedBundles(_ name: String, in roots: [URL]) throws -> [URL] {
        guard safeComponent(name), !excluded(name) else { throw Refusal.outOfScope }
        return roots.compactMap { folder in
            let file = folder.appendingPathComponent(name + ".app", isDirectory: true)
            guard admissibleLocation(file), let checked = try? MacCatalog.one([file]),
                let spelling = try? checked.resourceValues(forKeys: [.nameKey]).name
            else { return nil }
            let actual = folder.appendingPathComponent(spelling, isDirectory: true)
            guard sameName(actual, name), admissibleLocation(actual) else { return nil }
            return actual
        }
    }
    static func mayLaunch(_ info: [String: Any]) -> Bool {
        if let docs = info["CFBundleDocumentTypes"] as? [[String: Any]],
            docs.contains(where: { $0["CFBundleTypeRole"] as? String == "Editor" })
        {
            return true
        }
        return info["LSApplicationCategoryType"] as? String == "public.app-category.productivity"
    }
    static func sameName(_ url: URL, _ name: String) -> Bool {
        url.deletingPathExtension().lastPathComponent.compare(
            name, options: [.caseInsensitive, .widthInsensitive]) == .orderedSame
    }
    static func resolve(for intent: Intent, query: String? = nil, source: (UTType) -> [URL]) throws -> [Self] {
        if let query, !safeComponent(query) || excluded(query) { throw Refusal.outOfScope }
        let results = source(intent.content).filter { path in query.map { sameName(path, $0) } ?? true }
        guard results.count <= 32 else { throw MacCatalog.Failure.ambiguous }
        var identities = [Self]()
        var ids = Set<String>()
        var names = Set<String>()
        var seen = Set<String>()
        for url in results where seen.insert(url.path).inserted {
            guard let target = try? inspect(url, editor: intent != .named) else { continue }
            let key = target.name.folding(
                options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
                locale: Locale(identifier: "en_US_POSIX"))
            guard ids.insert(target.identifier.lowercased()).inserted, names.insert(key).inserted,
                identities.count < 8
            else { throw MacCatalog.Failure.ambiguous }
            identities.append(target)
        }
        return identities
    }
    package let name: String
    private let bundle: URL
    private let identifier: String
    private let team: String?
    let slices: ExecutableSlices
    private let editor, mayStart: Bool
    package var applicationID: String { identifier }
    package var location: URL { bundle }
    package var launchable: Bool { mayStart }
    // Never an authority. Both signatures and inode/device are rechecked
    // after any user wait and against the actual live code object.
    package var identity: String {
        let tuple = [
            name, bundle.path, identifier, team ?? "", slices.binding, String(device), String(inode),
        ]
        return SHA256.hash(data: Data(tuple.joined(separator: "\0").utf8)).map { String(format: "%02x", $0) }
            .joined()
    }
    private let device: dev_t
    private let inode: ino_t

    private static func safeComponent(_ value: String) -> Bool {
        guard !value.isEmpty, value.utf8.count <= 80,
            value == value.trimmingCharacters(in: .whitespacesAndNewlines),
            value.unicodeScalars.allSatisfy({
                CharacterSet.alphanumerics.contains($0) || CharacterSet(charactersIn: " +-_").contains($0)
                    || CharacterSet.nonBaseCharacters.contains($0)
            })
        else { return false }
        return value.unicodeScalars.contains(where: CharacterSet.letters.contains)
    }
    static func admissibleLocation(_ url: URL) -> Bool {
        guard url.isFileURL, url.host?.isEmpty != false, url.query == nil, url.fragment == nil,
            url.path == url.standardizedFileURL.path, url.pathExtension == "app", url.path.hasPrefix("/"),
            safeComponent(url.deletingPathExtension().lastPathComponent),
            !excluded(url.deletingPathExtension().lastPathComponent)
        else { return false }
        // Don't traverse remote mounts, cloud placeholders or embedded helpers.
        return !["/Volumes/", "/Network/", "/net/", "/private/tmp/", "/private/var/"].contains(
            where: url.path.hasPrefix)
            && !url.pathComponents.dropLast().contains(where: {
                $0.lowercased().hasSuffix(".app")
                    || ["CloudStorage", "Mobile Documents", "AppTranslocation"].contains($0)
            })
    }
    private static func excluded(_ value: String) -> Bool {
        let key = value.folding(
            options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
            locale: Locale(identifier: "en_US_POSIX")
        )
        .filter { $0.isLetter || $0.isNumber }
        return [
            "hooty", "piroam", "computerpilot", "systempreferences", "systemsettings", "securityagent",
            "authorizationhost", "loginwindow", "keychainaccess", "browser", "safari", "chromium", "chrome",
            "firefox", "microsoftedge", "系统设置", "浏览器", "terminal", "iterm", "xcode", "automator", "scripteditor",
            "快捷指令", "shortcuts", "keychain", "password", "authenticator", "credential", "systemevents",
            "securityui", "installer", "remotedesktop", "screensharing", "accessibilityinspector", "console",
            "activitymonitor", "directoryutility", "diskutility", "vscode", "visualstudiocode",
            "wechatwebdevtools", "electronhelper", "brave", "vivaldi", "webkit", "webview", "tabbit", "operaapp",
            "arcapp",
        ].contains(where: key.contains)
    }
    // An initial narrow pool of ordinary user-facing document apps. Merely
    // checking a display name cannot rule out browsers or system auth agents.
    static func eligible(_ plist: [String: Any], name: String, identifier: String, editor: Bool = true) -> Bool {
        guard safeComponent(name), !excluded(name), !excluded(identifier),
            identifier != Bundle.main.bundleIdentifier,
            plist["CFBundleName"] as? String == name,
            let executable = plist["CFBundleExecutable"] as? String, safeComponent(executable),
            !excluded(executable),
            plist["CFBundlePackageType"] as? String == "APPL", plist["NSExtension"] == nil,
            identifier.utf8.count <= 160,
            identifier.utf8.allSatisfy({
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
                    || [45, 46].contains($0)
            })
        else { return false }
        if editor {
            guard let docs = plist["CFBundleDocumentTypes"] as? [[String: Any]],
                docs.contains(where: { $0["CFBundleTypeRole"] as? String == "Editor" })
            else { return false }
        }
        for flag in ["LSUIElement", "LSBackgroundOnly"] where plist[flag] != nil {
            guard plist[flag] as? Bool == false else { return false }
        }
        if let raw = plist["CFBundleURLTypes"] {
            guard let types = raw as? [[String: Any]] else { return false }
            for type in types {
                guard let schemes = type["CFBundleURLSchemes"] as? [String], !schemes.isEmpty,
                    schemes.allSatisfy({ !["http", "https", "file"].contains($0.lowercased()) })
                else { return false }
            }
        }
        return true
    }
    private static func inspect(_ source: URL, editor: Bool) throws -> Self {
        guard admissibleLocation(source) else { throw Refusal.outOfScope }
        let url = try MacCatalog.one([source])
        guard try url.resourceValues(forKeys: [.volumeIsLocalKey]).volumeIsLocal == true else {
            throw Refusal.outOfScope
        }
        // The same signature and interface rules everywhere; a path does not
        // confer Apple identity or determine how an app would be controlled.
        let condition =
            "anchor apple or (anchor apple generic and ((certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists) or certificate leaf[field.1.2.840.113635.100.6.1.9] exists))"
        let signed = try MacCatalog.signature(at: url, condition: condition)
        let team = signed.info[kSecCodeInfoTeamIdentifier as String] as? String
        if signed.identifier.hasPrefix("com.apple.") {
            guard try MacCatalog.signature(at: url, condition: "anchor apple").hash == signed.hash else {
                throw Refusal.outOfScope
            }
        } else if team?.isEmpty != false {
            throw Refusal.outOfScope
        }
        let name = url.deletingPathExtension().lastPathComponent
        guard eligible(signed.plist, name: name, identifier: signed.identifier, editor: editor),
            let executable = signed.plist["CFBundleExecutable"] as? String
        else { throw Refusal.outOfScope }
        let file = url.appendingPathComponent("Contents/MacOS/" + executable)
        var st = stat()
        guard file.path.utf8.elementsEqual(file.standardizedFileURL.resolvingSymlinksInPath().path.utf8),
            lstat(file.path, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_mode & 0o022 == 0,
            access(file.path, X_OK) == 0
        else { throw Refusal.outOfScope }
        guard let main = signed.info[kSecCodeInfoMainExecutable as String] as? URL,
            main.path.utf8.elementsEqual(file.path.utf8)
        else { throw Refusal.outOfScope }
        let slices = try ExecutableSlices.inspect(
            bundle: url, file: file, stamp: st,
            condition: signed.identifier.hasPrefix("com.apple.") ? "anchor apple" : condition,
            identifier: signed.identifier, team: team, primary: signed.hash)
        return Self(
            name: name, bundle: url, identifier: signed.identifier, team: team, slices: slices,
            editor: editor, mayStart: mayLaunch(signed.plist), device: st.st_dev, inode: st.st_ino)
    }
    package func verifyRunning(_ pid: pid_t) throws {
        try MacCatalog.validateRunning(bundle: bundle, hashes: slices.hashes, pid: pid)
    }
    package func revalidate() throws {
        guard try Self.inspect(bundle, editor: editor) == self else { throw Refusal.stale }
    }
}
