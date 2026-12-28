// 使用真实的 WAL 连接和可控时钟，区分会话进程、前台任务、后台任务和将来唤醒。

import Foundation
import SQLite3
import Testing

@testable import PiKit

@Suite(.timeLimit(.minutes(1))) @MainActor struct UpdateActivityTests {
	/// 只保留 Agents 中更新检查用到的列，第二条模拟等待未来唤醒的会话。
	private func reports(in directory: URL) throws -> OpaquePointer {
		let server = directory.appending(path: "server")
		try FileManager.default.createDirectory(at: server, withIntermediateDirectories: true)
		var database: OpaquePointer?
		let result = sqlite3_open(server.appending(path: "store.sqlite").path(percentEncoded: false), &database)
		try #require(result == SQLITE_OK)
		let db = try #require(database)
		let setup = """
			PRAGMA journal_mode = WAL;
			CREATE TABLE "pi.sessions.store:pi.sessions.agents" (pending INTEGER, busy INTEGER, active INTEGER);
			CREATE INDEX pending ON "pi.sessions.store:pi.sessions.agents" (pending);
			INSERT INTO "pi.sessions.store:pi.sessions.agents" VALUES (1, 1, 0), (1, 0, 0);
			"""
		try #require(sqlite3_exec(db, setup, nil, nil, nil) == SQLITE_OK)
		return db
	}

	@Test func laterUpdatesOnceAfterAllTasksEndEvenWithTheConversationOpen() async throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		let older = try OlderServer(fixture, committedAt: "2026-11-30T15:04:05Z", activity: #""workers":[456]"#)
		defer { older.socket.close() }
		let db = try reports(in: older.socket.directory)
		defer { sqlite3_close(db) }
		let clock = ManualClock()
		let pis = fixture.localPis(older.socket.directory, updateClock: clock)
		ServerUpdate.follow(pis) { answer in answer(.whenIdle) }
		let pi = pis.defaultPi
		pi.startAsked()
		try await until("waiting for the conversation") { clock.sleeping == 1 }
		pi.restartAsked(.whenIdle)
		#expect(fixture.runs == [])
		// 页面失去连接后点“重试”会再次检查同一个 Pi，仍需在任务结束后更新。
		pis.switchOn(.defaultPi)
		try await until("resumed waiting after reconnect") { pi.state == .outdated && clock.sleeping == 1 }
		let compact = #"UPDATE "pi.sessions.store:pi.sessions.agents" SET busy=0, active=1 WHERE busy=1"#
		try #require(sqlite3_exec(db, compact, nil, nil, nil) == SQLITE_OK)
		clock.advance(by: LocalPi.updateInterval)
		try await until("waiting for background work") { clock.sleeping == 1 }
		#expect(fixture.runs == [])
		let end = #"UPDATE "pi.sessions.store:pi.sessions.agents" SET pending=0, active=0 WHERE active=1"#
		try #require(sqlite3_exec(db, end, nil, nil, nil) == SQLITE_OK)
		clock.advance(by: LocalPi.updateInterval)
		try await until("automatic restart") { pi.state == .started }
		#expect(pi.machine.restartedForUpdate)
		#expect(clock.sleeping == 0)
		#expect(fixture.runs.filter { $0.contains(" restart --replacing 4242|") }.count == 1)
	}

	@Test func aTaskStartingWhileTheCopyWarmsDefersTheRestartAgain() async throws {
		let fixture = try StandInRuntime()
		defer { fixture.done() }
		let older = try OlderServer(fixture, committedAt: "2026-11-30T15:04:05Z", activity: #""workers":[456]"#)
		defer { older.socket.close() }
		let db = try reports(in: older.socket.directory)
		defer { sqlite3_close(db) }
		let end = #"UPDATE "pi.sessions.store:pi.sessions.agents" SET busy=0"#
		try #require(sqlite3_exec(db, end, nil, nil, nil) == SQLITE_OK)
		let clock = ManualClock()
		let pis = fixture.localPis(older.socket.directory, updateClock: clock)
		let pi = pis.defaultPi
		pi.startAsked()
		try await until("outdated") { pi.state == .outdated }
		let follower = pi.follow { state in
			if case .warming = state {
				let start = #"UPDATE "pi.sessions.store:pi.sessions.agents" SET busy=1"#
				#expect(sqlite3_exec(db, start, nil, nil, nil) == SQLITE_OK)
			}
		}
		pi.restartAsked(.whenIdle)
		try await until("busy again") { clock.sleeping == 1 }
		pi.unfollow(follower)
		#expect(fixture.runs.count == 1 && fixture.runs[0].hasSuffix(" --version"))
		#expect(pis.outdated == [.defaultPi])
		try #require(sqlite3_exec(db, end, nil, nil, nil) == SQLITE_OK)
		clock.advance(by: LocalPi.updateInterval)
		try await until("restarted") { pi.state == .started }
		#expect(fixture.runs.filter { $0.contains(" restart ") }.count == 1)
	}

	@Test func anUnreadableReportNeverLooksIdleOrCreatesAStore() async throws {
		let directory = try temporaryDirectory()
		defer { try? FileManager.default.removeItem(at: directory) }
		let server = directory.appending(path: "server")
		try FileManager.default.createDirectory(at: server, withIntermediateDirectories: true)
		await #expect(throws: UpdateActivity.ReadFailure.self) {
			try await UpdateActivity.sessions(piDataDirectory(directory)).isIdle()
		}
		#expect(try FileManager.default.contentsOfDirectory(atPath: server.path) == [])
	}
}
