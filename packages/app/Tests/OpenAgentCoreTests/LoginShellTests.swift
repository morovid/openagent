import Foundation
import Testing
@testable import OpenAgentCore

struct LoginShellTests {
    private func environment(shell: String) -> [String: String] {
        let shell = URL(filePath: #filePath).appending(path: "../Shells/\(shell)").standardizedFileURL
        return ["SHELL": shell.path(percentEncoded: false), "PATH": "/usr/bin:/bin"]
    }

    @Test func asksTheShellForThePath() async {
        let path = await terminalPath(environment: environment(shell: "login-shell"))
        #expect(path == "/from/shell:/usr/local/bin:/opt/homebrew/bin")
    }

    @Test func doesNotWaitForAShellThatHangs() async {
        let path = await terminalPath(
            environment: environment(shell: "hanging-shell"),
            within: .milliseconds(200)
        )
        #expect(path == "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin")
    }
}
