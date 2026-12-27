import Foundation

/// 需要本人确认的操作类别。判断只在已签名的本机程序里进行，模型不能跳过或改写结论。
package enum ActionRisk: String, Sendable {
    case send, publish, delete, pay, overwrite, discard, quit, consent, unlabeled

    package var title: String {
        switch self {
        case .send: "发送内容"
        case .publish: "提交或发布内容"
        case .delete: "删除或清除内容"
        case .pay: "付款或下单"
        case .overwrite: "覆盖已有内容"
        case .discard: "放弃未保存的修改"
        case .quit: "退出、注销或卸载"
        case .consent: "同意授权、开启通知或安装"
        case .unlabeled: "点击一个没有名称的控件"
        }
    }

    // 顺序有意义：先判断更具体的说法，例如「不保存」和「移到废纸篓」。
    private static let phrases: [(Self, [String])] = [
        (.discard, ["不保存", "不存储", "不储存", "放弃", "丢弃", "捨棄", "dontsave", "discard", "revert", "复原到", "回到最后"]),
        (
            .delete,
            [
                "删除", "刪除", "移除", "清空", "清除", "抹掉", "废纸篓", "垃圾桶", "撤回", "重置", "movetotrash", "emptytrash",
                "eraseall", "clearall",
            ]
        ),
        (.pay, ["付款", "支付", "购买", "購買", "下单", "结算", "订阅", "转账", "充值", "打赏", "placeorder", "checkout"]),
        (.send, ["发送", "發送", "发出", "群发", "传送", "傳送", "邀请", "拨打", "呼叫"]),
        (.publish, ["提交", "发布", "發佈", "发表", "发帖"]),
        (.overwrite, ["替换", "取代", "覆盖"]),
        (.quit, ["退出", "注销", "登出", "卸载", "signout", "logout"]),
        (
            .consent,
            ["同意", "授权", "允许", "安装", "启用通知", "开启通知", "打开通知", "接收通知", "turnonnotifications", "enablenotifications"]
        ),
    ]
    private static let words: [(Self, Set<String>)] = [
        (.delete, ["delete", "remove", "erase", "trash", "clear", "reset"]),
        (.pay, ["pay", "purchase", "buy", "order", "subscribe", "transfer", "donate"]),
        (.send, ["send", "invite", "call"]),
        (.publish, ["submit", "post", "publish", "tweet"]),
        (.overwrite, ["replace", "overwrite"]),
        (.quit, ["quit", "uninstall"]),
        (.consent, ["agree", "accept", "authorize", "allow", "approve", "install"]),
    ]
    private static let generic: Set<String> = [
        "ok", "yes", "continue", "confirm", "done", "proceed", "next", "enable", "turnon", "getstarted", "好", "确定",
        "确认",
        "是", "继续", "完成", "下一步", "启用", "开启", "开始使用",
    ]
    /// 说明页常用「继续」带过一项会长期生效的许可。只在判断对话框文字时使用，
    /// 所以「通知设置…」这样的菜单项不会因此多问一次。
    private static let privacy = [
        "通知", "定位", "你的位置", "您的位置", "通讯录", "麦克风", "摄像头", "相机", "录屏", "屏幕录制", "隐私", "跟踪", "诊断数据", "分析数据",
        "notification", "yourlocation", "locationservices", "contacts", "microphone", "camera", "screenrecording",
        "privacy", "tracking", "analytics",
    ]
    private static func fold(_ text: String) -> [String] {
        text.replacingOccurrences(of: "’", with: "'").replacingOccurrences(of: "'", with: "")
            .folding(
                options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
                locale: Locale(identifier: "en_US_POSIX")
            )
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)
    }
    package static func classify(_ text: String) -> Self? {
        let parts = fold(text)
        let joined = parts.joined()
        if let hit = phrases.first(where: { $0.1.contains(where: joined.contains) }) { return hit.0 }
        return words.first(where: { !$0.1.isDisjoint(with: parts) })?.0
    }
    /// 按下一个控件或菜单项。「好」「继续」之类的按钮本身看不出后果，要连同所在对话框的文字一起判断。
    package static func press(labels: [String], dialog: [String] = []) -> Self? {
        let named = labels.filter { !fold($0).isEmpty }
        guard !named.isEmpty else { return .unlabeled }
        for label in named { if let risk = classify(label) { return risk } }
        guard named.contains(where: { generic.contains(fold($0).joined()) }) else { return nil }
        for text in dialog { if let risk = classify(text) { return risk } }
        let whole = dialog.map { fold($0).joined() }
        return whole.contains(where: { text in privacy.contains(where: text.contains) }) ? .consent : nil
    }
    /// 系统存储面板预填的文件名不是用户内容；同名文件由随后的「替换」按钮单独确认。
    /// 两个标识必须同时匹配，其他输入框仍按覆盖规则判断。
    package static func isFileName(control: String?, panel: String?) -> Bool {
        control == "saveAsNameTextField" && panel == "save-panel"
    }
    /// 覆盖规则：原内容为空、由 Hooty 自己写入，或者只在原内容前后追加时，不算覆盖。
    /// 读不到原内容时按覆盖处理。
    package static func write(before: String?, after: String, own: String?) -> Self? {
        guard let before else { return .overwrite }
        return before.isEmpty || before == own || after.hasPrefix(before) || after.hasSuffix(before)
            ? nil : .overwrite
    }
}

/// 交给本机弹窗的内容，全部读自真实控件，不含模型自己写的说明。
package struct ActionReview: Sendable {
    package let risk: ActionRisk
    package let window, control: String?
    package let before, after: String?
    /// 控件所在弹窗的原文。只看「继续」两个字，本人无法判断自己在同意什么。
    package let notice: String?
    package init(
        risk: ActionRisk, window: String?, control: String?, before: String? = nil, after: String? = nil,
        notice: String? = nil
    ) {
        self.risk = risk
        self.window = window
        self.control = control
        self.before = before
        self.after = after
        self.notice = notice
    }
}
