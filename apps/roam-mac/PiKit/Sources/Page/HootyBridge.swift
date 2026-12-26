// Hooty's own page bridge: the page learns the app's version and can ask the app to check for updates (the sidebar's
// version button, plugins/hooty-ui). The host bridge (HostBridge.swift) is the protocol shared with Pi Roam; this is
// Hooty's own, on its own message handler `hootyHost`, so the shared protocol stays as it is.
//
// The script runs at document start in the main frame only and defines `window.hootyHost` with `version` and
// `checkForUpdates()` and `printPage()`. Only the Pi's main frame is trusted; printing also requires a local Pi.

import AppKit
import Foundation
import OSLog
import PDFKit
import WebKit

/// The page's way to the app's version and updater, for one page.
@MainActor
final class HootyBridge {
	/// The handler's name in the page: `window.webkit.messageHandlers.hootyHost`.
	static let handler = "hootyHost"

	private let receiver = Receiver()
	private let printer = Printer()
	private var printing = false
	// The native print panel is mandatory. No printer, file path or print settings from the page.
	var presentPrintPanel: (NSPrintOperation) -> Void = { operation in _ = operation.run() }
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
		configuration.userContentController.addScriptMessageHandler(printer, contentWorld: .page, name: "hootyPrint")
		printer.receive = { [weak self] message in self?.printPage(message) ?? false }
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
						printPage(pdf) {
							if (!navigator.userActivation?.isActive) return Promise.resolve(false);
							return window.webkit.messageHandlers.hootyPrint.postMessage(pdf);
						},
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

	// This handler only sees Hooty's own main frame, never a site inside the streamed Chromium tab.
	private func printPage(_ message: WKScriptMessage) -> Bool {
		let frame = message.frameInfo
		guard !printing, let sender = Origin(frame.securityOrigin),
			HostBridge.accepts(isMainFrame: frame.isMainFrame, origin: sender, from: origin?()),
			sender.serialized.hasPrefix("http://127.0.0.1:"), let encoded = message.body as? String,
			encoded.utf8.count <= 16 * 1024 * 1024, let data = Data(base64Encoded: encoded),
			data.starts(with: "%PDF-".utf8), let document = PDFDocument(data: data),
			!document.isLocked, document.allowsPrinting, document.pageCount > 0,
			let operation = document.printOperation(
				for: NSPrintInfo(), scalingMode: .pageScaleDownToFit, autoRotate: true)
		else { return false }
		// PDFKit accepts nil but on macOS 27.2.1 it can leave even a non-nil operation without print info.
		// Check the operation's actual session before AppKit loads the panel. A default printer isn't required.
		let info: NSPrintInfo? = operation.printInfo
		guard info?.pmPrintSession() != nil else { return false }
		printing = true
		defer { printing = false }
		operation.showsPrintPanel = true
		presentPrintPanel(operation)
		return true  // The request was handled. Cancelling the panel is not a bridge failure.
	}

	private final class Printer: NSObject, WKScriptMessageHandlerWithReply {
		var receive: ((WKScriptMessage) -> Bool)?
		func userContentController(
			_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
			replyHandler: @escaping @MainActor (Any?, String?) -> Void
		) {
			replyHandler(receive?(message) ?? false, nil)
		}
	}

	/// Holds the callback for WebKit, which keeps its message handlers.
	private final class Receiver: NSObject, WKScriptMessageHandler {
		var receive: ((WKScriptMessage) -> Void)?

		func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
			receive?(message)
		}
	}
}
