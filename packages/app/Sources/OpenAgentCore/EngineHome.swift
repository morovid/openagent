import Foundation

/// The folder where the engine keeps its data, and says how to reach it.
public struct EngineHome: Sendable {
    public let folder: URL

    public init(folder: URL) {
        self.folder = folder
    }

    /// The same folder as the command-line tool uses, so both see the same runs.
    public init(environment: [String: String] = ProcessInfo.processInfo.environment) {
        if let path = environment["OPENAGENT_HOME"], !path.isEmpty {
            folder = URL(filePath: path, directoryHint: .isDirectory)
        } else {
            folder = FileManager.default.homeDirectoryForCurrentUser
                .appending(path: ".openagent", directoryHint: .isDirectory)
        }
    }

    var log: URL { folder.appending(path: "engine.log") }

    func readConnection() -> EngineConnection? {
        guard let data = try? Data(contentsOf: folder.appending(path: "engine.json")) else {
            return nil
        }
        return try? JSONDecoder().decode(EngineConnection.self, from: data)
    }
}
