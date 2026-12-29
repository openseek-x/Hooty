import SwiftUI
import WebKit

struct Desktop: View {
	let connection: Connection
	let account: Account
	@State private var page = Page()

	var body: some View {
		VStack(spacing: 0) {
			HStack {
				Button("返回", systemImage: "chevron.left") { page.back() }
					.labelStyle(.iconOnly).buttonStyle(.glass)
					.opacity(page.canReturn ? 1 : 0).disabled(!page.canReturn).accessibilityHidden(!page.canReturn)
				Spacer()
				Button(action: account.refresh) {
					HStack {
						Image(systemName: "laptopcomputer")
						Text(connection.computer.name).lineLimit(1)
						Image(systemName: "chevron.down").font(.caption)
					}.font(.subheadline.weight(.medium))
				}
				.buttonStyle(.glass)
				.accessibilityLabel("切换电脑，\(connection.computer.name)").accessibilityIdentifier("switchComputer")
				Spacer()
				Menu("更多", systemImage: "ellipsis") {
					Button("重新连接", systemImage: "arrow.clockwise") { account.connect(connection.computer) }
					Button("打开标准界面", systemImage: "rectangle.grid.2x2") { page.standardHome() }
					Button("切换电脑", systemImage: "laptopcomputer", action: account.refresh)
				}.labelStyle(.iconOnly).buttonStyle(.glass)
			}.padding(.horizontal).padding(.vertical, 6)
			RemotePage(connection: connection, page: page) { message in
				account.disconnected(connection, message: message)
			}.overlay {
				if page.loading { ProgressView("正在打开 Hooty").padding().glassEffect() }
			}
		}
	}
}

@MainActor @Observable
private final class Page {
	weak var view: WKWebView?
	var loading = true
	var canReturn = false

	func back() {
		view?.goBack()
	}

	func standardHome() {
		guard let view, let url = view.url, let home = URL(string: "/", relativeTo: url) else { return }
		view.load(URLRequest(url: home.absoluteURL))
	}
}

extension WKUserScript {
	// 26.5 的 WebKit 有时在 pushState、replaceState 后漏发 currententrychange。
	// 等同步写入完成，只有新地址已生效且浏览器未通知时，才让主机路由重读地址。
	static func hootyNavigationUpdates() -> WKUserScript {
		WKUserScript(
			source: """
				(() => {
				    let revision = 0;
				    const changed = () => { revision++; };
				    navigation.addEventListener("currententrychange", changed);
				    window.addEventListener("popstate", changed);
				    navigation.addEventListener("navigate", event => {
				        if (!event.destination.sameDocument) return;
				        if (event.navigationType !== "push" && event.navigationType !== "replace") return;
				        const before = revision;
				        const from = location.href;
				        queueMicrotask(() => {
				            if (before === revision && from !== location.href && location.href === event.destination.url) {
				                window.dispatchEvent(new PopStateEvent("popstate", {state: history.state}));
				            }
				        });
				    });
				})();
				""",
			injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient
		)
	}
}

private struct RemotePage: UIViewRepresentable {
	let connection: Connection
	let page: Page
	let failed: (String) -> Void

	func makeCoordinator() -> Delegate { Delegate(self) }

	func makeUIView(context: Context) -> WKWebView {
		let config = WKWebViewConfiguration()
		config.websiteDataStore = .nonPersistent()
		config.userContentController.addUserScript(.hootyNavigationUpdates())
		// 只为顶层页面标记原生容器，样式由主机插件提供，不向网页暴露设备凭据或本机操作。
		config.userContentController.addUserScript(
			WKUserScript(
				source: "document.documentElement.setAttribute('data-hooty-iphone','')",
				injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient
			))
		let web = WKWebView(frame: .zero, configuration: config)
		web.navigationDelegate = context.coordinator
		web.allowsBackForwardNavigationGestures = true
		web.isOpaque = false
		web.backgroundColor = .clear
		web.scrollView.contentInsetAdjustmentBehavior = .never
		page.view = web
		context.coordinator.observe(web)
		web.load(URLRequest(url: connection.grant, timeoutInterval: 30))
		return web
	}

	func updateUIView(_ web: WKWebView, context: Context) {}

	static func dismantleUIView(_ web: WKWebView, coordinator: Delegate) {
		web.navigationDelegate = nil
		web.stopLoading()
	}

	@MainActor
	final class Delegate: NSObject, WKNavigationDelegate {
		let remote: RemotePage
		private var observation: NSKeyValueObservation?
		init(_ remote: RemotePage) { self.remote = remote }

		func observe(_ web: WKWebView) {
			// 页面内的会话路由通过 pushState 变化，不触发整页加载。
			observation = web.observe(\.canGoBack, options: [.new]) { [weak self] _, _ in
				Task { @MainActor in self?.updateBack() }
			}
		}

		private func updateBack() {
			let previous = remote.page.view?.backForwardList.backItem?.url
			remote.page.canReturn = previous.map { !$0.path.hasPrefix("/_") } ?? false
		}

		func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
			guard let url = action.request.url else { return .cancel }
			if action.targetFrame?.isMainFrame == false { return .allow }
			if remote.connection.allows(url) {
				if action.targetFrame == nil {
					if action.navigationType == .linkActivated { web.load(action.request) }
					return .cancel
				}
				return .allow
			}
			if url.path == "/pi/forward" {
				remote.failed("电脑的访问授权已失效，请重新连接。")
			} else if action.navigationType == .linkActivated, url.scheme == "https", url.path != "/__grant" {
				await UIApplication.shared.open(url)
			} else if action.targetFrame?.isMainFrame == true {
				remote.failed("电脑返回了其他站点的地址，已停止打开。")
			}
			return .cancel
		}

		func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse) async
			-> WKNavigationResponsePolicy
		{
			guard response.isForMainFrame else { return .allow }
			guard let url = response.response.url, remote.connection.allows(url) else {
				remote.failed("电脑返回了其他站点的地址，已停止打开。")
				return .cancel
			}
			if let http = response.response as? HTTPURLResponse, http.statusCode >= 400 {
				remote.failed(
					http.statusCode == 403 || http.statusCode == 401
						? "没有访问权限，请重新选择电脑。" : "电脑没有响应，请检查它是否在线。")
				return .cancel
			}
			return .allow
		}

		func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
			remote.page.loading = false
			updateBack()
		}

		func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
			failed(error)
		}

		func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
			failed(error)
		}

		private func failed(_ error: Error) {
			if (error as? URLError)?.code == .cancelled { return }
			remote.failed("连接中断，请检查网络和电脑的远程访问状态。")
		}

		func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
			remote.failed("页面已被系统关闭，请重新连接电脑。")
		}
	}
}
