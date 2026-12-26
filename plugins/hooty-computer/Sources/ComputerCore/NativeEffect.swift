import Foundation

/// A narrowly described effect, not an arbitrary button or an AX selector.
/// The signed host is responsible for application and task identity. The
/// application-provided presentation cannot itself establish that trust.
package enum NativeEffect {
    package enum Operation: String, Decodable, Sendable { case send, publish, delete }
    package enum Feedback: String, Sendable { case interfaceConfirmed, unknown }
    package struct Offer: Encodable, Sendable {
        package let snapshot, ref: UUID
        package let operation: String
    }
    /// Native panel only. Never serialize, log or return these values.
    package struct Change: Equatable, Sendable {
        package let operation, windowTitle, button, object, content: String
        package init(operation: String, windowTitle: String, button: String, object: String, content: String) {
            self.operation = operation
            self.windowTitle = windowTitle
            self.button = button
            self.object = object
            self.content = content
        }
        package static func == (a: Self, b: Self) -> Bool {
            a.operation.utf8.elementsEqual(b.operation.utf8)
                && a.windowTitle.utf8.elementsEqual(b.windowTitle.utf8)
                && a.button.utf8.elementsEqual(b.button.utf8) && a.object.utf8.elementsEqual(b.object.utf8)
                && a.content.utf8.elementsEqual(b.content.utf8)
        }
    }

    enum Field { case object, content }
    struct Meaning {
        let windows, objects, bodies: Set<String>
        let receipts: [String: String]
        func field(_ label: String) -> Field? {
            if objects.contains(label) { return .object }
            if bodies.contains(label) { return .content }
            return nil
        }
    }
    static func meaning(_ operation: Operation) -> Meaning {
        switch operation {
        case .send:
            return Meaning(
                windows: ["Send Message", "Compose Message", "New Message", "发送消息", "编写消息", "新建消息"],
                objects: ["Recipient", "Recipient address", "To", "收件人", "收件地址"],
                bodies: ["Message", "Message body", "消息正文", "正文"],
                receipts: ["Send": "Sent", "发送": "已发送"])
        case .publish:
            return Meaning(
                windows: ["Publish Post", "New Post", "Publish Article", "发布帖子", "新建帖子", "发布文章"],
                objects: ["Audience", "Post audience", "受众", "发布范围"],
                bodies: ["Post content", "Post body", "发布正文", "帖子正文", "文章正文"],
                receipts: ["Publish": "Published", "发布": "已发布"])
        case .delete:
            return Meaning(
                windows: ["Delete Draft", "Delete Saved Draft", "删除草稿", "删除已存草稿"],
                objects: ["Draft ID", "Draft identifier", "草稿编号", "草稿标识"],
                bodies: ["Draft content", "Draft body", "草稿内容", "草稿正文"],
                receipts: ["Delete": "Deleted", "删除": "已删除"])
        }
    }
    private static func recipient(_ value: String) -> Bool {
        let pair = value.split(separator: "@", omittingEmptySubsequences: false)
        guard pair.count == 2, (1...64).contains(pair[0].count), pair[0].first != ".", pair[0].last != ".",
            !pair[0].contains(".."), !["all", "everyone", "group", "team", "list"].contains(pair[0].lowercased()),
            pair[0].allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "._+-".contains($0)) })
        else { return false }
        let labels = pair[1].split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, let suffix = labels.last, suffix.count >= 2, suffix.allSatisfy(\.isLetter)
        else { return false }
        return labels.allSatisfy { part in
            (1...63).contains(part.count) && part.first != "-" && part.last != "-"
                && !part.lowercased().hasPrefix("xn--")
                && part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
        }
    }
    private static func draftID(_ value: String) -> Bool {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        return parts.count == 2 && (1...8).contains(parts[0].count) && (1...8).contains(parts[1].count)
            && parts[0].utf8.allSatisfy { (65...90).contains($0) } && parts[1].first != "0"
            && parts[1].utf8.allSatisfy { (48...57).contains($0) }
    }
    private static func plainBody(_ value: String) -> Bool {
        // Deliberately small single-line plaintext, not a rich-text composer.
        // Exclude attachment markers, markup, links, bidi/invisible characters,
        // long opaque strings, verification codes and common secret indicators.
        let punctuation = " ,.?!'()-，。？！、；（）"
        var digits = 0
        var run = 0
        var hasLetter = false
        for scalar in value.unicodeScalars {
            let latin = (65...90).contains(scalar.value) || (97...122).contains(scalar.value)
            let han = (0x4E00...0x9FFF).contains(scalar.value)
            let digit = (48...57).contains(scalar.value)
            guard latin || han || digit || punctuation.unicodeScalars.contains(scalar) else { return false }
            hasLetter = hasLetter || latin || han
            if digit { digits += 1 }
            run = latin || digit ? run + 1 : 0
            if digits >= 4 || run >= 24 { return false }
        }
        let lower = value.lowercased()
        return hasLetter
            && !["bearer", "oauth", "credential", "attachment", "附件", "凭据", "秘密", "私密", "账号", "银行卡", "助記詞"]
                .contains(where: lower.contains)
    }
    package static func validate(_ change: Change) throws {
        guard let op = Operation(rawValue: change.operation),
            meaning(op).windows.contains(change.windowTitle), meaning(op).receipts[change.button] != nil,
            change.object.utf8.count <= 96, change.content.utf8.count <= 512,
            PermissionFlow.plain(change.object, limit: 96), PermissionFlow.plain(change.content, limit: 512)
        else { throw Refusal.unsupported }
        guard !ControlLabels.sensitive(change.object), !ControlLabels.sensitive(change.content),
            plainBody(change.content)
        else { throw Refusal.sensitiveField }
        let specific: Bool
        switch op {
        case .send: specific = recipient(change.object)
        case .publish: specific = ["Public", "Followers", "公开", "关注者"].contains(change.object)
        case .delete: specific = draftID(change.object)
        }
        guard specific else { throw Refusal.unsupported }
    }
}
