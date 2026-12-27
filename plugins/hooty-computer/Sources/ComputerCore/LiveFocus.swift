import AppKit
@preconcurrency import ApplicationServices
import Darwin

/// 让目标窗口在应用内部成为活动窗口，但不改变系统的前台应用、窗口顺序和鼠标位置。
///
/// 系统没有公开接口能做到这一点，这里使用 WindowServer 的非公开函数。取不到函数时一律报告失败，
/// 不退回「切到前台」的做法。它只影响已授权的那个进程，不提供全局键鼠事件。
enum LiveFocus {
    private typealias FindProcess = @convention(c) (pid_t, UnsafeMutableRawPointer) -> OSStatus
    private typealias FindPid = @convention(c) (UnsafeRawPointer, UnsafeMutablePointer<pid_t>) -> OSStatus
    private typealias PostRecord = @convention(c) (UnsafeRawPointer, UnsafeRawPointer) -> CGError
    private typealias FrontProcess = @convention(c) (UnsafeMutableRawPointer) -> CGError
    private typealias WindowOf = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
    private typealias SetLocation = @convention(c) (CGEvent, CGPoint) -> Void
    private struct Process: Equatable { var high: UInt32 = 0, low: UInt32 = 0 }

    nonisolated(unsafe) private static let skylight = dlopen(
        "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
    private static func symbol<T>(_ name: String, _ type: T.Type) -> T? {
        let everywhere = UnsafeMutableRawPointer(bitPattern: -2)
        guard let found = dlsym(skylight, name) ?? dlsym(everywhere, name) else { return nil }
        return unsafeBitCast(found, to: type)
    }
    private static let findProcess = symbol("GetProcessForPID", FindProcess.self)
    private static let findPid = symbol("GetProcessPID", FindPid.self)
    private static let postRecord = symbol("SLPSPostEventRecordTo", PostRecord.self)
    private static let frontProcess = symbol("_SLPSGetFrontProcess", FrontProcess.self)
    private static let windowOf = symbol("_AXUIElementGetWindow", WindowOf.self)
    private static let setLocation = symbol("CGEventSetWindowLocation", SetLocation.self)

    private static func process(_ pid: pid_t) -> Process? {
        var found = Process()
        guard let findProcess, findProcess(pid, &found) == noErr else { return nil }
        return found
    }
    /// 直接问 WindowServer，不受目标应用自己的「活动」状态影响。
    static func isFront(_ pid: pid_t) -> Bool {
        var front = Process()
        guard let frontProcess, frontProcess(&front) == .success else {
            return NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
        }
        return process(pid) == front
    }
    static var front: pid_t? {
        var process = Process()
        var pid: pid_t = 0
        guard let frontProcess, frontProcess(&process) == .success, let findPid, findPid(&process, &pid) == noErr
        else { return NSWorkspace.shared.frontmostApplication?.processIdentifier }
        return pid
    }
    static func window(of el: AXUIElement) -> CGWindowID? {
        var id: CGWindowID = 0
        guard let windowOf, windowOf(el, &id) == .success, id != 0 else { return nil }
        return id
    }
    static func bounds(_ id: CGWindowID) -> CGRect? {
        guard let rows = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]],
            let row = rows.first(where: { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == id }),
            let raw = row[kCGWindowBounds as String] as? NSDictionary
        else { return nil }
        return CGRect(dictionaryRepresentation: raw)
    }
    private static func post(_ pid: pid_t, _ window: CGWindowID, _ fill: (inout [UInt8]) -> Void) -> Bool {
        guard var target = process(pid), let postRecord else { return false }
        var record = [UInt8](repeating: 0, count: 0xF8)
        record[0x04] = 0xF8
        fill(&record)
        withUnsafeBytes(of: window.littleEndian) { bytes in
            for (offset, byte) in bytes.enumerated() { record[0x3C + offset] = byte }
        }
        return postRecord(&target, record) == .success
    }
    static func setActive(_ on: Bool, _ pid: pid_t, window: CGWindowID?) -> Bool {
        post(pid, window ?? 0) {
            $0[0x08] = 0x0D
            $0[0x8A] = on ? 1 : 2
        }
    }
    static func makeKey(_ pid: pid_t, window: CGWindowID) -> Bool {
        for kind: UInt8 in [1, 2] {
            let sent = post(pid, window) {
                $0[0x08] = kind
                $0[0x3A] = 0x10
                for index in 0x20..<0x30 { $0[index] = 0xFF }
            }
            guard sent else { return false }
        }
        return true
    }
    /// 事件只进入指定进程的指定窗口，不移动真实指针。
    static func pointer(_ kind: CGEventType, at screen: CGPoint, window: CGWindowID, count: Int) -> CGEvent? {
        guard let frame = bounds(window), let setLocation else { return nil }
        let local = CGPoint(x: screen.x - frame.minX, y: screen.y - frame.minY)
        let type: NSEvent.EventType = kind == .leftMouseDown ? .leftMouseDown : .leftMouseUp
        guard
            let event = NSEvent.mouseEvent(
                with: type, location: CGPoint(x: local.x, y: frame.height - local.y), modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(window), context: nil,
                eventNumber: 0, clickCount: count, pressure: 1)?.cgEvent
        else { return nil }
        event.location = screen
        event.setIntegerValueField(.mouseEventClickState, value: Int64(count))
        address(event, to: window, at: local, setLocation)
        return event
    }
    static func wheel(at screen: CGPoint, window: CGWindowID, x: Int32, y: Int32) -> CGEvent? {
        guard let frame = bounds(window), let setLocation,
            let event = CGEvent(
                scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: y, wheel2: x, wheel3: 0)
        else { return nil }
        event.location = screen
        address(event, to: window, at: CGPoint(x: screen.x - frame.minX, y: screen.y - frame.minY), setLocation)
        return event
    }
    private static func address(
        _ event: CGEvent, to window: CGWindowID, at local: CGPoint, _ setLocation: SetLocation
    ) {
        event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window))
        event.setIntegerValueField(
            .mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window))
        setLocation(event, local)
    }
}

/// 有的应用执行命令时会自己跳到前台，例如备忘录新建条目。守在旁边，一跳出来就把前台还给你原来的应用。
/// 你自己点击或用 Command-Tab 切过去的不管。
final class LiveFrontGuard: Sendable {
    private let task: Task<Void, Never>
    init(_ pid: pid_t) {
        task = Task.detached(priority: .userInitiated) {
            var mine = LiveFocus.front
            while !Task.isCancelled {
                let now = LiveFocus.front
                if now == pid, let back = mine, back != pid {
                    if Self.chosenByPerson(
                        click: CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDown),
                        modifier: CGEventSource.secondsSinceLastEventType(
                            .hidSystemState, eventType: .flagsChanged),
                        flags: CGEventSource.flagsState(.hidSystemState))
                    {
                        return
                    }
                    let app = AXUIElementCreateApplication(back)
                    _ = AXUIElementSetMessagingTimeout(app, 0.5)
                    _ = AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
                } else if let now {
                    mine = now
                }
                try? await Task.sleep(for: .milliseconds(8))
            }
        }
    }
    static func chosenByPerson(click: Double, modifier: Double, flags: CGEventFlags) -> Bool {
        click < 0.4 || modifier < 0.4 || flags.contains(.maskCommand)
    }
    /// 应用可能在命令返回后才跳出来，所以多守一会儿。
    func finish() {
        Task.detached { [task] in
            try? await Task.sleep(for: .milliseconds(1200))
            task.cancel()
        }
    }
}

/// 读取顺序：先读看得见的控件，屏幕外的只在额度有余时补上，最后恢复成界面原来的先后关系。
struct LiveOrder {
    private var children: [Int: [(order: Int, index: Int)]] = [:]
    mutating func add(_ index: Int, parent: Int, order: Int) {
        children[parent, default: []].append((order, index))
    }
    func preorder() -> [Int] {
        var out: [Int] = []
        var stack = [-1]
        while let next = stack.popLast() {
            if next >= 0 { out.append(next) }
            stack += (children[next] ?? []).sorted { $0.order > $1.order }.map(\.index)
        }
        return out
    }
}
