// Hooty's own page bridge: the page learns the app's version and can ask the app to check for updates (the sidebar's
// version button, plugins/hooty-ui). The host bridge (HostBridge.swift) is the protocol shared with Pi Roam; this is
// Hooty's own, on its own message handler `hootyHost`, so the shared protocol stays as it is.
//
// The script runs at document start in the main frame only and defines `window.hootyHost` with `version` and
// `checkForUpdates()`. A message is taken only from the main frame on the Pi's origin, as the host bridge's are.

import Foundation
import OSLog
import WebKit

/// The page's way to the app's version and updater, for one page.
@MainActor
final class HootyBridge {
	/// The handler's name in the page: `window.webkit.messageHandlers.hootyHost`.
	static let handler = "hootyHost"

	private let receiver = Receiver()
	/// The Pi's origin, from the host bridge's outbox: given once the host is made.
	var origin: (() -> Origin?)?
	/// What the page's `checkForUpdates()` asks the app: given once the window's model knows it.
	var onCheckForUpdates: (() -> Void)?

	/// The bridge on the content controller of `configuration`, before its page exists, telling the page `version`.
	init(configuration: inout WebPage.Configuration, version: String) {
		configuration.userContentController.addUserScript(
			WKUserScript(
				source: Self.script(version: version), injectionTime: .atDocumentStart, forMainFrameOnly: true))
		configuration.userContentController.add(receiver, contentWorld: .page, name: Self.handler)
		receiver.receive = { [weak self] message in self?.received(message) }
	}

	/// The app's version as the page shows it: the bundle's `CFBundleShortVersionString`, empty when it has none.
	static func version(of bundle: Bundle = .main) -> String {
		bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
	}

	/// The script that puts `window.hootyHost` in the page, with `version` as JSON so any string stays a string.
	static func script(version: String) -> String {
		let encoded = (try? JSONEncoder().encode(version)).map { String(decoding: $0, as: UTF8.self) } ?? "\"\""
		return """
			(() => {
				const handler = window.webkit?.messageHandlers?.hootyHost;
				if (!handler) return;
				Object.defineProperty(window, "hootyHost", {
					value: Object.freeze({
						version: \(encoded),
						checkForUpdates() {
							handler.postMessage({ kind: "checkForUpdates" });
						},
					}),
					writable: false,
					configurable: false,
				});
			})();
			"""
	}

	private func received(_ message: WKScriptMessage) {
		let frame = message.frameInfo
		guard
			HostBridge.accepts(isMainFrame: frame.isMainFrame, origin: Origin(frame.securityOrigin), from: origin?())
		else {
			return
		}
		guard let body = message.body as? [String: Any], body.count == 1,
			body["kind"] as? String == "checkForUpdates"
		else {
			Logger.window.error("hooty bridge: a malformed message from the page")
			return
		}
		onCheckForUpdates?()
	}

	/// Holds the callback for WebKit, which keeps its message handlers.
	private final class Receiver: NSObject, WKScriptMessageHandler {
		var receive: ((WKScriptMessage) -> Void)?

		func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
			receive?(message)
		}
	}
}
