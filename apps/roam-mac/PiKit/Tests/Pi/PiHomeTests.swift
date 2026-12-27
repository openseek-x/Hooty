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
}
