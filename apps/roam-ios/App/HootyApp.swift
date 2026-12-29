import SwiftUI

@main
struct HootyApp: App {
	@State private var account = Account()

	var body: some Scene {
		WindowGroup {
			ZStack {
				MobileBackground().ignoresSafeArea()
				switch account.screen {
				case .requestingCode:
					ProgressView("正在申请设备码")
				case .loading(let message):
					ProgressView(message).padding()
				case .signedOut(let message):
					Welcome(message: message, signIn: account.signIn)
				case .authorizing(let code, let expires):
					Authorization(code: code, expires: expires, cancel: account.cancel)
				case .computers(let computers):
					Computers(computers: computers, account: account)
				case .connected(let connection):
					Desktop(connection: connection, account: account).id(connection.id)
				case .failed(let message, let computer):
					ContentUnavailableView {
						Label("暂时无法连接", systemImage: "exclamationmark.icloud")
					} description: {
						Text(message)
					} actions: {
						if let computer {
							Button("重新连接 \(computer.name)") { account.connect(computer) }
								.buttonStyle(.glassProminent).foregroundStyle(Color(uiColor: .systemBackground))
								.accessibilityIdentifier("reconnect")
						}
						Button("重新查找电脑", action: account.refresh).buttonStyle(.glass)
						Button("退出登录", role: .destructive, action: account.signOut)
					}
				}
			}
			.foregroundStyle(Color.ink)
			.tint(Color.ink)
			.onAppear { account.refresh() }
		}
	}
}

private struct MobileBackground: View {
	@Environment(\.colorScheme) private var scheme
	@Environment(\.accessibilityReduceTransparency) private var reduceTransparency

	var body: some View {
		let canvas = Color(.mobileCanvas)
		if reduceTransparency {
			canvas
		} else {
			// 让原生栏和网页共用一张底图。中间保留阅读底色，只有两端为玻璃提供透色。
			let strength = scheme == .dark ? 0.09 : 0.18
			let mint = canvas.mix(with: .mint, by: strength, in: .device)
			let sky = canvas.mix(with: .blue, by: strength * 0.75, in: .device)
			let warm = canvas.mix(with: .orange, by: strength * 0.6, in: .device)
			MeshGradient(
				width: 3, height: 3,
				points: [
					[0, 0], [0.5, 0], [1, 0],
					[0, 0.5], [0.5, 0.5], [1, 0.5],
					[0, 1], [0.5, 1], [1, 1],
				],
				colors: [
					mint, sky, warm,
					canvas, canvas, canvas,
					sky, mint, mint,
				]
			)
		}
	}
}

extension Color {
	static let ink = Color(
		uiColor: UIColor { traits in
			traits.userInterfaceStyle == .dark
				? .white : UIColor(red: 25 / 255, green: 25 / 255, blue: 55 / 255, alpha: 1)
		})
}

private struct Welcome: View {
	let message: String?
	let signIn: () -> Void

	var body: some View {
		NavigationStack {
			ScrollView {
				VStack(spacing: 22) {
					Image(.owl).resizable().scaledToFit().frame(width: 78).accessibilityHidden(true)
					Text("把电脑上的工作带在身边").font(.title2.bold())
					Text("用同一个 Hooty 云账号，连接你的电脑。").foregroundStyle(.secondary)
					Button("登录 Hooty", action: signIn)
						.buttonStyle(.glassProminent).foregroundStyle(Color(uiColor: .systemBackground)).controlSize(
							.large
						).accessibilityIdentifier("signIn")
					if let message { Text(message).font(.callout).foregroundStyle(.secondary) }
				}
				.padding().multilineTextAlignment(.center)

			}
			.defaultScrollAnchor(.center, for: .alignment).scrollBounceBehavior(.basedOnSize)
			.navigationTitle("连接设备").navigationBarTitleDisplayMode(.inline)
			.toolbarBackground(.visible, for: .navigationBar)
			.containerBackground(.clear, for: .navigation)
		}
	}
}

private struct Authorization: View {
	let code: DeviceCode
	let expires: Date
	let cancel: () -> Void
	@Environment(\.openURL) private var openURL

	var body: some View {
		ScrollView {
			VStack(spacing: 20) {
				Image(systemName: "lock.icloud").font(.largeTitle)
				Text("验证你的账号").font(.title.bold())
				Text("在浏览器里登录，粘贴下方设备码并确认授权，然后回到 Hooty。").foregroundStyle(.secondary)
				Text(code.userCode).font(.largeTitle.monospaced().bold())
					.lineLimit(1).minimumScaleFactor(0.65).textSelection(.enabled)
					.accessibilityIdentifier("deviceCode")
				Text("有效时间 \(expires, style: .timer)").font(.subheadline.monospacedDigit())
				Button("复制设备码并打开浏览器") {
					UIPasteboard.general.setItems(
						[["public.utf8-plain-text": code.userCode]],
						options: [.localOnly: true, .expirationDate: expires])
					openURL(code.verificationUri)
				}.buttonStyle(.glassProminent).foregroundStyle(Color(uiColor: .systemBackground)).controlSize(.large)
				Button("取消登录", action: cancel).buttonStyle(.glass)
			}.multilineTextAlignment(.center).padding(24)
		}.defaultScrollAnchor(.center, for: .alignment).scrollBounceBehavior(.basedOnSize)
	}
}

private struct Computers: View {
	let computers: [Computer]
	let account: Account
	@State private var confirming = false
	@State private var scanning = false

	var body: some View {
		ScrollView {
			VStack(alignment: .leading, spacing: 18) {
				HStack {
					Text("选择一台电脑").font(.title.bold())
					Spacer()
					Button("扫码连接", systemImage: "qrcode.viewfinder") { scanning = true }
						.labelStyle(.iconOnly).buttonStyle(.glass)
						.accessibilityIdentifier("scanComputer")
					Button("刷新", systemImage: "arrow.clockwise", action: account.refresh)
						.labelStyle(.iconOnly).buttonStyle(.glass)
				}
				Text("手机查看进度，电脑继续执行。").foregroundStyle(.secondary)
				if computers.isEmpty {
					ContentUnavailableView(
						"还没有可连接的电脑", systemImage: "desktopcomputer",
						description: Text("在电脑上登录同一账号并开启远程访问，然后刷新列表。"))
				}
				ForEach(computers) { computer in
					Button {
						account.connect(computer)
					} label: {
						HStack(spacing: 14) {
							Image(systemName: "laptopcomputer").font(.title2)
							VStack(alignment: .leading, spacing: 5) {
								Text(computer.name).font(.headline).lineLimit(2)
								Text(
									computer.shared == true
										? "\(computer.organization.name) 分享" : computer.organization.name
								)
								.font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
							}
							Spacer()
							Label(computer.online ? "在线" : "离线", systemImage: "circle.fill")
								.font(.caption).foregroundStyle(computer.online ? Color.green : Color.secondary)
								.fixedSize()
							if computer.online { Image(systemName: "chevron.right").font(.caption.bold()) }
						}.padding().contentShape(Rectangle())
					}
					.buttonStyle(.plain).glassEffect(in: .rect(cornerRadius: 22))
					.disabled(!computer.online).accessibilityIdentifier("computer")
				}
			}.padding(22)
		}
		.sheet(isPresented: $scanning) {
			ComputerScanner(computers: computers) { computer in
				scanning = false
				account.connect(computer)
			}
		}
		.safeAreaInset(edge: .bottom) {
			Button("退出登录", role: .destructive) { confirming = true }
				.buttonStyle(.glass).foregroundStyle(.red).padding()
				.confirmationDialog("退出 Hooty 云账号？", isPresented: $confirming, titleVisibility: .visible) {
					Button("确认退出", role: .destructive, action: account.signOut)
				}
		}
	}
}
