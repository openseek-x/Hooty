import CoreGraphics
import Foundation
import ImageIO
import Testing

@testable import ComputerCore

private func action(_ json: String) throws -> LiveAction {
    let raw = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
    return try LiveAction(#require(raw))
}
@MainActor private func command(_ json: String) throws -> LiveWire.Command { try LiveWire.decode(Data(json.utf8)) }

@Test func riskyButtonsNeedThePerson() {
    let cases: [(String, ActionRisk)] = [
        ("发送", .send), ("Send", .send), ("提交", .publish), ("Post", .publish), ("删除备忘录", .delete),
        ("移到废纸篓", .delete), ("Clear All", .delete), ("立即付款", .pay), ("Place Order", .pay),
        ("替换", .overwrite), ("不存储", .discard), ("Don’t Save", .discard), ("退出登录", .quit),
        ("Quit TextEdit", .quit), ("同意并继续", .consent), ("Install", .consent),
    ]
    for (label, risk) in cases { #expect(ActionRisk.press(labels: [label]) == risk, "\(label)") }
}
@Test func ordinaryButtonsDoNotAsk() {
    for label in ["存储", "Save", "新建备忘录", "粗体", "取消", "Postpone", "显示边栏"] {
        #expect(ActionRisk.press(labels: [label]) == nil, "\(label)")
    }
}
@Test func aGenericButtonTakesItsRiskFromTheDialog() {
    #expect(ActionRisk.press(labels: ["好"]) == nil)
    #expect(ActionRisk.press(labels: ["好"], dialog: ["确定要删除这 3 个备忘录吗？"]) == .delete)
    #expect(ActionRisk.press(labels: ["存储"], dialog: ["确定要删除吗？"]) == nil)
}
@Test func aGenericButtonThatTurnsOnNotificationsOrAccessNeedsThePerson() {
    let notices = [
        ["不错过每一个提醒事项", "在提醒事项到期、分配给你、当你位于特定位置附近或给他人发信息时接收通知。"], ["地图想使用你的位置"],
        ["Improve Notes by sharing analytics"],
    ]
    for notice in notices {
        for label in ["继续", "Continue", "启用"] {
            #expect(ActionRisk.press(labels: [label], dialog: notice) == .consent, "\(label) \(notice)")
        }
        #expect(ActionRisk.press(labels: ["以后"], dialog: notice) == nil)
    }
    #expect(ActionRisk.press(labels: ["继续"], dialog: ["欢迎使用备忘录", "快速记录想法"]) == nil)
    #expect(ActionRisk.press(labels: ["通知设置…"]) == nil)
}
@Test func theConfirmationShowsWhatTheDialogSaid() throws {
    let step = ActionReview(risk: .consent, window: "提醒事项", control: "继续", notice: "到期时接收通知。")
    #expect(try ChangeReview(name: "Reminders", action: step).preview.contains("到期时接收通知。"))
}
@Test func onlyHarmlessKeysRepeat() throws {
    #expect(
        try action(#"{"kind":"key","key":"=","modifiers":["command"],"times":12}"#)
            == .key(LiveKey("=", modifiers: ["command"]), times: 12))
    #expect(try action(#"{"kind":"key","key":"return"}"#) == .key(LiveKey("return"), times: 1))
    for json in [
        #"{"kind":"key","key":"down","times":0}"#, #"{"kind":"key","key":"down","times":51}"#,
        #"{"kind":"key","key":"return","times":2}"#, #"{"kind":"key","key":"space","times":2}"#,
        #"{"kind":"key","key":"n","modifiers":["command"],"times":2}"#,
        #"{"kind":"key","key":"z","modifiers":["command"],"times":2}"#,
        #"{"kind":"key","key":"delete","modifiers":["command"],"times":2}"#,
    ] {
        #expect(throws: Refusal.unsupported, "\(json)") { try action(json) }
    }
}
@MainActor @Test func selectedTextIsFoundExactlyOrNotAtAll() throws {
    let value = "🦉 第一天\n第二天\n第一天"
    #expect(try LiveSurface.range(of: "第二天", nil, in: value) == NSRange(location: 7, length: 3))
    #expect(try LiveSurface.range(of: "第一天", 2, in: value) == NSRange(location: 11, length: 3))
    #expect(throws: Refusal.textRepeated) { try LiveSurface.range(of: "第一天", nil, in: value) }
    #expect(throws: Refusal.textNotFound) { try LiveSurface.range(of: "第一天", 3, in: value) }
    #expect(throws: Refusal.textNotFound) { try LiveSurface.range(of: "第三天", nil, in: value) }
}
@Test func anUnnamedControlIsNotAssumedSafe() {
    #expect(ActionRisk.press(labels: []) == .unlabeled)
    #expect(ActionRisk.press(labels: ["…"]) == .unlabeled)
}
@Test func onlyLosingThePersonsTextIsAnOverwrite() {
    #expect(ActionRisk.write(before: "", after: "新", own: nil) == nil)
    #expect(ActionRisk.write(before: "旧", after: "旧\n新", own: nil) == nil)
    #expect(ActionRisk.write(before: "旧", after: "新", own: "旧") == nil)
    #expect(ActionRisk.write(before: "旧", after: "新", own: nil) == .overwrite)
    #expect(ActionRisk.write(before: nil, after: "新", own: nil) == .overwrite)
}
@Test func onlyTheSystemSavePanelNameIsAFileName() {
    #expect(ActionRisk.isFileName(control: "saveAsNameTextField", panel: "save-panel"))
    #expect(!ActionRisk.isFileName(control: "saveAsNameTextField", panel: "_NS:31"))
    #expect(!ActionRisk.isFileName(control: "_NS:8", panel: "save-panel"))
    #expect(!ActionRisk.isFileName(control: nil, panel: nil))
}
@Test func clipboardShortcutsAreNeverSent() throws {
    for key in ["c", "x", "v", "V"] {
        #expect(throws: Refusal.unsupported) { try LiveKey(key, modifiers: ["command"]) }
        #expect(throws: Refusal.unsupported) { try LiveKey(key, modifiers: ["command", "shift"]) }
    }
    #expect(try LiveKey("s", modifiers: ["command"]).risk == nil)
}
@Test func plainCharactersMustBeTypedAsText() {
    #expect(throws: Refusal.unsupported) { try LiveKey("a") }
    #expect(throws: Refusal.unsupported) { try LiveKey("a", modifiers: ["shift"]) }
    #expect(throws: Refusal.unsupported) { try LiveKey("f13") }
}
@Test func destructiveShortcutsNeedThePerson() throws {
    #expect(try LiveKey("q", modifiers: ["command"]).risk == .quit)
    #expect(try LiveKey("delete", modifiers: ["command"]).risk == .delete)
    #expect(try LiveKey("return", modifiers: ["command"]).risk == .send)
}
@Test func actionsRejectExtraOrMissingFields() {
    for json in [
        #"{"kind":"click"}"#, #"{"kind":"click","ref":1,"x":1,"y":2}"#, #"{"kind":"click","ref":-1}"#,
        #"{"kind":"click","ref":true}"#, #"{"kind":"click","ref":1.5}"#, #"{"kind":"menu","path":[]}"#,
        #"{"kind":"scroll","ref":1,"direction":"down","pages":11}"#,
        #"{"kind":"setText","ref":1,"text":"a","pid":9}"#,
        #"{"kind":"approve","ref":1}"#,
    ] {
        #expect(throws: Refusal.unsupported, "\(json)") { try action(json) }
    }
}
@Test func textKeepsLinesButNotControlCharacters() throws {
    #expect(try action(#"{"kind":"setText","ref":1,"text":"牛奶\n鸡蛋🦉"}"#) == .setText(1, "牛奶\n鸡蛋🦉"))
    #expect(throws: Refusal.invalidText) { try action("{\"kind\":\"type\",\"text\":\"a\\u001b[2J\"}") }
}
@MainActor @Test func theChannelNeverAcceptsAProcessOrAnApproval() throws {
    let id = UUID()
    #expect(try command("{\"op\":\"observe\",\"window\":\"\(id)\"}") == .observe(id))
    for json in [
        "{\"op\":\"observe\",\"window\":\"\(id)\",\"pid\":1}", "{\"op\":\"approve\"}",
        "{\"op\":\"windows\",\"app\":\"x\"}",
        "{\"op\":\"act\",\"window\":\"\(id)\",\"snapshot\":\"\(id)\",\"approved\":true,\"action\":{\"kind\":\"key\",\"key\":\"tab\"}}",
    ] {
        #expect(throws: Refusal.unsupported, "\(json)") { try command(json) }
    }
}
@MainActor @Test func onlyMenusWorkWithoutASnapshot() throws {
    #expect(
        try command(#"{"op":"act","action":{"kind":"menu","path":["文件","新建"]}}"#)
            == .menu(["文件", "新建"], window: nil))
    #expect(throws: Refusal.stale) { try command(#"{"op":"act","action":{"kind":"key","key":"tab"}}"#) }
}
@MainActor @Test func passwordFieldsAreRecognizedByRoleSubroleOrLabel() {
    #expect(LiveSurface.secure(role: "AXTextField", subrole: "AXSecureTextField", labels: []))
    #expect(LiveSurface.secure(role: "AXTextField", subrole: nil, labels: ["验证码"]))
    #expect(!LiveSurface.secure(role: "AXTextField", subrole: nil, labels: ["标题"]))
    #expect(!LiveSurface.secure(role: "AXButton", subrole: nil, labels: ["忘记密码"]))
}
@MainActor @Test func screenTextCannotCarryHiddenOrReorderingCharacters() {
    #expect(LiveSurface.clean("a\u{202E}b\u{200B}c", limit: 10).text == "abc")
    #expect(LiveSurface.clean("👩‍👩‍👧", limit: 10).text == "👩‍👩‍👧")
    #expect(LiveSurface.clean("abcdef", limit: 3) == ("abc", true))
}
@Test func aSwitchMadeByThePersonIsLeftAlone() {
    #expect(!LiveFrontGuard.chosenByPerson(click: 5, modifier: 5, flags: []))
    #expect(LiveFrontGuard.chosenByPerson(click: 0.1, modifier: 5, flags: []))
    #expect(LiveFrontGuard.chosenByPerson(click: 5, modifier: 0.1, flags: []))
    #expect(LiveFrontGuard.chosenByPerson(click: 5, modifier: 5, flags: .maskCommand))
}
@Test func lateControlsReturnToTheirPlaceOnScreen() {
    var order = LiveOrder()
    // 根节点 0；1 和 3 先读到，2 在屏幕外，最后才补读，但它在界面上排在中间。
    order.add(0, parent: -1, order: 0)
    order.add(1, parent: 0, order: 0)
    order.add(2, parent: 0, order: 2)
    order.add(3, parent: 0, order: 1)
    order.add(4, parent: 3, order: 0)
    #expect(order.preorder() == [0, 1, 3, 4, 2])
}
@MainActor @Test func onlyControlsWithASizeCanBeOffScreen() {
    let clip = CGRect(x: 0, y: 0, width: 100, height: 100)
    #expect(LiveSurface.outside(CGRect(x: 0, y: 200, width: 50, height: 20), clip))
    #expect(!LiveSurface.outside(CGRect(x: 0, y: 90, width: 50, height: 20), clip))
    #expect(!LiveSurface.outside(CGRect(x: 0, y: 200, width: 0, height: 0), clip))
}
@MainActor @Test func menuTitlesIgnoreTheEllipsisOnly() {
    #expect(LiveSurface.sameTitle("存储…", "存储"))
    #expect(!LiveSurface.sameTitle("存储为…", "存储…"))
}
@MainActor @Test func maskedAreasLeaveNoOriginalPixels() throws {
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let canvas = try #require(
        CGContext(
            data: nil, width: 100, height: 60, bitsPerComponent: 8, bytesPerRow: 0, space: space,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    canvas.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    canvas.fill(CGRect(x: 0, y: 0, width: 100, height: 60))
    let jpeg = try LiveSurface.encode(
        #require(canvas.makeImage()), masking: [CGRect(x: 10, y: 5, width: 40, height: 20)])
    let source = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
    let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    func brightness(_ x: Int, _ y: Int) throws -> UInt8 {
        var pixel: [UInt8] = [0, 0, 0, 0]
        let one = try #require(
            CGContext(
                data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: space,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        try one.draw(
            #require(image.cropping(to: CGRect(x: x, y: y, width: 1, height: 1))),
            in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return pixel[0]
    }
    #expect(try brightness(30, 15) < 20)
    #expect(try brightness(30, 45) > 235)
}
