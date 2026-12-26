import Foundation

/// The adapter accepts only a pristine editor in the test process that we
/// launched. Never expose ambient document contents, script inputs or titles.
public enum BoopPolicy {
    public static func valid(_ text: String) -> Bool {
        !text.isEmpty && text.utf8.count <= 1024
            && !text.unicodeScalars.contains { scalar in
                CharacterSet.controlCharacters.contains(scalar) && scalar.value != 10
            }
    }
    public static func verify(_ value: String, expected: String) throws {
        guard value.utf8.elementsEqual(expected.utf8) else { throw Refusal.stale }
    }
    /// Metadata only. Do not fetch a single value until the entire content
    /// hierarchy has been checked. Test builds have no editor AX identifier.
    public struct Node: Equatable, Sendable {
        public let role: String
        public let parent: Int
        public init(_ role: String, _ parent: Int) {
            self.role = role
            self.parent = parent
        }
    }
    public static func editor(in nodes: [Node]) throws -> Int {
        guard (2...80).contains(nodes.count), nodes[0] == Node("AXWindow", -1) else { throw Refusal.unsupported }
        var stack: [Int] = [0]
        var text: Int?
        var scroll: Int?
        var ruler: Int?
        for i in 1..<nodes.count {
            let item = nodes[i]
            while stack.last != item.parent && !stack.isEmpty { stack.removeLast() }
            guard !stack.isEmpty, stack.count <= 9 else { throw Refusal.unsupported }
            switch item.role {
            case "AXGroup", "AXSplitGroup", "AXToolbar": stack.append(i)
            case "AXScrollArea":
                guard scroll == nil, !stack.contains(where: { nodes[$0].role == "AXToolbar" })
                else { throw Refusal.unsupported }
                scroll = i
                stack.append(i)
            case "AXTextArea":
                guard text == nil, item.parent == scroll else { throw Refusal.unsupported }
                text = i
            case "AXRuler":
                // SavannaKit's line numbers: a passive leaf next to the text
                // area, never another container, action target or value source.
                guard ruler == nil, item.parent == scroll else { throw Refusal.unsupported }
                ruler = i
            case "AXStaticText", "AXButton", "AXScrollBar", "AXImage", "AXSplitter", "AXValueIndicator",
                "AXGrowArea", "AXMenuButton":
                break
            case "AXSecureTextField": throw Refusal.sensitiveField
            default: throw Refusal.unsupported
            }
        }
        guard let text else { throw Refusal.unsupported }
        return text
    }

    /// AXEnabled is optional on NSTextView. Only allow its verified absence
    /// for this pinned SavannaKit layout, never for a false value or AX error.
    public static func requireWritable(
        attributes: Set<String>, enabled: Bool?, writable: Bool, hasLineRuler: Bool
    ) throws {
        guard writable, attributes.isSuperset(of: ["AXNumberOfCharacters", "AXValue"]),
            attributes.contains("AXEnabled") == (enabled != nil)
        else { throw Refusal.unsupported }
        if let enabled {
            guard enabled else { throw Refusal.stale }
        } else {
            guard hasLineRuler, attributes.isSuperset(of: ["AXSelectedTextRange", "AXSelectedText"])
            else { throw Refusal.unsupported }
        }
    }
}
