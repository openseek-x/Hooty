import XCTest

@testable import Hooty

final class GatewayTests: XCTestCase {
	func testScanOnlySelectsKnownComputer() {
		let computer = Computer(
			serverId: "server", name: "电脑", organization: .init(id: "org", name: "团队"),
			status: "online", shared: false)
		let code = "https://hooty.dev/pi/org/server"
		XCTAssertEqual(Computer.matching(code: code, in: [computer]), computer)
		XCTAssertNil(Computer.matching(code: code, in: []))
		for other in [
			"http://hooty.dev/pi/org/server", "https://hooty.dev.example/pi/org/server",
			"https://hooty.dev/pi/other/server", "https://hooty.dev/pi/org/other",
			code + "?token=test", code + "#test", "https://hooty.dev/__grant?token=test",
		] {
			XCTAssertNil(Computer.matching(code: other, in: [computer]))
		}
	}

	func testGrantRequiresHTTPSAndToken() throws {
		let gateway = Gateway()
		let valid = try XCTUnwrap(URL(string: "https://example.org/__grant?token=test"))
		XCTAssertTrue(gateway.accepts(valid))
		for rejected in [
			"http://example.org/__grant?token=test", "https://example.org/__grant",
			"https://example.org/__grant?token=", "https://example.org/?token=test",
			"https://example.org@other.example/__grant?token=test",
		] {
			XCTAssertFalse(gateway.accepts(try XCTUnwrap(URL(string: rejected))))
		}
	}

	func testConnectionStaysOnOneComputer() throws {
		let computer = Computer(
			serverId: "server", name: "电脑", organization: .init(id: "org", name: "团队"),
			status: "offline", shared: true)
		let origin = try XCTUnwrap(URL(string: "https://first.example/__grant?token=test"))
		let connection = Connection(computer: computer, grant: origin)
		XCTAssertFalse(computer.online)
		XCTAssertTrue(connection.allows(try XCTUnwrap(URL(string: "https://first.example/?app=hooty.ui.mobile"))))
		for url in [
			"https://second.example", "http://first.example", "https://first.example:8080",
			"https://first.example.fake.test", "https://name@first.example",
		] {
			XCTAssertFalse(connection.allows(try XCTUnwrap(URL(string: url))))
		}
	}

	func testOAuthStates() {
		XCTAssertEqual(GatewayError.response(status: 400, code: "authorization_pending"), .pending)
		XCTAssertEqual(GatewayError.response(status: 400, code: "slow_down"), .slowDown)
		XCTAssertEqual(GatewayError.response(status: 400, code: "access_denied"), .denied)
		XCTAssertEqual(GatewayError.response(status: 400, code: "expired_token"), .expired)
		XCTAssertEqual(GatewayError.response(status: 400, code: "invalid_grant"), .signedOut)
		XCTAssertEqual(GatewayError.response(status: 401, code: nil), .signedOut)
		XCTAssertEqual(GatewayError.response(status: 404, code: nil), .forbidden)
		XCTAssertEqual(GatewayError.response(status: 429, code: nil), .limited)
		XCTAssertEqual(GatewayError.response(status: 503, code: nil), .unavailable)
	}

	func testKeychainRotationAndLogout() throws {
		let credentials = Credentials(account: UUID().uuidString)
		XCTAssertNil(try credentials.read())
		try credentials.save("first")
		XCTAssertEqual(try credentials.read(), "first")
		try credentials.save("second")
		XCTAssertEqual(try credentials.read(), "second")
		try credentials.clear()
		XCTAssertNil(try credentials.read())
	}
}
