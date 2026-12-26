import ComputerCore

/// Add two deterministic suspension points to the real driver. All reads and
/// admitted writes still go through AX, including the final permit check.
actor Checkpoints: WindowDriver {
    private let native: AXFixtureDriver
    private var returningRead: (@Sendable () async -> Void)?
    private var pendingWrite: (@Sendable () async -> Void)?

    init(_ native: AXFixtureDriver) { self.native = native }
    func systemReady() -> Bool { AXFixtureDriver.accessibilityGranted }

    func onNextRead(_ callback: @escaping @Sendable () async -> Void) { returningRead = callback }
    func onNextWrite(_ callback: @escaping @Sendable () async -> Void) { pendingWrite = callback }

    func read(_ target: WindowTarget) async throws -> Form {
        let form = try await native.read(target)
        let hook = returningRead
        returningRead = nil
        await hook?()
        return form
    }

    func perform(_ operation: DesktopAction, expecting: Form, permit: DispatchPermit) async throws {
        let hook = pendingWrite
        pendingWrite = nil
        await hook?()
        try await native.perform(operation, expecting: expecting, permit: permit)
    }
}
