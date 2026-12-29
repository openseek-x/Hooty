import XCTest

#if DEBUG && targetEnvironment(simulator)
	final class WelcomeTests: XCTestCase {
		@MainActor
		func testUnreachableGatewayReturnsToSignIn() {
			let app = XCUIApplication()
			app.launchEnvironment["HOOTY_TEST_PORT"] = "1"
			app.launch()
			let signIn = app.buttons["signIn"]
			XCTAssertTrue(signIn.waitForExistence(timeout: 10))
			signIn.tap()
			let warning = app.staticTexts["无法连接 Hooty 云，请检查网络后重试。"]
			XCTAssertTrue(warning.waitForExistence(timeout: 10))
			XCTAssertTrue(signIn.waitForExistence(timeout: 5))
		}
	}
#endif
