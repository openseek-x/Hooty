import Foundation

struct Computer: Decodable, Identifiable, Equatable {
	struct Organization: Decodable, Equatable {
		let id: String
		let name: String
	}

	let serverId: String
	let name: String
	let organization: Organization
	let status: String
	let shared: Bool?
	var id: String { serverId }
	var online: Bool { status == "online" }

	// 对应电脑端 shellPageOf 的二维码。只用来选择已授权的电脑，绝不打开扫码得到的网址。
	static func matching(code: String, in computers: [Computer]) -> Computer? {
		computers.first { computer in
			code == "https://hooty.dev/pi/\(computer.organization.id)/\(computer.serverId)"
		}
	}
}

struct DeviceCode: Decodable {
	let deviceCode: String
	let userCode: String
	let verificationUri: URL
	let expiresIn: Int
	let interval: Int
}

struct Tokens: Decodable {
	let accessToken: String
	let refreshToken: String
	let expiresIn: Int
}

enum GatewayError: Error, Equatable {
	case pending, slowDown, denied, expired, signedOut, forbidden, limited, unavailable, invalidResponse

	static func response(status: Int, code: String?) -> Self {
		switch (status, code) {
		case (400, "authorization_pending"): .pending
		case (400, "slow_down"): .slowDown
		case (400, "access_denied"): .denied
		case (400, "expired_token"): .expired
		case (400, "invalid_grant"), (401, _): .signedOut
		case (403, _), (404, _): .forbidden
		case (429, _): .limited
		default: .unavailable
		}
	}
}

struct Connection: Identifiable {
	let id = UUID()
	let computer: Computer
	let grant: URL

	func allows(_ url: URL) -> Bool {
		url.scheme == grant.scheme && url.host == grant.host && url.port == grant.port
			&& url.user == nil && url.password == nil
	}
}

// 网关不需要跳转，避免带着表单里的凭据跟随重定向。
private final class NoRedirect: NSObject, URLSessionTaskDelegate {
	func urlSession(
		_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
		newRequest request: URLRequest
	) async -> URLRequest? { nil }
}

struct Gateway {
	static let home = "/?app=hooty.ui.mobile"
	private static let session: URLSession = {
		let configuration = URLSessionConfiguration.ephemeral
		configuration.timeoutIntervalForRequest = 15
		configuration.timeoutIntervalForResource = 30
		configuration.httpShouldSetCookies = false
		return URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
	}()

	let base: URL
	let verification: URL

	init() {
		#if DEBUG && targetEnvironment(simulator)
			if let value = ProcessInfo.processInfo.environment["HOOTY_TEST_PORT"], let port = UInt16(value) {
				base = URL(string: "http://127.0.0.1:\(port)")!
				verification = base.appending(path: "device")
				return
			}
		#endif
		base = URL(string: "https://gw.hooty.dev")!
		verification = URL(string: "https://hooty.dev/device")!
	}

	func start() async throws -> DeviceCode {
		let code: DeviceCode = try await oauth("device", ["product": "Hooty iPhone"])
		guard code.verificationUri == verification, !code.deviceCode.isEmpty, !code.userCode.isEmpty,
			code.interval > 0, code.expiresIn > 0
		else { throw GatewayError.invalidResponse }
		return code
	}

	func poll(_ code: DeviceCode) async throws -> Tokens {
		try await oauth(
			"token",
			[
				"grant_type": "urn:ietf:params:oauth:grant-type:device_code", "device_code": code.deviceCode,
			])
	}

	func renew(_ token: String) async throws -> Tokens {
		try await oauth("token", ["grant_type": "refresh_token", "refresh_token": token])
	}

	func revoke(_ token: String) async throws {
		struct Result: Decodable { let ok: Bool }
		let result: Result = try await oauth("revoke", ["token": token])
		guard result.ok else { throw GatewayError.invalidResponse }
	}

	func computers(_ access: String) async throws -> [Computer] {
		struct List: Decodable { let servers: [Computer] }
		let url = base.appending(path: "v1/pi/servers").appending(queryItems: [URLQueryItem(name: "kind", value: "pi")])
		let list: List = try await send(URLRequest(url: url), access: access)
		return list.servers
	}

	func open(_ computer: Computer, access: String) async throws -> Connection {
		struct Grant: Decodable { let url: URL }
		let url = base.appending(path: "v1/pi/servers").appending(component: computer.organization.id)
			.appending(component: computer.id).appending(path: "open")
			.appending(queryItems: [URLQueryItem(name: "path", value: Self.home)])
		var request = URLRequest(url: url)
		request.httpMethod = "POST"
		let grant: Grant = try await send(request, access: access)
		guard accepts(grant.url) else { throw GatewayError.invalidResponse }
		return Connection(computer: computer, grant: grant.url)
	}

	// 只接收固定网关签发的一次性地址。主机域名由网关决定，后续页面绑定到这一个来源。
	func accepts(_ url: URL) -> Bool {
		guard url.path == "/__grant", url.user == nil, url.password == nil, let host = url.host,
			let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
			items.contains(where: { $0.name == "token" && $0.value?.isEmpty == false })
		else { return false }
		#if DEBUG && targetEnvironment(simulator)
			if base.scheme == "http" {
				return url.scheme == "http" && host.hasSuffix(".remote.localhost") && url.port == base.port
			}
		#endif
		return url.scheme == "https" && url.port == nil && !host.isEmpty
	}

	private func oauth<T: Decodable>(_ endpoint: String, _ fields: [String: String]) async throws -> T {
		var data = URLComponents()
		data.queryItems =
			[URLQueryItem(name: "client_id", value: "pi-gateway")]
			+ fields.map { URLQueryItem(name: $0.key, value: $0.value) }
		var request = URLRequest(url: base.appending(path: "v1/oauth").appending(component: endpoint))
		request.httpMethod = "POST"
		request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
		request.httpBody = data.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B").data(using: .utf8)
		return try await send(request, access: nil)
	}

	private struct Failure: Decodable { let error: String }

	private func send<T: Decodable>(_ request: URLRequest, access: String?) async throws -> T {
		var request = request
		if let access { request.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization") }
		let (data, response) = try await Self.session.data(for: request)
		guard let http = response as? HTTPURLResponse else { throw GatewayError.invalidResponse }
		let decoder = JSONDecoder()
		decoder.keyDecodingStrategy = .convertFromSnakeCase
		if http.statusCode != 200 {
			// 代理返回的非 JSON 错误页仍按 HTTP 状态处理。
			let failure = try? decoder.decode(Failure.self, from: data)
			throw GatewayError.response(status: http.statusCode, code: failure?.error)
		}
		return try decoder.decode(T.self, from: data)
	}
}
