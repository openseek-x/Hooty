// 桌面版的目录、命令、端口和更新范围必须属于同一套 Pi。
import Foundation
import Testing

@testable import PiKit

@Suite struct PiHomeTests {
	private let home = URL(filePath: "/Users/demo/", directoryHint: .isDirectory)

	@Test @MainActor func developmentAndPublicUseSeparateDefaultPis() {
		let dev = PiHome(home: home, bundleID: "com.hooty.app.dev", fixedHome: nil)
		let stable = PiHome(home: home, bundleID: "com.hooty.app", fixedHome: nil)
		#expect(stable.directory == home)
		#expect(stable.instances == "Library/Application Support/Hooty/instances")
		#expect(stable.runtime == home.appending(path: "Library/Application Support/Hooty/runtime/"))
		#expect(Pi.ID.defaultPi.command(in: stable) == "hooty")
		#expect(Pi.ID.local(name: "work").command(in: stable) == "hooty --instance work")
		#expect(dev.instances == "Library/Application Support/Pi/pis")
		#expect(dev.directory == home.appending(path: ".hooty-dev/"))
		#expect(RuntimeCopies.forApp(home: dev).root != RuntimeCopies.forApp(home: stable).root)
		#expect(Pi.ID.defaultPi.presumedRoute(home: dev.directory) != Pi.ID.defaultPi.presumedRoute(home: home))
		#expect(piRoamEnvironment(["HOME": "/Users/demo"], home: dev.directory)["HOME"] == "/Users/demo/.hooty-dev")
		#expect(dev.startFlags(for: "default") == ["--port", "0"])
		#expect(dev.startFlags(for: "other").isEmpty)
		#expect(stable.startFlags(for: "default").isEmpty)
		#expect(Pi.ID.defaultPi.command(in: dev) == #"HOME="$HOME/.hooty-dev" pi-roam --port 0"#)
		#expect(Pi.ID.local(name: "other").command(in: dev) == #"HOME="$HOME/.hooty-dev" pi-roam --pi other"#)
	}

	@Test func anExplicitPreviewHomeIsAlreadySeparate() {
		let preview = PiHome(home: home, bundleID: "com.hooty.app.dev", fixedHome: home.path)
		#expect(preview.directory == home)
		#expect(preview.startFlags(for: "default").isEmpty)
	}

	@Test func installIsRepeatableAndNeverOverwritesOtherCommands() throws {
		let files = FileManager.default
		let temp = files.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
		try files.createDirectory(at: temp, withIntermediateDirectories: false)
		defer { try? files.removeItem(at: temp) }
		let exe = temp.appending(path: "Hooty")
		try Data().write(to: exe)
		let installed = try HootyCLI.install(executable: exe, home: temp)
		#expect(installed == temp.appending(path: ".local/bin/hooty"))
		#expect(installed.resolvingSymlinksInPath() == exe.resolvingSymlinksInPath())
		#expect(try HootyCLI.install(executable: exe, home: temp) == installed)
		try files.removeItem(at: installed)
		try Data("keep".utf8).write(to: installed)
		#expect(throws: (any Error).self) { try HootyCLI.install(executable: exe, home: temp) }
		#expect(try Data(contentsOf: installed) == Data("keep".utf8))
	}

	@Test func onlyPublicSettingsAreForwarded() {
		let env = piRoamEnvironment(
			[
				"HOOTY_MODEL_CATALOG": "https://example.org", "PI_ROAM_MODEL_CATALOG": "https://example.net",
				"HOOTY_HAND_OVER": "invalid", "HOOTY_APP_VERSION": "old", "HOOTY_INSTANCE_PURPOSE": "shared",
			], home: home)
		#expect(env["PI_ROAM_MODEL_CATALOG"] == "https://example.org")
		#expect(env["PI_ROAM_HAND_OVER"] == nil)
		#expect(env["HOOTY_INSTANCE_PURPOSE"] == "personal")
		#expect(env["HOOTY_APP_VERSION"] == nil)
	}
}
