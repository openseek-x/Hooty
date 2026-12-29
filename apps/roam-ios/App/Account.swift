import Foundation
import Observation

@MainActor @Observable
final class Account {
	enum Screen {
		case loading(String)
		case signedOut(String? = nil)
		case requestingCode
		case authorizing(DeviceCode, expires: Date)
		case computers([Computer])
		case connected(Connection)
		case failed(String, reconnect: Computer? = nil)
	}

	private(set) var screen = Screen.loading("正在检查登录状态")
	private let gateway = Gateway()
	private var credentials: Credentials { Credentials(account: gateway.base.absoluteString) }
	private var access: (value: String, until: Date)?
	private var operation: Task<Void, Never>?

	func signIn() {
		run(.requestingCode) {
			let code = try await self.gateway.start()
			try Task.checkCancellation()
			let expiry = Date.now.addingTimeInterval(TimeInterval(code.expiresIn))
			self.screen = .authorizing(code, expires: expiry)
			var interval = code.interval
			while true {
				try await Task.sleep(for: .seconds(interval))
				guard Date.now < expiry else { throw GatewayError.expired }
				do {
					let tokens = try await self.gateway.poll(code)
					try Task.checkCancellation()
					try self.save(tokens)
					break
				} catch GatewayError.pending {
					continue
				} catch GatewayError.slowDown {
					interval += 5
				}
			}
			self.screen = .loading("正在查找电脑")
			try await self.list()
		}
	}

	func cancel() {
		operation?.cancel()
		screen = .signedOut()
	}

	func refresh() {
		run(.loading("正在查找电脑")) { try await self.list() }
	}

	private func list() async throws {
		guard let token = try credentials.read() else {
			screen = .signedOut()
			return
		}
		let computers = try await authorized(token, request: gateway.computers)
		try Task.checkCancellation()
		screen = .computers(computers)
	}

	func connect(_ computer: Computer) {
		run(.loading("正在连接 \(computer.name)")) {
			guard let token = try self.credentials.read() else { throw GatewayError.signedOut }
			let connection = try await self.authorized(token) { access in
				try await self.gateway.open(computer, access: access)
			}
			try Task.checkCancellation()
			self.screen = .connected(connection)
		}
	}

	func disconnected(_ connection: Connection, message: String) {
		guard case .connected(let active) = screen, active.id == connection.id else { return }
		// 旧页面的一次性授权不可复用。只保留电脑，用户主动重连时向网关重新申请。
		screen = .failed(message, reconnect: active.computer)
	}

	func signOut() {
		run(.loading("正在退出登录")) {
			let token = try self.credentials.read()
			try self.clear()
			if let token {
				do {
					try await self.gateway.revoke(token)
				} catch {
					self.screen = .signedOut("本机已退出。云端未确认撤销授权，请在账号安全设置中检查。")
					return
				}
			}
			self.screen = .signedOut()
		}
	}

	private func authorized<T>(_ token: String, request: (String) async throws -> T) async throws -> T {
		if let access, Date.now < access.until {
			do {
				return try await request(access.value)
			} catch GatewayError.signedOut {
				// 网关在处理请求之前核验令牌。仅在旧令牌被明确拒绝时换一次，不重放超时的请求。
				self.access = nil
			}
		}
		let tokens = try await gateway.renew(token)
		try Task.checkCancellation()
		try save(tokens)
		return try await request(tokens.accessToken)
	}

	private func save(_ tokens: Tokens) throws {
		guard !tokens.accessToken.isEmpty, !tokens.refreshToken.isEmpty, tokens.expiresIn > 0
		else { throw GatewayError.invalidResponse }
		try credentials.save(tokens.refreshToken)
		access = (tokens.accessToken, .now.addingTimeInterval(TimeInterval(tokens.expiresIn)))
	}

	private func clear() throws {
		access = nil
		try credentials.clear()
	}

	private func run(_ next: Screen, perform: @escaping @MainActor () async throws -> Void) {
		operation?.cancel()
		screen = next
		operation = Task {
			do {
				try await perform()
			} catch {
				guard !Task.isCancelled else { return }
				switch error {
				case GatewayError.signedOut:
					do {
						try clear()
						screen = .signedOut("登录已失效，请重新授权。")
					} catch {
						screen = .failed(Self.message(for: error))
					}
				case GatewayError.denied: screen = .signedOut("已拒绝本次授权。")
				case GatewayError.expired: screen = .signedOut("设备码已过期，请重新登录。")
				default:
					let message = Self.message(for: error)
					switch screen {
					case .requestingCode, .authorizing: screen = .signedOut(message)
					default: screen = .failed(message)
					}
				}
			}
		}
	}

	static func message(for error: Error) -> String {
		switch error {
		case is Credentials.KeychainError: "无法读写钥匙串，请解锁手机后重试。"
		case GatewayError.forbidden: "这台电脑已移除或你没有访问权限，请重新选择。"
		case GatewayError.limited: "请求过于频繁，请稍后再试。"
		case GatewayError.invalidResponse, is DecodingError: "云端返回的内容无法识别，请检查客户端版本。"
		case is URLError: "无法连接 Hooty 云，请检查网络后重试。"
		default: "暂时无法连接 Hooty，请稍后重试。"
		}
	}
}
