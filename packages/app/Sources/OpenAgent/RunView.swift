import OpenAgentCore
import SwiftUI

/// One run with its events, which appear as they happen.
struct RunView: View {
    let run: Run
    let client: EngineClient?
    @State private var events: RunEvents
    @State private var browser: TestBrowser
    @State private var showsBrowser = false

    init(run: Run, client: EngineClient?) {
        self.run = run
        self.client = client
        _events = State(initialValue: RunEvents(run: run.id))
        _browser = State(initialValue: TestBrowser(run: run.id))
    }

    var body: some View {
        HSplitView {
            history.frame(minWidth: 320, maxWidth: .infinity, maxHeight: .infinity)
            if showsBrowser {
                BrowserPane(run: run, browser: browser)
                    .frame(minWidth: 420, idealWidth: 800, maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle(run.title)
        .navigationSubtitle(run.projectName)
        .toolbar {
            Toggle("Test Browser", systemImage: "globe", isOn: $showsBrowser)
                .help("Show the browser that this run's app is tested in")
                .disabled(run.hasEnded)
        }
        // Starts again with each new connection, where it stopped.
        .task(id: client?.connection) {
            browser.use(client)
            if let client { await events.follow(client) }
        }
        // Without the pane, the engine draws no pictures.
        .task(id: Watching(connection: client?.connection, isOn: showsBrowser && run.browser != nil)) {
            if run.browser != nil && showsBrowser {
                browser.use(client)
                await browser.follow()
            }
        }
        .onChange(of: run.browser != nil, initial: true) { _, isOpen in
            if isOpen { showsBrowser = true }
        }
        .onChange(of: run.hasEnded) { showsBrowser = false }
    }

    private struct Watching: Equatable {
        var connection: EngineConnection?
        var isOn: Bool
    }

    private var history: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                ForEach(events.events) { EventRow(event: $0, client: client) }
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
    let client: EngineClient?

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
                if case .browserScreenshot(let screenshot) = event.body {
                    ScreenshotView(run: event.runId, name: screenshot.name, client: client)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ScreenshotView: View {
    let run: String
    let name: String
    let client: EngineClient?
    @State private var image: NSImage?

    var body: some View {
        ZStack {
            if let image {
                Image(nsImage: image).resizable().scaledToFit()
            } else {
                Rectangle().fill(.quaternary)
            }
        }
        // Known before the image is there, so the events don't jump.
        .aspectRatio(1.6, contentMode: .fit)
        .frame(maxWidth: 240, alignment: .leading)
        .clipShape(.rect(cornerRadius: 6))
        .task(id: client?.connection) {
            guard image == nil, let client else { return }
            image = (try? await client.screenshot(run: run, name: name))
                .flatMap { NSImage(data: $0) }
        }
    }
}
