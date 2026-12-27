import AppKit
@preconcurrency import ApplicationServices
import Carbon.HIToolbox

/// 模型可以请求的操作。字段在解码时逐类核对，多余或缺少字段都会被拒绝。
package enum LiveAction: Equatable, Sendable {
    package enum Target: Equatable, Sendable {
        case ref(Int)
        case point(Int, Int)
    }
    package enum Direction: String, Sendable { case up, down, left, right }
    case click(Target, double: Bool)
    case contextMenu(Int)
    case setText(Int, String)
    case type(Int?, String)
    /// 同一个键可以连按多次；哪些键可以连按见 `LiveKey.repeats`。
    case key(LiveKey, times: Int)
    /// 选中输入框里的一段原文；出现多次时用第几处指明。
    case selectText(Int, String, occurrence: Int?)
    case scroll(Int, Direction, pages: Int)
    case select(Int)
    case adjust(Int, up: Bool)
    /// 只有一级，或最后一级仍是子菜单时，只列出菜单项而不执行。
    case menu([String])

    static let textLimit = 20000
    static let pressLimit = 50
    static func valid(_ text: String) -> Bool {
        text.unicodeScalars.count <= textLimit
            && !text.unicodeScalars.contains {
                $0.properties.generalCategory == .control && $0.value != 10 && $0.value != 9
            }
    }
    package init(_ raw: [String: Any]) throws {
        func only(_ keys: String...) throws {
            guard Set(raw.keys).isSubset(of: Set(keys + ["kind"])) else { throw Refusal.unsupported }
        }
        func integer(_ key: String) throws -> Int {
            guard let number = raw[key] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                let value = Int(exactly: number.doubleValue), (0...100_000).contains(value)
            else { throw Refusal.unsupported }
            return value
        }
        func text() throws -> String {
            guard let text = raw["text"] as? String, Self.valid(text) else { throw Refusal.invalidText }
            return text
        }
        switch raw["kind"] as? String {
        case "click":
            try only("ref", "x", "y", "double")
            let double = raw["double"] as? Bool ?? false
            if raw["ref"] != nil {
                guard raw["x"] == nil, raw["y"] == nil else { throw Refusal.unsupported }
                self = .click(.ref(try integer("ref")), double: double)
            } else {
                self = .click(.point(try integer("x"), try integer("y")), double: double)
            }
        case "contextMenu":
            try only("ref")
            self = .contextMenu(try integer("ref"))
        case "setText":
            try only("ref", "text")
            self = .setText(try integer("ref"), try text())
        case "type":
            try only("ref", "text")
            let value = try text()
            guard !value.isEmpty else { throw Refusal.invalidText }
            self = .type(raw["ref"] == nil ? nil : try integer("ref"), value)
        case "key":
            try only("key", "modifiers", "times")
            guard let name = raw["key"] as? String else { throw Refusal.unsupported }
            let held = raw["modifiers"] ?? [String]()
            guard let modifiers = held as? [String] else { throw Refusal.unsupported }
            let key = try LiveKey(name, modifiers: modifiers)
            let times = raw["times"] == nil ? 1 : try integer("times")
            guard (1...Self.pressLimit).contains(times), times == 1 || key.repeats else {
                throw Refusal.unsupported
            }
            self = .key(key, times: times)
        case "selectText":
            try only("ref", "text", "occurrence")
            let value = try text()
            guard !value.isEmpty else { throw Refusal.invalidText }
            let occurrence = raw["occurrence"] == nil ? nil : try integer("occurrence")
            guard occurrence != 0 else { throw Refusal.unsupported }
            self = .selectText(try integer("ref"), value, occurrence: occurrence)
        case "scroll":
            try only("ref", "direction", "pages")
            guard let way = (raw["direction"] as? String).flatMap(Direction.init) else {
                throw Refusal.unsupported
            }
            let pages = raw["pages"] == nil ? 1 : try integer("pages")
            guard (1...10).contains(pages) else { throw Refusal.unsupported }
            self = .scroll(try integer("ref"), way, pages: pages)
        case "select":
            try only("ref")
            self = .select(try integer("ref"))
        case "adjust":
            try only("ref", "direction")
            guard let way = raw["direction"] as? String, ["up", "down"].contains(way) else {
                throw Refusal.unsupported
            }
            self = .adjust(try integer("ref"), up: way == "up")
        case "menu":
            try only("path")
            guard let path = raw["path"] as? [String], (1...4).contains(path.count),
                path.allSatisfy({ !$0.isEmpty && $0.count <= 200 })
            else { throw Refusal.unsupported }
            self = .menu(path)
        default: throw Refusal.unsupported
        }
    }
}

/// 单个按键或组合键。普通字符要用 type；剪贴板快捷键一律不支持，剪贴板属于用户。
package struct LiveKey: Equatable, Sendable {
    let name: String
    let code: CGKeyCode
    let flags: CGEventFlags
    static let named: [String: Int] = [
        "return": kVK_Return, "tab": kVK_Tab, "escape": kVK_Escape, "space": kVK_Space, "delete": kVK_Delete,
        "forwardDelete": kVK_ForwardDelete, "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow,
        "right": kVK_RightArrow, "home": kVK_Home, "end": kVK_End, "pageUp": kVK_PageUp,
        "pageDown": kVK_PageDown,
    ]
    static let characters: [String: Int] = [
        "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F,
        "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L,
        "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R,
        "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X,
        "y": kVK_ANSI_Y, "z": kVK_ANSI_Z, "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3,
        "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket,
        ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash, ";": kVK_ANSI_Semicolon,
    ]
    static let modifiers: [String: CGEventFlags] = [
        "command": .maskCommand, "shift": .maskShift, "option": .maskAlternate, "control": .maskControl,
    ]
    init(_ name: String, modifiers held: [String] = []) throws {
        var flags: CGEventFlags = []
        for modifier in held {
            guard let flag = Self.modifiers[modifier] else { throw Refusal.unsupported }
            flags.insert(flag)
        }
        let key = name.count == 1 ? name.lowercased() : name
        if let code = Self.named[key] {
            self.code = CGKeyCode(code)
        } else if let code = Self.characters[key], !flags.isDisjoint(with: [.maskCommand, .maskControl]) {
            guard !Self.clipboard(key, flags) else { throw Refusal.unsupported }
            self.code = CGKeyCode(code)
        } else {
            throw Refusal.unsupported
        }
        self.name = key
        self.flags = flags
    }
    static func clipboard(_ character: String, _ flags: CGEventFlags) -> Bool {
        flags.contains(.maskCommand) && ["c", "x", "v"].contains(character.lowercased())
    }
    var command: Bool { flags.contains(.maskCommand) }
    /// 可以连按的键：移动、删除，以及放大缩小、缩进这类快捷键。
    /// 新建、关闭、撤销等快捷键每次都要看过新界面再继续。
    var repeats: Bool {
        guard risk == nil else { return false }
        return Self.named[name] == nil
            ? command && ["=", "-", "[", "]"].contains(name) : !["return", "space", "escape"].contains(name)
    }
    var deletes: Bool { name == "delete" || name == "forwardDelete" }
    /// 只看按键本身就能确定的风险；其他按键还要结合焦点控件判断。
    var risk: ActionRisk? {
        guard command else { return nil }
        if deletes { return .delete }
        if name == "q" { return .quit }
        // 邮件和聊天应用普遍用 Command-Return 直接发送。
        return name == "return" ? .send : nil
    }
    var described: String {
        let order: [(CGEventFlags, String)] = [
            (.maskControl, "Control"), (.maskAlternate, "Option"), (.maskShift, "Shift"),
            (.maskCommand, "Command"),
        ]
        return (order.filter { flags.contains($0.0) }.map(\.1) + [name]).joined(separator: "-")
    }
}
