import Foundation

/// Closed set of background operations. No coordinates or arbitrary geometry
/// from the caller; resize changes just the width, never raises a window.
public enum WindowPreset: String, Sendable {
    case compact, wide
    public var width: Int { self == .compact ? 380 : 540 }
}
public struct NativeWindow: Equatable, Sendable, Encodable {
    public let target: String
    public let width: Int
    public let height: Int
    public let minimized: Bool
    public let resizable: Bool
    public init(target: String, size: CGSize, minimized: Bool, resizable: Bool) throws {
        guard (1...16384).contains(size.width), (1...16384).contains(size.height),
            size.width.rounded() == size.width, size.height.rounded() == size.height
        else { throw Refusal.unsupported }
        self.target = target
        self.width = Int(size.width)
        self.height = Int(size.height)
        self.minimized = minimized
        self.resizable = resizable && !minimized
    }
    public static func inventory(_ items: [NativeWindow], allowed: Set<String>) throws -> [NativeWindow] {
        guard items.count <= 4, items.allSatisfy({ !$0.target.isEmpty && allowed.contains($0.target) }),
            Set(items.map(\.target)).count == items.count
        else { throw Refusal.stale }
        return items.sorted { $0.target < $1.target }
    }
    public func resized(_ preset: WindowPreset) throws -> NativeWindow {
        guard !minimized, resizable else { throw Refusal.unsupported }
        guard width != preset.width else { throw Refusal.noChange }
        return try NativeWindow(
            target: target, size: CGSize(width: preset.width, height: height), minimized: false, resizable: true)
    }
}
