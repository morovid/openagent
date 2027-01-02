import AVFoundation
import Foundation
import Testing
@testable import Speech

struct SpeechRecognizerTests {
    private static let models = URL(filePath: #filePath)
        .appending(path: "../../../vendor/speech").standardizedFileURL
    private let recognizer = SpeechRecognizer(
        modelFile: models.appending(path: "en.tzf"),
        voiceDetectorFile: models.appending(path: "silero_vad.onnx")
    )
    private static let expected =
        "And so my fellow Americans. Ask not what your country can do for you. "
        + "Ask what you can do for your country."

    private func clip() throws -> URL {
        try #require(Bundle.module.url(forResource: "ask-not", withExtension: "wav"))
    }

    @Test func writesDownAVoiceClip() async throws {
        let text = try await recognizer.transcribe(Recording(contentsOf: clip()), language: "en")
        #expect(text == Self.expected)
    }

    /// As most microphones record.
    @Test func convertsOtherSampleRatesAndChannels() async throws {
        let original = try Recording(contentsOf: clip())
        let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 2))
        let frames = original.samples.count * 3
        let buffer = try #require(
            AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames))
        )
        buffer.frameLength = AVAudioFrameCount(frames)
        for channel in 0..<2 {
            for frame in 0..<frames {
                buffer.floatChannelData?[channel][frame] = original.samples[frame / 3]
            }
        }
        let url = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).caf")
        defer { try? FileManager.default.removeItem(at: url) }
        try AVAudioFile(forWriting: url, settings: format.settings).write(from: buffer)

        let recording = try Recording(contentsOf: url)
        #expect(abs(recording.samples.count - original.samples.count) < Recording.sampleRate / 10)
        #expect(try await recognizer.transcribe(recording, language: "en") == Self.expected)
    }

    @Test func knowsItsLanguagesAndRefusesOthers() async throws {
        #expect(try await recognizer.languages().contains("en-US"))
        await #expect(throws: SpeechError.self) {
            try await recognizer.transcribe(Recording(samples: []), language: "cs")
        }
    }

    @Test func explainsAMissingModel() async {
        let broken = SpeechRecognizer(
            modelFile: URL(filePath: "/missing.tzf"),
            voiceDetectorFile: URL(filePath: "/missing.onnx")
        )
        await #expect(throws: SpeechError.self) { try await broken.languages() }
    }
}
