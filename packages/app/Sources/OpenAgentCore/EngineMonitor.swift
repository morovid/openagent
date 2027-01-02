import Foundation
import Observation

/// Keeps the app connected to an engine and the list of runs up to date. It uses the engine that is
/// already running, for example from the command line, and otherwise starts its own. When the engine
/// goes away, it starts a new one.
@MainActor
@Observable
public final class EngineMonitor {
    public enum State: Equatable, Sendable {
        case starting
        case connected
        /// The engine went away, and a new one is on its way.
        case reconnecting
        /// It keeps failing, so nothing happens until `start()` is called.
        case failed(String)
        case stopped
    }

    public private(set) var state = State.stopped
    /// Newest first. They stay visible while there is no connection.
    public private(set) var runs: [Run] = []
    /// A new one for each connection, and missing while there is none.
    public private(set) var client: EngineClient?

    private let home: EngineHome
    private let command: @Sendable () async throws -> EngineCommand
    private let giveUpAfter: Int
    private var process: EngineProcess?
    private var work: Task<Void, Never>?

    /// The command is asked for at each start of an engine.
    public init(
        home: EngineHome,
        giveUpAfter: Int = 5,
        command: @escaping @Sendable () async throws -> EngineCommand
    ) {
        self.home = home
        self.giveUpAfter = giveUpAfter
        self.command = command
    }

    public func start() {
        switch state {
        case .stopped, .failed: break
        case .starting, .connected, .reconnecting: return
        }
        state = .starting
        let previous = work
        work = Task {
            await previous?.value
            await stayConnected()
        }
    }

    /// Stops following, and the engine too if this app started it.
    public func stop() async {
        state = .stopped
        work?.cancel()
        await work?.value
        await process?.stop()
        process = nil
    }

    private func stayConnected() async {
        var failures = 0
        while !Task.isCancelled {
            var connectedAt: ContinuousClock.Instant?
            do {
                let client = try await connect()
                connectedAt = .now
                try await follow(client)
            } catch {
                client = nil
                if Task.isCancelled { return }
                // An engine that worked for a while and then crashed is not one that can't work.
                if let connectedAt, connectedAt.duration(to: .now) > .seconds(10) { failures = 0 }
                failures += 1
                if failures >= giveUpAfter {
                    state = .failed(error.localizedDescription)
                    return
                }
                state = .reconnecting
                try? await Task.sleep(for: .milliseconds(100 * (1 << failures)))
            }
        }
    }

    private func follow(_ client: EngineClient) async throws {
        // Asked for before the runs, so a change in between is seen again and not missed.
        let status = try await client.status()
        runs = try await client.runs()
        self.client = client
        state = .connected
        for try await event in client.events(after: status.lastEvent ?? 0) {
            switch event.body {
            // These can be many, and don't change the run.
            case .stepActivity, .browserConsole, .browserRequestFailed: continue
            default: break
            }
            update(try await client.run(event.runId))
        }
        throw EngineError("The engine closed the connection")
    }

    private func update(_ run: Run) {
        if let index = runs.firstIndex(where: { $0.id == run.id }) {
            runs[index] = run
        } else {
            runs.insert(run, at: 0)
        }
    }

    private func connect() async throws -> EngineClient {
        if let client = await runningEngine() { return client }
        try Task.checkCancellation()
        // Still there, but it doesn't answer.
        await process?.stop()
        process = nil
        let launched = try EngineProcess(try await command(), home: home)
        process = launched
        let deadline = ContinuousClock.now + .seconds(30)
        while ContinuousClock.now < deadline {
            if let client = await runningEngine() { return client }
            guard launched.isRunning else {
                throw EngineError(launched.lastWords ?? "The engine ended without a message")
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw EngineError("The engine didn't start within 30 seconds")
    }

    private func runningEngine() async -> EngineClient? {
        guard let connection = home.readConnection() else { return nil }
        let client = EngineClient(connection)
        // Another program may have got the port of an engine that was killed, so its answer counts.
        guard let status = try? await client.status(), status.pid == connection.pid else {
            return nil
        }
        return client
    }
}
