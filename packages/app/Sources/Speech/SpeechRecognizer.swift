import Foundation
import TinyASR

public struct SpeechError: LocalizedError, Equatable {
    public var message: String
    public var errorDescription: String? { message }
}

/// Turns speech into text on this Mac, with TinyASR. Nothing leaves the computer.
///
/// The model takes about 120 MB of memory. It is loaded for the first transcription, and freed
/// together with the recognizer.
public actor SpeechRecognizer {
    // The library blocks its caller, so it gets a thread outside Swift's shared pool.
    private let queue = DispatchSerialQueue(label: "openagent.speech", qos: .userInitiated)
    public nonisolated var unownedExecutor: UnownedSerialExecutor {
        queue.asUnownedSerialExecutor()
    }

    private let modelFile: URL
    private let voiceDetectorFile: URL
    private var loadedModel: Model?

    public init(modelFile: URL, voiceDetectorFile: URL) {
        self.modelFile = modelFile
        self.voiceDetectorFile = voiceDetectorFile
    }

    /// The codes of the languages that this model knows, such as `en-US`.
    public func languages() throws -> [String] {
        let model = try model()
        return (0..<tinyasr_lang_count(model.pointer)).compactMap { index in
            tinyasr_lang(model.pointer, index).map { String(cString: $0) }
        }
    }

    /// The text of a recording. A plain language such as `en` takes its first variant.
    public func transcribe(_ recording: Recording, language: String) throws -> String {
        let model = try model()
        let file = try reportingErrors { tinyasr_file_new(model.pointer, language, 0, $0, $1) }
        defer { tinyasr_file_free(file) }

        var text = ""
        for start in stride(from: 0, to: recording.samples.count, by: Recording.sampleRate) {
            try Task.checkCancellation()
            let end = min(start + Recording.sampleRate, recording.samples.count)
            recording.samples[start..<end].withUnsafeBufferPointer {
                tinyasr_file_push(file, $0.baseAddress, $0.count)
            }
            try addWords(from: file, to: &text)
        }
        tinyasr_file_finish(file)
        try addWords(from: file, to: &text)
        return text
    }

    private func addWords(from file: OpaquePointer, to text: inout String) throws {
        while let json = tinyasr_file_next(file) {
            // The library owns the text until its next call, so it is copied here.
            let words = try JSONDecoder().decode([Word].self, from: Data(String(cString: json).utf8))
            for word in words {
                if !text.isEmpty && word.join != true { text += " " }
                text += word.text
            }
        }
    }

    private func model() throws -> Model {
        if let loadedModel { return loadedModel }
        let pointer = try reportingErrors {
            tinyasr_load_file(
                modelFile.path(percentEncoded: false),
                voiceDetectorFile.path(percentEncoded: false),
                $0,
                $1
            )
        }
        tinyasr_set_threads(pointer, fastCores())
        let model = Model(pointer)
        loadedModel = model
        return model
    }
}

private struct Word: Decodable {
    var text: String
    /// Belongs to the previous word, without a space in between.
    var join: Bool?
}

private final class Model {
    let pointer: OpaquePointer
    init(_ pointer: OpaquePointer) { self.pointer = pointer }
    deinit { tinyasr_free(pointer) }
}

/// Calls a function of the library that returns nothing and writes a message when it fails.
private func reportingErrors(
    _ call: (UnsafeMutablePointer<CChar>, Int) -> OpaquePointer?
) throws -> OpaquePointer {
    try withUnsafeTemporaryAllocation(of: CChar.self, capacity: 512) { message in
        message.initialize(repeating: 0)
        guard let start = message.baseAddress, let result = call(start, message.count) else {
            let text = message.baseAddress.map { String(cString: $0) } ?? ""
            throw SpeechError(message: text.isEmpty ? "Speech recognition failed" : text)
        }
        return result
    }
}

/// The library is fastest on these alone, because each step waits for the slowest core.
private func fastCores() -> UInt32 {
    var count: Int32 = 0
    var size = MemoryLayout.size(ofValue: count)
    guard sysctlbyname("hw.perflevel0.physicalcpu", &count, &size, nil, 0) == 0 else { return 1 }
    return UInt32(max(count, 1))
}
