import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import OpenAgentCore

struct BrowserFormatTests {
    private let view = #"{"url":"u","title":"Ž","loading":false,"width":2,"height":1,"takenOver":false}"#

    private func message(_ image: [UInt8]) -> Data {
        func length(_ count: Int) -> [UInt8] { [0, 0, UInt8(count >> 8), UInt8(count & 255)] }
        return Data(length(view.utf8.count) + length(image.count)) + Data(view.utf8) + Data(image)
    }

    @Test func findsPicturesInPiecesOfAnySize() throws {
        let data = message([1, 2, 3]) + message([]) + message([4])
        for size in 1...data.count {
            var buffer = PictureBuffer()
            var pictures: [BrowserPicture] = []
            var rest = data
            while !rest.isEmpty {
                pictures += try buffer.append(Data(rest.prefix(size)))
                rest = Data(rest.dropFirst(size))
            }
            #expect(pictures.map(\.image) == [Data([1, 2, 3]), Data([1, 2, 3]), Data([4])])
            #expect(pictures.map(\.number) == [1, 1, 2])
            #expect(pictures.allSatisfy { $0.view.title == "Ž" })
        }
    }

    @Test func sumsUpMovesAndScrollsOnly() {
        var inputs: [BrowserInput] = []
        for input: BrowserInput in [
            .move(.init(x: 1, y: 1)), .move(.init(x: 2, y: 2)), .text(.init(text: "a")),
            .move(.init(x: 3, y: 3)), .scroll(.init(x: 3, y: 3, byX: 1, byY: 10)),
            .scroll(.init(x: 4, y: 3, byX: 0, byY: 5)), .back,
        ] { inputs.add(input) }
        #expect(inputs == [
            .move(.init(x: 2, y: 2)), .text(.init(text: "a")), .move(.init(x: 3, y: 3)),
            .scroll(.init(x: 4, y: 3, byX: 1, byY: 15)), .back,
        ])
    }

    @Test func completesAddresses() {
        #expect(completeAddress(" localhost:3000/a ") == "http://localhost:3000/a")
        #expect(completeAddress("127.0.0.1:80") == "http://127.0.0.1:80")
        #expect(completeAddress("example.com") == "https://example.com")
        #expect(completeAddress("http://example.com") == "http://example.com")
    }

    @Test func writesWhatTheEngineReads() throws {
        let input = BrowserInput.down(
            .init(x: 1.5, y: 2, button: .left, clicks: 1, modifiers: [.shift])
        )
        let text = try JSONEncoder().encode(input)
        #expect(try JSONDecoder().decode(BrowserInput.self, from: text) == input)
        let fields = try #require(try JSONSerialization.jsonObject(with: text) as? [String: Any])
        #expect(Set(fields.keys) == ["kind", "x", "y", "button", "clicks", "modifiers"])
    }
}

/// Uses the real engine with the sample app. On Linux, `OPENAGENT_CHROMIUM` must name a browser.
@MainActor
@Suite(.timeLimit(.minutes(5)), .enabled(if: hasBrowser))
struct TestBrowserTests {
    private let engine = TestEngine()

    @Test func watchesAndUsesThePage() async throws {
        let app = try SampleApp()
        defer { app.stop() }
        try await engine.use { monitor in
            monitor.start()
            try await wait { monitor.state == .connected }
            let id = try await engine.createRun("Add search")
            let browser = TestBrowser(run: id)
            browser.use(monitor.client)
            await browser.open("localhost:\(app.port)")
            #expect(browser.problem == nil)
            try await wait { monitor.runs.first?.browser != nil }

            let following = Task { await browser.follow() }
            try await wait { browser.picture?.image != nil }
            #expect(browser.view?.title == "Notes")

            await browser.takeOver(true)
            try await wait { browser.view?.takenOver == true }
            browser.send(.key(.init(key: "Tab", modifiers: [])))
            browser.send(.text(.init(text: "Žluťoučký kůň")))
            browser.send(.key(.init(key: "Enter", modifiers: [])))
            try await wait { try await app.notes().contains("Žluťoučký kůň") }

            await browser.takeScreenshot()
            #expect(browser.problem == nil)
            await browser.close()
            await following.value
            #expect(browser.picture == nil)
            try await wait { monitor.runs.first?.browser == nil }
        }
    }
}

private let hasBrowser: Bool = {
    #if os(macOS)
    true
    #else
    ProcessInfo.processInfo.environment["OPENAGENT_CHROMIUM"] != nil
    #endif
}()

/// `samples/notes`, with its notes in memory.
@MainActor
private final class SampleApp {
    let port = Int.random(in: 20_000..<60_000)
    private let process = Process()

    init() throws {
        process.executableURL = URL(filePath: "/usr/bin/env")
        process.arguments = [
            "node",
            URL(filePath: #filePath).appending(path: "../../../../../samples/notes/src/main.ts")
                .standardizedFileURL.path(percentEncoded: false),
        ]
        process.environment = ProcessInfo.processInfo.environment
            .merging(["PORT": String(port), "DATABASE_URL": ""]) { $1 }
        process.standardOutput = Pipe()
        try process.run()
    }

    func notes() async throws -> String {
        let (data, _) = try await URLSession.shared.data(
            from: URL(string: "http://localhost:\(port)/api/notes")!
        )
        return String(decoding: data, as: UTF8.self)
    }

    func stop() {
        process.terminate()
    }
}
