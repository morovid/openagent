import AVFoundation

/// Sound in the only form that the recognizer takes: one channel with 16,000 samples a second.
public struct Recording: Sendable {
    public static let sampleRate = 16_000
    public var samples: [Float]

    public init(samples: [Float]) {
        self.samples = samples
    }

    /// Reads any sound file that macOS can play.
    public init(contentsOf url: URL) throws {
        let file = try AVAudioFile(forReading: url)
        let source = file.processingFormat
        guard
            let target = AVAudioFormat(
                standardFormatWithSampleRate: Double(Self.sampleRate),
                channels: 1
            ),
            let converter = AVAudioConverter(from: source, to: target),
            let input = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: 32_768),
            let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: 32_768)
        else { throw SpeechError(message: "This sound can't be converted") }

        samples = []
        var readError: (any Error)?
        while true {
            var conversionError: NSError?
            let status = converter.convert(to: output, error: &conversionError) { _, status in
                if file.framePosition < file.length {
                    do {
                        try file.read(into: input)
                        status.pointee = .haveData
                        return input
                    } catch {
                        readError = error
                    }
                }
                status.pointee = .endOfStream
                return nil
            }
            if let error = readError ?? conversionError { throw error }
            if let channel = output.floatChannelData?[0] {
                samples.append(contentsOf: UnsafeBufferPointer(
                    start: channel,
                    count: Int(output.frameLength)
                ))
            }
            if status != .haveData { break }
        }
    }
}
