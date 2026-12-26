import Foundation

/// Portable language of the general control surface. Application authorization
/// is separate: a role or label can never grant access to a process.
public enum Surface {
    public enum Operation: String, Codable, Sendable { case fill, replace, check, select, scroll }
    public enum Direction: String, Codable, Sendable { case up, down }
    public enum Action: Equatable, Sendable {
        case fill(String)
        case replace(String)
        case check(Bool)
        case select
        case scroll(Direction)
        var operation: Operation {
            switch self {
            case .fill: return .fill
            case .replace: return .replace
            case .check: return .check
            case .select: return .select
            case .scroll: return .scroll
            }
        }
    }
    /// Only the trusted host's native review can see the exact old/new text
    /// and window title. This is deliberately not part of any wire type.
    package struct Change: Sendable {
        package let operation: Operation
        package let role: String
        package let label: String?
        package let before, after: String
        package let windowTitle: String?

        package init(
            operation: Operation, role: String, label: String?, before: String, after: String,
            windowTitle: String? = nil
        ) {
            self.operation = operation
            self.role = role
            self.label = label
            self.before = before
            self.after = after
            self.windowTitle = windowTitle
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
        public let selected: Bool?
        public let position: Int?
        public let operation: Operation?
        public let ref: UUID?

        init(
            parent: Int, role: String, label: String?, enabled: Bool?, empty: Bool?, checked: Bool?,
            selected: Bool? = nil, position: Int? = nil, operation: Operation?, ref: UUID?
        ) {
            self.parent = parent
            self.role = role
            self.label = label
            self.enabled = enabled
            self.empty = empty
            self.checked = checked
            self.selected = selected
            self.position = position
            self.operation = operation
            self.ref = ref
        }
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

    /// Upper bound from metadata. Values, orientation and uniqueness must be
    /// established separately, before any offer can acquire a reference.
    struct Capabilities: Equatable {
        let role: String
        let enabled: Bool?
        let operation: Operation?
        init(
            role: String, subrole: String?, enabled: Bool?, attributes: Set<String>, settable: Bool,
            actions: Set<String>, parent: Capabilities? = nil
        ) throws {
            if role == "AXSecureTextField" || subrole == "AXSecureTextField" { throw Refusal.sensitiveField }
            let rowParent = parent?.role == "table" || parent?.role == "list"
            // AppKit table rows can omit AXEnabled. Only inherit from the
            // immediate list/table, never from a failed or inconsistent query.
            if role == "AXRow", rowParent, enabled == nil, !attributes.contains("AXEnabled") {
                self.enabled = parent?.enabled
            } else {
                self.enabled = enabled
            }
            if ["AXRuler", "AXSplitter", "AXGrowArea", "AXValueIndicator"].contains(role)
                || (role == "AXColumn" && parent?.role == "table")
            {
                self.role = "decoration"
                operation = nil
                return
            }
            let kind: NativeNode.Role =
                role == "AXCell" && parent?.role == "row" ? .group : try NativeNode.Role.decode(role)
            self.role = kind.rawValue
            let pressable = enabled == true && actions.contains("AXPress") && attributes.contains("AXValue")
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
            case .checkBox, .button:
                // A plain AXButton with AXPress (even with a number called
                // AXValue) says nothing about the effect of pressing it.
                let toggle = subrole == "AXSwitch" || subrole == "AXToggle"
                operation = pressable && (toggle || (kind == .checkBox && subrole == nil)) ? .check : nil
            case .radioButton:
                operation = pressable && subrole == nil ? .select : nil
            case .row:
                operation =
                    rowParent && parent?.enabled != false && self.enabled == true
                        && (subrole == nil || subrole == "AXTableRow") && settable
                        && attributes.contains("AXSelected") ? .select : nil
            case .scrollBar:
                operation =
                    enabled == true && subrole == nil && settable
                        && attributes.isSuperset(of: ["AXValue", "AXOrientation"]) ? .scroll : nil
            default: operation = nil
            }
        }
    }
    static func valid(_ text: String) -> Bool {
        !text.isEmpty && text.utf8.count <= 1024
            && !text.unicodeScalars.contains {
                switch $0.properties.generalCategory {
                case .control, .format, .lineSeparator, .paragraphSeparator: return $0.value != 10
                default: return false
                }
            }
    }
}
