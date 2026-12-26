// Synthetic payloads, unnamed sockets and a stand-in CLI only. No signed bundle or running Pi required.

import Darwin
import Foundation
import Testing

@testable import PiKit

@Suite(.timeLimit(.minutes(1))) struct ComputerLaunchTests {
	@Test func theLoginEnvironmentCannotSelectAHelperOrInjectCode() {
		let keep = ["HOME": "/home", "PATH": "/tools", "LANG": "en_US.UTF-8", "PI_TEST_MARK": "login"]
		let injected = [
			"HOOTY_COMPUTER_FD", "HOOTY_COMPUTER_PATH", "NODE_OPTIONS", "NODE_PATH", "NODE_CHANNEL_FD",
			"NODE_COMPILE_CACHE", "NODE_DISABLE_COMPILE_CACHE", "NODE_ICU_DATA", "NODE_REDIRECT_WARNINGS",
			"DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "__XPC_DYLD_FRAMEWORK_PATH", "LD_PRELOAD", "OPENSSL_CONF",
			"ESBUILD_BINARY_PATH", "npm_config_node_options", "PI_ROAM_HAND_OVER", "PI_ROAM_PI_DIRS",
			"PI_ROAM_FACET_CACHE",
			"BAD=KEY",
		]
		var login = keep
		for key in injected { login[key] = "4" }
		#expect(ComputerLaunch.environment(login) == keep)
	}

	@Test func evenAReusedCopyMustMatchEveryByteOfTheCurrentPayload() throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		// /tmp is itself a symlink: as in production use the physical directory.
		let payload = piDataDirectory(fixture.payload)
		let root = piDataDirectory(fixture.folder).appending(path: "copies", directoryHint: .isDirectory)
		let copy = try copyRuntime(from: payload, into: root)
		func matches() -> Bool { ComputerLaunch.matches(copy, payload: payload, root: root) }
		#expect(matches())
		#expect(!ComputerLaunch.matches(copy, payload: payload, root: payload))
		#expect(ComputerLaunch.witness(for: copy, payload: payload, root: root) == nil, "not the app's bundle")

		let extra = copy.directory.appending(path: "package.json")
		try Data("{}".utf8).write(to: extra)
		#expect(!matches())
		try FileManager.default.removeItem(at: extra)
		let original = try Data(contentsOf: copy.roam)
		try Data(repeating: 65, count: original.count).write(to: copy.roam)
		#expect(!matches(), "same size, unmodified MANIFEST")
		try FileManager.default.removeItem(at: copy.roam)
		try FileManager.default.createSymbolicLink(
			at: copy.roam, withDestinationURL: payload.appending(path: StandInRuntime.roam))
		#expect(!matches(), "same bytes behind a link")
		try FileManager.default.removeItem(at: copy.roam)
		try original.write(to: copy.roam)
		#expect(matches())
		try fixture.rewrite(StandInRuntime.roam, "a replacement")
		#expect(!matches(), "an app update under the running app")
	}

	@Test func onlyTheChosenChildGetsFourAndTheHint() async throws {
		let (client, peer) = try #require(ComputerLaunch.pair())
		defer { try? peer.close() }
		for end in [client, peer] {
			#expect(fcntl(end.fileDescriptor, F_GETFD) & FD_CLOEXEC == FD_CLOEXEC)
		}
		let shell = URL(filePath: "/bin/sh")
		let environment = ["HOOTY_COMPUTER_FD": "9", "NODE_DISABLE_COMPILE_CACHE": "0"]
		let notChosen = try await ChildProcess.run(
			shell, ["-c", #"test -z "$HOOTY_COMPUTER_FD" && ! test -S /dev/fd/4"#], environment: environment,
			deadline: .seconds(5))
		#expect(notChosen.end == .exited(0))
		try peer.write(contentsOf: Data("hello\n".utf8))
		let script = """
			read -r request <&4 || exit 1
			echo "$HOOTY_COMPUTER_FD:$NODE_DISABLE_COMPILE_CACHE:$request" >&4 || exit 2
			echo out
			echo err >&2
			"""
		let chosen = try await ChildProcess.run(
			shell, ["-c", script], environment: environment, keepOutput: true, deadline: .seconds(5),
			computer: { client })
		#expect(chosen.end == .exited(0))
		#expect(chosen.output == Data("out\n".utf8))
		#expect(chosen.lastErrorLine == "err")
		try #require(fcntl(peer.fileDescriptor, F_SETFL, O_NONBLOCK) == 0)
		#expect(try peer.readToEnd() == Data("4:1:hello\n".utf8), "the parent closed its copy, too")
	}

	@Test func aFailedSpawnClosesTheSocket() async throws {
		let (client, peer) = try #require(ComputerLaunch.pair())
		defer { try? peer.close() }
		await #expect(throws: ChildStartError(code: ENOENT)) {
			try await ChildProcess.run(
				URL(filePath: "/nonexistent/test"), [], deadline: .seconds(5), computer: { client })
		}
		// The kernel may still be tearing down the failed spawn's descriptor table.
		var end = pollfd(fd: peer.fileDescriptor, events: Int16(POLLIN), revents: 0)
		try #require(poll(&end, 1, 1000) == 1)
		var byte = UInt8()
		#expect(recv(peer.fileDescriptor, &byte, 1, MSG_DONTWAIT) == 0, "EOF")
	}
}
