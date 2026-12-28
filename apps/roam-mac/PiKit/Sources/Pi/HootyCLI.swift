// 终端和桌面端共用经校验的运行时副本，更新应用时旧服务可以继续运行。
import AppKit
import Darwin
import Foundation

/// Hooty 正式版的终端入口和当前用户的命令安装操作。
public enum HootyCLI {
	static var version: String {
		Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
	}

	/// 终端直接继承标准输入输出、工作目录和退出状态，不把控制终端交给 GUI。
	@MainActor public static func execIfAsked() {
		let arguments = CommandLine.arguments
		if arguments.dropFirst().first != "--hooty-cli" {
			guard (arguments[0] as NSString).lastPathComponent == "hooty" else { return }
			// 从符号链接启动时 Bundle.main 以链接所在目录为准。先切回系统确认的应用路径。
			guard let executable = systemProgram(of: getpid()) else {
				perror("hooty")
				exit(1)
			}
			let path = executable.path(percentEncoded: false)
			let args = [path, "--hooty-cli"] + arguments.dropFirst()
			let argv = args.map { strdup($0) } + [nil]
			execv(path, argv)
			perror("hooty")
			exit(1)
		}
		guard PiHome.current.production, let payload = RuntimeCopies.payload(in: .main) else {
			FileHandle.standardError.write(Data("hooty: packaged runtime required\n".utf8))
			exit(1)
		}
		do {
			let copy = try copyRuntime(from: payload, into: PiHome.current.runtime)
			let program = copy.node.path(percentEncoded: false)
			let args = [program, copy.roam.path(percentEncoded: false)] + arguments.dropFirst(2)
			let env = piRoamEnvironment(ComputerLaunch.environment(ProcessInfo.processInfo.environment))
			let argv = args.map { strdup($0) } + [nil]
			let envp = env.map { strdup("\($0.key)=\($0.value)") } + [nil]
			execve(program, argv, envp)
			perror("hooty")
		} catch {
			FileHandle.standardError.write(Data("hooty: \(error.localizedDescription)\n".utf8))
		}
		exit(1)
	}

	/// 只创建本用户的链接，已有其他程序占用同名入口时绝不覆盖。
	static func install(executable: URL, home: URL) throws -> URL {
		let bin = home.appending(path: ".local/bin", directoryHint: .isDirectory)
		let target = bin.appending(path: "hooty", directoryHint: .notDirectory)
		let files = FileManager.default
		try files.createDirectory(at: bin, withIntermediateDirectories: true)
		if target.resolvingSymlinksInPath() != executable.resolvingSymlinksInPath() {
			try files.createSymbolicLink(at: target, withDestinationURL: executable)
		}
		return target
	}

	static var chinese: Bool { Locale.preferredLanguages.first?.hasPrefix("zh") == true }
	static var installTitle: String { chinese ? "安装 hooty 命令行工具…" : "Install hooty Command Line Tool…" }
	@MainActor private static let message = AlertWindow()

	@MainActor static func installFromMenu() {
		guard message.shown == nil, let executable = Bundle.main.executableURL else { return }
		let alert = NSAlert()
		do {
			let link = try install(executable: executable, home: PiHome.current.directory)
			alert.messageText = chinese ? "已安装 hooty 命令行工具" : "Installed the hooty command"
			let note = chinese ? "如果终端找不到 hooty，请先执行" : "If the command isn't found, run"
			alert.informativeText =
				"\(link.path(percentEncoded: false))\n\n\(note)\nexport PATH=\"$HOME/.local/bin:$PATH\"\nhooty --version"
		} catch {
			alert.messageText = chinese ? "无法安装 hooty，已有文件会保留" : "Couldn't install hooty. Existing files are unchanged."
			alert.informativeText = error.localizedDescription
		}
		alert.addButton(withTitle: chinese ? "知道了" : "OK")
		message.show(alert) { _, _ in }
	}
}
