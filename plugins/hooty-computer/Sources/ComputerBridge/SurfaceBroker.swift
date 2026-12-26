import AppKit
@preconcurrency import ApplicationServices
import ComputerCore
import OSLog
import Security

/// Test admission policy, not an app adapter. The signed host seals a table of
/// (random slot, code identity) for isolated targets. No editable registry, user
/// path, bundle name, executable, argument, or PID crosses the request boundary.
private struct SealedTarget: ApplicationPin {
    let name: String
    let slot: String
    let applicationID: String
    let bundle, executable: URL
    let hash: Data
    let device: dev_t
    let inode: ino_t

    static func verify(_ slot: String) throws -> Self {
        let host = Bundle.main
        guard PilotChannel.native, let id = UUID(uuidString: slot), slot == id.uuidString,
            let entries = host.object(forInfoDictionaryKey: "NativeTargets") as? [[String: String]],
            (1...16).contains(entries.count), Set(entries.compactMap { $0["slot"] }).count == entries.count,
            let entry = entries.first(where: { $0["slot"] == slot }), let pin = entry["hash"],
            let display = entry["name"], PermissionFlow.plain(display, limit: 80),
            pin.utf8.count == 40,
            pin.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { throw Refusal.outOfScope }
        let url = host.bundleURL.deletingLastPathComponent().appendingPathComponent("Targets/\(slot).app")
        var req: SecRequirement?
        var code: SecStaticCode?
        var info: CFDictionary?
        let flags = SecCSFlags(
            rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSCheckNestedCode)
        guard url.standardizedFileURL.resolvingSymlinksInPath().path.utf8.elementsEqual(url.path.utf8),
            SecRequirementCreateWithString("cdhash H\"\(pin)\"" as CFString, [], &req) == errSecSuccess, let req,
            SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
            SecStaticCodeCheckValidity(code, flags, req) == errSecSuccess,
            SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess,
            let dict = info as? [String: Any], let hash = dict[kSecCodeInfoUnique as String] as? Data,
            let identifier = dict[kSecCodeInfoIdentifier as String] as? String,
            identifier != host.bundleIdentifier,
            let plist = dict[kSecCodeInfoPList as String] as? [String: Any],
            plist["CFBundleIdentifier"] as? String == identifier,
            plist["CFBundlePackageType"] as? String == "APPL",
            plist["LSUIElement"] as? Bool == true, plist["NSServices"] == nil,
            let name = plist["CFBundleExecutable"] as? String, !name.isEmpty, !name.contains("/"),
            let rights = dict[kSecCodeInfoEntitlementsDict as String] as? [String: Any],
            rights.count == 1, rights["com.apple.security.app-sandbox"] as? Bool == true
        else { throw Refusal.outOfScope }
        let binary = url.appendingPathComponent("Contents/MacOS/" + name)
        var statbuf = stat()
        guard binary.resolvingSymlinksInPath().path.utf8.elementsEqual(binary.path.utf8),
            lstat(binary.path, &statbuf) == 0, statbuf.st_mode & S_IFMT == S_IFREG, statbuf.st_mode & 0o022 == 0,
            access(binary.path, X_OK) == 0
        else { throw Refusal.outOfScope }
        return Self(
            name: display, slot: slot, applicationID: identifier, bundle: url, executable: binary, hash: hash,
            device: statbuf.st_dev, inode: statbuf.st_ino)
    }
    func verifyRunning(_ pid: pid_t) throws {
        guard try Self.verify(slot) == self else { throw Refusal.stale }
        try MacCatalog.validateRunning(bundle: bundle, hash: hash, pid: pid)
    }
    var permitted: Bool {
        if #available(macOS 27.3, *) {
            return AXIsProcessTrustedWithOptions(
                [kAXTrustedCheckOptionTargetBundleIdentifier as String: applicationID] as CFDictionary)
        }
        return AXIsProcessTrusted()
    }
}

@MainActor enum SurfaceBroker {
    private static func reply(_ status: String) throws {
        var bytes = try JSONEncoder().encode(["status": status])
        bytes.append(10)
        try FileHandle.standardOutput.write(contentsOf: bytes)
    }
    // One outstanding frame only. Never buffer unbounded input before
    // rejecting an invalid handshake. No trailing data or model-supplied PID.
    nonisolated private static func receive(timeout: Int32) -> [String: String]? {
        let until = ContinuousClock.now + .milliseconds(Int(timeout))
        var data = Data()
        while data.count <= 1200 {
            var event = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
            guard ContinuousClock.now < until, poll(&event, 1, timeout) == 1 else { return nil }
            var bytes = [UInt8](repeating: 0, count: 1202)
            let size = read(STDIN_FILENO, &bytes, bytes.count)
            guard size > 0, data.count + size <= 1201 else { return nil }
            data.append(contentsOf: bytes.prefix(size))
            if let end = data.firstIndex(of: 10) {
                guard end == data.count - 1, PilotApp.connected(), String(data: data, encoding: .utf8) != nil
                else { return nil }
                return try? JSONDecoder().decode([String: String].self, from: data)
            }
        }
        return nil
    }
    static func serve() async throws {
        guard let input = await Task.detached(operation: { receive(timeout: 5000) }).value,
            let slot = input["slot"], let op = input["op"], let pin = try? SealedTarget.verify(slot)
        else { return try reply("outOfScope") }
        if op == "preflight", input.count == 2 {
            return try reply(pin.permitted ? "appGrantRequired" : "missingSystemPermission")
        }
        if PilotChannel.access {
            guard input.count == 3, op == "authorize", let reason = input["reason"] else {
                return try reply("outOfScope")
            }
            let decision = await NativePermission.request(
                id: pin.applicationID, name: pin.name, reason: reason,
                valid: { (try? SealedTarget.verify(slot)) == pin })
            NativePermission.flow.notice("permission=\(decision.rawValue, privacy: .public)")
            try reply(decision.rawValue)
            guard decision == .granted else { return }
            guard let next = await Task.detached(operation: { receive(timeout: 5000) }).value,
                next == ["op": "connect", "slot": slot], NativePermission.unlocked(),
                (try? SealedTarget.verify(slot)) == pin
            else { return try reply("outOfScope") }
        } else if op != "connect" || input.count != 2 {
            return try reply("outOfScope")
        }
        guard pin.permitted else { return try reply("missingSystemPermission") }
        let process = BackgroundApplication(id: pin.applicationID) {
            guard !PilotChannel.access || NativePermission.unlocked(), pin.permitted else {
                throw Refusal.missingSystemPermission
            }
            guard try SealedTarget.verify(slot) == pin else { throw Refusal.stale }
            return pin
        }
        defer { process.close() }
        do {
            if PilotChannel.access { NativePermission.flow.notice("authorized-connect") }
            _ = try await process.launch()
            let driver = try AXSurface(verify: {
                guard !PilotChannel.access || NativePermission.unlocked() else { throw Refusal.stopped }
                guard pin.permitted else { throw Refusal.missingSystemPermission }
                return try process.requireInstance()
            })
            if PilotChannel.access { NativePermission.flow.notice("verified-process") }
            try reply("connected")
            try await SurfaceWire.serve(driver)
        } catch BackgroundApplication<SealedTarget>.LaunchFailure.unknown {
            try reply("unknown")
        } catch let error as Refusal {
            try reply(String(describing: error))
        }
    }
}
