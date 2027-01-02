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

/// An engine with a folder of its own, built from this repository.
@MainActor
private final class TestEngine {
    let home = EngineHome(
        folder: FileManager.default.temporaryDirectory
            .appending(path: "openagent-\(UUID().uuidString)", directoryHint: .isDirectory)
    )

    static let command = EngineCommand(
        program: URL(filePath: "/usr/bin/env"),
        arguments: [
            "node",
            URL(filePath: #filePath).appending(path: "../../../../engine/dist/cli.js")
                .standardizedFileURL.path(percentEncoded: false),
        ],
        environment: ProcessInfo.processInfo.environment
    )

    deinit {
        try? FileManager.default.removeItem(at: home.folder)
    }

    func use(
        giveUpAfter: Int = 5,
        _ test: @MainActor (EngineMonitor) async throws -> Void
    ) async throws {
        let command = Self.command
        let monitor = EngineMonitor(home: home, giveUpAfter: giveUpAfter) { command }
        do {
            try await test(monitor)
        } catch {
            await monitor.stop()
            throw error
        }
        await monitor.stop()
    }

    func createRun(_ request: String) async throws -> String {
        let line = try await tool("create", "/work/notes", request, "--mode", "change")
        return String(try #require(line.split(separator: " ").first))
    }

    /// Runs the command-line tool and returns what it prints.
    @discardableResult
    func tool(_ arguments: String...) async throws -> String {
        let process = Process()
        let output = Pipe()
        process.executableURL = Self.command.program
        process.arguments = Self.command.arguments + arguments
        process.environment = Self.command.environment
            .merging(["OPENAGENT_HOME": home.folder.path(percentEncoded: false)]) { $1 }
        process.standardOutput = output
        try process.run()
        while process.isRunning { try await Task.sleep(for: .milliseconds(20)) }
        #expect(process.terminationStatus == 0)
        return String(decoding: try output.fileHandleForReading.readToEnd() ?? Data(), as: UTF8.self)
    }
}

/// Waits for something that happens soon. The suite's time limit ends a wait for what never comes.
@MainActor
private func wait(_ condition: @MainActor () -> Bool) async throws {
    while !condition() { try await Task.sleep(for: .milliseconds(20)) }
}
