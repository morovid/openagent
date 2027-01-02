import Foundation
import Observation

/// The test browser of one run, as the user sees and uses it.
@MainActor
@Observable
public final class TestBrowser {
    public let run: String
    /// Missing while there is no live picture.
    public private(set) var picture: BrowserPicture?
    /// True from asking for a page until the browser has it, which can include a download.
    public private(set) var isOpening = false
    /// Why the last thing didn't work.
    public var problem: String?

    public var view: BrowserView? { picture?.view }

    private var client: EngineClient?
    private var waiting: [BrowserInput] = []
    private var isSending = false

    public init(run: String) {
        self.run = run
    }

    /// Gives the connection to use from now on.
    public func use(_ client: EngineClient?) {
        self.client = client
    }

    /// Keeps the picture up to date until the browser closes or the task is cancelled.
    public func follow() async {
        defer { picture = nil }
        guard let client else { return }
        do {
            for try await picture in client.pictures(run: run) { self.picture = picture }
        } catch {
            // The run says whether the browser closed. The monitor notices a missing engine.
        }
    }

    public func open(_ address: String) async {
        isOpening = true
        defer { isOpening = false }
        await attempt { try await $0.openBrowser(run: self.run, url: completeAddress(address)) }
    }

    public func close() async {
        await attempt { try await $0.closeBrowser(run: self.run) }
    }

    public func takeOver(_ takenOver: Bool) async {
        await attempt { try await $0.controlBrowser(run: self.run, takenOver: takenOver) }
    }

    public func takeScreenshot() async {
        await attempt { try await $0.act(run: self.run, .screenshot) }
    }

    /// Passes on what the user does, in order. While the engine is busy, moves are summed up, so the
    /// browser never falls behind the pointer.
    public func send(_ input: BrowserInput) {
        if case .dialog = input {
            // The page waits for it, so it can't wait behind the others.
            Task { await attempt { try await $0.input(run: self.run, [input]) } }
            return
        }
        waiting.add(input)
        guard !isSending else { return }
        isSending = true
        Task {
            while !waiting.isEmpty {
                let inputs = waiting
                waiting = []
                await attempt { try await $0.input(run: self.run, inputs) }
            }
            isSending = false
        }
    }

    private func attempt(_ work: (EngineClient) async throws -> Void) async {
        guard let client else { return }
        do {
            try await work(client)
            problem = nil
        } catch {
            problem = error.localizedDescription
        }
    }
}

extension [BrowserInput] {
    /// Adds an input, or makes the last one include it if that has the same effect.
    mutating func add(_ input: BrowserInput) {
        switch (last, input) {
        case (.move, .move):
            self[count - 1] = input
        case (.scroll(let before), .scroll(var now)):
            now.byX += before.byX
            now.byY += before.byY
            self[count - 1] = .scroll(now)
        default:
            append(input)
        }
    }
}

/// People write `localhost:3000`.
func completeAddress(_ text: String) -> String {
    let address = text.trimmingCharacters(in: .whitespaces)
    if address.contains("://") { return address }
    let host = address.prefix { $0 != ":" && $0 != "/" }
    let isLocal = host == "localhost" || host.allSatisfy { $0.isNumber || $0 == "." }
    return (isLocal ? "http://" : "https://") + address
}
