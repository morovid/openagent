import Foundation

/// How to start the engine.
public struct EngineCommand: Sendable {
    public var program: URL
    public var arguments: [String]
    public var environment: [String: String]

    public init(program: URL, arguments: [String], environment: [String: String]) {
        self.program = program
        self.arguments = arguments
        self.environment = environment
    }
}

/// An engine started by this app. It ends with the app, also when the app crashes, because the
/// engine watches the pipe that it gets as its input.
@MainActor
final class EngineProcess {
    private let process = Process()
    private let input = Pipe()
    private let log: URL
    private let logStart: UInt64

    var id: Int { Int(process.processIdentifier) }
    var isRunning: Bool { process.isRunning }

    init(_ command: EngineCommand, home: EngineHome) throws {
        log = home.log
        let output = try Self.openLog(home)
        defer { try? output.close() }
        logStart = try output.seekToEnd()
        process.executableURL = command.program
        process.arguments = command.arguments + ["engine", "--until-input-ends"]
        process.environment = command.environment
            .merging(["OPENAGENT_HOME": home.folder.path(percentEncoded: false)]) { $1 }
        process.currentDirectoryURL = home.folder
        process.standardInput = input
        process.standardOutput = output
        process.standardError = output
        try process.run()
    }

    /// Asks the engine to stop, and waits until it has. Runs continue at the next start.
    func stop(within limit: Duration = .seconds(15)) async {
        if process.isRunning { process.terminate() }
        if await !ends(within: limit) {
            kill(process.processIdentifier, SIGKILL)
            _ = await ends(within: .seconds(5))
        }
    }

    private func ends(within limit: Duration) async -> Bool {
        let deadline = ContinuousClock.now + limit
        while process.isRunning {
            if ContinuousClock.now >= deadline { return false }
            await pause(.milliseconds(50))
        }
        return true
    }

    /// What the engine said last, to explain why it ended.
    var lastWords: String? {
        guard let file = try? FileHandle(forReadingFrom: log) else { return nil }
        defer { try? file.close() }
        try? file.seek(toOffset: logStart)
        guard let data = try? file.readToEnd() else { return nil }
        let lines = String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline)
        return lines.isEmpty ? nil : lines.suffix(5).joined(separator: "\n")
    }

    private static func openLog(_ home: EngineHome) throws -> FileHandle {
        let files = FileManager.default
        try files.createDirectory(
            at: home.folder,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        let path = home.log.path(percentEncoded: false)
        let size = try? files.attributesOfItem(atPath: path)[.size] as? Int
        if let size, size > 5_000_000 {
            let old = home.folder.appending(path: "engine.old.log")
            try? files.removeItem(at: old)
            try files.moveItem(at: home.log, to: old)
        }
        if !files.fileExists(atPath: path) {
            files.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        return try FileHandle(forWritingTo: home.log)
    }
}

/// Waits the whole time, also in a cancelled task.
private func pause(_ duration: Duration) async {
    await Task.detached { try? await Task.sleep(for: duration) }.value
}
