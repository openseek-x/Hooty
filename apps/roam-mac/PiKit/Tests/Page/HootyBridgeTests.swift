// Hooty's page bridge (HootyBridge.swift): the page learns the app's version and asks the app for an update check.

import AppKit
import Foundation
import PDFKit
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

	@Test @MainActor func localPDFRequiresPrintPanelAndRejectsInvalidOrMismatchedSenders() async throws {
		let url = try #require(URL(string: "http://127.0.0.1:8876"))
		var configuration = WebPage.Configuration()
		configuration.websiteDataStore = .nonPersistent()
		let bridge = HootyBridge(configuration: &configuration, version: "test")
		let page = WebPage(configuration: configuration)
		var origin = Origin(url)
		bridge.origin = { origin }
		var panels = 0
		bridge.presentPrintPanel = { operation in
			#expect(operation.showsPrintPanel)
			// PDFKit can return a non-nil operation with no print info. It crashes only when run.
			let info: NSPrintInfo? = operation.printInfo
			#expect(info?.pmPrintSession() != nil)
			#expect(info !== NSPrintInfo.shared)
			panels += 1
		}
		for try await _ in page.load(simulatedRequest: URLRequest(url: url), responseHTML: "<title>Test</title>") {}
		let document = PDFDocument()
		document.insert(PDFPage(), at: 0)
		let pdf = try #require(document.dataRepresentation()).base64EncodedString()
		let call = "return await window.webkit.messageHandlers.hootyPrint.postMessage(pdf)"
		let bad = try await page.callJavaScript(call, arguments: ["pdf": "invalid"]) as? Bool
		#expect(bad == false)
		let local = try await page.callJavaScript(call, arguments: ["pdf": pdf]) as? Bool
		#expect(local == true)
		origin = Origin(scheme: "http", host: "127.0.0.1", port: 8877)
		let wrong = try await page.callJavaScript(call, arguments: ["pdf": pdf]) as? Bool
		#expect(wrong == false)
		#expect(panels == 1)
	}
}

extension OnScreen {
	// Opt in on a Mac with a window server. Run this test alone: it opens and cancels real application-modal panels.
	@Test(.enabled(if: ProcessInfo.processInfo.environment["HOOTY_TEST_PRINT_PANEL"] == "1"))
	@MainActor static func openAndCancelSystemPrintPanelTwice() async throws {
		let url = try #require(URL(string: "http://127.0.0.1:8876"))
		var configuration = WebPage.Configuration()
		configuration.websiteDataStore = .nonPersistent()
		let bridge = HootyBridge(configuration: &configuration, version: "test")
		bridge.origin = { Origin(url) }
		let page = WebPage(configuration: configuration)
		for try await _ in page.load(simulatedRequest: URLRequest(url: url), responseHTML: "<title>Print</title>") {}
		let document = PDFDocument()
		document.insert(PDFPage(), at: 0)
		let pdf = try #require(document.dataRepresentation()).base64EncodedString()
		defer { withExtendedLifetime(bridge) {} }
		try #require(NSApp.modalWindow == nil)
		for _ in 0..<2 {
			var cancelled = false
			let deadline = ContinuousClock.now + .seconds(10)
			let timer = Timer(timeInterval: 0.3, repeats: true) { _ in
				MainActor.assumeIsolated {
					if ContinuousClock.now > deadline {
						Issue.record("Print panel did not open and cancel in time")
						NSApp.abortModal()
						return
					}
					guard let panel = NSApp.modalWindow as? NSPanel, panel.isVisible else { return }
					cancelled = true
					panel.cancelOperation(nil)
				}
			}
			RunLoop.main.add(timer, forMode: .modalPanel)
			defer { timer.invalidate() }
			let handled =
				try await page.callJavaScript(
					"return await window.webkit.messageHandlers.hootyPrint.postMessage(pdf)", arguments: ["pdf": pdf])
				as? Bool
			#expect(handled == true)
			#expect(cancelled)
			#expect(NSApp.modalWindow == nil)
		}
	}
}
