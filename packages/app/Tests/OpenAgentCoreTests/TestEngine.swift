import Foundation
import Testing
@testable import OpenAgentCore

/// An engine with a folder of its own, built from this repository.
@MainActor
final class TestEngine {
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
func wait(_ condition: @MainActor () async throws -> Bool) async throws {
    while try await !condition() { try await Task.sleep(for: .milliseconds(20)) }
}
