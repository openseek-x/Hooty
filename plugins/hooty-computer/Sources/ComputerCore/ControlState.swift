import Foundation

/// Host-only values. Compare original bytes and unrounded positions when
/// checking a receipt; only send emptiness, booleans and percentages to peers.
enum ControlState: Equatable {
    case text(Data)
    case checked(Bool)
    case selected(Bool)
    case scroll(Double)

    static func binary(_ raw: CFTypeRef, booleanOnly: Bool = false) throws -> Bool {
        if CFGetTypeID(raw) == CFBooleanGetTypeID(), let value = raw as? Bool { return value }
        guard !booleanOnly, CFGetTypeID(raw) == CFNumberGetTypeID(), let number = raw as? NSNumber,
            number.doubleValue == 0 || number.doubleValue == 1
        else { throw Refusal.unsupported }
        return number.boolValue
    }
    static func normalized(_ raw: CFTypeRef) throws -> Double {
        guard CFGetTypeID(raw) == CFNumberGetTypeID(), let number = raw as? NSNumber,
            (0...1).contains(number.doubleValue)
        else { throw Refusal.unsupported }
        return number.doubleValue
    }
    var empty: Bool? {
        if case .text(let bytes) = self { return bytes.isEmpty }
        return nil
    }
    var checked: Bool? {
        if case .checked(let flag) = self { return flag }
        return nil
    }
    var selected: Bool? {
        if case .selected(let flag) = self { return flag }
        return nil
    }
    var position: Int? {
        if case .scroll(let value) = self { return Int((100 * value).rounded()) }
        return nil
    }
    var preview: String {
        switch self {
        case .text(let bytes): return String(decoding: bytes, as: UTF8.self)
        case .checked(let flag): return flag ? "开启" : "关闭"
        case .selected(let flag): return flag ? "已选中" : "未选中"
        case .scroll: return "\(position!)%"
        }
    }
    func offer(_ capability: Surface.Operation?, reviewed: Bool) -> Surface.Operation? {
        switch (capability, self) {
        case (.fill, .text(let bytes)):
            if bytes.isEmpty { return .fill }
            return reviewed && Surface.valid(preview) ? .replace : nil
        case (.check, .checked), (.select, .selected), (.scroll, .scroll): return capability
        default: return nil
        }
    }
    func applying(_ action: Surface.Action, reviewed: Bool) throws -> Self {
        let desired: Self
        switch (action, self) {
        case (.fill(let text), .text(let old)) where old.isEmpty,
            (.replace(let text), .text(let old)) where reviewed && !old.isEmpty && Surface.valid(preview):
            guard Surface.valid(text) else { throw Refusal.invalidText }
            desired = .text(Data(text.utf8))
        case (.check(let flag), .checked): desired = .checked(flag)
        case (.select, .selected): desired = .selected(true)
        case (.scroll(let direction), .scroll(let value)):
            // Normalized vertical AXValue; no wheel events or repeat count.
            desired = .scroll(min(1, max(0, value + (direction == .down ? 0.1 : -0.1))))
            guard desired.position != position else { throw Refusal.noChange }
        default: throw Refusal.unsupported
        }
        guard desired != self else { throw Refusal.noChange }
        return desired
    }
    func verifies(_ observed: Self?) -> Bool {
        // A clip view can quantize to physical pixels. Require the reviewed
        // percentage and at most half a percentage point of quantization.
        if case .scroll(let expected) = self, case .scroll(let actual) = observed {
            return observed?.position == position && abs(expected - actual) <= 0.005
        }
        return self == observed
    }
}

/// Only advertised metadata of actual controls, never a static text/cell value,
/// URL, help string, document or identifier. Bind even secondary metadata so a
/// change cannot hide behind an unchanged primary label during native review.
struct ControlLabels: Equatable {
    private var bound: [String: Data] = [:]
    private(set) var label: String?

    mutating func add(_ text: String, key: String, visible: Bool) throws {
        guard !text.isEmpty else { return }
        guard text.utf8.count <= 256 else { throw Refusal.unsupported }
        guard !Self.sensitive(text) else { throw Refusal.sensitiveField }
        guard PermissionFlow.plain(text, limit: 256) else { throw Refusal.unsupported }
        bound[key] = Data(text.utf8)
        if visible, label == nil, text.utf8.count <= 96, text.utf16.count <= 48,
            !text.contains("@"), !text.contains("/"), !text.contains("://")
        {
            label = text
        }
    }
    static func sensitive(_ text: String) -> Bool {
        let folded = text.folding(
            options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
            locale: Locale(identifier: "en_US_POSIX"))
        let words = folded.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
        let joined = words.joined()
        let phrases = [
            "密码", "密碼", "口令", "验证码", "驗證碼", "动态码", "動態碼", "校验码", "安全码", "密钥", "密鑰", "私钥", "助记词", "令牌",
            "password", "passwd", "passcode", "passphrase", "verificationcode", "securitycode", "onetime",
            "authcode", "authenticationcode", "recoverycode", "accesscode", "pincode", "secret", "token",
            "privatekey", "apikey", "creditcard", "2fa", "パスワード", "認証コード",
        ]
        return phrases.contains(where: joined.contains)
            || words.contains { ["pin", "otp", "cvc", "cvv", "pwd", "mfa", "totp", "smscode"].contains($0) }
    }
}
