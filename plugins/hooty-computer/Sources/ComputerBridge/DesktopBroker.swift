import AppKit
import ComputerCore

/// This entry point has no test profile, approval verb, arbitrary target,
/// Web endpoint or model-supplied native handle. A signed host may enumerate
/// metadata, or authorize and connect *one* freshly resolved installation.
@MainActor enum DesktopBroker {
    private struct Catalog: Encodable {
        struct Member: Encodable { let identity, name: String }
        let status = "catalog"
        let entries: [Member]
    }
    private struct Inventory: Encodable {
        let status = "listed"
        let windows: [Surface.Window]
    }
    static func start(_ args: [String]) async throws {
        let trust = try DesktopTrust.inspect()
        try PilotChannel.checkBundle()
        if args.isEmpty {
            #if HOOTY_LOCAL_PREVIEW && HOOTY_DOCUMENT_AUDIT
                throw Refusal.outOfScope
            #else
                guard getppid() == 1, NativePermission.unlocked() else { throw Refusal.outOfScope }
                GrantManager(store: GrantStore()).show()
                return
            #endif
        }
        if args == ["--witness"] {
            try DesktopWitness.run(trust)
            return
        }
        guard args.count == 3, let id = UUID(uuidString: args[1]), id.uuidString == args[1],
            let peer = pid_t(args[2]), peer > 1
        else { throw Refusal.outOfScope }
        if args[0] == "--desktop-relay" {
            let fd = try DesktopWitness.relay(id: id, witness: peer)
            defer { close(fd) }
            try await PilotChannel.relay(witness: fd)
            return
        }
        guard args[0] == "--desktop" else { throw Refusal.outOfScope }
        NSApplication.shared.setActivationPolicy(.prohibited)
        try PilotChannel.attach(id: id, relay: peer)
        Task { @MainActor in
            do { try await serve(trust) } catch {
                // EOF is terminal. Never send raw errors or retry.
            }
            NSApp.terminate(nil)
        }
        NSApp.run()
    }
    private static func reply(_ object: some Encodable) throws {
        var frame = try JSONEncoder().encode(object)
        guard frame.count <= 8192 else { throw Refusal.unsupported }
        frame.append(10)
        try FileHandle.standardOutput.write(contentsOf: frame)
    }
    private static func status(_ value: String) throws { try reply(["status": value]) }
    private static func read() async -> [String: String]? {
        await Task.detached { SurfaceBroker.receive(timeout: 5000) }.value
    }
    private static func serve(_ trust: DesktopTrust) async throws {
        guard let first = await read(), let intent = first["intent"].flatMap(MacInterface.Intent.init(rawValue:)),
            first["op"] == "discover", Set(first.keys).isSubset(of: ["op", "intent", "owner", "query"]),
            let owner = first["owner"], owner.utf8.count == 64,
            owner.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { return try status("outOfScope") }
        guard NativePermission.unlocked() else { return try status("locked") }
        let items: [MacInterface]
        do { items = try MacInterface.discover(for: intent, query: first["query"]) } catch MacCatalog.Failure
            .ambiguous
        { return try status("ambiguous") } catch { return try status("outOfScope") }
        guard PilotApp.connected(), NativePermission.unlocked() else { return }
        try reply(Catalog(entries: items.map { .init(identity: $0.identity, name: $0.name) }))
        // A metadata-only caller closes the channel here. Require a single
        // exact-name lookup on the execution channel. Never attach by digest alone.
        guard let auth = await read() else { return }
        guard items.count == 1, let pin = items.first, first["query"] == pin.name,
            auth.count == 3, auth["op"] == "authorize", auth["slot"] == pin.identity, let reason = auth["reason"]
        else { return try status("outOfScope") }
        #if HOOTY_LOCAL_PREVIEW && HOOTY_DOCUMENT_AUDIT
            let document: BoundDocument
            do { document = try AuditGuard.check(pin, reason: reason) } catch let failure as AuditGuard.Block {
                return try status(failure.rawValue)
            } catch { return try status("outOfScope") }
        #elseif HOOTY_LOCAL_PREVIEW && HOOTY_DOCUMENT_TRIAL
            guard let document = try? FillGuard.check(pin, reason: reason) else { return try status("outOfScope") }
        #endif
        let authority = try DesktopPermission(pin: pin, host: trust.digest, owner: owner)
        let decision = await authority.authorize(reason)
        #if HOOTY_LOCAL_PREVIEW && HOOTY_DOCUMENT_AUDIT
            if decision == "outOfScope" { return try status("auditAuthority") }
        #endif
        try status(decision)
        guard decision == "granted" else { return }
        guard let next = await read(), next.count == 2, next["slot"] == pin.identity,
            let operation = next["op"], operation == "connect" || operation == "inspect"
        else {
            return try status("outOfScope")
        }
        #if !HOOTY_LOCAL_PREVIEW
            guard operation == "connect" else { return try status("outOfScope") }
            try await operate(pin, authority)
        #else
            let app = UserApplication(pin: pin, permitted: authority.require)
            #if HOOTY_LOCAL_PREVIEW && HOOTY_DOCUMENT_AUDIT
                guard operation == "inspect" else { return try status("outOfScope") }
                do {
                    let windows = try await AuditGuard.inspect(app, authority, document: document)
                    return try reply(Inventory(windows: windows))
                } catch let gate as DocumentGate { return try status(gate.rawValue) } catch Refusal.outOfScope {
                    return try status("auditAttachment")
                } catch Refusal.unsupported { return try status("windowBlocked") } catch Refusal.unavailable {
                    return try status("windowsUnavailable")
                } catch Refusal.stale { return try status("instanceUnavailable") } catch let reason as Refusal {
                    return try status(String(describing: reason))
                } catch {
                    return try status("windowsUnavailable")
                }
            #else
                let driver: AXSurface
                do {
                    #if HOOTY_LOCAL_PREVIEW && HOOTY_DOCUMENT_TRIAL
                        guard operation == "connect" else { return try status("outOfScope") }
                        driver = try await FillGuard.attach(app, authority, document: document)
                    #else
                        try await app.connect(allowLaunch: operation == "connect")
                        if operation == "inspect" {
                            // Explicitly narrower than connect: no launch, editor tree,
                            // action callbacks, command loop, or second request.
                            let listing = try AXSurface(verify: app.requireInstance)
                            defer { listing.stop() }
                            let windows: [Surface.Window]
                            do { windows = try listing.list() } catch Refusal.unsupported {
                                return try status("windowBlocked")
                            } catch Refusal.unavailable { return try status("windowsUnavailable") } catch Refusal
                                .stale
                            {
                                return try status("windowsUnavailable")
                            }
                            try authority.require()
                            return try reply(Inventory(windows: windows))
                        }
                        driver = try AXSurface(
                            verify: app.requireInstance,
                            review: { change in
                                try await authority.review(change)
                            },
                            menuReview: { command in
                                try await authority.confirm(ChangeReview(name: pin.name, command: command))
                            },
                            effectReview: { effect in
                                try await authority.confirm(ChangeReview(name: pin.name, effect: effect))
                            })
                    #endif
                } catch Refusal.stale {
                    return try status("instanceUnavailable")
                } catch Refusal.unavailable {
                    return try status("windowsUnavailable")
                } catch let reason as Refusal { return try status(String(describing: reason)) } catch {
                    return try status("unknown")
                }
                try status("connected")
                try await SurfaceWire.serve(driver)
            #endif
        #endif
    }
    #if !HOOTY_LOCAL_PREVIEW
        /// 应用授权在这条连接存续期间有效；每一步仍重新核对权限、签名和进程身份。
        private static func operate(_ pin: MacInterface, _ authority: DesktopPermission) async throws {
            func attach() async throws -> (UserApplication, LiveSurface) {
                let app = UserApplication(pin: pin, mayBeActive: true, permitted: authority.require)
                try await app.connect()
                let surface = try LiveSurface(
                    verify: app.requireInstance,
                    review: { step in
                        try await authority.confirm(ChangeReview(name: pin.name, action: step), for: .seconds(90))
                    })
                // 刚启动的应用要过一会儿才有窗口；没有窗口也允许继续，可以用菜单新建。
                for attempt in 0..<20 {
                    if let windows = try? surface.list(), !windows.isEmpty { break }
                    if attempt == 4 { try? await app.reopen() }
                    try authority.require()
                    try await Task.sleep(for: .milliseconds(150))
                }
                return (app, surface)
            }
            var current: (app: UserApplication, surface: LiveSurface)
            do { current = try await attach() } catch let refusal as Refusal {
                return try status(refusal == .stale ? "instanceUnavailable" : String(describing: refusal))
            } catch { return try status("unknown") }
            try status("connected")
            try await LiveWire.serve {
                if !current.app.running {
                    current.surface.stop()
                    current = try await attach()
                }
                return current.surface
            }
            current.surface.stop()
        }
    #endif
}
