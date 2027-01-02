import Foundation
import Observation

/// The events of one run, oldest first.
@MainActor
@Observable
public final class RunEvents {
    public let run: String
    public private(set) var events: [Event] = []

    public init(run: String) {
        self.run = run
    }

    /// Adds events until the task is cancelled or the engine goes away. Called again with the next
    /// connection, it continues where it stopped.
    public func follow(_ client: EngineClient) async {
        do {
            for try await event in client.events(after: events.last?.seq ?? 0, run: run) {
                events.append(event)
            }
        } catch {
            // The monitor notices that the engine is gone, and provides the next connection.
        }
    }
}
