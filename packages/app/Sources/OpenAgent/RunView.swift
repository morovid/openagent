import OpenAgentCore
import SwiftUI

/// One run with its events, which appear as they happen.
struct RunView: View {
    let run: Run
    let client: EngineClient?
    @State private var events: RunEvents

    init(run: Run, client: EngineClient?) {
        self.run = run
        self.client = client
        _events = State(initialValue: RunEvents(run: run.id))
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                ForEach(events.events) { EventRow(event: $0) }
            }
            .padding(16)
        }
        // Starts at the newest event, and stays there unless the user scrolls up.
        .defaultScrollAnchor(.bottom)
        // A few events start at the top.
        .defaultScrollAnchor(.top, for: .alignment)
        // Above the events in a stack, a header that grows would push the newest event out of view.
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                header
                Divider()
            }
            .background(.background)
        }
        .navigationTitle(run.title)
        .navigationSubtitle(run.projectName)
        // Starts again with each new connection, where it stopped.
        .task(id: client?.connection) {
            if let client { await events.follow(client) }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(run.request)
                .font(.title3)
                .lineLimit(5)
                .textSelection(.enabled)
            HStack(spacing: 14) {
                StatusLabel(status: run.status)
                if let mode = run.mode {
                    Text(mode.title)
                }
                Text(run.project)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .help(run.project)
            }
            .font(.callout)
            .foregroundStyle(.secondary)
            if let question = run.question {
                Label(question.text, systemImage: "questionmark.bubble")
                    .textSelection(.enabled)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.orange.opacity(0.12), in: .rect(cornerRadius: 8))
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct EventRow: View {
    let event: Event

    var body: some View {
        let description = event.body.description
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(event.at, format: .dateTime.hour().minute().second())
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
            Image(systemName: description.symbol)
                .foregroundStyle(description.color)
                .frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(description.title)
                if let detail = description.detail {
                    Text(detail)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
