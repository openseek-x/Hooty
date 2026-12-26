import AppKit

/// For a separate, user-opened host process only. No session, target lookup,
/// system permission request or path to create a grant exists in this window.
@MainActor package final class GrantManager: NSObject, NSWindowDelegate {
    private let store: GrantStore
    private var groups: [[GrantIdentity]] = []
    private lazy var panel = NSPanel(
        contentRect: .zero, styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: true)

    package init(store: GrantStore) {
        self.store = store
        super.init()
    }

    /// Own the dedicated app's event loop until the person closes this panel.
    package func show() {
        guard GrantScope.unlocked else { return }
        let app = NSApplication.shared
        guard !app.isRunning, app.setActivationPolicy(.accessory) else { return }
        panel.title = "Hooty · 已记住的应用"
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.isRestorable = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        refresh()
        panel.center()
        panel.orderFrontRegardless()
        app.run()
        panel.delegate = nil
        panel.orderOut(nil)
    }

    package func windowWillClose(_ notification: Notification) {
        NSApplication.shared.stop(nil)
    }

    private func refresh(failed: Bool = false) {
        groups = []
        var message = "这里只撤销 Hooty 记住的应用许可，不会更改 macOS 辅助功能权限。"
        var canClear = false
        do {
            // A renamed/re-signed installation may leave older grants with
            // the same display name. Don't present indistinguishable rows.
            let names = Dictionary(grouping: try store.entries(), by: \.name)
            groups = names.keys.sorted().compactMap { names[$0] }
            canClear = !groups.isEmpty
            if groups.isEmpty { message = "没有已记住的应用。" }
        } catch GrantFailure.invalidRecord {
            message = "有许可记录损坏，无法列出应用。你可以撤销全部记录。"
            canClear = true
        } catch {
            message = "无法安全访问此宿主的专用钥匙串，不能查看或撤销已记住的许可。"
        }
        if failed { message = "未能完成撤销，请稍后重试。\n" + message }

        let info = NSTextField(wrappingLabelWithString: message)
        info.preferredMaxLayoutWidth = 384
        info.widthAnchor.constraint(equalToConstant: 384).isActive = true
        let layout = NSStackView(views: [info])
        layout.orientation = .vertical
        layout.alignment = .centerX
        layout.spacing = 16
        layout.edgeInsets = NSEdgeInsets(top: 20, left: 22, bottom: 20, right: 22)
        if !groups.isEmpty { layout.addArrangedSubview(list()) }
        if canClear {
            let all = NSButton(title: "撤销全部", target: self, action: #selector(clear))
            all.hasDestructiveAction = true
            layout.addArrangedSubview(all)
        }
        panel.setContentSize(layout.fittingSize)
        panel.contentView = layout
        panel.defaultButtonCell = nil
    }

    private func list() -> NSScrollView {
        let rows = NSStackView()
        rows.orientation = .vertical
        rows.spacing = 8
        for (index, group) in groups.enumerated() {
            let label = NSTextField(wrappingLabelWithString: group[0].name)
            label.preferredMaxLayoutWidth = 252
            label.widthAnchor.constraint(equalToConstant: 252).isActive = true
            let title = group.count == 1 ? "撤销" : "撤销 \(group.count) 项"
            let button = NSButton(title: title, target: self, action: #selector(revoke(_:)))
            button.widthAnchor.constraint(equalToConstant: 104).isActive = true
            button.tag = index
            rows.addArrangedSubview(NSStackView(views: [label, button]))
        }
        let size = rows.fittingSize
        rows.setFrameSize(size)
        let scroll = NSScrollView()
        scroll.widthAnchor.constraint(equalToConstant: 384).isActive = true
        scroll.heightAnchor.constraint(equalToConstant: min(300, size.height)).isActive = true
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.documentView = rows
        scroll.contentView.scroll(to: NSPoint(x: 0, y: rows.isFlipped ? 0 : max(0, size.height - 300)))
        return scroll
    }

    @objc private func revoke(_ sender: NSButton) {
        guard sender.window === panel, groups.indices.contains(sender.tag) else { return }
        do {
            for identity in groups[sender.tag] { try store.revoke(identity) }
            refresh()
        } catch { refresh(failed: true) }
    }

    @objc private func clear() {
        do {
            try store.revokeAll()
            refresh()
        } catch { refresh(failed: true) }
    }
}
