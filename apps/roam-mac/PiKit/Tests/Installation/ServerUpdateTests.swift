// 验证更新授权、同一批本机 Pi 的发现顺序，以及自动更新与手动选择的互斥。

import AppKit
import Testing

@testable import PiKit

@Suite(.serialized, .timeLimit(.minutes(1))) @MainActor struct ServerUpdateTests {
	/// The questions asked, and their answers' handlers.
	@MainActor final class Asked {
		var answers: [@MainActor (UpdateTiming) -> Void] = []
	}

	/// The command lines of the stand-in's `pi-roam restart` runs.
	private func restarts(_ fixture: StandInRuntime) -> Int {
		fixture.runs.filter { $0.components(separatedBy: "|")[0].contains(" restart ") }.count
	}

	@Test func itAsksOnceAndRestartNowRestartsEveryOutdatedPi() async throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		let first = try OlderServer(fixture, committedAt: "2026-11-29T00:00:00Z")
		defer { first.socket.close() }
		let folder = fixture.folder.appending(path: "pis/dev", directoryHint: .isDirectory)
		try FileManager.default.createDirectory(
			at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
		let second = try OlderServer(fixture, pid: 4343, committedAt: "2026-11-30T00:00:00Z", in: folder)
		defer { second.socket.close() }
		let pis = fixture.localPis(first.socket.directory)
		let asked = Asked()
		ServerUpdate.follow(pis) { asked.answers.append($0) }
		pis.defaultPi.startAsked()
		pis.start(of: .local(name: "dev"))?.startAsked()
		try await until("both found outdated") { pis.outdated.count == 2 }
		#expect(asked.answers.count == 1)
		#expect(restarts(fixture) == 0, "nothing restarts unasked")
		asked.answers.first?(.now)
		try await until("both restarted") { restarts(fixture) == 2 }
		#expect(pis.outdated == [])
	}

	@Test func aNamedPiTheAppNeverStartedIsFoundAsTheDirectoryListsItAndForgottenOnceItStopped() async throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		let folder = fixture.folder.appending(path: "pis/dev", directoryHint: .isDirectory)
		try FileManager.default.createDirectory(
			at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
		let older = try OlderServer(fixture, committedAt: "2026-11-30T00:00:00Z", in: folder)
		defer { older.socket.close() }
		let pis = fixture.localPis()
		let asked = Asked()
		ServerUpdate.follow(pis) { asked.answers.append($0) }
		let thisMac = StandInSource(.loaded([.standIn("dev")]))
		let directory = PiDirectory(sources: [thisMac], localPis: pis)
		directory.launched()
		try await until("asked for the named Pi") { asked.answers.count == 1 }
		#expect(pis.outdated == [.local(name: "dev")])
		thisMac.listing = .loaded([.standIn("dev", .stopped)])
		directory.refresh()
		try await until("forgotten") { pis.outdated == [] }
		asked.answers.first?(.now)
		#expect(restarts(fixture) == 0, "a stopped Pi stays stopped")
	}

	@Test func aPiFoundAfterConfirmationOnlyUpdatesWhenIdleAndDoesNotRetryAFailure() async throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		let first = try OlderServer(fixture, committedAt: "2026-11-29T00:00:00Z")
		defer { first.socket.close() }
		let folder = fixture.folder.appending(path: "pis/dev", directoryHint: .isDirectory)
		try FileManager.default.createDirectory(
			at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
		let second = try OlderServer(fixture, pid: 4343, committedAt: "2026-11-30T00:00:00Z", in: folder)
		defer { second.socket.close() }
		let pis = fixture.localPis(first.socket.directory)
		let asked = Asked()
		ServerUpdate.follow(pis) { asked.answers.append($0) }
		pis.defaultPi.startAsked()
		try await until("asked for the default Pi") { asked.answers.count == 1 }
		asked.answers.first?(.now)
		try await until("it restarted") { pis.defaultPi.state == .started }
		// The directory's first listing comes after the answer; this restart fails, the older server running on.
		fixture.touch(fixture.fail)
		let dev = try #require(pis.start(of: .local(name: "dev")))
		pis.seen([.standIn("dev")])
		try await until("the named Pi's restart failed") {
			if case .failed = dev.state { true } else { false }
		}
		#expect(restarts(fixture) == 2)
		#expect(fixture.runs.last?.contains(" restart --replacing 4343|") == true)
		pis.seen([.standIn("dev")])
		try await until("it is listed again") { pis.outdated == [.local(name: "dev")] }
		#expect(restarts(fixture) == 2, "for the menus' item, not by itself")
		#expect(asked.answers.count == 1)
	}

	@Test func laterUpdatesAnIdlePiWithoutAnotherClick() async throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		let older = try OlderServer(fixture, committedAt: "2026-11-30T00:00:00Z")
		defer { older.socket.close() }
		let pis = fixture.localPis(older.socket.directory)
		let asked = Asked()
		ServerUpdate.follow(pis) { asked.answers.append($0) }
		pis.defaultPi.startAsked()
		try await until("asked") { asked.answers.count == 1 }
		asked.answers.first?(.whenIdle)
		try await until("idle server restarted") { pis.defaultPi.state == .started }
		#expect(pis.outdated == [])
		#expect(restarts(fixture) == 1)
		#expect(fixture.runs.last?.contains(" restart --replacing 4242|") == true)
	}

	@Test(arguments: [#""workers":[456]"#, #""workers":[],"applying":{"on":"plugins","since":1}"#])
	func menuRequiresConfirmationToInterruptAWaitingPi(_ activity: String) async throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		let older = try OlderServer(fixture, committedAt: "2026-11-30T15:04:05Z", activity: activity)
		defer { older.socket.close() }
		let clock = ManualClock()
		let pis = fixture.localPis(older.socket.directory, updateClock: clock)
		let asked = Asked()
		ServerUpdate.follow(pis) { asked.answers.append($0) }
		pis.defaultPi.startAsked()
		try await until("asked") { asked.answers.count == 1 }
		pis.confirmUpdate?()
		#expect(asked.answers.count == 1)
		asked.answers[0](.whenIdle)
		try await until("waiting for tasks or plugin update") { clock.sleeping == 1 }
		pis.confirmUpdate?()
		pis.confirmUpdate?()
		try #require(asked.answers.count == 2)
		#expect(pis.outdated == [.defaultPi])
		#expect(fixture.runs == [])
		asked.answers[1](.now)
		try await until("forced once") { pis.defaultPi.state == .started && clock.sleeping == 0 }
		#expect(restarts(fixture) == 1)
		#expect(fixture.runs.last?.contains(" restart --replacing 4242 --wait 1|") == true)
	}

	@Test func stoppingAnOutdatedPiCancelsThePendingUpdate() async throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		let older = try OlderServer(fixture, committedAt: "2026-11-30T15:04:05Z", activity: #""workers":[456]"#)
		defer { older.socket.close() }
		let clock = ManualClock()
		let pis = fixture.localPis(older.socket.directory, updateClock: clock)
		let pi = pis.defaultPi
		pi.startAsked()
		try await until("outdated") { pi.state == .outdated }
		pi.restartAsked(.whenIdle)
		try await until("waiting for readable reports") { clock.sleeping == 1 }
		pi.seen(running: false)
		try await until("wait cancelled") { clock.sleeping == 0 }
		#expect(pi.state == .stopped)
		#expect(fixture.runs == [])
	}

	@Test func onlyTheExplicitUpdateNowButtonInterruptsTasks() {
		let alert = ServerUpdateAlert(languages: ["en-US"]).alert()
		alert.layout()
		#expect(alert.messageText == "When should Hooty finish updating?")
		#expect(alert.informativeText.contains("interrupts running tasks"))
		#expect(alert.informativeText.contains("automatically when its tasks finish"))
		#expect(alert.buttons.map(\.title) == ["Update When Idle", "Update Now"])
		#expect(alert.buttons.map(\.hasDestructiveAction) == [false, true])
		#expect(alert.buttons.map(\.keyEquivalent) == ["\r", ""])
	}

	@Test func simplifiedChineseExplainsInterruptionAndAutomaticUpdates() {
		let prompt = ServerUpdateAlert(languages: ["zh-Hans-CN", "en-US"])
		let alert = prompt.alert()
		#expect(prompt.menuTitle == "重启 Hooty 以更新…")
		#expect(alert.informativeText.contains("中断"))
		#expect(alert.informativeText.contains("任务结束后自动更新"))
		#expect(alert.buttons.map(\.title) == ["稍后更新", "立即更新"])
	}
}
