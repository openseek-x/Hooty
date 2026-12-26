import AppKit
import ComputerCore

@MainActor enum RealSuite {
    static func run() async throws -> Bool {
        let base = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/ComputerFixture.app")
        guard Bundle(url: base)?.bundleIdentifier == Scope.fixtureID else { throw Refusal.outOfScope }
        // Each check gets a fresh, separately launched fixture with deterministic contents.
        do {
            _ = try await exercise(base, protected: true)
            ManualAcceptance.record("secure_field_refused_before_value")
        } catch {
            ManualAcceptance.record("secure_check_failed")
            // Keep the remaining tests independent of how AX labels a secure field.
        }
        return try await exercise(base, protected: false)
    }

    private static func exercise(_ url: URL, protected: Bool) async throws -> Bool {
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.createsNewApplicationInstance = true
        if protected { config.arguments = ["--protected"] }
        let process = try await NSWorkspace.shared.openApplication(at: url, configuration: config)
        guard process.bundleIdentifier == Scope.fixtureID,
            process.bundleURL?.standardizedFileURL.path == url.standardizedFileURL.path,
            let started = process.launchDate
        else { throw LabProblem.invalidFixture }
        defer { if !process.isTerminated { process.terminate() } }
        func window(_ id: String) -> WindowTarget {
            .init(bundleID: Scope.fixtureID, pid: process.processIdentifier, launchedAt: started, windowID: id)
        }
        let a = window("draft-a")
        let b = window("draft-b")
        let writer = try AXFixtureDriver(target: a, fixtureURL: url)
        let decoy = try AXFixtureDriver(target: b, fixtureURL: url)
        let driver = Checkpoints(writer)
        let host = DesktopHost(driver: driver)
        try await host.allowApp(a)
        let run = try await host.begin(a)
        var ready = false
        for _ in 0..<30 {
            if let before = try? await decoy.read(b), before.text == "untouched-draft-b" {
                ready = true
                break
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        guard ready else { throw Refusal.unavailable }
        if protected {
            do {
                _ = try await host.observe(run)
                throw LabProblem.secureCheck
            } catch Refusal.sensitiveField {
                await host.stop(run)
                return true
            }
        }

        // Revoke after the real AX read returns but before its reply reaches the host.
        await driver.onNextRead { await host.stop(run) }
        do {
            _ = try await host.observe(run)
            throw LabProblem.lateRead
        } catch Refusal.stopped {
            ManualAcceptance.record("late_ax_read_discarded")
        }

        let writing = try await host.begin(a)
        let witness = Witness()
        defer { witness.close() }
        try await witness.show { Task { await host.stop(writing) } }
        var expected = "untouched-draft-a"
        var latencies = [Int]()
        ManualAcceptance.record("monitoring")
        for round in 1...20 {
            try witness.check()
            let start = ContinuousClock.now
            let snapshot = try await host.observe(writing)
            guard snapshot.text == expected else { throw Refusal.stale }
            expected = "中文测试 🦉 \(round)"
            let outcome = try await host.replace(expected, snapshot: snapshot.id, run: writing)
            guard outcome == .sent(.matched), try await decoy.read(b).text == "untouched-draft-b" else {
                throw LabProblem.wrongValue
            }
            let span = (ContinuousClock.now - start).components
            latencies.append(Int(span.seconds * 1000 + span.attoseconds / 1_000_000_000_000_000))
            try await Task.sleep(for: .milliseconds(50))
        }
        let stable = try witness.finishSampling()
        latencies.sort()
        ManualAcceptance.record(
            "20_matched_decoy_intact_focus_ok_clipboard_ok_mouse_\(stable ? "stable" : "moved") p50_ms=\(latencies[9]) p95_ms=\(latencies[18])"
        )

        // The real button stops this run. If the person doesn't click, cancel
        // automatically but do not count this check as passed.
        let pending = try await host.observe(writing)
        await driver.onNextWrite {
            await witness.waitForTakeover()
            await host.stop(writing)
        }
        ManualAcceptance.record("waiting_for_takeover")
        do {
            _ = try await host.replace("blocked-before-dispatch", snapshot: pending.id, run: writing)
            throw LabProblem.unexpectedWrite
        } catch Refusal.stopped {
            try witness.assertClicked()
            ManualAcceptance.record("manual_takeover_blocked_pending_write")
        }
        return stable
    }
}
