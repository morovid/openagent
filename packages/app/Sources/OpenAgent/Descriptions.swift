import OpenAgentCore
import SwiftUI

extension Run {
    /// The first line of the request.
    var title: String {
        request.split(separator: "\n").first.map(String.init) ?? request
    }

    var projectName: String {
        URL(filePath: project).lastPathComponent
    }

    var hasEnded: Bool { status == .finished || status == .stopped }
}

extension RunMode {
    var title: String {
        switch self {
        case .feature: "New feature"
        case .change: "Change"
        case .bug: "Bug fix"
        case .unknown(let name): readable(name)
        }
    }
}

extension RunStatus {
    var title: String {
        switch self {
        case .created: "Not started"
        case .running: "Running"
        case .waiting: "Waiting for you"
        case .finished: "Finished"
        case .stopped: "Stopped"
        case .unknown(let name): readable(name)
        }
    }

    var symbol: String {
        switch self {
        case .created: "circle"
        case .running: "play.circle.fill"
        case .waiting: "questionmark.circle.fill"
        case .finished: "checkmark.circle.fill"
        case .stopped: "stop.circle"
        case .unknown: "circle.dotted"
        }
    }

    var color: Color {
        switch self {
        case .running: .blue
        case .waiting: .orange
        case .finished: .green
        case .created, .stopped, .unknown: .secondary
        }
    }
}

extension StepName {
    /// Such as "Write tests".
    var title: String { self == .qa ? "QA" : readable(rawValue) }
}

/// How an event is shown.
struct EventDescription: Equatable {
    var symbol: String
    var title: String
    var detail: String?
    var color = Color.secondary
}

extension EventBody {
    var description: EventDescription {
        switch self {
        case .runCreated(let run):
            EventDescription(symbol: "plus.circle", title: "Run created", detail: run.request)
        case .runStarted:
            EventDescription(symbol: "play.circle", title: "Run started")
        case .runModeChosen(let choice):
            EventDescription(symbol: "signpost.right", title: "Treated as: \(choice.mode.title)")
        case .runFinished:
            EventDescription(symbol: "flag.checkered", title: "Run finished", color: .green)
        case .runStopped:
            EventDescription(symbol: "stop.circle", title: "Run stopped")
        case .incrementsChanged(let change):
            EventDescription(
                symbol: "list.bullet",
                title: "Increments",
                detail: change.increments
                    .map { "\($0.title): \($0.status.rawValue)" }
                    .joined(separator: "\n")
            )
        case .stepStarted(let step):
            EventDescription(
                symbol: "arrow.right.circle",
                title: "\(step.step.title) started\(attempt(step.attempt))",
                detail: step.model,
                color: .blue
            )
        case .stepFinished(let step):
            finished(step)
        case .stepActivity(let activity):
            describe(activity.activity)
        case .questionAsked(let asked):
            EventDescription(
                symbol: "questionmark.bubble",
                title: "Question for you",
                detail: asked.question.text,
                color: .orange
            )
        case .questionAnswered(let answered):
            EventDescription(
                symbol: "checkmark.bubble",
                title: "Your answer",
                detail: [answered.answer.optionId, answered.answer.text]
                    .compactMap(\.self)
                    .joined(separator: ": ")
            )
        case .siteRequested(let requested):
            EventDescription(
                symbol: "network",
                title: "An agent asks to reach \(requested.request.site)",
                detail: requested.request.reason,
                color: .orange
            )
        case .siteDecided(let decision):
            EventDescription(
                symbol: "network",
                title: decision.allow ? "Site allowed" : "Site refused"
            )
        case .browserOpened(let opened):
            EventDescription(symbol: "globe", title: "Test browser opened", detail: opened.url)
        case .browserClosed(let closed):
            EventDescription(symbol: "globe", title: "Test browser closed", detail: closed.reason)
        case .browserConsole(let message):
            EventDescription(
                symbol: "terminal",
                title: "Page: \(message.text)",
                color: message.level == .error ? .red : message.level == .warning ? .orange : .secondary
            )
        case .browserRequestFailed(let request):
            EventDescription(
                symbol: "network.slash",
                title: "Page: \(request.method) \(request.url) failed",
                detail: [request.status.map(String.init), request.reason]
                    .compactMap(\.self)
                    .joined(separator: " "),
                color: .red
            )
        case .browserScreenshot(let screenshot):
            EventDescription(symbol: "camera", title: "Screenshot", detail: screenshot.url)
        case .unknown(let kind):
            EventDescription(symbol: "circle.dotted", title: readable(kind))
        }
    }
}

private func finished(_ step: EventBody.StepFinished) -> EventDescription {
    let name = step.step.title + attempt(step.attempt)
    let duration = Duration.milliseconds(step.durationMs)
        .formatted(.units(allowed: [.minutes, .seconds, .milliseconds], maximumUnitCount: 1))
    func detail(_ reason: String?, _ usage: Usage) -> String {
        [reason, "\(duration), \(tokens(usage))"].compactMap(\.self).joined(separator: "\n")
    }
    switch step.result {
    case .pass(let result):
        return EventDescription(
            symbol: "checkmark.circle",
            title: "\(name) passed",
            detail: detail(result.reason, result.usage),
            color: .green
        )
    case .fail(let result):
        return EventDescription(
            symbol: "xmark.circle",
            title: "\(name) failed",
            detail: detail(result.reason, result.usage),
            color: .red
        )
    case .unclear(let result):
        return EventDescription(
            symbol: "questionmark.circle",
            title: "\(name) needs an answer",
            detail: detail(result.reason, result.usage),
            color: .orange
        )
    case .unknown(let verdict):
        return EventDescription(symbol: "circle.dotted", title: "\(name): \(readable(verdict))")
    }
}

private func describe(_ activity: AgentActivity) -> EventDescription {
    switch activity {
    case .text(let said):
        EventDescription(symbol: "text.bubble", title: said.text)
    case .tool(let use):
        EventDescription(symbol: "wrench", title: use.tool, detail: use.target)
    case .toolFailed(let failure):
        EventDescription(
            symbol: "exclamationmark.circle",
            title: "\(failure.tool) failed",
            detail: failure.reason
        )
    case .siteRefused(let refused):
        EventDescription(symbol: "network.slash", title: "Blocked: \(refused.site)")
    case .retry(let retry):
        EventDescription(
            symbol: "arrow.clockwise",
            title: "Trying the model again",
            detail: retry.reason
        )
    case .unknown(let kind):
        EventDescription(symbol: "circle.dotted", title: readable(kind))
    }
}

private func attempt(_ number: Int) -> String {
    number > 1 ? " (attempt \(number))" : ""
}

private func tokens(_ usage: Usage) -> String {
    switch usage {
    case .reported(let count):
        "\(count.inputTokens.formatted()) tokens in, \(count.outputTokens.formatted()) out"
    case .notReported:
        "tokens not reported"
    }
}

/// `write-tests` becomes "Write tests".
private func readable(_ name: String) -> String {
    let words = name.replacing(/[-.]/, with: " ")
    return words.prefix(1).uppercased() + words.dropFirst()
}
