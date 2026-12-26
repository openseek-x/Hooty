import AppKit

/// Offline UI shared by the hidden AppKit rehearsal and the independent native test target.
/// Only a real NSButton action changes the receipt. No network or file access.
@MainActor public final class ReceiptButton: NSButton {
    public private(set) var receipt = 0
    public init(windowID: String, count: Int = 0) {
        super.init(frame: NSRect(x: 16, y: 8, width: 206, height: 28))
        receipt = count
        title = Self.label(count)
        bezelStyle = .rounded
        setAccessibilityIdentifier("submit-" + windowID)
        target = self
        action = #selector(pressed)
    }
    required init?(coder: NSCoder) { nil }
    @objc private func pressed() {
        guard receipt < Int.max else { return }
        receipt += 1
        title = Self.label(receipt)
    }
    nonisolated public static func label(_ value: Int) -> String { "模拟提交 · \(value)" }
    nonisolated public static func parse(_ title: String) throws -> Int {
        guard let last = title.split(separator: " ").last, let value = Int(last), value >= 0,
            title.utf8.elementsEqual(label(value).utf8)
        else { throw Refusal.unsupported }
        return value
    }
}
