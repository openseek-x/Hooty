import AppKit

/// Only window-relative pixels travel to the caller. The top left of the window
/// (including its title bar but NOT shadows) is (0,0). Never desktop coordinates.
public struct FrameBox: Sendable, Codable, Equatable {
    public let ref: String
    public let x, y, width, height: Int
    public let masked: Bool
    public var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
    public init(_ ref: NativeNode.Binding, topLeft: CGRect, window: CGSize) throws {
        // Round inwards: never include a neighboring pixel to fill a fractional edge.
        guard window.width <= 1024, window.height <= 768, topLeft.minX >= 0, topLeft.minY >= 0,
            topLeft.maxX <= window.width, topLeft.maxY <= window.height,
            topLeft.width >= 3, topLeft.height >= 3
        else { throw Refusal.unsupported }
        self.ref = ref.rawValue
        masked = ref == .body
        x = Int(ceil(topLeft.minX))
        y = Int(ceil(topLeft.minY))
        width = Int(floor(topLeft.maxX)) - x
        height = Int(floor(topLeft.maxY)) - y
    }
    public static func topLeft(_ appKit: CGRect, height: CGFloat) -> CGRect {
        CGRect(x: appKit.minX, y: height - appKit.maxY, width: appKit.width, height: appKit.height)
    }
}

public struct WindowFrame: Sendable, Codable {
    public let target: String
    public let width, height: Int
    public let boxes: [FrameBox]
    public let png: Data
    public static func validate(_ boxes: [FrameBox], size: CGSize) throws {
        guard size.width >= 1, size.width <= 1024, size.height >= 1, size.height <= 768,
            boxes.map(\.ref) == NativeNode.Binding.allCases.map(\.rawValue)
        else { throw Refusal.stale }
        for (i, item) in boxes.enumerated() {
            guard item.masked == (item.ref == "body"), item.x >= 0, item.y >= 0, item.width >= 2, item.height >= 2,
                item.rect.maxX <= size.width, item.rect.maxY <= size.height,
                !boxes.prefix(i).contains(where: { $0.rect.intersects(item.rect) })
            else { throw Refusal.stale }
        }
    }
    /// AX can report the visual cell rather than the view's full layout box.
    /// Compare both axes and overlap, never infer identity from proximity.
    public func verify(window: NativeWindow, ax: [String: CGRect]) throws {
        guard target == window.target, width == window.width, height == window.height, !window.minimized,
            ax.count == boxes.count, !png.isEmpty, png.count <= 65536
        else { throw Refusal.stale }
        try Self.validate(boxes, size: CGSize(width: width, height: height))
        for item in boxes {
            guard let other = ax[item.ref], other.width > 0, other.height > 0 else { throw Refusal.stale }
            let overlap = other.intersection(item.rect)
            guard !overlap.isNull, overlap.width >= min(other.width, item.rect.width) * 0.7,
                overlap.height >= min(other.height, item.rect.height) * 0.7,
                abs(other.midY - item.rect.midY) <= 8,
                abs(other.midX - item.rect.midX) <= max(8, item.rect.width * 0.3),
                other.width <= item.rect.width + 18, other.height <= item.rect.height + 18
            else { throw Refusal.stale }
        }
    }
    /// Reconstruct onto a fresh opaque canvas from approved pieces only. Exclude
    /// editable content, window chrome, the document, shadows, cursor and metadata.
    @MainActor static func redact(_ raw: CGImage, target: String, boxes: [FrameBox]) throws -> Self {
        let w = raw.width
        let h = raw.height
        try validate(boxes, size: CGSize(width: w, height: h))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let out = CGContext(
                data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw Refusal.unavailable }
        out.interpolationQuality = .none
        out.setFillColor(red: 0.92, green: 0.93, blue: 0.95, alpha: 1)
        out.fill(CGRect(x: 0, y: 0, width: w, height: h))
        for box in boxes {
            let destination = FrameBox.topLeft(box.rect, height: CGFloat(h))
            if box.masked {
                out.setFillColor(red: 0.17, green: 0.19, blue: 0.24, alpha: 1)
                out.fill(destination)
            } else {
                guard let patch = raw.cropping(to: box.rect) else { throw Refusal.stale }
                out.draw(patch, in: destination)
            }
        }
        guard let output = out.makeImage(),
            let png = NSBitmapImageRep(cgImage: output).representation(using: .png, properties: [:]),
            png.count <= 65536
        else { throw Refusal.unavailable }
        return Self(target: target, width: w, height: h, boxes: boxes, png: png)
    }
}
