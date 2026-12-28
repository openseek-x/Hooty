// 旧版 Pi 的状态接口没有任务数。只在等待更新且仍有会话进程时读取已提交的任务报告。

import Foundation
import SQLite3

enum UpdateActivity: Sendable {
	case blocked
	case idle
	case sessions(URL)

	/// 文件不可读、正在加锁或旧版表结构不兼容时，不能据此中断任务。
	struct ReadFailure: Error {
		let code: Int32
	}

	@concurrent func isIdle() async throws -> Bool {
		switch self {
		case .blocked: return false
		case .idle: return true
		case .sessions(let directory):
			let path = directory.appending(path: "server/store.sqlite").path(percentEncoded: false)
			var database: OpaquePointer?
			let opened = sqlite3_open_v2(path, &database, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOFOLLOW, nil)
			defer { sqlite3_close(database) }
			guard opened == SQLITE_OK else { throw ReadFailure(code: opened) }

			// Agents 的 pending 索引也含将来才唤醒的会话。只等前台运行和当前可执行的后台任务。
			let sql = """
				SELECT 1 FROM "pi.sessions.store:pi.sessions.agents"
				WHERE pending = 1 AND (busy > 0 OR active = 1) LIMIT 1
				"""
			var statement: OpaquePointer?
			let prepared = sqlite3_prepare_v2(database, sql, -1, &statement, nil)
			guard prepared == SQLITE_OK else { throw ReadFailure(code: prepared) }
			defer { sqlite3_finalize(statement) }
			switch sqlite3_step(statement) {
			case SQLITE_DONE: return true
			case SQLITE_ROW: return false
			case let code: throw ReadFailure(code: code)
			}
		}
	}
}
