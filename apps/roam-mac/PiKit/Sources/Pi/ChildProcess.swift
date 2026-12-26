// A program the app runs to its end within a deadline: the start's steps (the copy's Node, `pi-roam start`), the login
// shell that gives the Pi's environment, and the move's `ditto`. It runs in a process group of its own, so a deadline
// ends what it started too (a login profile's command the shell waits for), but nothing that left the group (Pi Roam's
// supervisor, which leads a session of its own). Past the deadline, or when its caller gives up, the group gets
// SIGTERM, and what is left of it SIGKILL 2 s later. Its output is read as it comes (a pipe never fills), at most
// `ChildProcess.outputLimit` per stream; what is read once the program exited is kept, and a descendant that still
// holds the program's output (a daemon a shell's profile starts) delays the result by a short grace at most.
//
// Also a program the app starts to outlive it (the move's relaunch: `spawn(… leading: .session)`), which it neither
// waits for nor bounds.

import Darwin
import Foundation
import Synchronization

/// How a program ended, and what it wrote.
struct ChildOutcome: Sendable {
	/// How it ended.
	let end: ChildEnd
	/// Its standard output, if asked for (`run(… keepOutput: true)`), else empty.
	let output: Data
	/// Its standard error.
	let errors: Data
	/// Its last line on standard error that is not empty, if any: found once, where `run` ran, off the caller's actor
	/// (standard error is up to `ChildProcess.outputLimit`).
	let lastErrorLine: String?

	init(end: ChildEnd, output: Data, errors: Data) {
		self.end = end
		self.output = output
		self.errors = errors
		lastErrorLine = String(decoding: errors, as: UTF8.self).split(whereSeparator: \.isNewline)
			.map { $0.trimmingCharacters(in: .whitespaces) }.last { !$0.isEmpty }
	}
}

/// How a program ended.
enum ChildEnd: Equatable, Sendable {
	/// It exited with this status.
	case exited(Int32)
	/// A signal ended it.
	case signalled(Int32)
	/// It ran past its deadline, or its caller gave up on it, and it was ended.
	case timedOut
}

/// Why a program did not start.
struct ChildStartError: Error, Equatable {
	/// The error of `posix_spawn`.
	let code: Int32
}

enum ChildProcess {
	/// The most of each stream kept: what the app reads is a line or an environment.
	static let outputLimit = 1 << 20

	/// How long the output is still read after the program exited, for what it wrote just before.
	static let grace = Duration.milliseconds(500)

	/// Runs `executable` with `arguments` to its end, at most `deadline`: in `environment` (the app's own when nil), in
	/// `directory`, with no input; its standard output read only if `keepOutput`, else to `/dev/null`.
	///
	/// Only the Mac app's start gives `computer`: it opens a socket, closed here at spawn, not at the child's end.
	/// Throws when it cannot start. Off the caller's actor (`@concurrent`): the spawn and the pipes are system calls
	/// the main actor need not wait for.
	@concurrent static func run(
		_ executable: URL, _ arguments: [String], environment: [String: String]? = nil, directory: URL? = nil,
		keepOutput: Bool = false, deadline: Duration, computer: (@Sendable () -> FileHandle?)? = nil
	) async throws -> ChildOutcome {
		let output = keepOutput ? try Collected() : nil
		let errors = try Collected()
		let pid: pid_t
		do {
			let socket = computer?()
			defer { try? socket?.close() }
			pid = try spawn(
				executable.path(percentEncoded: false), arguments, leading: .group, environment: environment,
				directory: directory, output: output?.writer, errors: errors.writer, computer: socket?.fileDescriptor)
		} catch {
			output?.abandon()
			errors.abandon()
			throw error
		}
		output?.closeWriter()
		errors.closeWriter()
		let exited = Latch<ChildEnd>()
		// One thread per program, blocked in `waitpid`: it reaps the program, also one that ended at once (a kqueue
		// registered after the end would never hear of it).
		Thread.detachNewThread {
			var status: Int32 = 0
			while waitpid(pid, &status, 0) < 0, errno == EINTR {}
			exited.set(status & 0x7f == 0 ? .exited((status >> 8) & 0xff) : .signalled(status & 0x7f))
		}
		let end: ChildEnd
		if let ended = await exited.value(within: deadline) {
			end = ended
		} else {
			// Past the deadline, or given up (the caller's task cancelled): ended in a task of its own, which no
			// cancellation cuts short (in the cancelled task, the grace's waits would return at once and spin).
			await Task.detached { await endGroup(pid, exited) }.value
			end = .timedOut
		}
		return ChildOutcome(
			end: end, output: await output?.taken(within: grace) ?? Data(), errors: await errors.taken(within: grace))
	}

	/// Ends the process group `pid` leads: SIGTERM, then 2 s for what is left of it, then SIGKILL; returns once the
	/// leader is reaped.
	private static func endGroup(_ pid: pid_t, _ exited: Latch<ChildEnd>) async {
		// The group by its leader's pid: no other group can have that id while one of its members lives.
		kill(-pid, SIGTERM)
		// The 2 s are the group's, not the leader's: a leader that exits at once leaves its members their SIGTERM's
		// handlers.
		let grace = ContinuousClock.now + .seconds(2)
		while kill(-pid, 0) == 0, ContinuousClock.now < grace { try? await Task.sleep(for: .milliseconds(20)) }
		kill(-pid, SIGKILL)
		_ = await exited.value(within: nil)
	}

	/// What a spawned program leads: a process group of its own (a step the app waits for and may end whole), or a
	/// session of its own (one that outlives the app: launchd ends what is left in an app's process group).
	enum Leading {
		case group
		case session
	}

	/// Spawns `path` with `arguments` as the leader of what `leading` says, its signals as a fresh process has them, no
	/// file of the app's open but its standard streams and the optional `computer` socket on 4.
	///
	/// No input, `output` and `errors` (each `/dev/null` when nil); in `environment` (the app's own when nil), in
	/// `directory`.
	static func spawn(
		_ path: String, _ arguments: [String], leading: Leading, environment: [String: String]? = nil,
		directory: URL? = nil, output: Int32? = nil, errors: Int32? = nil, computer: Int32? = nil
	) throws -> pid_t {
		func check(_ code: Int32) throws {
			guard code == 0 else { throw ChildStartError(code: code) }
		}
		var attributes: posix_spawnattr_t?
		try check(posix_spawnattr_init(&attributes))
		defer { posix_spawnattr_destroy(&attributes) }
		let lead =
			switch leading {
			case .group: POSIX_SPAWN_SETPGROUP
			case .session: POSIX_SPAWN_SETSID
			}
		let flags = lead | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK
		try check(posix_spawnattr_setflags(&attributes, Int16(flags)))
		if case .group = leading { try check(posix_spawnattr_setpgroup(&attributes, 0)) }
		// The app ignores SIGPIPE, which a child would inherit: every signal as it is by default, none blocked.
		var all = sigset_t()
		sigfillset(&all)
		try check(posix_spawnattr_setsigdefault(&attributes, &all))
		var none = sigset_t()
		sigemptyset(&none)
		try check(posix_spawnattr_setsigmask(&attributes, &none))
		var actions: posix_spawn_file_actions_t?
		try check(posix_spawn_file_actions_init(&actions))
		defer { posix_spawn_file_actions_destroy(&actions) }
		try check(posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0))
		var moved: [Int32] = []
		defer { for fd in moved { close(fd) } }
		for (stream, descriptor) in [(output, Int32(1)), (errors, Int32(2)), (computer, Int32(4))] {
			if var stream {
				// An action may overwrite a later one's source. Also avoid dup2(4, 4) on a CLOEXEC socket.
				if stream <= 4 {
					stream = fcntl(stream, F_DUPFD_CLOEXEC, 5)
					guard stream >= 0 else { throw ChildStartError(code: errno) }
					moved.append(stream)
				}
				try check(posix_spawn_file_actions_adddup2(&actions, stream, descriptor))
			} else if descriptor != 4 {
				try check(posix_spawn_file_actions_addopen(&actions, descriptor, "/dev/null", O_WRONLY, 0))
			}
		}
		if let directory {
			try check(posix_spawn_file_actions_addchdir(&actions, directory.path(percentEncoded: false)))
		}
		let argv = ([path] + arguments).map { strdup($0) } + [nil]
		defer { for argument in argv { free(argument) } }
		var environment = environment ?? ProcessInfo.processInfo.environment
		environment["HOOTY_COMPUTER_FD"] = computer == nil ? nil : "4"
		if computer != nil { environment["NODE_DISABLE_COMPILE_CACHE"] = "1" }
		let envp = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
		defer { for entry in envp { free(entry) } }
		var pid = pid_t()
		try check(posix_spawn(&pid, path, &actions, &attributes, argv, envp))
		return pid
	}
}

/// A pipe's data as it comes, at most `ChildProcess.outputLimit`.
private final class Collected: Sendable {
	/// The end the program writes to, until it is closed here.
	let writer: Int32
	private let reader: FileHandle
	private let data = Mutex(Data())
	private let closed = Latch<Void>()

	init() throws {
		var ends: [Int32] = [0, 0]
		guard pipe(&ends) == 0 else { throw ChildStartError(code: errno) }
		writer = ends[1]
		reader = FileHandle(fileDescriptor: ends[0], closeOnDealloc: true)
		reader.readabilityHandler = { [weak self] handle in
			let piece = handle.availableData
			self?.append(piece)
		}
	}

	/// Closes the program's end here, once it has its own: the pipe ends when the program and its descendants close
	/// theirs.
	func closeWriter() {
		close(writer)
	}

	/// The program never started: both ends go.
	func abandon() {
		closeWriter()
		reader.readabilityHandler = nil
	}

	private func append(_ piece: Data) {
		guard !piece.isEmpty else {
			reader.readabilityHandler = nil
			closed.set(())
			return
		}
		data.withLock { data in
			if data.count < ChildProcess.outputLimit {
				data.append(piece.prefix(ChildProcess.outputLimit - data.count))
			}
		}
	}

	/// What was read, once the pipe closed or after `grace`, whichever comes first; nothing is read after it.
	func taken(within grace: Duration) async -> Data {
		_ = await closed.value(within: grace)
		reader.readabilityHandler = nil
		return data.withLock { $0 }
	}
}

/// A value set once, which waiters get as it comes.
final class Latch<Value: Sendable>: Sendable {
	private struct State {
		var stored: Value?
		var waiters: [UUID: CheckedContinuation<Value?, Never>] = [:]
		/// Waits given up before they registered.
		var gaveUp: Set<UUID> = []
	}

	private let state = Mutex(State())

	/// Sets the value, once: a later one is dropped.
	func set(_ value: Value) {
		let waiting = state.withLock { state -> [CheckedContinuation<Value?, Never>] in
			guard state.stored == nil else { return [] }
			state.stored = value
			let waiting = Array(state.waiters.values)
			state.waiters = [:]
			return waiting
		}
		for waiter in waiting { waiter.resume(returning: value) }
	}

	/// The value once it is set, or nil after `limit` (none: no time limit) or when the task is cancelled.
	func value(within limit: Duration?) async -> Value? {
		guard let limit else { return await value() }
		return await withTaskGroup(of: Value?.self) { group in
			group.addTask { await self.value() }
			group.addTask {
				try? await Task.sleep(for: limit)
				return nil
			}
			let first = await group.next() ?? nil
			group.cancelAll()
			return first
		}
	}

	/// The value once it is set, or nil when the task is cancelled.
	private func value() async -> Value? {
		let id = UUID()
		return await withTaskCancellationHandler {
			await withCheckedContinuation { continuation in
				// The answer now, if there is one (the value, or nil for a wait given up); none: registered.
				let now: Value?? = state.withLock { state in
					if let stored = state.stored { return .some(stored) }
					if state.gaveUp.remove(id) != nil { return .some(nil) }
					state.waiters[id] = continuation
					return .none
				}
				if let now { continuation.resume(returning: now) }
			}
		} onCancel: {
			let waiter = state.withLock { state in
				let waiter = state.waiters.removeValue(forKey: id)
				if waiter == nil, state.stored == nil { state.gaveUp.insert(id) }
				return waiter
			}
			waiter?.resume(returning: nil)
		}
	}
}
