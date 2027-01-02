import OpenAgentCore
import SwiftUI

struct RunsView: View {
    let monitor: EngineMonitor
    @State private var selection: Run.ID?

    var body: some View {
        NavigationSplitView {
            List(monitor.runs, selection: $selection) { RunRow(run: $0) }
                .navigationSplitViewColumnWidth(min: 220, ideal: 280)
                .overlay {
                    if monitor.runs.isEmpty && monitor.state == .connected {
                        ContentUnavailableView(
                            "No runs yet",
                            systemImage: "tray",
                            description: Text("Create one with the openagent command-line tool.")
                        )
                    }
                }
        } detail: {
            if let run = monitor.runs.first(where: { $0.id == selection }) {
                RunView(run: run, client: monitor.client).id(run.id)
            } else if !monitor.runs.isEmpty {
                ContentUnavailableView("Select a run", systemImage: "sidebar.left")
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            EngineNotice(state: monitor.state) { monitor.start() }
        }
        .onChange(of: monitor.runs.first?.id, initial: true) {
            if selection == nil { selection = monitor.runs.first?.id }
        }
    }
}

private struct RunRow: View {
    let run: Run

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(run.title).lineLimit(2)
            HStack(spacing: 6) {
                StatusLabel(status: run.status)
                Text(run.projectName)
                    .lineLimit(1)
                    .foregroundStyle(.secondary)
            }
            .font(.caption)
        }
        .padding(.vertical, 3)
    }
}

struct StatusLabel: View {
    let status: RunStatus

    var body: some View {
        Label(status.title, systemImage: status.symbol)
            .foregroundStyle(status.color)
    }
}

/// Says what is going on with the engine while the app isn't connected to it.
private struct EngineNotice: View {
    let state: EngineMonitor.State
    let tryAgain: () -> Void

    var body: some View {
        switch state {
        case .connected, .stopped:
            EmptyView()
        case .starting:
            notice { progress("Starting the engine…") }
        case .reconnecting:
            notice { progress("The engine isn't running. Starting it…") }
        case .failed(let reason):
            notice {
                VStack(alignment: .leading, spacing: 4) {
                    Label(
                        "The engine doesn't start",
                        systemImage: "exclamationmark.triangle.fill"
                    )
                    .font(.headline)
                    Text(reason)
                        .font(.callout.monospaced())
                        .textSelection(.enabled)
                        .lineLimit(6)
                }
                Spacer()
                Button("Try Again", action: tryAgain)
            }
        }
    }

    private func progress(_ text: String) -> some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(text)
            Spacer()
        }
    }

    private func notice(@ViewBuilder _ content: () -> some View) -> some View {
        HStack(alignment: .top) { content() }
            .padding(12)
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
    }
}
