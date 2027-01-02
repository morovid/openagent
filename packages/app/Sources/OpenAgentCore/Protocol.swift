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

public enum BrowserAction: Codable, Hashable, Sendable {
    case open(Open)
    case click(Click)
    case doubleClick(DoubleClick)
    case fill(Fill)
    case press(Press)
    case waitFor(WaitFor)
    case back
    case forward
    case reload
    case screenshot
    /// A kind this version doesn't know.
    case unknown(String)

    private enum Tag: String, CodingKey { case kind }

    public init(from decoder: any Decoder) throws {
        let kind = try decoder.container(keyedBy: Tag.self).decode(String.self, forKey: .kind)
        switch kind {
        case "open": self = .open(try Open(from: decoder))
        case "click": self = .click(try Click(from: decoder))
        case "double-click": self = .doubleClick(try DoubleClick(from: decoder))
        case "fill": self = .fill(try Fill(from: decoder))
        case "press": self = .press(try Press(from: decoder))
        case "wait-for": self = .waitFor(try WaitFor(from: decoder))
        case "back": self = .back
        case "forward": self = .forward
        case "reload": self = .reload
        case "screenshot": self = .screenshot
        default: self = .unknown(kind)
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: Tag.self)
        switch self {
        case .open(let value):
            try container.encode("open", forKey: .kind)
            try value.encode(to: encoder)
        case .click(let value):
            try container.encode("click", forKey: .kind)
            try value.encode(to: encoder)
        case .doubleClick(let value):
            try container.encode("double-click", forKey: .kind)
            try value.encode(to: encoder)
        case .fill(let value):
            try container.encode("fill", forKey: .kind)
            try value.encode(to: encoder)
        case .press(let value):
            try container.encode("press", forKey: .kind)
            try value.encode(to: encoder)
        case .waitFor(let value):
            try container.encode("wait-for", forKey: .kind)
            try value.encode(to: encoder)
        case .back: try container.encode("back", forKey: .kind)
        case .forward: try container.encode("forward", forKey: .kind)
        case .reload: try container.encode("reload", forKey: .kind)
        case .screenshot: try container.encode("screenshot", forKey: .kind)
        case .unknown(let kind): try container.encode(kind, forKey: .kind)
        }
    }

    public struct Open: Codable, Hashable, Sendable {
        public var url: String

        public init(url: String) {
            self.url = url
        }
    }

    public struct Click: Codable, Hashable, Sendable {
        public var target: String

        public init(target: String) {
            self.target = target
        }
    }

    public struct DoubleClick: Codable, Hashable, Sendable {
        public var target: String

        public init(target: String) {
            self.target = target
        }
    }

    public struct Fill: Codable, Hashable, Sendable {
        public var target: String
        public var text: String

        public init(target: String, text: String) {
            self.target = target
            self.text = text
        }
    }

    public struct Press: Codable, Hashable, Sendable {
        public var key: String

        public init(key: String) {
            self.key = key
        }
    }

    public struct WaitFor: Codable, Hashable, Sendable {
        public var target: String

        public init(target: String) {
            self.target = target
        }
    }
}

public struct BrowserChoices: Decodable, Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public var options: [Option]
    public var selected: Int?

    public init(
        x: Double,
        y: Double,
        width: Double,
        height: Double,
        options: [Option],
        selected: Int? = nil
    ) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.options = options
        self.selected = selected
    }

    public struct Option: Decodable, Hashable, Sendable {
        public var label: String
        public var enabled: Bool

        public init(label: String, enabled: Bool) {
            self.label = label
            self.enabled = enabled
        }
    }
}

public struct BrowserControl: Codable, Hashable, Sendable {
    public var takenOver: Bool

    public init(takenOver: Bool) {
        self.takenOver = takenOver
    }
}

public struct BrowserDialog: Decodable, Hashable, Sendable {
    public var kind: Kind
    public var message: String
    public var defaultText: String?

    public init(kind: Kind, message: String, defaultText: String? = nil) {
        self.kind = kind
        self.message = message
        self.defaultText = defaultText
    }

    public enum Kind: RawRepresentable, Codable, Hashable, Sendable {
        case alert
        case confirm
        case prompt
        /// A value this version doesn't know.
        case unknown(String)

        public init(rawValue: String) {
            switch rawValue {
            case "alert": self = .alert
            case "confirm": self = .confirm
            case "prompt": self = .prompt
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .alert: "alert"
            case .confirm: "confirm"
            case .prompt: "prompt"
            case .unknown(let value): value
            }
        }
    }
}

public enum BrowserInput: Codable, Hashable, Sendable {
    case move(Move)
    case down(Down)
    case up(Up)
    case scroll(Scroll)
    case text(Text)
    case key(Key)
    case back
    case forward
    case reload
    case dialog(Dialog)
    case choose(Choose)
    /// A kind this version doesn't know.
    case unknown(String)

    private enum Tag: String, CodingKey { case kind }

    public init(from decoder: any Decoder) throws {
        let kind = try decoder.container(keyedBy: Tag.self).decode(String.self, forKey: .kind)
        switch kind {
        case "move": self = .move(try Move(from: decoder))
        case "down": self = .down(try Down(from: decoder))
        case "up": self = .up(try Up(from: decoder))
        case "scroll": self = .scroll(try Scroll(from: decoder))
        case "text": self = .text(try Text(from: decoder))
        case "key": self = .key(try Key(from: decoder))
        case "back": self = .back
        case "forward": self = .forward
        case "reload": self = .reload
        case "dialog": self = .dialog(try Dialog(from: decoder))
        case "choose": self = .choose(try Choose(from: decoder))
        default: self = .unknown(kind)
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: Tag.self)
        switch self {
        case .move(let value):
            try container.encode("move", forKey: .kind)
            try value.encode(to: encoder)
        case .down(let value):
            try container.encode("down", forKey: .kind)
            try value.encode(to: encoder)
        case .up(let value):
            try container.encode("up", forKey: .kind)
            try value.encode(to: encoder)
        case .scroll(let value):
            try container.encode("scroll", forKey: .kind)
            try value.encode(to: encoder)
        case .text(let value):
            try container.encode("text", forKey: .kind)
            try value.encode(to: encoder)
        case .key(let value):
            try container.encode("key", forKey: .kind)
            try value.encode(to: encoder)
        case .back: try container.encode("back", forKey: .kind)
        case .forward: try container.encode("forward", forKey: .kind)
        case .reload: try container.encode("reload", forKey: .kind)
        case .dialog(let value):
            try container.encode("dialog", forKey: .kind)
            try value.encode(to: encoder)
        case .choose(let value):
            try container.encode("choose", forKey: .kind)
            try value.encode(to: encoder)
        case .unknown(let kind): try container.encode(kind, forKey: .kind)
        }
    }

    public struct Move: Codable, Hashable, Sendable {
        public var x: Double
        public var y: Double

        public init(x: Double, y: Double) {
            self.x = x
            self.y = y
        }
    }

    public struct Down: Codable, Hashable, Sendable {
        public var x: Double
        public var y: Double
        public var button: PointerButton
        public var clicks: Int
        public var modifiers: [ModifierKey]

        public init(
            x: Double,
            y: Double,
            button: PointerButton,
            clicks: Int,
            modifiers: [ModifierKey]
        ) {
            self.x = x
            self.y = y
            self.button = button
            self.clicks = clicks
            self.modifiers = modifiers
        }
    }

    public struct Up: Codable, Hashable, Sendable {
        public var x: Double
        public var y: Double
        public var button: PointerButton
        public var clicks: Int
        public var modifiers: [ModifierKey]

        public init(
            x: Double,
            y: Double,
            button: PointerButton,
            clicks: Int,
            modifiers: [ModifierKey]
        ) {
            self.x = x
            self.y = y
            self.button = button
            self.clicks = clicks
            self.modifiers = modifiers
        }
    }

    public struct Scroll: Codable, Hashable, Sendable {
        public var x: Double
        public var y: Double
        public var byX: Double
        public var byY: Double

        public init(x: Double, y: Double, byX: Double, byY: Double) {
            self.x = x
            self.y = y
            self.byX = byX
            self.byY = byY
        }
    }

    public struct Text: Codable, Hashable, Sendable {
        public var text: String

        public init(text: String) {
            self.text = text
        }
    }

    public struct Key: Codable, Hashable, Sendable {
        public var key: String
        public var modifiers: [ModifierKey]

        public init(key: String, modifiers: [ModifierKey]) {
            self.key = key
            self.modifiers = modifiers
        }
    }

    public struct Dialog: Codable, Hashable, Sendable {
        public var accept: Bool
        public var text: String?

        public init(accept: Bool, text: String? = nil) {
            self.accept = accept
            self.text = text
        }
    }

    public struct Choose: Codable, Hashable, Sendable {
        public var index: Int?

        public init(index: Int? = nil) {
            self.index = index
        }
    }
}

public struct BrowserInputs: Codable, Hashable, Sendable {
    public var inputs: [BrowserInput]

    public init(inputs: [BrowserInput]) {
        self.inputs = inputs
    }
}

public struct BrowserView: Decodable, Hashable, Sendable {
    public var url: String
    public var title: String
    public var loading: Bool
    public var width: Int
    public var height: Int
    public var takenOver: Bool
    public var dialog: BrowserDialog?
    public var choices: BrowserChoices?

    public init(
        url: String,
        title: String,
        loading: Bool,
        width: Int,
        height: Int,
        takenOver: Bool,
        dialog: BrowserDialog? = nil,
        choices: BrowserChoices? = nil
    ) {
        self.url = url
        self.title = title
        self.loading = loading
        self.width = width
        self.height = height
        self.takenOver = takenOver
        self.dialog = dialog
        self.choices = choices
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
    case browserOpened(BrowserOpened)
    case browserClosed(BrowserClosed)
    case browserConsole(BrowserConsole)
    case browserRequestFailed(BrowserRequestFailed)
    case browserScreenshot(BrowserScreenshot)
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
        case "browser.opened": self = .browserOpened(try BrowserOpened(from: decoder))
        case "browser.closed": self = .browserClosed(try BrowserClosed(from: decoder))
        case "browser.console": self = .browserConsole(try BrowserConsole(from: decoder))
        case "browser.request-failed": self = .browserRequestFailed(try BrowserRequestFailed(from: decoder))
        case "browser.screenshot": self = .browserScreenshot(try BrowserScreenshot(from: decoder))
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

    public struct BrowserOpened: Decodable, Hashable, Sendable {
        public var url: String

        public init(url: String) {
            self.url = url
        }
    }

    public struct BrowserClosed: Decodable, Hashable, Sendable {
        public var reason: String?

        public init(reason: String? = nil) {
            self.reason = reason
        }
    }

    public struct BrowserConsole: Decodable, Hashable, Sendable {
        public var level: Level
        public var text: String

        public init(level: Level, text: String) {
            self.level = level
            self.text = text
        }

        public enum Level: RawRepresentable, Codable, Hashable, Sendable {
            case debug
            case info
            case warning
            case error
            /// A value this version doesn't know.
            case unknown(String)

            public init(rawValue: String) {
                switch rawValue {
                case "debug": self = .debug
                case "info": self = .info
                case "warning": self = .warning
                case "error": self = .error
                default: self = .unknown(rawValue)
                }
            }

            public var rawValue: String {
                switch self {
                case .debug: "debug"
                case .info: "info"
                case .warning: "warning"
                case .error: "error"
                case .unknown(let value): value
                }
            }
        }
    }

    public struct BrowserRequestFailed: Decodable, Hashable, Sendable {
        public var method: String
        public var url: String
        public var status: Int?
        public var reason: String

        public init(method: String, url: String, status: Int? = nil, reason: String) {
            self.method = method
            self.url = url
            self.status = status
            self.reason = reason
        }
    }

    public struct BrowserScreenshot: Decodable, Hashable, Sendable {
        public var name: String
        public var url: String

        public init(name: String, url: String) {
            self.name = name
            self.url = url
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

public enum ModifierKey: RawRepresentable, Codable, Hashable, Sendable {
    case alt
    case control
    case meta
    case shift
    /// A value this version doesn't know.
    case unknown(String)

    public init(rawValue: String) {
        switch rawValue {
        case "Alt": self = .alt
        case "Control": self = .control
        case "Meta": self = .meta
        case "Shift": self = .shift
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .alt: "Alt"
        case .control: "Control"
        case .meta: "Meta"
        case .shift: "Shift"
        case .unknown(let value): value
        }
    }
}

public struct OpenPage: Codable, Hashable, Sendable {
    public var url: String

    public init(url: String) {
        self.url = url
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

public enum PointerButton: RawRepresentable, Codable, Hashable, Sendable {
    case left
    case right
    case middle
    /// A value this version doesn't know.
    case unknown(String)

    public init(rawValue: String) {
        switch rawValue {
        case "left": self = .left
        case "right": self = .right
        case "middle": self = .middle
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .left: "left"
        case .right: "right"
        case .middle: "middle"
        case .unknown(let value): value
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
    public var browser: Browser?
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
        browser: Browser? = nil,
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
        self.browser = browser
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public struct Browser: Decodable, Hashable, Sendable {
        public var url: String

        public init(url: String) {
            self.url = url
        }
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
