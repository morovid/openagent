import AppKit
import OpenAgentCore
import SwiftUI

@main
struct OpenAgentApp: App {
    @NSApplicationDelegateAdaptor private var delegate: AppDelegate

    var body: some Scene {
        Window("OpenAgent", id: "runs") {
            RunsView(monitor: delegate.monitor)
        }
        .defaultSize(width: 1000, height: 660)
    }
}

/// Owns the engine, so that it runs as long as the app and not only while the window is open.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let monitor = EngineMonitor(home: EngineHome()) { try await BundledEngine.command() }

    func applicationDidFinishLaunching(_ notification: Notification) {
        monitor.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        Task {
            await monitor.stop()
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}
