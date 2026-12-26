import AppKit
@preconcurrency import ApplicationServices

/// Observe only the granted process. Sampling AXFrontmost before and after a
/// press alone could miss a brief activation, sheet or visible menu tracking.
@MainActor final class DocumentMenuWatch {
    private final class Events {
        var dispatched = false
        var invalid = false
        var created: AXUIElement?

        func received(_ element: AXUIElement, name: String) {
            guard name == kAXWindowCreatedNotification, dispatched, created == nil else {
                invalid = true
                return
            }
            created = element
        }
    }
    private let events = Events()
    private let observer: AXObserver
    var created: AXUIElement? { events.created }
    init(app: AXUIElement, pid: pid_t) throws {
        var result: AXObserver?
        let status = AXObserverCreate(
            pid,
            { _, element, name, context in
                guard let context else { return }
                // The observer's source is attached exclusively to the main loop.
                Unmanaged<Events>.fromOpaque(context).takeUnretainedValue().received(element, name: name as String)
            }, &result)
        guard status == .success, let result else { throw Refusal.unsupported }
        observer = result
        try register(
            app,
            [
                kAXApplicationActivatedNotification, kAXSheetCreatedNotification, kAXMenuOpenedNotification,
                kAXWindowCreatedNotification, kAXApplicationHiddenNotification,
            ])
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(result), .commonModes)
    }
    private func register(_ element: AXUIElement, _ names: [String]) throws {
        for name in names {
            let context = Unmanaged.passUnretained(events).toOpaque()
            guard AXObserverAddNotification(observer, element, name as CFString, context) == .success
            else { throw Refusal.unsupported }
        }
    }
    func protect(window: AXUIElement, field: AXUIElement) throws {
        // A title-change notification invalidates a receipt; never read the title itself.
        try register(
            window,
            [
                kAXTitleChangedNotification, kAXWindowMovedNotification, kAXWindowResizedNotification,
                kAXWindowMiniaturizedNotification, kAXUIElementDestroyedNotification,
            ])
        try register(field, [kAXValueChangedNotification, kAXUIElementDestroyedNotification])
    }
    isolated deinit {
        CFRunLoopSourceInvalidate(AXObserverGetRunLoopSource(observer))
    }
    func check() throws {
        guard !events.invalid else { throw Refusal.stale }
    }
    func willDispatch() throws {
        try check()
        guard !events.dispatched else { throw Refusal.stale }
        events.dispatched = true
    }
}
