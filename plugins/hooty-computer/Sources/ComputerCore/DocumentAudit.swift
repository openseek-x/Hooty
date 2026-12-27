@preconcurrency import ApplicationServices
import Foundation

/// No structural report may leave a failed scope check. A diagnostic can
/// communicate *which guard* stopped it, never an element, PID or value.
package enum DocumentGate: String, Error, CaseIterable {
    case noWindow, severalWindows, minimizedWindow, elementOwner, zoomOwner, editorOwner, attributeDenied
    static func single(_ windows: [Surface.Window]) throws -> Surface.Window {
        guard let only = windows.first else { throw Self.noWindow }
        guard windows.count == 1 else { throw Self.severalWindows }
        guard !only.minimized else { throw Self.minimizedWindow }
        return only
    }
}

/// Passive diagnostic for a *bound* local fixture only. Nothing here is a
/// selector, title, identifier or field value. Unknown AX strings collapse to
/// one constant, including strings delivered by an untrusted application.
@MainActor final class DocumentAudit {
    enum Step: String {
        case inventory, identity, bounds, role, subrole, attributes, enabled, actions, settable, capability
        case childrenCount, childrenList, unexpectedContainer, layout, singleEditor, writable
        case label, description, placeholder, characterCount, complete, forbiddenRead
    }
    struct Node: Encodable {
        let parent: Int
        let role: String
        var subrole: String?
        var declaresChildren: Bool?
        var declaresTitle: Bool?
        var declaresTitleElement: Bool?
        var declaresDescription: Bool?
        var declaresCount: Bool?
        var declaresValue: Bool?
        var declaresEnabled: Bool?
        var standardSelection: Bool?
        var settable: Bool?
        var enabled: Bool?
        var eligible: Bool?
        var children: Int?
    }
    package struct Report: Encodable, Sendable {
        package let status, step: String
        let error: String?
        let index: Int?
        let nodes: [Node]
    }

    private static let roles: Set<String> = [
        "AXWindow", "AXGroup", "AXScrollArea", "AXScrollBar", "AXTextArea", "AXTextField", "AXImage",
        "AXStaticText", "AXButton", "AXMenuButton", "AXPopUpButton", "AXCheckBox", "AXRadioButton",
        "AXRuler", "AXRulerMarker", "AXGrowArea", "AXValueIndicator", "AXSplitter", "AXSplitGroup",
        "AXTabGroup", "AXToolbar", "AXList", "AXOutline", "AXTable", "AXRow", "AXColumn", "AXCell",
        "AXSlider", "AXLayoutArea", "AXLayoutItem", "AXLink", "AXHeading", "AXUnknown", "AXMenu",
        "AXMenuItem", "AXComboBox", "AXColorWell", "AXDisclosureTriangle", "AXIncrementor", "AXProgressIndicator",
        "AXWebArea", "AXSheet", "AXPopover", "AXHandle", "AXLevelIndicator", "AXRelevanceIndicator",
    ]
    private static let subroles: Set<String> = [
        "AXStandardWindow", "AXStandardTextArea", "AXStandardTextField", "AXDocumentIcon", "AXProxy",
        "AXCloseButton", "AXZoomButton", "AXMinimizeButton", "AXFullScreenButton", "AXToolbarButton",
        "AXIncrementArrow", "AXDecrementArrow", "AXIncrementPage", "AXDecrementPage", "AXUnknown",
        "AXToggle", "AXSwitch", "AXSearchField", "AXFloatingWindow", "AXTextAttachment", "AXTabButton",
        "AXMenuButton", "AXDocumentWindow", "AXPage", "AXWindowTitle", "AXTitleBarButton",
    ]
    // An allowlist at the actual native read boundary, not just at logging.
    static let readable: Set<String> = [
        kAXRoleAttribute, kAXSubroleAttribute, kAXModalAttribute, kAXMinimizedAttribute, kAXSizeAttribute,
        kAXDocumentAttribute, kAXZoomButtonAttribute, kAXWindowAttribute, kAXParentAttribute,
        kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXNumberOfCharactersAttribute,
    ]
    private var nodes: [Node] = []
    private var index: Int?
    private var step = Step.inventory
    private var error: String?
    func at(_ step: Step, _ index: Int? = nil) {
        self.step = step
        self.index = index
        error = nil
    }
    func last(_ step: Step) { at(step, nodes.count - 1) }
    func mark(_ step: Step) { at(step, index) }
    func begin(_ role: String, parent: Int) {
        at(.subrole, nodes.count)
        nodes.append(Node(parent: parent, role: Self.roles.contains(role) ? role : "other"))
    }
    func subrole(_ subrole: String?) {
        if let subrole { nodes[nodes.count - 1].subrole = Self.subroles.contains(subrole) ? subrole : "other" }
    }
    func metadata(_ names: Set<String>) {
        let i = nodes.count - 1
        nodes[i].declaresChildren = names.contains(kAXChildrenAttribute)
        if nodes[i].role == kAXTextAreaRole || nodes[i].role == kAXScrollBarRole {
            nodes[i].declaresTitle = names.contains(kAXTitleAttribute)
            nodes[i].declaresTitleElement = names.contains(kAXTitleUIElementAttribute)
            nodes[i].declaresDescription = names.contains(kAXDescriptionAttribute)
            nodes[i].declaresCount = names.contains(kAXNumberOfCharactersAttribute)
            nodes[i].declaresValue = names.contains(kAXValueAttribute)
            nodes[i].declaresEnabled = names.contains(kAXEnabledAttribute)
            nodes[i].standardSelection = names.isSuperset(of: [
                kAXSelectedTextAttribute, kAXSelectedTextRangeAttribute,
            ])
        }
    }
    func capability(_ enabled: Bool?, _ settable: Bool, _ editable: Bool) {
        let i = nodes.count - 1
        if nodes[i].role == kAXTextAreaRole {
            nodes[i].enabled = enabled
            nodes[i].settable = settable
            nodes[i].eligible = editable
        }
    }
    func childCount(_ n: Int) { nodes[nodes.count - 1].children = n }
    func result(_ value: AXError) -> AXError {
        switch value {
        case .success: error = nil
        case .attributeUnsupported: error = "attributeUnsupported"
        case .noValue: error = "noValue"
        case .cannotComplete: error = "cannotComplete"
        case .invalidUIElement: error = "invalidElement"
        case .apiDisabled: error = "apiDisabled"
        case .failure: error = "failure"
        default: error = "other"
        }
        return value
    }
    func report(_ reason: Refusal?) -> Report {
        Report(
            status: reason.map { String(describing: $0) } ?? "compatibleMetadata", step: step.rawValue,
            error: error, index: index, nodes: nodes)
    }
}
