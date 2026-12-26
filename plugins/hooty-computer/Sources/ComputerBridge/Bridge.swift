import AppKit
import ComputerCore

// A real AppKit target, with no visible windows, AX client, network or file access.
// Only for the private demo. The parent owns application grants and the review UI.
@MainActor private final class Document {
    let target: WindowTarget
    let window: NSWindow
    let body: NSTextField
    let button: ReceiptButton
    let managed: Bool
    let panel: InteractionPanel?
    var count: Int { button.receipt }

    init(name: String, text: String, count: Int, managed: Bool = false) throws {
        self.managed = managed
        target = WindowTarget(bundleID: Scope.fixtureID, pid: getpid(), launchedAt: Date(), windowID: name)
        try Scope.check(target)
        guard count >= 0, count < Int.max, text.utf8.count <= 16384, !text.utf8.contains(0) else {
            throw Refusal.invalidText
        }
        NSApplication.shared.setActivationPolicy(.prohibited)
        window = NSWindow(
            contentRect: NSMakeRect(0, 0, 400, managed ? 222 : 120),
            styleMask: managed ? [.titled, .resizable] : [.titled],
            backing: .buffered, defer: true)
        window.setAccessibilityIdentifier(name)
        body = NSTextField(string: text)
        body.setAccessibilityIdentifier("body-" + name)
        window.contentView?.addSubview(body)
        panel = managed ? InteractionPanel(windowID: name) : nil
        if let panel {
            window.contentView?.addSubview(panel)
            body.frame = NSMakeRect(16, 44, 348, 25)
        }
        button = ReceiptButton(windowID: name, count: count)
        window.contentView?.addSubview(button)
        let legend = NSStackView(views: [NSTextField(labelWithString: "离线测试")])
        legend.frame = NSMakeRect(245, 14, 94, 20)
        window.contentView?.addSubview(legend)
    }

    func preview() throws -> WindowFrame {
        guard managed, let panel, let root = window.contentView, !window.isVisible else {
            throw Refusal.unsupported
        }
        root.layoutSubtreeIfNeeded()
        // AppKit can materialize internal label cells lazily on first layout.
        if let rep = root.bitmapImageRepForCachingDisplay(in: root.bounds) {
            root.cacheDisplay(in: root.bounds, to: rep)
        }
        return try FixtureSurface(window: window, body: body, panel: panel, button: button).preview()
    }
    func info() throws -> NativeWindow {
        let name = window.accessibilityIdentifier()
        guard name == target.windowID else { throw Refusal.stale }
        return try NativeWindow(
            target: name, size: window.frame.size, minimized: window.isMiniaturized,
            resizable: managed && window.styleMask.contains(.resizable))
    }
    func form(_ selected: WindowTarget) throws -> Form {
        guard let content = window.contentView else { throw Refusal.stale }
        let tree = try NativeTree.scan(
            content, same: { $0 === $1 },
            inspect: { view in
                guard view.window === window else { throw Refusal.outOfScope }
                if view === content { return NativeTree.Metadata("AXWindow") }
                if view is NSSecureTextField { throw Refusal.sensitiveField }
                // Hidden views in a prohibited app report AXUnknown. Classify only the
                // in-process controls we own, never substitute this for external AX.
                let role: String
                switch view {
                case let field as NSTextField: role = field.isEditable ? "AXTextField" : "AXStaticText"
                case is InteractionPanel: role = "AXGroup"
                case is NSScrollView: role = "AXScrollArea"
                case is PageScroller: role = "AXScrollBar"
                case is NSButton:
                    if view === panel?.normal || view === panel?.priority {
                        role = "AXRadioButton"
                    } else if view === panel?.flag {
                        role = "AXCheckBox"
                    } else {
                        role = "AXButton"
                    }
                case is NSStackView: role = "AXGroup"
                default: throw Refusal.unsupported
                }
                return NativeTree.Metadata(
                    role, identifier: view.accessibilityIdentifier(), enabled: (view as? NSControl)?.isEnabled)
            },
            children: { view, limit in
                // The scroll view contains only our noninteractive drawing surface.
                if view is NSScrollView { return [] }
                guard view.subviews.count <= limit else { throw Refusal.unsupported }
                return view.subviews
            }, bind: { try NativeTree.fixtureBinding($0, $1, window: target.windowID, paired: true) })
        guard tree.bindings[.body] === body, tree.bindings[.submit] === button else { throw Refusal.stale }
        if let panel {
            guard tree.bindings[.normal] === panel.normal, tree.bindings[.priority] === panel.priority,
                tree.bindings[.flag] === panel.flag, tree.bindings[.pages] === panel.pages
            else { throw Refusal.stale }
        }
        let field = "body-" + target.windowID
        guard selected == target, !window.isVisible, body.window === window, button.window === window,
            button.isEnabled, button.accessibilityIdentifier() == "submit-" + target.windowID,
            window.accessibilityIdentifier() == target.windowID, body.accessibilityIdentifier() == field,
            let value = body.accessibilityValue()
        else { throw Refusal.stale }
        return Form(
            target: target, documentID: target.windowID, fieldID: field, text: value,
            submission: Submission(recipient: "offline-inbox", receipt: count), tree: tree.nodes,
            window: try info(), interaction: try panel?.state())
    }

    func apply(_ operation: DesktopAction, _ expected: Form, _ permit: DispatchPermit) throws {
        guard try form(target) == expected else { throw Refusal.stale }
        guard permit.claim() else { throw Refusal.stopped }
        switch operation {
        case .interact(let action):
            guard let panel else { throw Refusal.unsupported }
            try panel.act(action)
        case .resize(let preset):
            var frame = window.frame
            frame.size.width = CGFloat(preset.width)
            window.setFrame(frame, display: false, animate: false)
        case .replaceText(let text): body.stringValue = text
        case .submit: button.performClick(nil)
        }
    }
}

private actor LocalDriver: WindowDriver {
    let document: Document
    init(_ document: Document) { self.document = document }
    func systemReady() -> Bool { true }  // Self-owned controls only.
    func read(_ target: WindowTarget) async throws -> Form { try await document.form(target) }
    func perform(_ operation: DesktopAction, expecting expected: Form, permit: DispatchPermit) async throws {
        try await document.apply(operation, expected, permit)
    }
}

private struct Input: Decodable {
    let op: String
    let target: String?
    let text: String?
    let count: Int?
    let id: UUID?
    let approve: Bool?
    let mode: String?
    let preset: String?
    let choice: String?
    let direction: String?
    let checked: Bool?
}
private struct Reply: Encodable {
    var status: String
    var id: UUID?
    var text: String?
    var count: Int?
    var windows: [String]?
    var controls: [String]?
    var tree: [NativeNode]?
    var window: NativeWindow?
    var inventory: [NativeWindow]?
    var interaction: InteractionState?
    var frame: WindowFrame?
}

@MainActor private final class Bridge {
    var pilot = false
    var current: (DesktopHost, Run)?
    var documents: [String: Document] = [:]
    var external: PilotApp?
    var activeMode: String?
    var windows: [String] = []
    func bind(_ document: Document) async throws {
        let host = DesktopHost(driver: LocalDriver(document))
        try await host.allowApp(document.target)
        current = (host, try await host.begin(document.target))
    }
    private func readFrame(_ form: Form) async throws -> WindowFrame {
        if let external, activeMode == "ax" { return try await external.frame(form) }
        guard activeMode == "rehearsal", let doc = documents[form.target.windowID] else { throw Refusal.stopped }
        return try doc.preview()
    }
    func handle(_ request: Input) async throws -> Reply {
        if request.op == "preflight", current == nil {
            // Non-prompting status of this process ONLY. Never creates an AXUIElement.
            let status = NativePreflight.check(
                systemReady: AXFixtureDriver.accessibilityGranted, nativeHost: pilot)
            return Reply(status: status.rawValue)
        }
        if pilot, request.op == "attach" || request.op == "windows" {
            guard let mode = request.mode, ["ax", "rehearsal"].contains(mode),
                activeMode == nil || activeMode == mode
            else { throw Refusal.outOfScope }
            if request.op == "attach" {
                guard let name = request.target, ["draft-a", "draft-b"].contains(name) else {
                    throw Refusal.outOfScope
                }
            }
            if let (host, run) = current {
                await host.stop(run)
                current = nil
            }
            let inventory: [NativeWindow]
            if mode == "ax" {
                if external == nil {
                    let app = PilotApp()
                    do { try await app.open() } catch {
                        app.close()
                        throw error
                    }
                    external = app
                }
                guard let external else { throw Refusal.stopped }
                inventory = try await external.inventory()
            } else {
                if documents.isEmpty {
                    for id in ["draft-a", "draft-b"] {
                        documents[id] = try Document(name: id, text: "", count: 0, managed: true)
                    }
                }
                inventory = try NativeWindow.inventory(
                    documents.values.map { try $0.info() }, allowed: ["draft-a", "draft-b"])
            }
            activeMode = mode
            windows = inventory.map(\.target)
            if request.op == "windows" { return Reply(status: "listed", windows: windows, inventory: inventory) }
            guard let name = request.target, let info = inventory.first(where: { $0.target == name }),
                !info.minimized
            else { throw Refusal.stale }
            if let external {
                let (host, run, ids) = try await external.bind(name)
                guard ids == windows else { throw Refusal.stale }
                current = (host, run)
            } else {
                guard let document = documents[name] else { throw Refusal.stale }
                try await bind(document)
            }
            return Reply(status: "ready", windows: windows)
        }
        if request.op == "start", !pilot, current == nil, let name = request.target,
            let text = request.text, let count = request.count
        {
            let document = try Document(name: name, text: text, count: count)
            guard try document.form(document.target).text.utf8.elementsEqual(text.utf8) else {
                throw Refusal.stale
            }
            try await bind(document)
            return Reply(status: "ready")
        }
        guard let (host, run) = current else { throw Refusal.stopped }
        if request.op == "observe" {
            let view = try await host.observe(run)
            guard let receipt = view.receipt else { throw Refusal.unsupported }
            return Reply(
                status: "observed", id: view.id, text: view.text, count: receipt, windows: pilot ? windows : nil,
                controls: view.tree.compactMap { $0.ref?.rawValue }.sorted(), tree: view.tree, window: view.window,
                interaction: view.interaction)
        }
        guard let id = request.id else { throw Refusal.stale }
        if request.op == "capture" {
            guard pilot, PilotApp.connected() else { throw Refusal.stopped }
            let frame = try await host.capture(snapshot: id, run: run) { [self] form in
                try await self.readFrame(form)
            }
            guard PilotApp.connected() else { throw Refusal.stopped }
            return Reply(status: "captured", frame: frame)
        }
        let result: Outcome
        switch request.op {
        case "select", "check", "scroll":
            guard pilot else { throw Refusal.unsupported }
            let action: Interaction
            switch request.op {
            case "select":
                guard let raw = request.choice, let choice = Interaction.Choice(rawValue: raw) else {
                    throw Refusal.unsupported
                }
                action = .select(choice)
            case "check":
                guard let checked = request.checked else { throw Refusal.unsupported }
                action = .setChecked(checked)
            default:
                guard let raw = request.direction, let direction = Interaction.Direction(rawValue: raw) else {
                    throw Refusal.unsupported
                }
                action = .scroll(direction)
            }
            result = try await host.interact(action, snapshot: id, run: run)
        case "resize":
            guard pilot, let raw = request.preset, let preset = WindowPreset(rawValue: raw) else {
                throw Refusal.unsupported
            }
            result = try await host.resize(preset, snapshot: id, run: run)
        case "review":
            let preview = try await host.requestSubmission(snapshot: id, run: run)
            return Reply(status: "pending", id: preview.id, text: preview.body)
        case "decide":
            guard let approve = request.approve else { throw Refusal.unsupported }
            result = try await host.decide(id, approve: approve, run: run)
        case "replace":
            guard let text = request.text else { throw Refusal.invalidText }
            result = try await host.replace(text, snapshot: id, run: run)
        default: throw Refusal.unsupported
        }
        switch result {
        case .declined: return Reply(status: "declined")
        case .sent(.matched):
            let verified = try await host.observe(run)
            return Reply(
                status: "verified", text: verified.text, count: verified.receipt,
                window: request.op == "resize" ? verified.window : nil, interaction: verified.interaction)
        default: return Reply(status: "unknown")
        }
    }
}

// Single outstanding line, private inherited pipes. No arbitrary command dispatch.
@main struct ComputerBridge {
    @MainActor static func main() async throws {
        let bridge = Bridge()
        signal(SIGPIPE, SIG_IGN)
        let args = Array(CommandLine.arguments.dropFirst())
        // A desktop helper must never fall back to a pilot, raw CLI or
        // synthetic profile on malformed input or failed authentication.
        if PilotChannel.desktop {
            do { try await DesktopBroker.start(args) } catch { exit(77) }
            return
        }
        do {
            if args.isEmpty, Bundle.main.bundleIdentifier == PilotChannel.bundleID {
                if !PilotChannel.native { try showPilotPermission() }
                return
            }
            if args == ["--surface-smoke"], !PilotChannel.apps, !PilotChannel.native {
                // Standalone offline regression only. No access to existing windows,
                // no AX client, and no pixel or content output from this command.
                let pipe = FixturePipe()
                defer { pipe.close() }
                let url = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/ComputerFixture.app")
                _ = try await pipe.launch(url)
                for id in ["draft-a", "draft-b"] {
                    let frame = try await pipe.capture(id)
                    try WindowFrame.validate(frame.boxes, size: CGSize(width: frame.width, height: frame.height))
                    guard let rep = NSBitmapImageRep(data: frame.png), rep.pixelsWide == frame.width,
                        rep.pixelsHigh == frame.height
                    else { throw Refusal.stale }
                }
                print("Two private fixture surfaces: PNG dimensions and six bindings verified.")
                return
            }
            if args == ["--relay"] {
                try await PilotChannel.relay()
                return
            }
            if args.count == 3, args[0] == "--pilot", let id = UUID(uuidString: args[1]),
                let relay = Int32(args[2])
            {
                NSApplication.shared.setActivationPolicy(.prohibited)
                if PilotChannel.access {
                    try PilotChannel.attach(id: id, relay: relay)
                    // Keep the AppKit lifecycle running for panel events and
                    // the authenticated connect after the window closes.
                    Task { @MainActor in
                        do { try await SurfaceBroker.serve() } catch {
                            FileHandle.standardError.write(Data("access broker ended\n".utf8))
                        }
                        NSApp.terminate(nil)
                    }
                    NSApp.run()
                    return
                }
                NSApplication.shared.finishLaunching()
                try PilotChannel.attach(id: id, relay: relay)
                if PilotChannel.native {
                    try await SurfaceBroker.serve()
                    return
                }
                if PilotChannel.apps {
                    try await ApplicationBridge().serve()
                    return
                }
                bridge.pilot = true
            } else if !args.isEmpty || Bundle.main.bundleIdentifier == PilotChannel.bundleID {
                return
            }
        } catch {
            FileHandle.standardError.write(Data("pilot failed: \(error)\n".utf8))
            return
        }
        defer { bridge.external?.close() }
        while let line = await Task.detached(operation: { readLine() }).value, line.utf8.count <= 110000 {
            let reply: Reply
            do {
                reply = try await bridge.handle(JSONDecoder().decode(Input.self, from: Data(line.utf8)))
            } catch let error as Refusal { reply = Reply(status: String(describing: error)) } catch {
                reply = Reply(status: "invalid")
            }
            var data = try JSONEncoder().encode(reply)
            data.append(10)
            try FileHandle.standardOutput.write(contentsOf: data)
        }
    }
}
