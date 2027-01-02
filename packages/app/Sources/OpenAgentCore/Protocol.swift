// Generated from packages/protocol by "npm run swift-types". Don't edit it by hand.

import Foundation

public enum AgentActivity: Decodable, Hashable, Sendable {
    case text(Text)
    case tool(Tool)
    case toolFailed(ToolFailed)
    case siteRefused(SiteRefused)
    case retry(Retry)
    /// A kind this version doesn't know.
    case unknown(String)

    private enum Tag: String, CodingKey { case kind }

    public init(from decoder: any Decoder) throws {
        let kind = try decoder.container(keyedBy: Tag.self).decode(String.self, forKey: .kind)
        switch kind {
        case "text": self = .text(try Text(from: decoder))
        case "tool": self = .tool(try Tool(from: decoder))
        case "tool-failed": self = .toolFailed(try ToolFailed(from: decoder))
        case "site-refused": self = .siteRefused(try SiteRefused(from: decoder))
        case "retry": self = .retry(try Retry(from: decoder))
        default: self = .unknown(kind)
        }
    }

    public struct Text: Decodable, Hashable, Sendable {
        public var text: String

        public init(text: String) {
            self.text = text
        }
    }

    public struct Tool: Decodable, Hashable, Sendable {
        public var tool: String
        public var target: String?

        public init(tool: String, target: String? = nil) {
            self.tool = tool
            self.target = target
        }
    }

    public struct ToolFailed: Decodable, Hashable, Sendable {
        public var tool: String
        public var reason: String

        public init(tool: String, reason: String) {
            self.tool = tool
            self.reason = reason
        }
    }

    public struct SiteRefused: Decodable, Hashable, Sendable {
        public var site: String

        public init(site: String) {
            self.site = site
        }
    }

    public struct Retry: Decodable, Hashable, Sendable {
        public var reason: String

        public init(reason: String) {
            self.reason = reason
        }
    }
}

public struct Answer: Codable, Hashable, Sendable {
    public var questionId: String
    public var optionId: String?
    public var text: String?

    public init(questionId: String, optionId: String? = nil, text: String? = nil) {
        self.questionId = questionId
        self.optionId = optionId
        self.text = text
    }
}

public struct CreateRun: Codable, Hashable, Sendable {
    public var project: String
    public var request: String
    public var mode: RunMode?

    public init(project: String, request: String, mode: RunMode? = nil) {
        self.project = project
        self.request = request
        self.mode = mode
    }
}

public struct Decisions: Decodable, Hashable, Sendable {
    public var mode: RunMode?
    public var small: Bool?
    public var needsApproval: Bool?
    public var changesInterface: Bool?
    public var increments: [String]?

    public init(
        mode: RunMode? = nil,
        small: Bool? = nil,
        needsApproval: Bool? = nil,
        changesInterface: Bool? = nil,
        increments: [String]? = nil
    ) {
        self.mode = mode
        self.small = small
        self.needsApproval = needsApproval
        self.changesInterface = changesInterface
        self.increments = increments
    }
}

public struct EngineConnection: Decodable, Hashable, Sendable {
    public var url: String
    public var token: String
    public var pid: Int

    public init(url: String, token: String, pid: Int) {
        self.url = url
        self.token = token
        self.pid = pid
    }
}

public struct EngineStatus: Decodable, Hashable, Sendable {
    public var version: String
    public var pid: Int
    public var startedAt: Date
    public var lastEvent: Int?

    public init(version: String, pid: Int, startedAt: Date, lastEvent: Int? = nil) {
        self.version = version
        self.pid = pid
        self.startedAt = startedAt
        self.lastEvent = lastEvent
    }
}

public struct ErrorResponse: Decodable, Hashable, Sendable {
    public var error: String

    public init(error: String) {
        self.error = error
    }
}

public struct Event: Decodable, Hashable, Sendable {
    public var seq: Int
    public var runId: String
    public var at: Date
    public var body: EventBody

    public init(seq: Int, runId: String, at: Date, body: EventBody) {
        self.seq = seq
        self.runId = runId
        self.at = at
        self.body = body
    }
}

public enum EventBody: Decodable, Hashable, Sendable {
    case runCreated(RunCreated)
    case runStarted
    case runModeChosen(RunModeChosen)
    case runFinished
    case runStopped
    case incrementsChanged(IncrementsChanged)
    case stepStarted(StepStarted)
    case stepFinished(StepFinished)
    case stepActivity(StepActivity)
    case questionAsked(QuestionAsked)
    case questionAnswered(QuestionAnswered)
    case siteRequested(SiteRequested)
    case siteDecided(SiteDecided)
    /// A kind this version doesn't know.
    case unknown(String)

    private enum Tag: String, CodingKey { case type }

    public init(from decoder: any Decoder) throws {
        let kind = try decoder.container(keyedBy: Tag.self).decode(String.self, forKey: .type)
        switch kind {
        case "run.created": self = .runCreated(try RunCreated(from: decoder))
        case "run.started": self = .runStarted
        case "run.mode-chosen": self = .runModeChosen(try RunModeChosen(from: decoder))
        case "run.finished": self = .runFinished
        case "run.stopped": self = .runStopped
        case "increments.changed": self = .incrementsChanged(try IncrementsChanged(from: decoder))
        case "step.started": self = .stepStarted(try StepStarted(from: decoder))
        case "step.finished": self = .stepFinished(try StepFinished(from: decoder))
        case "step.activity": self = .stepActivity(try StepActivity(from: decoder))
        case "question.asked": self = .questionAsked(try QuestionAsked(from: decoder))
        case "question.answered": self = .questionAnswered(try QuestionAnswered(from: decoder))
        case "site.requested": self = .siteRequested(try SiteRequested(from: decoder))
        case "site.decided": self = .siteDecided(try SiteDecided(from: decoder))
        default: self = .unknown(kind)
        }
    }

    public struct RunCreated: Decodable, Hashable, Sendable {
        public var project: String
        public var request: String
        public var mode: RunMode?

        public init(project: String, request: String, mode: RunMode? = nil) {
            self.project = project
            self.request = request
            self.mode = mode
        }
    }

    public struct RunModeChosen: Decodable, Hashable, Sendable {
        public var mode: RunMode

        public init(mode: RunMode) {
            self.mode = mode
        }
    }

    public struct IncrementsChanged: Decodable, Hashable, Sendable {
        public var increments: [Increment]

        public init(increments: [Increment]) {
            self.increments = increments
        }
    }

    public struct StepStarted: Decodable, Hashable, Sendable {
        public var step: StepName
        public var incrementId: String?
        public var attempt: Int
        public var execution: Int?
        public var model: String?

        public init(
            step: StepName,
            incrementId: String? = nil,
            attempt: Int,
            execution: Int? = nil,
            model: String? = nil
        ) {
            self.step = step
            self.incrementId = incrementId
            self.attempt = attempt
            self.execution = execution
            self.model = model
        }
    }

    public struct StepFinished: Decodable, Hashable, Sendable {
        public var step: StepName
        public var incrementId: String?
        public var attempt: Int
        public var execution: Int?
        public var durationMs: Double
        public var result: StepResult

        public init(
            step: StepName,
            incrementId: String? = nil,
            attempt: Int,
            execution: Int? = nil,
            durationMs: Double,
            result: StepResult
        ) {
            self.step = step
            self.incrementId = incrementId
            self.attempt = attempt
            self.execution = execution
            self.durationMs = durationMs
            self.result = result
        }
    }

    public struct StepActivity: Decodable, Hashable, Sendable {
        public var step: StepName
        public var incrementId: String?
        public var attempt: Int
        public var execution: Int?
        public var activity: AgentActivity

        public init(
            step: StepName,
            incrementId: String? = nil,
            attempt: Int,
            execution: Int? = nil,
            activity: AgentActivity
        ) {
            self.step = step
            self.incrementId = incrementId
            self.attempt = attempt
            self.execution = execution
            self.activity = activity
        }
    }

    public struct QuestionAsked: Decodable, Hashable, Sendable {
        public var question: Question

        public init(question: Question) {
            self.question = question
        }
    }

    public struct QuestionAnswered: Decodable, Hashable, Sendable {
        public var answer: Answer

        public init(answer: Answer) {
            self.answer = answer
        }
    }

    public struct SiteRequested: Decodable, Hashable, Sendable {
        public var request: Request

        public init(request: Request) {
            self.request = request
        }

        public struct Request: Decodable, Hashable, Sendable {
            public var id: String
            public var step: StepName
            public var site: String
            public var reason: String

            public init(id: String, step: StepName, site: String, reason: String) {
                self.id = id
                self.step = step
                self.site = site
                self.reason = reason
            }
        }
    }

    public struct SiteDecided: Decodable, Hashable, Sendable {
        public var requestId: String
        public var allow: Bool

        public init(requestId: String, allow: Bool) {
            self.requestId = requestId
            self.allow = allow
        }
    }
}

public struct Increment: Decodable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var status: Status

    public init(id: String, title: String, status: Status) {
        self.id = id
        self.title = title
        self.status = status
    }

    public enum Status: RawRepresentable, Codable, Hashable, Sendable {
        case pending
        case active
        case verified
        /// A value this version doesn't know.
        case unknown(String)

        public init(rawValue: String) {
            switch rawValue {
            case "pending": self = .pending
            case "active": self = .active
            case "verified": self = .verified
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .pending: "pending"
            case .active: "active"
            case .verified: "verified"
            case .unknown(let value): value
            }
        }
    }
}

public enum Output: Decodable, Hashable, Sendable {
    case text(Text)
    case file(File)
    /// A kind this version doesn't know.
    case unknown(String)

    private enum Tag: String, CodingKey { case kind }

    public init(from decoder: any Decoder) throws {
        let kind = try decoder.container(keyedBy: Tag.self).decode(String.self, forKey: .kind)
        switch kind {
        case "text": self = .text(try Text(from: decoder))
        case "file": self = .file(try File(from: decoder))
        default: self = .unknown(kind)
        }
    }

    public struct Text: Decodable, Hashable, Sendable {
        public var name: String
        public var text: String

        public init(name: String, text: String) {
            self.name = name
            self.text = text
        }
    }

    public struct File: Decodable, Hashable, Sendable {
        public var name: String
        public var path: String

        public init(name: String, path: String) {
            self.name = name
            self.path = path
        }
    }
}

public struct Question: Decodable, Hashable, Sendable {
    public var id: String
    public var step: StepName
    public var kind: Kind
    public var text: String
    public var options: [Option]
    public var allowsText: Bool

    public init(
        id: String,
        step: StepName,
        kind: Kind,
        text: String,
        options: [Option],
        allowsText: Bool
    ) {
        self.id = id
        self.step = step
        self.kind = kind
        self.text = text
        self.options = options
        self.allowsText = allowsText
    }

    public enum Kind: RawRepresentable, Codable, Hashable, Sendable {
        case approval
        case clarification
        case limitReached
        case finalDecision
        /// A value this version doesn't know.
        case unknown(String)

        public init(rawValue: String) {
            switch rawValue {
            case "approval": self = .approval
            case "clarification": self = .clarification
            case "limit-reached": self = .limitReached
            case "final-decision": self = .finalDecision
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .approval: "approval"
            case .clarification: "clarification"
            case .limitReached: "limit-reached"
            case .finalDecision: "final-decision"
            case .unknown(let value): value
            }
        }
    }

    public struct Option: Decodable, Hashable, Sendable {
        public var id: String
        public var label: String

        public init(id: String, label: String) {
            self.id = id
            self.label = label
        }
    }
}

public struct Run: Decodable, Hashable, Sendable {
    public var id: String
    public var project: String
    public var request: String
    public var mode: RunMode?
    public var status: RunStatus
    public var increments: [Increment]
    public var question: Question?
    public var siteRequests: [SiteRequest]
    public var createdAt: Date
    public var updatedAt: Date

    public init(
        id: String,
        project: String,
        request: String,
        mode: RunMode? = nil,
        status: RunStatus,
        increments: [Increment],
        question: Question? = nil,
        siteRequests: [SiteRequest],
        createdAt: Date,
        updatedAt: Date
    ) {
        self.id = id
        self.project = project
        self.request = request
        self.mode = mode
        self.status = status
        self.increments = increments
        self.question = question
        self.siteRequests = siteRequests
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

public enum RunMode: RawRepresentable, Codable, Hashable, Sendable {
    case feature
    case change
    case bug
    /// A value this version doesn't know.
    case unknown(String)

    public init(rawValue: String) {
        switch rawValue {
        case "feature": self = .feature
        case "change": self = .change
        case "bug": self = .bug
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .feature: "feature"
        case .change: "change"
        case .bug: "bug"
        case .unknown(let value): value
        }
    }
}

public enum RunStatus: RawRepresentable, Codable, Hashable, Sendable {
    case created
    case running
    case waiting
    case finished
    case stopped
    /// A value this version doesn't know.
    case unknown(String)

    public init(rawValue: String) {
        switch rawValue {
        case "created": self = .created
        case "running": self = .running
        case "waiting": self = .waiting
        case "finished": self = .finished
        case "stopped": self = .stopped
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .created: "created"
        case .running: "running"
        case .waiting: "waiting"
        case .finished: "finished"
        case .stopped: "stopped"
        case .unknown(let value): value
        }
    }
}

public struct SiteDecision: Codable, Hashable, Sendable {
    public var allow: Bool

    public init(allow: Bool) {
        self.allow = allow
    }
}

public struct SiteRequest: Decodable, Hashable, Sendable {
    public var id: String
    public var step: StepName
    public var site: String
    public var reason: String
    public var status: Status

    public init(
        id: String,
        step: StepName,
        site: String,
        reason: String,
        status: Status
    ) {
        self.id = id
        self.step = step
        self.site = site
        self.reason = reason
        self.status = status
    }

    public enum Status: RawRepresentable, Codable, Hashable, Sendable {
        case open
        case allowed
        case denied
        /// A value this version doesn't know.
        case unknown(String)

        public init(rawValue: String) {
            switch rawValue {
            case "open": self = .open
            case "allowed": self = .allowed
            case "denied": self = .denied
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .open: "open"
            case .allowed: "allowed"
            case .denied: "denied"
            case .unknown(let value): value
            }
        }
    }
}

public enum StepName: RawRepresentable, Codable, Hashable, Sendable {
    case intake
    case spec
    case investigate
    case design
    case approve
    case split
    case build
    case writeTests
    case commands
    case judge
    case testTheTests
    case review
    case qa
    case checkWhole
    case decide
    case finish
    /// A value this version doesn't know.
    case unknown(String)

    public init(rawValue: String) {
        switch rawValue {
        case "intake": self = .intake
        case "spec": self = .spec
        case "investigate": self = .investigate
        case "design": self = .design
        case "approve": self = .approve
        case "split": self = .split
        case "build": self = .build
        case "write-tests": self = .writeTests
        case "commands": self = .commands
        case "judge": self = .judge
        case "test-the-tests": self = .testTheTests
        case "review": self = .review
        case "qa": self = .qa
        case "check-whole": self = .checkWhole
        case "decide": self = .decide
        case "finish": self = .finish
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .intake: "intake"
        case .spec: "spec"
        case .investigate: "investigate"
        case .design: "design"
        case .approve: "approve"
        case .split: "split"
        case .build: "build"
        case .writeTests: "write-tests"
        case .commands: "commands"
        case .judge: "judge"
        case .testTheTests: "test-the-tests"
        case .review: "review"
        case .qa: "qa"
        case .checkWhole: "check-whole"
        case .decide: "decide"
        case .finish: "finish"
        case .unknown(let value): value
        }
    }
}

public enum StepResult: Decodable, Hashable, Sendable {
    case pass(Pass)
    case fail(Fail)
    case unclear(Unclear)
    /// A kind this version doesn't know.
    case unknown(String)

    private enum Tag: String, CodingKey { case verdict }

    public init(from decoder: any Decoder) throws {
        let kind = try decoder.container(keyedBy: Tag.self).decode(String.self, forKey: .verdict)
        switch kind {
        case "pass": self = .pass(try Pass(from: decoder))
        case "fail": self = .fail(try Fail(from: decoder))
        case "unclear": self = .unclear(try Unclear(from: decoder))
        default: self = .unknown(kind)
        }
    }

    public struct Pass: Decodable, Hashable, Sendable {
        public var reason: String?
        public var decisions: Decisions?
        public var outputs: [Output]
        public var usage: Usage

        public init(
            reason: String? = nil,
            decisions: Decisions? = nil,
            outputs: [Output],
            usage: Usage
        ) {
            self.reason = reason
            self.decisions = decisions
            self.outputs = outputs
            self.usage = usage
        }
    }

    public struct Fail: Decodable, Hashable, Sendable {
        public var reason: String
        public var returnTo: StepName?
        public var outputs: [Output]
        public var usage: Usage

        public init(
            reason: String,
            returnTo: StepName? = nil,
            outputs: [Output],
            usage: Usage
        ) {
            self.reason = reason
            self.returnTo = returnTo
            self.outputs = outputs
            self.usage = usage
        }
    }

    public struct Unclear: Decodable, Hashable, Sendable {
        public var reason: String
        public var outputs: [Output]
        public var usage: Usage

        public init(reason: String, outputs: [Output], usage: Usage) {
            self.reason = reason
            self.outputs = outputs
            self.usage = usage
        }
    }
}

public enum Usage: Decodable, Hashable, Sendable {
    case reported(Reported)
    case notReported

    private enum Tag: String, CodingKey { case reported }

    public init(from decoder: any Decoder) throws {
        let kind = try decoder.container(keyedBy: Tag.self).decode(Bool.self, forKey: .reported)
        switch kind {
        case true: self = .reported(try Reported(from: decoder))
        case false: self = .notReported
        }
    }

    public struct Reported: Decodable, Hashable, Sendable {
        public var inputTokens: Int
        public var outputTokens: Int
        public var reasoningTokens: Int?
        public var cacheReadTokens: Int?
        public var cacheWriteTokens: Int?

        public init(
            inputTokens: Int,
            outputTokens: Int,
            reasoningTokens: Int? = nil,
            cacheReadTokens: Int? = nil,
            cacheWriteTokens: Int? = nil
        ) {
            self.inputTokens = inputTokens
            self.outputTokens = outputTokens
            self.reasoningTokens = reasoningTokens
            self.cacheReadTokens = cacheReadTokens
            self.cacheWriteTokens = cacheWriteTokens
        }
    }
}
