// A capability only for the start of the bundled Pi. No named listener, launch service, token, helper search or
// path from the login environment. Any failed check means an ordinary start, without a computer.

import CryptoKit
import Darwin
import Foundation
import LightweightCodeRequirements
import Security

enum ComputerLaunch {
	/// Keep the login shell's tools, but not its Node preload, loader, IPC, code cache or dynamic linker settings.
	static func environment(_ environment: [String: String]) -> [String: String] {
		let removed: Set<String> = [
			"ESBUILD_BINARY_PATH", "PI_ROAM_HAND_OVER", "PI_ROAM_PI_DIRS", "PI_ROAM_FAILED_STARTS",
			"NPM_CONFIG_NODE_OPTIONS", "PI_ROAM_FACET_CACHE",
		]
		let prefixes = ["HOOTY_COMPUTER_", "NODE_", "DYLD_", "__XPC_DYLD_", "LD_", "OPENSSL_", "MALLOC", "TS_NODE_"]
		return environment.filter { key, value in
			let name = key.uppercased()
			return !key.contains("=") && !key.contains("\0") && !value.contains("\0") && !removed.contains(name)
				&& !prefixes.contains(where: name.hasPrefix)
		}
	}

	/// The socket for ChildProcess.run, opened off the main actor on the spawn thread.
	static func witness(for copy: RuntimeCopy, payload: URL?, root: URL) -> FileHandle? {
		let app = Bundle.main
		let helper = app.bundleURL.appending(path: "Contents/Helpers/Hooty Computer.app", directoryHint: .isDirectory)
		let binary = helper.appending(path: "Contents/MacOS/ComputerBridge", directoryHint: .notDirectory)
		#if HOOTY_LOCAL_PREVIEW
		// A separate, local-only build. No environment switch, no arbitrary ad-hoc identity.
		guard let seal = try? PreviewTrust.inspect(), seal.application.path == app.bundleURL.path,
			let requirement = try? LaunchCodeRequirement.allOf(requirement: {
				SigningIdentifier(seal.identifier + ".computer")
				CodeDirectoryHash(seal.helperHash)
			}) else { return nil }
		#elseif HOOTY_LOCAL_DEV
		guard let id = app.bundleIdentifier, id == "com.hooty.app.local",
			let hash = localHelper(app: app.bundleURL, helper: helper, binary: binary, id: id),
			let requirement = try? LaunchCodeRequirement.allOf(requirement: {
				SigningIdentifier(id + ".computer")
				CodeDirectoryHash(hash)
			})
		else { return nil }
		#else
		guard let id = app.bundleIdentifier, id == "com.hooty.app" || id == "com.hooty.app.dev",
			let team = try? verifiedTeam(of: app.bundleURL, id: id),
			let requirement = try? verifiedHelper(helper, binary: binary, id: id + ".computer", team: team)
		else { return nil }
		#endif
		guard
			let payload, payload.path == app.bundleURL.appending(path: "Contents/Resources/runtime").path,
			binary.path == binary.resolvingSymlinksInPath().path, access(binary.path, X_OK) == 0,
			matches(copy, payload: payload, root: root), let (server, witness) = pair()
		else { return nil }
		defer { try? witness.close() }
		let child = Process()
		child.executableURL = binary
		child.arguments = ["--witness"]
		child.launchRequirement = requirement
		child.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8"]
		child.currentDirectoryURL = URL(filePath: "/", directoryHint: .isDirectory)
		child.standardInput = witness
		child.standardOutput = witness
		child.standardError = FileHandle.nullDevice
		do {
			try child.run()
			return server
		} catch {
			try? server.close()
			return nil
		}
	}

	#if HOOTY_LOCAL_DEV
	/// 本机开发版：主程序和宿主必须由编译时固定的同一张证书签名，再按 CDHash 启动宿主。
	private static func localHelper(app: URL, helper: URL, binary: URL, id: String) -> Data? {
		func sealed(_ url: URL, _ id: String) -> [String: Any]? {
			var code: SecStaticCode?
			var rule: SecRequirement?
			let text = "certificate leaf = H\"\(LocalPin.certificate)\" and identifier \"\(id)\""
			guard SecRequirementCreateWithString(text as CFString, [], &rule) == errSecSuccess, let rule,
				SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
				SecStaticCodeCheckValidity(code, strict, rule) == errSecSuccess
			else { return nil }
			return signingInfo(code, id: id)
		}
		var me: SecCode?
		var rule: SecRequirement?
		let text = "certificate leaf = H\"\(LocalPin.certificate)\" and identifier \"\(id)\""
		guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
			SecRequirementCreateWithString(text as CFString, [], &rule) == errSecSuccess, let rule,
			SecCodeCheckValidity(me, [], rule) == errSecSuccess, sealed(app, id) != nil,
			let info = sealed(helper, id + ".computer"),
			let path = info[kSecCodeInfoMainExecutable as String] as? URL, path.path == binary.path,
			let hash = info[kSecCodeInfoUnique as String] as? Data, !hash.isEmpty
		else { return nil }
		return hash
	}
	#endif

	/// Dynamic identity of this process AND the static seal on this bundle (including its payload and manifest).
	private static func verifiedTeam(of bundle: URL, id: String) throws -> String? {
		let requirement = try ProcessCodeRequirement.allOf {
			SigningIdentifier(id)
			ValidationCategory(.developerID)
			ProcessCodeSigningFlags.isSuperset(of: [.isHardenedRuntimeEnforced])
		}
		var me: SecCode?
		var code: SecStaticCode?
		var path: CFURL?
		guard SecCodeCopySelf([], &me) == errSecSuccess, let me else { return nil }
		let result = SecCodeCheckValidityWithProcessRequirement(code: me, flags: [], requirement: requirement)
		guard result.signatureIsValid, result.requirementMatched,
			SecCodeCopyStaticCode(me, [], &code) == errSecSuccess, let code,
			SecCodeCopyPath(code, [], &path) == errSecSuccess, let path, (path as URL).path == bundle.path,
			SecStaticCodeCheckValidity(code, strict, nil) == errSecSuccess,
			let info = signingInfo(code, id: id), let team = info[kSecCodeInfoTeamIdentifier as String] as? String,
			!team.isEmpty
		else { return nil }
		return team
	}

	/// The name in the signed Info.plist and the exact binary must agree.
	///
	/// Pin its CDHash at exec too: a replacement after this check must not get the witness socket.
	private static func verifiedHelper(_ helper: URL, binary: URL, id: String, team: String) throws
		-> LaunchCodeRequirement?
	{
		let requirement = try OnDiskCodeRequirement.allOf {
			SigningIdentifier(id)
			TeamIdentifier(team)
			ValidationCategory(.developerID)
		}
		var code: SecStaticCode?
		guard SecStaticCodeCreateWithPath(helper as CFURL, [], &code) == errSecSuccess, let code else { return nil }
		let result = SecStaticCodeCheckValidityWithOnDiskRequirement(
			code: code, flags: strict, requirement: requirement)
		guard result.signatureIsValid, result.requirementMatched, let info = signingInfo(code, id: id),
			let path = info[kSecCodeInfoMainExecutable as String] as? URL, path.path == binary.path,
			let hash = info[kSecCodeInfoUnique as String] as? Data, !hash.isEmpty
		else { return nil }
		return try LaunchCodeRequirement.allOf {
			SigningIdentifier(id)
			TeamIdentifier(team)
			ValidationCategory(.developerID)
			CodeDirectoryHash(hash)
		}
	}

	private static let strict = SecCSFlags(
		rawValue: kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate)

	private static func signingInfo(_ code: SecStaticCode, id: String) -> [String: Any]? {
		var info: CFDictionary?
		guard
			SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
			let fields = info as? [String: Any], fields[kSecCodeInfoIdentifier as String] as? String == id,
			let plist = fields[kSecCodeInfoPList as String] as? [String: Any],
			plist["CFBundleIdentifier"] as? String == id, plist["CFBundlePackageType"] as? String == "APPL"
		else { return nil }
		return fields
	}

	/// A previously made copy may have changed under its key.
	///
	/// Recreate sign-app.sh's MANIFEST from the files actually there, including Node, the CLI, the supervisor,
	/// dependencies and plugins. No links or extra files.
	static func matches(_ copy: RuntimeCopy, payload: URL, root: URL) -> Bool {
		guard copy.directory.path == root.appending(path: copy.key).path,
			let seal = digest(payload.appending(path: "MANIFEST").path), seal.hash == copy.key,
			digest(copy.directory.appending(path: "MANIFEST").path)?.hash == seal.hash
		else { return false }
		let keys: Set<URLResourceKey> = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]
		var failed = false
		guard
			let walk = FileManager.default.enumerator(
				at: copy.directory, includingPropertiesForKeys: Array(keys), options: [.producesRelativePathURLs],
				errorHandler: { _, _ in
					failed = true
					return false
				})
		else { return false }
		var paths: [String] = []
		for case let url as URL in walk {
			guard let values = try? url.resourceValues(forKeys: keys), values.isSymbolicLink == false else {
				return false
			}
			if values.isDirectory == true { continue }
			guard values.isRegularFile == true else { return false }
			if url.relativePath != "MANIFEST" { paths.append(url.relativePath) }
		}
		guard !failed else { return false }
		var manifest = SHA256()
		for path in paths.sorted(by: { $0.utf8.lexicographicallyPrecedes($1.utf8) }) {
			guard !path.contains("\n"), let file = digest(copy.directory.path + "/" + path) else { return false }
			manifest.update(data: Data("\(file.hash) \(file.size) \(path)\n".utf8))
		}
		return hex(manifest.finalize()) == seal.hash
	}

	private static func digest(_ path: String) -> (hash: String, size: Int)? {
		let fd = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW_ANY)
		guard fd >= 0 else { return nil }
		defer { close(fd) }
		var status = stat()
		guard fstat(fd, &status) == 0, status.st_mode & S_IFMT == S_IFREG else { return nil }
		var hash = SHA256()
		var piece = [UInt8](repeating: 0, count: hashPieceSize)
		var size = 0
		while true {
			let count = read(fd, &piece, piece.count)
			if count < 0 && errno == EINTR { continue }
			guard count >= 0 else { return nil }
			if count == 0 { return (hex(hash.finalize()), size) }
			hash.update(data: piece.prefix(count))
			size += count
		}
	}

	private static func hex(_ digest: SHA256.Digest) -> String {
		digest.map { String(format: "%02x", $0) }.joined()
	}

	/// Set CLOEXEC on both ends before spawning anything (Darwin has no SOCK_CLOEXEC).
	static func pair() -> (FileHandle, FileHandle)? {
		var ends: [Int32] = [0, 0]
		guard socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0 else { return nil }
		guard fcntl(ends[0], F_SETFD, FD_CLOEXEC) == 0, fcntl(ends[1], F_SETFD, FD_CLOEXEC) == 0 else {
			for fd in ends { close(fd) }
			return nil
		}
		return (
			FileHandle(fileDescriptor: ends[0], closeOnDealloc: true),
			FileHandle(fileDescriptor: ends[1], closeOnDealloc: true)
		)
	}
}
