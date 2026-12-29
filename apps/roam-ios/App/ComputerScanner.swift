import AVFoundation
import SwiftUI
import VisionKit

struct ComputerScanner: View {
	let computers: [Computer]
	let connect: (Computer) -> Void
	@Environment(\.dismiss) private var dismiss

	private enum Phase {
		case requesting
		case scanning(DataScannerViewController)
		case found(Computer)
		case unavailable(String)
	}
	@State private var phase = Phase.requesting

	var body: some View {
		NavigationStack {
			Group {
				switch phase {
				case .requesting:
					ProgressView("正在准备相机").task { await prepare() }
				case .scanning(let camera):
					Camera(controller: camera)
						.task { await scan(camera) }
						.safeAreaInset(edge: .bottom) {
							Text("对准电脑上 Hooty 云的远程访问二维码")
								.padding().glassEffect().padding()
						}
				case .found(let computer):
					VStack(spacing: 16) {
						Label(computer.name, systemImage: "laptopcomputer").font(.title2.bold())
						Text(computer.organization.name).foregroundStyle(.secondary)
						if computer.online {
							Button("连接这台电脑") { connect(computer) }.buttonStyle(.glassProminent)
						} else {
							Text("电脑已离线，请开启远程访问后刷新电脑列表。")
						}
					}.padding()
				case .unavailable(let reason):
					ContentUnavailableView(
						"暂时无法扫码连接", systemImage: "qrcode.viewfinder", description: Text(reason)
					)
				}
			}
			.navigationTitle("扫码连接").navigationBarTitleDisplayMode(.inline)
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("取消") { dismiss() }
				}
			}
		}
	}

	private func prepare() async {
		guard DataScannerViewController.isSupported else {
			phase = .unavailable("此设备不支持扫码，请返回列表直接选择电脑。")
			return
		}
		guard await AVCaptureDevice.requestAccess(for: .video) else {
			phase = .unavailable("请在系统设置中允许 Hooty 使用相机，或返回列表选择电脑。")
			return
		}
		guard !Task.isCancelled else { return }
		guard DataScannerViewController.isAvailable else {
			phase = .unavailable("相机当前不可用，请返回列表选择电脑。")
			return
		}
		phase = .scanning(DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])]))
	}

	private func scan(_ camera: DataScannerViewController) async {
		do {
			try camera.startScanning()
		} catch {
			phase = .unavailable("无法启动相机，请返回列表选择电脑。")
			return
		}
		defer { camera.stopScanning() }
		for await items in camera.recognizedItems {
			guard case .barcode(let item) = items.first, let code = item.payloadStringValue else { continue }
			if let computer = Computer.matching(code: code, in: computers) {
				phase = .found(computer)
			} else {
				phase = .unavailable("二维码与当前账号的电脑不匹配，请检查账号和电脑的远程访问设置。")
			}
			return
		}
	}
}

private struct Camera: UIViewControllerRepresentable {
	let controller: DataScannerViewController
	func makeUIViewController(context: Context) -> DataScannerViewController { controller }
	func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
}
