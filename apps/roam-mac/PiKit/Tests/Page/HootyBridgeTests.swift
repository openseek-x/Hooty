// Hooty's page bridge (HootyBridge.swift): the page learns the app's version and asks the app for an update check.

import Foundation
import Testing
import WebKit

@testable import PiKit

@Suite(.timeLimit(.minutes(1)), .app) struct HootyBridgeTests {
	@Test @MainActor func theVersionIsQuotedAsJSONInTheScript() {
		let script = HootyBridge.script(version: "1.2\"3")
		#expect(script.contains(#"version: "1.2\"3""#))
	}

	@Test @MainActor func thePageSeesTheVersionAndAsksOnlyTheMainFrameOnThePisOrigin() async throws {
		let url = try #require(URL(string: "http://127.0.0.1:8789"))
		let pi = try #require(Origin(url))
		var configuration = WebPage.Configuration()
		configuration.websiteDataStore = .nonPersistent()
		let hooty = HootyBridge(configuration: &configuration, version: "0.0.1")
		let page = WebPage(configuration: configuration)
		var origin: Origin? = pi
		hooty.origin = { origin }
		var checks = 0
		hooty.onCheckForUpdates = { checks += 1 }
		for try await _ in page.load(simulatedRequest: URLRequest(url: url), responseHTML: "<title>Hooty</title>") {}
		let version = try await page.callJavaScript("return window.hootyHost?.version") as? String
		#expect(version == "0.0.1")
		_ = try await page.callJavaScript("window.hootyHost.checkForUpdates()")
		try await until("the page's check heard") { checks == 1 }
		// A message of another kind, and one from another origin, are dropped.
		_ = try await page.callJavaScript(
			"window.webkit.messageHandlers.hootyHost.postMessage({ kind: 'other' })")
		origin = Origin(scheme: "http", host: "127.0.0.1", port: 8790)
		_ = try await page.callJavaScript("window.hootyHost.checkForUpdates()")
		try await Task.sleep(for: .milliseconds(100))
		#expect(checks == 1)
	}
}
