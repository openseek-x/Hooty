import AppKit
import Security
import UniformTypeIdentifiers

/// Task-oriented, metadata-only. A host supplies URLs from macOS, never the
/// model. No application enumeration, window title, document URL or PID on the
/// agent wire. This type deliberately cannot start or control an application.
package struct MacInterface: Equatable, Sendable {
    package enum Intent: CaseIterable, Sendable {
        case text, spreadsheet, presentation, image, pdf
        var content: UTType {
            switch self {
            case .text: .plainText
            case .spreadsheet: .spreadsheet
            case .presentation: .presentation
            case .image: .image
            case .pdf: .pdf
            }
        }
    }
    // Not wired to remote tools until a production host is enrolled. No file
    // is opened and no URL of a personal document is needed for this lookup.
    @MainActor package static func discover(for intent: Intent) throws -> [Self] {
        try resolve(for: intent) { NSWorkspace.shared.urlsForApplications(toOpen: $0) }
    }
    static func resolve(for intent: Intent, source: (UTType) -> [URL]) throws -> [Self] {
        let results = source(intent.content)
        guard results.count <= 32 else { throw MacCatalog.Failure.ambiguous }
        var identities = [Self]()
        var ids = Set<String>()
        var names = Set<String>()
        var seen = Set<URL>()
        for url in results where seen.insert(url).inserted {
            guard let target = try? inspect(url) else { continue }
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
    private let hash: Data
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
            "firefox", "microsoftedge", "系统设置", "浏览器",
        ].contains(where: key.contains)
    }
    // An initial narrow pool of ordinary user-facing document apps. Merely
    // checking a display name cannot rule out browsers or system auth agents.
    static func eligible(_ plist: [String: Any], name: String, identifier: String) -> Bool {
        guard safeComponent(name), !excluded(name), !excluded(identifier),
            identifier != Bundle.main.bundleIdentifier,
            plist["CFBundleName"] as? String == name,
            let executable = plist["CFBundleExecutable"] as? String, safeComponent(executable),
            !excluded(executable),
            plist["CFBundlePackageType"] as? String == "APPL", plist["NSExtension"] == nil,
            let docs = plist["CFBundleDocumentTypes"] as? [[String: Any]],
            docs.contains(where: { $0["CFBundleTypeRole"] as? String == "Editor" })
        else { return false }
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
    private static func inspect(_ source: URL) throws -> Self {
        guard admissibleLocation(source) else { throw Refusal.outOfScope }
        let url = try MacCatalog.one([source])
        guard try url.resourceValues(forKeys: [.volumeIsLocalKey]).volumeIsLocal == true else {
            throw Refusal.outOfScope
        }
        // The same signature and interface rules everywhere; a path does not
        // confer Apple identity or determine how an app would be controlled.
        let condition =
            "anchor apple or (anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists)"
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
        guard eligible(signed.plist, name: name, identifier: signed.identifier),
            let executable = signed.plist["CFBundleExecutable"] as? String
        else { throw Refusal.outOfScope }
        let file = url.appendingPathComponent("Contents/MacOS/" + executable)
        var st = stat()
        guard file.path.utf8.elementsEqual(file.standardizedFileURL.resolvingSymlinksInPath().path.utf8),
            lstat(file.path, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_mode & 0o022 == 0,
            access(file.path, X_OK) == 0
        else { throw Refusal.outOfScope }
        return Self(
            name: name, bundle: url, identifier: signed.identifier, team: team, hash: signed.hash,
            device: st.st_dev, inode: st.st_ino)
    }
    package func revalidate() throws {
        guard try Self.inspect(bundle) == self else { throw Refusal.stale }
    }
}
