import Foundation
import OpenAgentCore
import Testing
@testable import OpenAgent

struct DescriptionTests {
    @Test func describesAFailedStep() {
        let usage = Usage.Reported(inputTokens: 0, outputTokens: 20)
        let body = EventBody.stepFinished(.init(
            step: .writeTests,
            attempt: 2,
            durationMs: 3000,
            result: .fail(.init(reason: "Race condition", outputs: [], usage: .reported(usage)))
        ))
        let description = body.description
        #expect(description.title == "Write tests (attempt 2) failed")
        #expect(description.detail?.hasPrefix("Race condition\n") == true)
        #expect(description.detail?.hasSuffix("0 tokens in, 20 out") == true)
    }

    @Test func namesWhatItDoesNotKnow() {
        #expect(EventBody.unknown("run.paused").description.title == "Run paused")
        #expect(StepName.unknown("deploy").title == "Deploy")
        #expect(StepName.qa.title == "QA")
    }

    @Test func aRunIsNamedByTheFirstLineOfItsRequest() {
        let run = Run(
            id: "1",
            project: "/work/notes",
            request: "Add search\nIt looks in titles",
            status: .created,
            increments: [],
            siteRequests: [],
            createdAt: .now,
            updatedAt: .now
        )
        #expect(run.title == "Add search")
        #expect(run.projectName == "notes")
    }

    @Test func aBuildWithoutTheEngineSaysSo() async {
        await #expect(throws: EngineError.self) { try await BundledEngine.command() }
    }
}
