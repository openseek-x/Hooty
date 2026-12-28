// Sparkle 替换应用后，旧 Pi 仍在运行。只有用户明确选择立即更新才能中断任务。

import AppKit

enum UpdateTiming: Sendable {
	case whenIdle
	case now
}

@MainActor
enum ServerUpdate {
	typealias Question = @MainActor (@escaping @MainActor (UpdateTiming) -> Void) -> Void

	/// 启动时只问一次，失败后由用户从菜单重新发起。
	static func follow(_ localPis: LocalPis, ask: @escaping Question = ServerUpdateAlert.ask) {
		var asking = false
		var answered = false
		var handled: Set<Pi.ID> = []
		localPis.confirmUpdate = { [weak localPis] in
			guard !asking, let localPis, !localPis.outdated.isEmpty else { return }
			asking = true
			ask { [weak localPis] timing in
				asking = false
				guard let localPis else { return }
				answered = true
				handled.formUnion(localPis.outdated)
				for id in localPis.outdated { localPis.start(of: id)?.restartAsked(timing) }
			}
		}
		_ = localPis.follow { [weak localPis] id, state in
			// 窗口重连时会取消原有等待，重新接上旧版后需要恢复空闲检查。
			if state == .checking { handled.remove(id) }
			guard state == .outdated else { return }
			guard answered else {
				localPis?.confirmUpdate?()
				return
			}
			guard handled.insert(id).inserted else { return }
			// 确认后才发现的 Pi 只能等空闲，不能沿用之前中断任务的授权。
			localPis?.start(of: id)?.restartAsked(.whenIdle)
		}
	}
}

@MainActor
struct ServerUpdateAlert {
	private static let window = AlertWindow()
	static let current = ServerUpdateAlert(languages: Locale.preferredLanguages)
	let languages: [String]

	// 主应用只声明了英文，直接用 PiKit 资源包匹配系统语言。
	private func text(_ key: String) -> String {
		Bundle.module.localizedString(
			forKey: key, value: nil, table: nil, localizations: languages.map { Locale.Language(identifier: $0) })
	}

	var menuTitle: String { text("Restart Hooty to Update…") }

	/// 回车不能中断任务。
	func alert() -> NSAlert {
		let alert = NSAlert()
		alert.messageText = text("When should Hooty finish updating?")
		alert.informativeText = text(
			"Updating now interrupts running tasks on all outdated local Hooty instances. You can let each instance update automatically when its tasks finish. Open windows will reload. Save edits and finish uploads first."
		)
		alert.addButton(withTitle: text("Update When Idle"))
		alert.addButton(withTitle: text("Update Now")).hasDestructiveAction = true
		return alert
	}

	static func ask(_ answered: @escaping @MainActor (UpdateTiming) -> Void) {
		window.show(current.alert()) { response, _ in
			answered(response == .alertSecondButtonReturn ? .now : .whenIdle)
		}
	}
}
