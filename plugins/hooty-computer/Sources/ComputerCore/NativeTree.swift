import Foundation

/// Portable, value-free description. A node is identified by its index in one
/// pre-order traversal. Its index alone can never be used for dispatch.
public struct NativeNode: Equatable, Sendable, Encodable {
    public enum Role: String, Sendable, Encodable {
        case window, group, radioGroup, scrollArea, list, table, row, toolbar, splitGroup
        case scrollBar, textField, textArea, button, label, checkBox, radioButton, slider, image, link, popup
        var container: Bool {
            switch self {
            case .window, .group, .radioGroup, .scrollArea, .list, .table, .row, .toolbar, .splitGroup: return true
            default: return false
            }
        }
        static func decode(_ role: String) throws -> Self {
            switch role {
            case "AXWindow": return .window
            case "AXGroup": return .group
            case "AXScrollArea": return .scrollArea
            case "AXRadioGroup": return .radioGroup
            case "AXScrollBar": return .scrollBar
            case "AXList": return .list
            case "AXTable": return .table
            case "AXRow": return .row
            case "AXToolbar": return .toolbar
            case "AXSplitGroup": return .splitGroup
            case "AXTextField": return .textField
            case "AXTextArea": return .textArea
            case "AXButton": return .button
            case "AXStaticText": return .label
            case "AXCheckBox": return .checkBox
            case "AXRadioButton": return .radioButton
            case "AXSlider": return .slider
            case "AXImage": return .image
            case "AXLink": return .link
            case "AXPopUpButton": return .popup
            default: throw Refusal.unsupported  // includes web areas, sheets and popovers
            }
        }
    }
    public enum Binding: String, Sendable, Encodable, CaseIterable {
        case body, submit, normal, priority, flag, pages
        public var role: Role {
            switch self {
            case .body: return .textField
            case .submit: return .button
            case .normal, .priority: return .radioButton
            case .flag: return .checkBox
            case .pages: return .scrollBar
            }
        }
    }
    public let parent: Int  // -1 only at root
    public let role: Role
    public let enabled: Bool?
    public let ref: Binding?
}

/// Never request AXValue, title, help, URLs or other content in this pass.
/// Only a reviewed adapter can bind a node. Recognizing its role grants nothing.
public enum NativeTree {
    public struct Metadata: Sendable {
        let role: String
        let subrole: String?
        let identifier: String?
        let enabled: Bool?
        public init(_ role: String, subrole: String? = nil, identifier: String? = nil, enabled: Bool? = nil) {
            self.role = role
            self.subrole = subrole
            self.identifier = identifier
            self.enabled = enabled
        }
    }
    public struct Result<Element> {
        public let nodes: [NativeNode]
        public let bindings: [NativeNode.Binding: Element]
    }
    public static func scan<Element>(
        _ root: Element, same: (Element, Element) -> Bool,
        inspect: (Element) throws -> Metadata, children: (Element, Int) throws -> [Element],
        bind: (NativeNode.Role, String?) throws -> NativeNode.Binding?
    ) throws -> Result<Element> {
        var visited: [Element] = []
        var nodes: [NativeNode] = []
        var bindings: [NativeNode.Binding: Element] = [:]
        func visit(_ element: Element, parent: Int, depth: Int) throws {
            guard nodes.count < 64, depth <= 8, !visited.contains(where: { same($0, element) }) else {
                throw Refusal.unsupported
            }
            visited.append(element)
            let meta = try inspect(element)
            if meta.subrole == "AXSecureTextField" || meta.role == "AXSecureTextField" {
                throw Refusal.sensitiveField
            }
            let role = try NativeNode.Role.decode(meta.role)
            guard (parent == -1) == (role == .window) else { throw Refusal.unsupported }
            if role == .textField || role == .textArea {
                guard meta.subrole == nil || (role == .textField && meta.subrole == "AXStandardTextField") else {
                    throw Refusal.unsupported
                }
            }
            let ref = try bind(role, meta.identifier)
            if let ref {
                guard meta.enabled == true, ref.role == role else {
                    throw Refusal.unsupported
                }
                guard bindings.updateValue(element, forKey: ref) == nil else { throw Refusal.stale }
            }
            let index = nodes.count
            nodes.append(.init(parent: parent, role: role, enabled: meta.enabled, ref: ref))
            if role.container {
                let limit = 64 - nodes.count
                let group = try children(element, limit)
                guard group.count <= limit else { throw Refusal.unsupported }
                for child in group { try visit(child, parent: index, depth: depth + 1) }
            }
        }
        try visit(root, parent: -1, depth: 0)
        return Result(nodes: nodes, bindings: bindings)
    }

    /// Test adapter policy, separate from traversal. Native identifiers stay host-side.
    public static func fixtureBinding(_ role: NativeNode.Role, _ identifier: String?, window: String, paired: Bool)
        throws -> NativeNode.Binding?
    {
        if role == .textField {
            guard identifier == "body-" + window else { throw Refusal.unsupported }
            return .body
        }
        if paired, let ref = NativeNode.Binding.allCases.first(where: { identifier == $0.rawValue + "-" + window })
        {
            guard ref.role == role else { throw Refusal.unsupported }
            return ref
        }
        return nil
    }
}
