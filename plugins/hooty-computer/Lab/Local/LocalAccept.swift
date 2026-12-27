// 只编译进本机开发版的 PiKit。用固定的验收脚本走完整链路：签名主程序 → 见证 → 服务端 → Worker → 签名宿主。
// 不接受外部脚本、应用名或文字；系统权限和应用授权仍只能由本人在弹窗里决定。
import Darwin
import Foundation

public enum LocalAccept {
	public static func prepare() {
		let args = Array(CommandLine.arguments.dropFirst())
		guard args.first == "--computer-accept" else { return }
		guard args.count == 2, ["check", "textedit", "notes"].contains(args[1]) else { exit(77) }
		let task = args[1]
		Task.detached {
			do { exit(try await run(task)) } catch {
				print("accept: unavailable")
				exit(78)
			}
		}
		dispatchMain()
	}
	private static func run(_ task: String) async throws -> Int32 {
		let scratch = URL(fileURLWithPath: "/private/tmp/ha-" + UUID().uuidString.prefix(12), isDirectory: true)
		guard mkdir(scratch.path, 0o700) == 0 else { return 78 }
		defer { try? FileManager.default.removeItem(at: scratch) }
		let payload = Bundle.main.bundleURL.appending(path: "Contents/Resources/runtime", directoryHint: .isDirectory)
		let root = scratch.appending(path: "runtime", directoryHint: .isDirectory)
		let copy = try copyRuntime(from: payload, into: root)
		let script = copy.roam.deletingLastPathComponent().deletingLastPathComponent().appending(path: "accept.mjs")
		let environment = [
			"HOME": scratch.path, "TMPDIR": scratch.path + "/", "CFFIXED_USER_HOME": scratch.path,
			"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8", "PI_ROAM_MODEL_CATALOG": "offline",
		]
		let outcome = try await ChildProcess.run(
			copy.node, [script.path, task], environment: environment, directory: scratch, keepOutput: true,
			deadline: .seconds(task == "check" ? 60 : 300),
			computer: { ComputerLaunch.witness(for: copy, payload: payload, root: root) })
		for line in String(decoding: outcome.output, as: UTF8.self).split(separator: "\n") {
			print("accept: \(line.prefix(300))")
		}
		return outcome.end == .exited(0) ? 0 : 79
	}
}
