import ComputerCore
import CryptoKit
import Darwin
import Foundation
import Security

#if HOOTY_LOCAL_PREVIEW
    // Only the isolated preview build supplies the generated policy and its
    // per-build verification key. This is never a runtime fallback.
    typealias DesktopTrust = PreviewTrust
#else
    typealias DesktopTrust = DistributionTrust
#endif

/// Immutable identity of the release helper. Neither the plugin nor an
/// environment variable chooses the parent, Team ID or executable policy.
struct DistributionTrust {
    let application: URL
    let identifier, team, digest: String
    let helperHash: Data
    private static let policy =
        "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    static func inspect() throws -> Self {
        let bundle = Bundle.main
        let url = bundle.bundleURL.standardizedFileURL
        let outer = url.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        guard getuid() == geteuid(), geteuid() != 0, PilotChannel.desktop,
            url.path == outer.appendingPathComponent("Contents/Helpers/Hooty Computer.app").path,
            url.path.utf8.elementsEqual(url.resolvingSymlinksInPath().path.utf8), outer.pathExtension == "app",
            let id = bundle.bundleIdentifier, let parent = Bundle(url: outer)?.bundleIdentifier,
            ["com.hooty.app.dev", "com.hooty.app"].contains(parent), id == parent + ".computer",
            bundle.executableURL?.path == url.appendingPathComponent("Contents/MacOS/ComputerBridge").path
        else { throw Refusal.outOfScope }
        var me: SecCode?
        var mine: SecStaticCode?
        var info: CFDictionary?
        var req: SecRequirement?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
            SecRequirementCreateWithString(Self.policy as CFString, [], &req) == errSecSuccess, let req,
            SecCodeCheckValidity(me, [], req) == errSecSuccess,
            SecCodeCopyStaticCode(me, [], &mine) == errSecSuccess, let mine,
            SecCodeCopySigningInformation(mine, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess,
            let fields = info as? [String: Any], fields[kSecCodeInfoIdentifier as String] as? String == id,
            let team = fields[kSecCodeInfoTeamIdentifier as String] as? String,
            team.utf8.count == 10, team.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) }),
            let hash = fields[kSecCodeInfoUnique as String] as? Data,
            let flags = fields[kSecCodeInfoFlags as String] as? UInt32,
            flags & SecCodeSignatureFlags.runtime.rawValue != 0
        else { throw Refusal.outOfScope }
        let binding = [id, team, hash.base64EncodedString(), url.path].joined(separator: "\0")
        let digest = SHA256.hash(data: Data(binding.utf8)).map { String(format: "%02x", $0) }.joined()
        return Self(application: outer, identifier: parent, team: team, digest: digest, helperHash: hash)
    }
    func validate(_ pid: pid_t, node: Bool) throws {
        let executable =
            node ? application.appendingPathComponent("Contents/Resources/runtime/node/bin/node") : application
        let id = node ? identifier + ".node" : identifier
        let spec = Self.policy + " and identifier \"\(id)\" and certificate leaf[subject.OU] = \"\(team)\""
        var code: SecStaticCode?
        var disk: CFDictionary?
        var req: SecRequirement?
        var live: SecCode?
        var linked: SecStaticCode?
        var info: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSSigningInformation)
        guard pid > 1, SecRequirementCreateWithString(spec as CFString, [], &req) == errSecSuccess, let req,
            SecStaticCodeCreateWithPath(executable as CFURL, [], &code) == errSecSuccess, let code,
            SecCodeCopySigningInformation(code, flags, &disk) == errSecSuccess,
            let expected = (disk as? [String: Any])?[kSecCodeInfoUnique as String] as? Data,
            SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid as String: pid] as CFDictionary, [], &live)
                == errSecSuccess, let live,
            SecCodeCheckValidity(live, [], req) == errSecSuccess,
            SecCodeCopyStaticCode(live, [], &linked) == errSecSuccess, let linked,
            SecCodeCopySigningInformation(linked, flags, &info) == errSecSuccess,
            let signed = info as? [String: Any], signed[kSecCodeInfoUnique as String] as? Data == expected,
            let codeFlags = signed[kSecCodeInfoFlags as String] as? UInt32,
            codeFlags & SecCodeSignatureFlags.runtime.rawValue != 0
        else { throw Refusal.outOfScope }
    }
}

/// The macOS app starts this process directly. Its other socketpair end is
/// inherited by the first server, not its workers. A process running the
/// packaged Node binary independently never receives such a descriptor.
/// The rendezvous carries no commands: only a same-code peer whose direct
/// parent is that *live server* can receive the role-specific acknowledgement.
enum DesktopWitness {
    private static func process(_ pid: pid_t) throws -> proc_bsdinfo {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard pid > 1, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size, info.pbi_pid == pid,
            info.pbi_uid == geteuid(), info.pbi_start_tvsec > 0
        else { throw Refusal.outOfScope }
        return info
    }
    private static func same(_ stamp: proc_bsdinfo) -> Bool {
        guard let live = try? process(pid_t(stamp.pbi_pid)) else { return false }
        return stamp.pbi_start_tvsec == live.pbi_start_tvsec && stamp.pbi_start_tvusec == live.pbi_start_tvusec
    }
    private static func integer(on fd: Int32, timeout: Int32) throws -> pid_t {
        var number = ""
        for _ in 0...10 {
            var event = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            var byte: UInt8 = 0
            guard poll(&event, 1, timeout) == 1, read(fd, &byte, 1) == 1 else { throw Refusal.unavailable }
            if byte == 10, let pid = pid_t(number), pid > 1 { return pid }
            guard (48...57).contains(byte) else { throw Refusal.outOfScope }
            number.append(Character(UnicodeScalar(byte)))
        }
        throw Refusal.outOfScope
    }
    static func run(_ trust: DesktopTrust) throws {
        let desktop = getppid()
        try trust.validate(desktop, node: false)
        let parent = try process(desktop)
        var desc = stat()
        guard fstat(STDIN_FILENO, &desc) == 0, desc.st_mode & S_IFMT == S_IFSOCK else { throw Refusal.outOfScope }
        var uid: uid_t = 0
        var gid: gid_t = 0
        var peer: pid_t = 0
        var size = socklen_t(MemoryLayout<pid_t>.size)
        // socketpair was created in the verified Mac parent. Its reported
        // creator is not the eventual server; validate that process separately.
        guard getpeereid(STDIN_FILENO, &uid, &gid) == 0, uid == geteuid(),
            getsockopt(STDIN_FILENO, SOL_LOCAL, LOCAL_PEERPID, &peer, &size) == 0, peer == desktop
        else { throw Refusal.outOfScope }
        // The PID comes from the private inherited channel, never from a tool.
        let server = try integer(on: STDIN_FILENO, timeout: 90000)
        let stamp = try process(server)
        try trust.validate(server, node: true)
        let id = UUID()
        let dir = PilotChannel.directory(id)
        guard mkdir(dir, 0o700) == 0 else { throw Refusal.unavailable }
        defer {
            unlink(dir + "/app")
            rmdir(dir)
        }
        let listener = try PilotChannel.socketAt(id, listenHere: true)
        defer { close(listener) }
        guard listen(listener, 1) == 0 else { throw Refusal.unavailable }
        let registration = [
            "pid": String(getpid()), "slot": id.uuidString, "application": trust.application.path,
            "id": trust.identifier, "team": trust.team,
            "hash": trust.helperHash.map { String(format: "%02x", $0) }.joined(),
        ]
        var frame = try JSONEncoder().encode(registration)
        frame.append(10)
        try FileHandle.standardOutput.write(contentsOf: frame)
        var active: Int32 = -1
        defer { if active >= 0 { close(active) } }
        while getppid() == desktop && same(parent) && same(stamp) {
            var polls = [STDIN_FILENO, listener].map { pollfd(fd: $0, events: Int16(POLLIN), revents: 0) }
            let count = poll(&polls, 2, 1000)
            if count < 0 && errno == EINTR { continue }
            guard count >= 0, polls[0].revents == 0 else { return }
            if count == 0 { continue }
            guard polls[1].revents == Int16(POLLIN) else { return }
            let peer = accept(listener, nil, nil)
            guard peer >= 0 else { return }
            do {
                var pid: pid_t = 0
                var size = socklen_t(MemoryLayout<pid_t>.size)
                guard getsockopt(peer, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 else {
                    throw Refusal.outOfScope
                }
                try PilotChannel.verify(peer, pid: pid)
                guard try process(pid).pbi_ppid == server, same(stamp), getppid() == desktop else {
                    throw Refusal.outOfScope
                }
                try trust.validate(server, node: true)
                var ack: UInt8 = 0x95
                guard write(peer, &ack, 1) == 1 else { throw Refusal.unavailable }
                if active >= 0 { close(active) }
                active = peer
            } catch { close(peer) }
        }
    }
    static func proof(_ fd: Int32, byte: UInt8) throws {
        var event = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        var value: UInt8 = 0
        guard poll(&event, 1, 4500) == 1, read(fd, &value, 1) == 1, value == byte else { throw Refusal.outOfScope }
    }
    static func relay(id: UUID, witness: pid_t) throws -> Int32 {
        let fd = try PilotChannel.socketAt(id, listenHere: false)
        do {
            try PilotChannel.verify(fd, pid: witness)
            try proof(fd, byte: 0x95)
            return fd
        } catch {
            close(fd)
            throw error
        }
    }
}
