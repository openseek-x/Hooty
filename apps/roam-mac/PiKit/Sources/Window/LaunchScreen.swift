// Mac 窗口的晨光启动画面。只在页面就绪时淡出，动画本身不控制启动进度。

import CoreText
import OSLog
import SwiftUI

struct LaunchScreen: View {
	let launch: WindowLaunch
	let reduceMotion: Bool
	@Environment(\.colorScheme) private var scheme
	@State private var playing = false

	var body: some View {
		let fade = launch == .finished && !reduceMotion
		let colors = scheme == .dark ? DawnColors.dark : DawnColors.light
		// 两层分别退场，先收起字标，避免它和会话的输入框重叠。
		ZStack {
			ZStack {
				if let duration = launch.duration {
					animated(duration) { size, progress in
						Dawn(size: size, colors: colors, progress: progress)
					}
					.clipped()
				}
			}
			.animation(fade ? .easeInOut(duration: 0.34).delay(0.14) : nil, value: fade)
			ZStack {
				if let duration = launch.duration {
					animated(duration) { size, progress in
						LaunchTitle(size: size, duration: duration, progress: progress)
							.foregroundStyle(colors.ink)
							.position(x: size.width * 0.5, y: size.height * 0.43)
					}
				}
			}
			.animation(fade ? .easeOut(duration: 0.14) : nil, value: fade)
		}
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("loading")
		.allowsHitTesting(launch.duration != nil)
		.accessibilityHidden(launch.duration == nil)
		.onChange(of: !reduceMotion && (launch == .starting || launch == .connecting), initial: true) { _, active in
			playing = active
		}
	}

	/// 启动较慢时停在最后一帧，切换启动阶段不会另开一个计时器。
	private func animated<Content: View>(
		_ duration: TimeInterval, @ViewBuilder content: @escaping (CGSize, Double) -> Content
	) -> some View {
		GeometryReader { proxy in
			if reduceMotion {
				content(proxy.size, 1)
			} else {
				KeyframeAnimator(initialValue: 0.0, trigger: playing) { progress in
					content(proxy.size, progress)
				} keyframes: { _ in
					LinearKeyframe(1, duration: duration)
				}
			}
		}
	}
}

/// 字标的五个位置从第一帧就固定，避免后一个字母出现时整个标题横移。
private struct LaunchTitle: View {
	let size: CGSize
	let duration: TimeInterval
	let progress: Double
	private static let letters = Array("Hooty")
	private static let rise = UnitCurve.bezier(
		startControlPoint: .init(x: 0.2, y: 0.7), endControlPoint: .init(x: 0.35, y: 1))
	private static let fall = UnitCurve.bezier(
		startControlPoint: .init(x: 0.45, y: 0), endControlPoint: .init(x: 0.25, y: 1))

	/// 只在当前字标使用随包的资源圆体子集，不向系统注册同名字体。
	private static let typeface: CTFontDescriptor? = {
		// Core Text 返回的 CFArray 包含字体描述符。字体资源损坏时仍应能进入应用。
		guard let url = Bundle.module.url(forResource: "HootyTitle", withExtension: "ttf"),
			let descriptors = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
			let descriptor = descriptors.first
		else {
			Logger.window.error("launch: HootyTitle.ttf unavailable")
			return nil
		}
		return descriptor
	}()

	var body: some View {
		let em = min(40, max(32, min(size.width, size.height) * 0.05))
		let font =
			Self.typeface.map { Font(CTFontCreateWithFontDescriptor($0, em, nil)) }
			?? .system(size: em, weight: .medium, design: .rounded)
		HStack(spacing: -0.015 * em) {
			ForEach(Self.letters.indices, id: \.self) { index in
				let t = progress == 1 ? 1 : (progress - Double(index) / 15) * duration / 0.42
				let up = Self.rise.value(at: min(1, max(0, t / 0.42)))
				let down = Self.fall.value(at: min(1, max(0, (t - 0.42) / 0.58)))
				Text(verbatim: String(Self.letters[index]))
					.opacity(up)
					.offset(y: em * (0.42 - 0.58 * up + 0.16 * down))
			}
		}
		.font(font)
		.fixedSize()
		.accessibilityElement(children: .ignore)
		.accessibilityLabel(Text(verbatim: "Hooty"))
	}
}

/// 原生首帧早于网页主题加载，使用原型从 Elanor 背景、正文、警告和成功色混合得到的配色。
private struct DawnColors {
	let sky: Color
	let paper: Color
	let sea: Color
	let amber: Color
	let glow: Color
	let ink: Color

	static let light = DawnColors(
		sky: rgb(214, 227, 218), paper: rgb(255, 250, 240), sea: rgb(173, 205, 197),
		amber: rgb(255, 170, 82), glow: .white, ink: rgb(2, 10, 11))
	static let dark = DawnColors(
		sky: rgb(7, 36, 36), paper: rgb(4, 15, 16), sea: rgb(8, 59, 59),
		amber: rgb(247, 149, 30), glow: rgb(255, 240, 193), ink: rgb(242, 237, 231))

	private static func rgb(_ red: Double, _ green: Double, _ blue: Double) -> Color {
		Color(.sRGB, red: red / 255, green: green / 255, blue: blue / 255)
	}
}

/// 天空、晨光和弧面分别绘制，光源跟着弧顶从左下方升起。
private struct Dawn: View {
	let size: CGSize
	let colors: DawnColors
	let progress: Double
	private static let curve = UnitCurve.bezier(
		startControlPoint: .init(x: 0.32, y: 0), endControlPoint: .init(x: 0.22, y: 1))

	var body: some View {
		let movement = Self.curve.value(at: progress)
		let x = size.width * (0.39 + 0.138 * movement)
		let y = size.height * (0.76 - 0.07 * movement)
		ZStack {
			gradient(from: colors.sky, tilt: .degrees(25), stop: 0.47, size: size)
			EllipticalGradient(colors: [colors.amber.opacity(0.28), .clear])
				.frame(width: size.width * 1.28, height: size.height * 1.12)
				.position(x: 0, y: size.height * 0.82)
			EllipticalGradient(colors: [colors.sea, .clear])
				.frame(width: size.width * 1.6, height: size.height * 1.4)
				.position(x: size.width, y: size.height * 0.88)
			ZStack {
				halo.frame(width: size.width * 1.0824, height: size.height * 0.6)
					.offset(y: size.height * 0.01)
				flare.frame(width: size.width * 0.4488, height: size.height * 0.24)
				flare.frame(width: size.width * 0.4752, height: size.height * 0.056)
			}
			.position(x: x, y: y)
			.opacity(brightness)
			horizon
				.position(x: x, y: y + size.height * 0.555)
				.opacity(0.36 + 0.64 * movement)
		}
		.frame(width: size.width, height: size.height)
		.accessibilityHidden(true)
	}

	/// 按视口投影长度换算渐变终点，窗口变宽时保持原型的倾角。
	private func gradient(from color: Color, tilt: Angle, stop: Double, size: CGSize) -> LinearGradient {
		let dx = sin(tilt.radians)
		let dy = cos(tilt.radians)
		let length = (size.width * dx + size.height * dy) * stop
		return LinearGradient(
			colors: [color, colors.paper], startPoint: .topLeading,
			endPoint: UnitPoint(x: length * dx / size.width, y: length * dy / size.height))
	}

	private var brightness: Double {
		if progress < 0.7 { return 0.18 + 0.82 * Self.curve.value(at: progress / 0.7) }
		return 1 - 0.22 * Self.curve.value(at: (progress - 0.7) / 0.3)
	}

	private var halo: EllipticalGradient {
		EllipticalGradient(stops: [
			.init(color: colors.amber, location: 0), .init(color: colors.amber.opacity(0.32), location: 0.48),
			.init(color: .clear, location: 1),
		])
	}

	private var flare: EllipticalGradient {
		EllipticalGradient(stops: [
			.init(color: colors.glow, location: 0), .init(color: colors.glow.opacity(0.34), location: 0.33),
			.init(color: colors.glow.opacity(0.07), location: 0.64), .init(color: .clear, location: 1),
		])
	}

	private var horizon: some View {
		let width = size.width * 1.84
		let height = size.height * 1.11
		return ZStack {
			gradient(from: colors.sea, tilt: .degrees(6), stop: 0.28, size: CGSize(width: width, height: height))
			EllipticalGradient(stops: [
				.init(color: .clear, location: 0.87), .init(color: colors.sea.opacity(0.88), location: 0.98),
				.init(color: colors.sea, location: 1),
			])
			halo.frame(width: width * 0.48, height: height * 0.24).position(x: width / 2, y: -0.04 * height)
			flare.frame(width: width * 0.26, height: height * 0.052).position(x: width / 2, y: 0)
		}
		.frame(width: width, height: height)
		.clipShape(Ellipse())
		.overlay { Ellipse().strokeBorder(colors.glow.opacity(0.84), lineWidth: 1) }
	}
}
