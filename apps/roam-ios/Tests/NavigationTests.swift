import WebKit
import XCTest

@testable import Hooty

final class NavigationTests: XCTestCase {
	@MainActor
	func testOnlyMissingSameDocumentUpdatesAreReported() async throws {
		let web = WKWebView()
		// 用两个事件源重现系统正常通知和漏发通知的顺序，避免依赖某一模拟器版本。
		let result = try await web.callAsyncJavaScript(
			"""
			const navigation = new EventTarget(), window = new EventTarget();
			const location = {href:"/home"}, history = {state:null};
			\(WKUserScript.hootyNavigationUpdates().source)
			const received = [];
			window.addEventListener("popstate", () => received.push(location.href));
			async function go(type, url, notified = false, sameDocument = true) {
			    navigation.dispatchEvent(Object.assign(new Event("navigate"), {
			        navigationType:type, destination:{url, sameDocument}
			    }));
			    location.href = url;
			    if (notified) navigation.dispatchEvent(new Event("currententrychange"));
			    await Promise.resolve();
			}
			await go("push", "/chat");
			await go("replace", "/file");
			await go("replace", "/file");
			await go("push", "/normal", true);
			await go("traverse", "/home");
			await go("push", "/other", false, false);
			return received;
			""", contentWorld: .defaultClient)
		XCTAssertEqual(result as? [String], ["/chat", "/file"])
	}
}
