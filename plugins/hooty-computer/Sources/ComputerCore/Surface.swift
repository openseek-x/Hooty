import Foundation

/// Portable language of the general control surface. Application authorization
/// is separate: a role or label can never grant access to a process.
public enum Surface {
    public enum Operation: String, Codable, Sendable { case fill, check }
    public enum Action: Sendable {
        case fill(String)
        case check(Bool)
        var operation: Operation {
            switch self {
            case .fill: return .fill
            case .check: return .check
            }
        }
    }
    public struct Window: Encodable, Sendable {
        public let ref: UUID
        public let width, height: Int
        public let minimized: Bool
    }
    public struct Node: Encodable, Sendable {
        public let parent: Int
        public let role: String
        public let label: String?
        public let enabled: Bool?
        public let empty: Bool?
        public let checked: Bool?
        public let operation: Operation?
        public let ref: UUID?
    }
    public struct Snapshot: Encodable, Sendable {
        public let window: UUID
        public let snapshot: UUID
        public let nodes: [Node]

        /// Never choose the first of several matches. An explicit reference
        /// from this observation is required when a description is ambiguous.
        public func unique(_ operation: Operation, label: String? = nil) throws -> UUID {
            let matches = nodes.filter { $0.operation == operation && (label == nil || $0.label == label) }
            guard matches.count == 1, let ref = matches.first?.ref else { throw Refusal.unsupported }
            return ref
        }
    }

    /// Metadata only. Discover settable attributes and supported actions before
    /// consulting any value. Names, identifiers and node positions are not inputs.
    struct Capabilities: Equatable {
        let role: String
        let enabled: Bool?
        let operation: Operation?
        init(
            role: String, subrole: String?, enabled: Bool?, attributes: Set<String>, settable: Bool,
            actions: Set<String>
        ) throws {
            if role == "AXSecureTextField" || subrole == "AXSecureTextField" { throw Refusal.sensitiveField }
            self.enabled = enabled
            if ["AXRuler", "AXSplitter", "AXGrowArea", "AXValueIndicator"].contains(role) {
                self.role = "decoration"
                operation = nil
                return
            }
            let kind = try NativeNode.Role.decode(role)
            self.role = kind.rawValue
            switch kind {
            case .textField, .textArea:
                let standard = kind == .textField ? "AXStandardTextField" : "AXStandardTextArea"
                guard subrole == nil || subrole == standard else { throw Refusal.unsupported }
                // NSTextView commonly omits AXEnabled. Missing is distinct
                // from disabled or a failed query, and never sufficient alone.
                let standardView =
                    kind == .textArea && enabled == nil && !attributes.contains("AXEnabled")
                    && attributes.isSuperset(of: ["AXNumberOfCharacters", "AXSelectedTextRange", "AXSelectedText"])
                operation =
                    (enabled == true || standardView) && settable && attributes.contains("AXValue") ? .fill : nil
            case .checkBox:
                operation =
                    enabled == true && subrole == nil && actions.contains("AXPress")
                        && attributes.contains("AXValue") ? .check : nil
            default:
                // A pressable button is not necessarily safe. No arbitrary
                // click, link activation, overwrite or submission by default.
                operation = nil
            }
        }
    }
    static func valid(_ text: String) -> Bool {
        !text.isEmpty && text.utf8.count <= 1024
            && !text.unicodeScalars.contains {
                CharacterSet.controlCharacters.contains($0) && $0.value != 10
            }
    }
}
