import Foundation
import Testing
@testable import OpenAgentCore

struct ProtocolTests {
    private func event(_ body: String) throws -> Event {
        let text = """
            {"seq":7,"runId":"r","at":"2027-01-02T10:13:04.123Z","body":\(body)}
            """
        return try JSONDecoder.engine.decode(Event.self, from: Data(text.utf8))
    }

    @Test func readsAFinishedStep() throws {
        let event = try event(
            """
            {"type":"step.finished","step":"write-tests","attempt":2,"durationMs":1.5,
             "result":{"verdict":"fail","reason":"Race","outputs":[],"usage":{"reported":false}}}
            """
        )
        #expect(abs(event.at.timeIntervalSince1970 - 1_798_884_784.123) < 0.001)
        #expect(
            event.body == .stepFinished(.init(
                step: .writeTests,
                attempt: 2,
                durationMs: 1.5,
                result: .fail(.init(reason: "Race", outputs: [], usage: .notReported))
            ))
        )
    }

    @Test func keepsWhatANewerEngineAdds() throws {
        #expect(try event(#"{"type":"run.paused","by":"user"}"#).body == .unknown("run.paused"))
        #expect(
            try event(#"{"type":"step.started","step":"deploy","attempt":1,"extra":true}"#).body
                == .stepStarted(.init(step: .unknown("deploy"), attempt: 1))
        )
    }

    @Test func refusesAnEventWithoutItsFields() {
        #expect(throws: DecodingError.self) { try event(#"{"type":"step.started"}"#) }
    }

    @Test func findsLinesInPiecesOfAnySize() {
        let text = "data: {\"request\":\"Přidej vyhledávání\"}\n\ndata: 2\n\nda"
        for size in 1...text.utf8.count {
            var buffer = LineBuffer()
            var lines: [String] = []
            var rest = Data(text.utf8)
            while !rest.isEmpty {
                lines += buffer.append(Data(rest.prefix(size))).map { String(decoding: $0, as: UTF8.self) }
                rest = Data(rest.dropFirst(size))
            }
            #expect(lines == ["data: {\"request\":\"Přidej vyhledávání\"}", "", "data: 2", ""])
        }
    }
}
