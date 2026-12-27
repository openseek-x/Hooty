import AppKit
import ComputerCore
import Darwin
import Security

/// Launch Services gives the app its own TCC identity. Only an identical, signed
/// relay can exchange messages with it. In desktop mode, also require a live
/// launch witness; the older pilot handshake alone cannot open this channel.
enum PilotChannel {
    #if HOOTY_LOCAL_PREVIEW
        static let desktop = true  // malformed and renamed bundles must not enter a pilot
    #elseif HOOTY_LOCAL_DEV
        static let desktop = true  // 本机开发版没有试点入口，身份由 DistributionTrust 核对
    #else
        static let desktop = ["com.hooty.app.computer", "com.hooty.app.dev.computer"].contains(
            Bundle.main.bundleIdentifier ?? "")
    #endif
    static let apps = Bundle.main.bundleIdentifier == "local.hooty.AppPilot"
    static let access = Bundle.main.bundleIdentifier == "local.hooty.ConsentPilot"
    static let native = access || Bundle.main.bundleIdentifier == "local.hooty.NativePilot"
    static let bundleID =
        desktop
        ? (Bundle.main.bundleIdentifier ?? "")
        : access
            ? "local.hooty.ConsentPilot"
            : native ? "local.hooty.NativePilot" : apps ? "local.hooty.AppPilot" : "local.hooty.ComputerPilot"

    static func checkBundle() throws {
        var code: SecStaticCode?
        guard Bundle.main.bundleIdentifier == bundleID,
            SecStaticCodeCreateWithPath(Bundle.main.bundleURL as CFURL, [], &code) == errSecSuccess,
            let code,
            SecStaticCodeCheckValidity(
                code, SecCSFlags(rawValue: kSecCSCheckNestedCode | kSecCSStrictValidate), nil) == errSecSuccess
        else { throw Refusal.outOfScope }
    }

    private static func hash(_ code: SecCode) throws -> Data {
        var info: CFDictionary?
        var binary: SecStaticCode?
        guard SecCodeCheckValidity(code, [], nil) == errSecSuccess,
            SecCodeCopyStaticCode(code, [], &binary) == errSecSuccess, let binary,
            SecCodeCopySigningInformation(binary, [], &info) == errSecSuccess,
            let cdhash = (info as? [String: Any])?[kSecCodeInfoUnique as String] as? Data, !cdhash.isEmpty
        else { throw Refusal.outOfScope }
        return cdhash
    }

    static func verify(_ fd: Int32, pid: pid_t) throws {
        var uid: uid_t = 0
        var gid: gid_t = 0
        var other: pid_t = 0
        var token = audit_token_t()
        var size = socklen_t(MemoryLayout<pid_t>.size)
        guard getpeereid(fd, &uid, &gid) == 0, uid == geteuid(), pid > 1, pid != getpid(),
            getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &other, &size) == 0, other == pid
        else { throw Refusal.outOfScope }
        size = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0,
            size == MemoryLayout<audit_token_t>.size
        else { throw Refusal.outOfScope }
        let attrs = [kSecGuestAttributeAudit as String: Data(bytes: &token, count: Int(size))]
        var peer: SecCode?
        var me: SecCode?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
            SecCodeCopyGuestWithAttributes(nil, attrs as CFDictionary, [], &peer) == errSecSuccess, let peer,
            try hash(me) == hash(peer)
        else { throw Refusal.outOfScope }
    }

    static func directory(_ id: UUID) -> String { "/private/tmp/hooty-cu-" + id.uuidString }
    static func socketAt(_ id: UUID, listenHere: Bool) throws -> Int32 {
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        let path = directory(id) + "/app"
        guard path.utf8.count < MemoryLayout.size(ofValue: addr.sun_path) else { throw Refusal.outOfScope }
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: path.utf8) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw Refusal.unavailable }
        let status = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { address in
                let len = socklen_t(MemoryLayout<sockaddr_un>.size)
                return listenHere ? bind(fd, address, len) : connect(fd, address, len)
            }
        }
        guard status == 0 else {
            close(fd)
            throw Refusal.unavailable
        }
        return fd
    }

    static func attach(id: UUID, relay: pid_t) throws {
        try checkBundle()
        guard getppid() == 1 else { throw Refusal.outOfScope }
        let fd = try socketAt(id, listenHere: false)
        defer { close(fd) }
        try verify(fd, pid: relay)
        if desktop { try DesktopWitness.proof(fd, byte: 0x96) }
        guard dup2(fd, STDIN_FILENO) == STDIN_FILENO, dup2(fd, STDOUT_FILENO) == STDOUT_FILENO else {
            throw Refusal.unavailable
        }
    }

    @MainActor static func relay(witness: Int32? = nil) async throws {
        guard desktop == (witness != nil) else { throw Refusal.outOfScope }
        try checkBundle()
        let id = UUID()
        let dir = directory(id)
        guard mkdir(dir, 0o700) == 0 else { throw Refusal.unavailable }
        defer {
            unlink(dir + "/app")
            rmdir(dir)
        }
        let server = try socketAt(id, listenHere: true)
        defer { close(server) }
        guard listen(server, 1) == 0 else { throw Refusal.unavailable }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.createsNewApplicationInstance = true
        config.addsToRecentItems = false
        config.promptsUserIfNeeded = false
        config.allowsRunningApplicationSubstitution = false
        config.arguments = [desktop ? "--desktop" : "--pilot", id.uuidString, String(getpid())]
        let app = try await NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: config)
        guard app.bundleIdentifier == bundleID,
            app.bundleURL?.standardizedFileURL.path == Bundle.main.bundleURL.standardizedFileURL.path,
            app.processIdentifier != getpid()
        else { throw Refusal.outOfScope }
        var event = pollfd(fd: server, events: Int16(POLLIN), revents: 0)
        guard poll(&event, 1, 4000) > 0 else { throw Refusal.unavailable }
        let peer = accept(server, nil, nil)
        guard peer >= 0 else { throw Refusal.unavailable }
        defer { close(peer) }
        try verify(peer, pid: app.processIdentifier)
        if desktop {
            var proof: UInt8 = 0x96
            guard write(peer, &proof, 1) == 1 else { throw Refusal.unavailable }
        }
        unlink(dir + "/app")
        rmdir(dir)

        // The listening address no longer exists. EOF on either side tears down the pair.
        var events = [STDIN_FILENO, peer].map { pollfd(fd: $0, events: Int16(POLLIN), revents: 0) }
        if let witness { events.append(pollfd(fd: witness, events: Int16(POLLIN), revents: 0)) }
        var bytes = [UInt8](repeating: 0, count: 8192)
        while true {
            let n = poll(&events, desktop ? 3 : 2, -1)
            if n < 0 && errno == EINTR { continue }
            guard n > 0, !desktop || events[2].revents == 0 else { return }
            for index in [0, 1] where events[index].revents != 0 {
                let length = read(events[index].fd, &bytes, bytes.count)
                if length < 0 && errno == EINTR { continue }
                guard length > 0 else { return }
                let destination = index == 0 ? peer : STDOUT_FILENO
                var offset = 0
                while offset < length {
                    let sent = bytes.withUnsafeBytes {
                        write(destination, $0.baseAddress!.advanced(by: offset), length - offset)
                    }
                    if sent < 0 && errno == EINTR { continue }
                    guard sent > 0 else { return }
                    offset += sent
                }
            }
        }
    }
}
