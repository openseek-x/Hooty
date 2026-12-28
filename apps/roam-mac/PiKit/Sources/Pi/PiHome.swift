// 查找、启动和更新 Pi 共用一个目录选择，避免开发版接管正式版的后台服务。
import Foundation

struct PiHome {
	static let current = PiHome(
		home: .homeDirectory, bundleID: Bundle.main.bundleIdentifier,
		fixedHome: ProcessInfo.processInfo.environment["CFFIXED_USER_HOME"])

	private static let devFolder = ".hooty-dev"
	private let isolated: Bool
	let production: Bool

	var instances: String {
		production ? "Library/Application Support/Hooty/instances" : "Library/Application Support/Pi/pis"
	}
	var runtime: URL {
		directory.appending(
			path: production ? "Library/Application Support/Hooty/runtime" : "Library/Application Support/Pi/runtime",
			directoryHint: .isDirectory)
	}
	let directory: URL

	/// 预览和 UI 测试已经指定了独立目录，必须能找到测试先启动的 Pi。
	init(home: URL, bundleID: String?, fixedHome: String?) {
		production = bundleID == "com.hooty.app" || bundleID == "com.hooty.app.local"
		isolated = bundleID == "com.hooty.app.dev" && fixedHome?.isEmpty != false
		directory = isolated ? home.appending(path: Self.devFolder, directoryHint: .isDirectory) : home
	}

	/// 只有开发版首次启动 default 需要避开 8799，重启沿用原监听参数。
	func startFlags(for name: String) -> [String] {
		isolated && name == Pi.defaultName ? ["--port", "0"] : []
	}

	/// 复制给终端的命令也要指向开发环境，只拼入固定的目录名。
	var command: String {
		if production { return "hooty" }
		return isolated ? "HOME=\"$HOME/\(Self.devFolder)\" pi-roam" : "pi-roam"
	}
}
