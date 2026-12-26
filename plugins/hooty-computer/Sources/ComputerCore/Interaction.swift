import Foundation

/// A single semantic action, never a sequence of global input events.
public enum Interaction: Equatable, Sendable {
    case select(Choice)
    case setChecked(Bool)
    case scroll(Direction)
    public enum Choice: String, Sendable, Encodable { case normal, priority }
    public enum Direction: String, Sendable { case up, down }
}

/// Exactly one radio selection, one explicit boolean and a discrete scroll viewport.
/// Positions are zero-based page numbers; fractional/indeterminate state is refused.
public struct InteractionState: Equatable, Sendable, Encodable {
    public static let lastPage = 4
    public let selection: Interaction.Choice
    public let checked: Bool
    public let page: Int
    public let pages = Self.lastPage + 1
    public init(normal: Bool, priority: Bool, checked: Bool, position: Double) throws {
        guard normal != priority, position.isFinite, (0...1).contains(position) else { throw Refusal.stale }
        let offset = position * Double(Self.lastPage)
        guard abs(offset - offset.rounded()) < 0.0001 else { throw Refusal.stale }
        self.selection = normal ? .normal : .priority
        self.checked = checked
        self.page = Int(offset.rounded())
    }
    public func applying(_ action: Interaction) throws -> Self {
        var nextSelection = selection
        var nextChecked = checked
        var nextPage = page
        switch action {
        case .select(let choice): nextSelection = choice
        case .setChecked(let state): nextChecked = state
        case .scroll(let direction): nextPage += direction == .up ? -1 : 1
        }
        guard (0...Self.lastPage).contains(nextPage) else { throw Refusal.noChange }
        let after = try Self(
            normal: nextSelection == .normal, priority: nextSelection == .priority, checked: nextChecked,
            position: Double(nextPage) / Double(Self.lastPage))
        guard after != self else { throw Refusal.noChange }
        return after
    }
}
