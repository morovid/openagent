import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct EngineError: LocalizedError, Equatable {
    public var message: String
    public var errorDescription: String? { message }

    public init(_ message: String) {
        self.message = message
    }
}

/// Talks to one launch of the engine.
public struct EngineClient: Sendable {
    public let connection: EngineConnection

    /// Nothing may be saved on disk, because requests carry the token and answers the user's texts.
    static var configuration: URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        return configuration
    }
    private static let session = URLSession(configuration: configuration)

    public init(_ connection: EngineConnection) {
        self.connection = connection
    }

    public func status() async throws -> EngineStatus {
        try await get("/status")
    }

    /// All runs, newest first.
    public func runs() async throws -> [Run] {
        try await get("/runs")
    }

    public func run(_ id: String) async throws -> Run {
        try await get("/runs/\(id)")
    }

    /// Saved events later than `after`, and then new ones as they happen. Throws when the engine is
    /// gone.
    public func events(after: Int = 0, run: String? = nil) -> AsyncThrowingStream<Event, any Error> {
        var query = [URLQueryItem(name: "after", value: String(after))]
        if let run { query.append(URLQueryItem(name: "run", value: run)) }
        return stream("/events", query: query) { EventReader($0) }
    }

    /// Opens a page in the run's test browser. The first time, that can include a long download.
    public func openBrowser(run: String, url: String) async throws {
        try await send("POST", "/runs/\(run)/browser", OpenPage(url: url), timeout: 900)
    }

    public func closeBrowser(run: String) async throws {
        _ = try await answer(to: request("/runs/\(run)/browser", method: "DELETE", timeout: 30))
    }

    public func act(run: String, _ action: BrowserAction) async throws {
        try await send("POST", "/runs/\(run)/browser/actions", action, timeout: 60)
    }

    public func input(run: String, _ inputs: [BrowserInput]) async throws {
        try await send("POST", "/runs/\(run)/browser/input", BrowserInputs(inputs: inputs))
    }

    public func controlBrowser(run: String, takenOver: Bool) async throws {
        try await send("POST", "/runs/\(run)/browser/control", BrowserControl(takenOver: takenOver))
    }

    /// A PNG image that was saved with the run.
    public func screenshot(run: String, name: String) async throws -> Data {
        try await answer(to: request("/runs/\(run)/screenshots/\(name)", timeout: 10))
    }

    /// What the run's test browser shows, until it closes. Whoever is slow gets only the newest.
    public func pictures(run: String) -> AsyncThrowingStream<BrowserPicture, any Error> {
        stream("/runs/\(run)/browser/live", newestOnly: true) { PictureReader($0) }
    }

    /// Reads an answer that has no end. The engine sends a sign of life every 15 seconds.
    private func stream<Element: Sendable>(
        _ path: String,
        query: [URLQueryItem] = [],
        newestOnly: Bool = false,
        reader: (AsyncThrowingStream<Element, any Error>.Continuation) -> StreamReader<Element>
    ) -> AsyncThrowingStream<Element, any Error> {
        let request: URLRequest
        do {
            request = try self.request(path, query: query, timeout: 45)
        } catch {
            return AsyncThrowingStream { $0.finish(throwing: error) }
        }
        return AsyncThrowingStream(
            bufferingPolicy: newestOnly ? .bufferingNewest(1) : .unbounded
        ) { continuation in
            let session = URLSession(
                configuration: Self.configuration,
                delegate: reader(continuation),
                delegateQueue: nil
            )
            let task = session.dataTask(with: request)
            continuation.onTermination = { _ in task.cancel() }
            task.resume()
            // Frees the session and its delegate when the task ends.
            session.finishTasksAndInvalidate()
        }
    }

    private func send(
        _ method: String,
        _ path: String,
        _ body: some Encodable,
        timeout: TimeInterval = 15
    ) async throws {
        var request = try request(path, method: method, timeout: timeout)
        request.httpBody = try JSONEncoder().encode(body)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        _ = try await answer(to: request)
    }

    private func get<Value: Decodable>(_ path: String) async throws -> Value {
        try JSONDecoder.engine.decode(
            Value.self,
            from: try await answer(to: request(path, timeout: 5))
        )
    }

    private func answer(to request: URLRequest) async throws -> Data {
        // The async version of this can lock up on Linux when its task is cancelled. Without
        // cancelling, the answer of a local engine is not long to wait for either.
        try await withCheckedThrowingContinuation { continuation in
            Self.session.dataTask(with: request) { data, response, error in
                continuation.resume(with: Result {
                    if let error { throw error }
                    let data = data ?? Data()
                    try checkAnswer(response, data)
                    return data
                })
            }.resume()
        }
    }

    private func request(
        _ path: String,
        method: String = "GET",
        query: [URLQueryItem] = [],
        timeout: TimeInterval
    ) throws -> URLRequest {
        guard var components = URLComponents(string: connection.url) else {
            throw EngineError("The engine has no usable address")
        }
        components.path = path
        if !query.isEmpty { components.queryItems = query }
        guard let url = components.url else {
            throw EngineError("The engine has no usable address")
        }
        var request = URLRequest(
            url: url,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: timeout
        )
        request.httpMethod = method
        request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
        return request
    }
}

private func checkAnswer(_ response: URLResponse?, _ body: Data = Data()) throws {
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard status != 200 else { return }
    let answer = try? JSONDecoder.engine.decode(ErrorResponse.self, from: body)
    throw EngineError(answer?.error ?? "The engine answered with status \(status)")
}

extension JSONDecoder {
    /// Reads the engine's times, such as `2027-01-02T10:13:04.123Z`.
    static var engine: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            let withFraction = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            return try (try? withFraction.parse(text)) ?? Date.ISO8601FormatStyle().parse(text)
        }
        return decoder
    }
}

/// Reads an answer as it arrives.
private class StreamReader<Element: Sendable>: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    // Like the fields of its subclasses, only used from the session's queue, which runs one call at
    // a time.
    fileprivate let continuation: AsyncThrowingStream<Element, any Error>.Continuation

    init(_ continuation: AsyncThrowingStream<Element, any Error>.Continuation) {
        self.continuation = continuation
    }

    func read(_ data: Data) throws {}

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        do {
            try checkAnswer(response)
            completionHandler(.allow)
        } catch {
            continuation.finish(throwing: error)
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        do {
            try read(data)
        } catch {
            continuation.finish(throwing: error)
        }
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: (any Error)?
    ) {
        continuation.finish(throwing: error ?? EngineError("The engine closed the connection"))
    }
}

/// Reads events in the server-sent events format.
private final class EventReader: StreamReader<Event>, @unchecked Sendable {
    private var lines = LineBuffer()
    private let decoder = JSONDecoder.engine

    override func read(_ data: Data) throws {
        let prefix = Data("data: ".utf8)
        // The engine writes each event as one line of JSON.
        for line in lines.append(data) where line.starts(with: prefix) {
            continuation.yield(try decoder.decode(Event.self, from: line.dropFirst(prefix.count)))
        }
    }
}

private final class PictureReader: StreamReader<BrowserPicture>, @unchecked Sendable {
    private var pictures = PictureBuffer()

    override func read(_ data: Data) throws {
        for picture in try pictures.append(data) { continuation.yield(picture) }
    }
}

/// Collects data until whole lines are complete.
struct LineBuffer {
    private var rest = Data()

    mutating func append(_ data: Data) -> [Data] {
        rest.append(data)
        var lines = rest.split(separator: UInt8(ascii: "\n"), omittingEmptySubsequences: false)
        rest = Data(lines.removeLast())
        return lines
    }
}
