import Darwin
import Foundation

/// A restriction supplied by a trusted host, not an alternative to any of
/// the application, field or review checks. No AX path goes out on the wire.
/// Only a private, newly empty, local test document can be bound this way.
package struct BoundDocument: Sendable {
    let url: URL
    // nil is an inspection-only binding; it can never mint a write receipt.
    let text: String?
    private let device: dev_t
    private let inode: ino_t
    private let modified: Int64

    package init(url: URL, device: dev_t, inode: ino_t, modified: Int64, text: String? = nil) throws {
        guard url.isFileURL, url.host?.isEmpty != false, url.baseURL == nil, url.query == nil,
            url.fragment == nil, url.path.hasPrefix("/private/tmp/"),
            url.pathComponents.count == 5, !url.pathComponents.contains(".."), !url.pathComponents.contains("."),
            !url.path.contains("//"), !url.path.utf8.contains(0),
            PermissionFlow.plain(url.lastPathComponent, limit: 96),
            !ControlLabels.sensitive(url.lastPathComponent), text.map(Surface.valid) ?? true
        else { throw Refusal.outOfScope }
        self.url = url
        self.device = device
        self.inode = inode
        self.modified = modified
        self.text = text
        try checkFile()
    }

    package func checkFile() throws {
        var parent = stat()
        var state = stat()
        let fd = open(url.path, O_EVTONLY | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw Refusal.stale }
        defer { close(fd) }
        guard getuid() == geteuid(), getuid() != 0,
            lstat(url.deletingLastPathComponent().path, &parent) == 0, parent.st_uid == getuid(),
            parent.st_mode & S_IFMT == S_IFDIR, parent.st_mode & 0o077 == 0,
            fstat(fd, &state) == 0, state.st_mode & S_IFMT == S_IFREG, state.st_uid == getuid(),
            state.st_dev == device, state.st_ino == inode, state.st_nlink == 1, state.st_size == 0,
            state.st_mode & 0o7777 == 0o600, state.st_mtimespec.tv_sec == modified / 1_000_000_000,
            state.st_mtimespec.tv_nsec == modified % 1_000_000_000
        else { throw Refusal.stale }
    }

    /// Compare a *representation*, never open, standardize or follow a path
    /// learned from AX. A basename, symlink, title or remote host is not proof.
    func check(_ document: CFTypeRef?) throws {
        // macOS can shorten /private/tmp to /tmp for an existing file.
        // Accept only that exact system mapping, not arbitrary aliases.
        var spellings = [url]
        if let root = realpath("/tmp", nil) {
            defer { free(root) }
            if String(cString: root) == "/private/tmp" {
                spellings.append(URL(fileURLWithPath: String(url.path.dropFirst(8)), isDirectory: false))
            }
        }
        guard let document, let value = (document as? String) ?? (document as? URL)?.absoluteString,
            spellings.contains(where: { file in
                [file.absoluteString, file.path, "file://localhost" + file.path(percentEncoded: true)].contains(
                    where: { $0.utf8.elementsEqual(value.utf8) })
            })
        else { throw Refusal.outOfScope }
        try checkFile()
    }
}
