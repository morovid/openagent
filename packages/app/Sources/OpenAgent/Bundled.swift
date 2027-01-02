import Foundation
import OpenAgentCore
import Speech

/// The engine and the Node that come with the app.
enum BundledEngine {
    static func command(
        in bundle: Bundle = .main,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) async throws -> EngineCommand {
        let contents = bundle.bundleURL.appending(path: "Contents")
        let node = contents.appending(path: "Helpers/node")
        let engine = contents.appending(path: "Resources/engine/packages/engine/dist/cli.js")
        for file in [node, engine]
        where !FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) {
            throw EngineError("The engine is missing from the app. Build it with \"npm run app\"")
        }
        var environment = environment
        environment["PATH"] = await terminalPath(environment: environment)
        // Meant for the user's own Node programs.
        environment["NODE_OPTIONS"] = nil
        return EngineCommand(
            program: node,
            arguments: [engine.path(percentEncoded: false)],
            environment: environment
        )
    }
}

extension SpeechRecognizer {
    /// Recognizes English, with the model that comes with the app.
    static func bundled(in bundle: Bundle = .main) -> SpeechRecognizer {
        let folder = bundle.bundleURL.appending(path: "Contents/Resources/speech")
        return SpeechRecognizer(
            modelFile: folder.appending(path: "en.tzf"),
            voiceDetectorFile: folder.appending(path: "silero_vad.onnx")
        )
    }
}
