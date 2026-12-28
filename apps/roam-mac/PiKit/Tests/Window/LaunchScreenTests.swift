// 窗口的首次启动、故障恢复和字标绘制。用真实窗口验证动画会退出空白首帧。

import AppKit
import Foundation
import SwiftUI
import Testing

@testable import PiKit

@Suite struct WindowLaunchTests {
	private let origin = URL(string: "http://127.0.0.1:8789")!

	@Test func startingKeepsItsPaceThroughSocketChecksAndPageLoading() {
		var launch = WindowLaunch.preparing
		for (state, local) in [
			(WindowState.waitingForPi, LocalPiState.copying), (.connecting, .starting), (.waitingForPi, .starting),
			(.connecting, .started), (.opening(origin: origin, document: false), .started),
			(.loading(.init(origin: origin, document: true)), .started),
		] {
			launch = launch.next(pi: .defaultPi, state: state, moving: false, local: local, named: nil)
			#expect(launch == .starting)
		}
	}

	@Test func anAttachedPiTakesTheShorterPathOnlyUntilTheWindowFirstShowsAPage() {
		let attached = WindowLaunch.preparing.next(
			pi: .defaultPi, state: .opening(origin: origin, document: false), moving: false, local: .attached,
			named: nil)
		#expect(attached == .connecting)
		let shown = attached.next(
			pi: .defaultPi, state: .shown(.init(origin: origin, bridge: .asked(1))), moving: false,
			local: .attached, named: nil)
		#expect(shown == .finished)
		#expect(
			shown.next(pi: .local(name: "dev"), state: .connecting, moving: false, local: .starting, named: nil)
				== .finished)
	}

	@Test func onlyALocalStartReplacesTheWindowStatus() {
		let named = Pi.ID.local(name: "dev")
		let remote = Pi.ID.radius(gateway: "example.test", organization: "org", server: "studio")
		let launch = WindowLaunch.preparing
		#expect(
			launch.next(pi: .defaultPi, state: .waitingForPi, moving: true, local: .idle, named: nil) == .status)
		#expect(launch.next(pi: remote, state: .connecting, moving: false, local: nil, named: nil) == .status)
		#expect(launch.next(pi: named, state: .waitingForPi, moving: false, local: .idle, named: nil) == .status)
		#expect(
			launch.next(
				pi: named, state: .waitingForPi, moving: false, local: .idle, named: .starting(name: "dev"))
				== .starting)
		#expect(
			launch.next(
				pi: named, state: .waitingForPi, moving: false, local: .idle, named: .stopped(name: "dev", command: nil)
			)
				== .status)
	}

	@Test func instructionsAndRecoveryControlsTakePrecedenceUntilANewStart() {
		for local: LocalPiState in [.failed(.timedOut), .stopped, .stopping, .unavailable, .attached, .started] {
			let stopped = WindowLaunch.starting.next(
				pi: .defaultPi, state: .waitingForPi, moving: false, local: local, named: nil)
			#expect(stopped == .status)
			#expect(
				stopped.next(pi: .defaultPi, state: .connecting, moving: false, local: local, named: nil) == .status)
		}
		for state: WindowState in [
			.signedOut(origin: origin), .loading(.init(origin: origin, document: true, slow: true)),
			.fallback(.init(origin: origin, reason: .crashed, document: false)),
		] {
			#expect(
				WindowLaunch.connecting.next(pi: .defaultPi, state: state, moving: false, local: .attached, named: nil)
					== .status)
		}
		#expect(
			WindowLaunch.status.next(pi: .defaultPi, state: .waitingForPi, moving: false, local: .copying, named: nil)
				== .starting)
	}
}

extension OnScreen {
	@Suite @MainActor struct LaunchScreenTests {
		@Test(arguments: [false, true])
		func theLastLetterAppearsImmediatelyOnlyWithReducedMotion(_ reduced: Bool) async throws {
			_ = NSApplication.shared
			let window = NSWindow(
				contentRect: NSRect(x: 0, y: 0, width: 480, height: 360), styleMask: .borderless,
				backing: .buffered, defer: false)
			window.isReleasedWhenClosed = false
			defer { window.close() }
			func screen(_ launch: WindowLaunch) -> some View {
				LaunchScreen(launch: launch, reduceMotion: reduced).environment(\.colorScheme, .light)
			}
			let host = NSHostingView(rootView: screen(.preparing))
			window.contentView = host
			window.orderBack(nil)

			// 浅色背景上，字标右端区域只有最后的 y 会画出深色笔画。
			func hasInk() throws -> Bool {
				host.layoutSubtreeIfNeeded()
				let center = host.bounds.height * (host.isFlipped ? 0.43 : 0.57)
				let rect = NSRect(x: host.bounds.midX + 30, y: center - 12, width: 15, height: 24)
				let image = try #require(host.bitmapImageRepForCachingDisplay(in: rect))
				host.cacheDisplay(in: rect, to: image)
				return (0..<image.pixelsWide).contains { x in
					let color = image.colorAt(x: x, y: image.pixelsHigh / 2)
					return color?.usingColorSpace(.sRGB).map { $0.redComponent < 0.3 } == true
				}
			}
			#expect(try hasInk() == reduced)
			host.rootView = screen(.connecting)
			try await until("the final letter is drawn") { try hasInk() }
		}
	}
}
