// Only compiled into the separate fill trial. The application and fixture
// are test inputs, not an app adapter. No native selectors or approvals here.
import AppKit
import ComputerCore

@MainActor enum FillGuard {
    static func check(_ pin: MacInterface, reason: String) throws -> BoundDocument {
        guard pin.applicationID == "com.apple.TextEdit", pin.location.path == "/System/Applications/TextEdit.app",
            reason == "仅在已打开的 Hooty 空白测试文稿内填写一行测试文字并回读，不执行保存。",
            PreviewPin.identifier == "local.hooty.preview3"
        else { throw Refusal.outOfScope }
        return try BoundDocument(
            url: URL(fileURLWithPath: FillPin.file, isDirectory: false), device: FillPin.device,
            inode: FillPin.inode, modified: FillPin.modified, text: "Hooty 后台写入测试 🦉")
    }
    static func attach(_ app: UserApplication, _ authority: DesktopPermission, document: BoundDocument)
        async throws -> AXSurface
    {
        try await app.connect(allowLaunch: false)
        try document.checkFile()
        return try AXSurface(
            verify: app.requireInstance,
            review: { change in
                // Retire before suspending, even if refused or the channel closes.
                // This flag can deny another attempt, never approve any operation.
                let path = URL(fileURLWithPath: PreviewPin.app).deletingLastPathComponent().appendingPathComponent(
                    "review-used"
                ).path
                guard mkdir(path, 0o700) == 0 else { throw Refusal.stopped }
                try document.checkFile()
                try await authority.review(change)
            }, document: document)
    }
}
