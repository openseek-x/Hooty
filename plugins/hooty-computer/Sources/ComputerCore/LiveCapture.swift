import AppKit
@preconcurrency import ApplicationServices
import ScreenCaptureKit

/// 只截已授权应用的一个窗口，不含桌面、其他应用、阴影和鼠标。密码框在离开本进程前涂黑。
extension LiveSurface {
    package struct Picture: Encodable, Sendable {
        package let jpeg: Data
        package let width, height: Int
        /// 图片像素除以它，就是点击坐标使用的窗口内点位。
        package let scale: Double
    }
    static let longest: CGFloat = 1440
    static let imageLimit = 400_000

    package static var captureAllowed: Bool { CGPreflightScreenCaptureAccess() }
    /// 只在需要截图时申请系统的屏幕录制权限；是否同意由用户在系统设置里决定。
    package static func requestCapture() { _ = CGRequestScreenCaptureAccess() }

    package func capture(_ ref: UUID) async throws -> Picture {
        let root = try window(ref)
        guard Self.captureAllowed else {
            Self.requestCapture()
            throw Refusal.missingScreenPermission
        }
        // 只截已有的画面，不为截图切换桌面或前台。
        guard let picture = try await shoot(root) else { throw Refusal.unavailable }
        return picture
    }
    private func shoot(_ root: AXUIElement) async throws -> Picture? {
        guard let frame = Self.frame(root), frame.width >= 1, frame.height >= 1 else { throw Refusal.stale }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        try check()
        let title = Self.copy(root, kAXTitleAttribute) as? String ?? ""
        let near = content.windows.filter {
            $0.owningApplication?.processID == pid && abs($0.frame.minX - frame.minX) <= 2
                && abs($0.frame.minY - frame.minY) <= 2 && abs($0.frame.width - frame.width) <= 2
                && abs($0.frame.height - frame.height) <= 2
        }
        // 位置完全重叠的多个窗口靠标题区分；仍分不清就不截，避免截错。
        let named = near.filter { ($0.title ?? "") == title }
        let exact = LiveFocus.window(of: root).flatMap { id in
            content.windows.first { $0.windowID == id && $0.owningApplication?.processID == pid }
        }
        guard let target = exact ?? (near.count == 1 ? near[0] : named.count == 1 ? named[0] : nil) else {
            if near.isEmpty { return nil }
            throw Refusal.stale
        }
        let secrets = try secureFrames(root)
        let scale = min(1, Self.longest / max(frame.width, frame.height))
        let config = SCStreamConfiguration()
        config.width = max(1, Int((frame.width * scale).rounded()))
        config.height = max(1, Int((frame.height * scale).rounded()))
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = false
        let raw: CGImage
        do {
            raw = try await SCScreenshotManager.captureImage(
                contentFilter: SCContentFilter(desktopIndependentWindow: target), configuration: config)
        } catch { return nil }
        try check()
        // 截图期间窗口移动或出现新的密码框时，遮挡位置就不可靠。
        guard Self.frame(root) == frame, try secureFrames(root) == secrets else { throw Refusal.stale }
        let boxes = secrets.map { box in
            CGRect(
                x: (box.minX - frame.minX) * scale, y: (box.minY - frame.minY) * scale, width: box.width * scale,
                height: box.height * scale
            ).insetBy(dx: -3, dy: -3)
        }
        return Picture(
            jpeg: try Self.encode(raw, masking: boxes), width: raw.width, height: raw.height, scale: Double(scale))
    }
    private func secureFrames(_ root: AXUIElement) throws -> [CGRect] {
        var found: [CGRect] = []
        var queue = [root]
        var next = 0
        let deadline = ContinuousClock.now + .seconds(3)
        while next < queue.count {
            // 没有查完就无法保证密码框都遮住了，宁可不截。
            guard next < 3000, ContinuousClock.now < deadline else { throw Refusal.unavailable }
            let el = queue[next]
            next += 1
            let role = Self.copy(el, kAXRoleAttribute) as? String ?? ""
            if role == kAXTextFieldRole || role == "AXSecureTextField" || role == kAXComboBoxRole {
                if let live = current(el), live.secure {
                    guard let box = Self.frame(el) else { throw Refusal.sensitiveField }
                    found.append(box)
                }
                continue
            }
            queue += (Self.copy(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
        }
        return found
    }
    static func encode(_ raw: CGImage, masking boxes: [CGRect]) throws -> Data {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let canvas = CGContext(
                data: nil, width: raw.width, height: raw.height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw Refusal.unavailable }
        let whole = CGRect(x: 0, y: 0, width: raw.width, height: raw.height)
        canvas.setFillColor(.white)
        canvas.fill(whole)
        canvas.draw(raw, in: whole)
        canvas.setFillColor(.black)
        for box in boxes {
            // 画布原点在左下角，遮挡框以左上角为原点。
            canvas.fill(
                CGRect(x: box.minX, y: CGFloat(raw.height) - box.maxY, width: box.width, height: box.height))
        }
        guard let image = canvas.makeImage() else { throw Refusal.unavailable }
        for quality in [0.75, 0.5, 0.3] {
            if let data = NSBitmapImageRep(cgImage: image).representation(
                using: .jpeg, properties: [.compressionFactor: quality]), data.count <= imageLimit
            {
                return data
            }
        }
        throw Refusal.unavailable
    }
}
