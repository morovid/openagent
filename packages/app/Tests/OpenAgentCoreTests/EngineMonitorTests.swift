import Foundation
import Testing
@testable import OpenAgentCore

/// These use the real engine, so build it first with "npm run build".
@MainActor
@Suite(.timeLimit(.minutes(1)))
struct EngineMonitorTests {
    private let engine = TestEngine()

    @Test func showsARunFromTheCommandLineLive() async throws {
        try await engine.use { monitor in
            monitor.start()
            try await wait { monitor.state == .connected }
            #expect(monitor.runs.isEmpty)

            let id = try await engine.createRun("Add search")
            try await wait { monitor.runs.first?.id == id }
            #expect(monitor.runs.first?.status == .created)
            #expect(monitor.runs.first?.request == "Add search")

            try await engine.tool("start", id)
            try await wait { monitor.runs.first?.status == .waiting }
            #expect(monitor.runs.first?.question != nil)
        }
    }

    @Test func startsANewEngineAfterACrash() async throws {
        try await engine.use { monitor in
            monitor.start()
            try await wait { monitor.state == .connected }
            let id = try await engine.createRun("Add search")
            try await engine.tool("start", id)
            try await wait { monitor.runs.first?.status == .waiting }

            let events = RunEvents(run: id)
            let crashed = try #require(monitor.client)
            let following = Task { await events.follow(crashed) }
            try await wait { events.events.contains { $0.body.isQuestion } }
            kill(pid_t(crashed.connection.pid), SIGKILL)
            await following.value

            try await wait { monitor.client.map { $0.connection != crashed.connection } ?? false }
            #expect(monitor.runs.map(\.id) == [id])
            let again = Task { await events.follow(monitor.client!) }
            try await engine.tool("stop", id)
            try await wait { events.events.last?.body == .runStopped }
            again.cancel()
            await again.value

            let numbers = events.events.map(\.seq)
            #expect(numbers == Array(1...numbers.count))
            try await wait { monitor.runs.first?.status == .stopped }
        }
    }

    @Test func usesAnEngineThatRunsAlreadyAndLeavesItRunning() async throws {
        let other = try EngineProcess(TestEngine.command, home: engine.home)
        try await wait { engine.home.readConnection() != nil }
        try await engine.use { monitor in
            monitor.start()
            try await wait { monitor.state == .connected }
            #expect(monitor.client?.connection.pid == other.id)
        }
        #expect(other.isRunning)
        await other.stop()
        #expect(engine.home.readConnection() == nil)
    }

    @Test func takesOverWhenTheOtherEngineStops() async throws {
        let other = try EngineProcess(TestEngine.command, home: engine.home)
        try await wait { engine.home.readConnection() != nil }
        try await engine.use { monitor in
            monitor.start()
            try await wait { monitor.state == .connected }
            await other.stop()
            try await wait { monitor.client.map { $0.connection.pid != other.id } ?? false }
        }
    }

    @Test func stopsItsOwnEngine() async throws {
        var connection: EngineConnection?
        try await engine.use { monitor in
            monitor.start()
            try await wait { monitor.state == .connected }
            connection = monitor.client?.connection
        }
        let pid = pid_t(try #require(connection).pid)
        #expect(kill(pid, 0) == -1)
        #expect(engine.home.readConnection() == nil)
    }

    @Test func givesUpWithTheEnginesMessageAndCanTryAgain() async throws {
        // A newer OpenAgent saved the history, for example. Here a folder is in the way.
        let history = engine.home.folder.appending(path: "runs.db")
        try FileManager.default.createDirectory(at: history, withIntermediateDirectories: true)
        try await engine.use(giveUpAfter: 2) { monitor in
            monitor.start()
            try await wait {
                if case .failed = monitor.state { true } else { false }
            }
            guard case .failed(let message) = monitor.state else { return }
            #expect(message.contains("runs.db"))

            try FileManager.default.removeItem(at: history)
            monitor.start()
            try await wait { monitor.state == .connected }
        }
    }
}

extension EventBody {
    fileprivate var isQuestion: Bool {
        if case .questionAsked = self { true } else { false }
    }
}
