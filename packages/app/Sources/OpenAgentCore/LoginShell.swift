import Foundation

/// An app opened from the Finder doesn't get the `PATH` of the user's terminal, so tools such as
/// `container` would not be found. This asks the user's shell for it.
public func terminalPath(
    environment: [String: String] = ProcessInfo.processInfo.environment,
    within limit: Duration = .seconds(5)
) async -> String {
    let own = environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"
    let fromShell = await shellPath(environment["SHELL"] ?? "/bin/zsh", environment, limit)
    var folders = (fromShell ?? own).split(separator: ":").map(String.init)
    for usual in ["/usr/local/bin", "/opt/homebrew/bin"] where !folders.contains(usual) {
        folders.append(usual)
    }
    return folders.joined(separator: ":")
}

private func shellPath(
    _ shell: String,
    _ environment: [String: String],
    _ limit: Duration
) async -> String? {
    // A file, because a program that the shell leaves in the background would keep a pipe open.
    let output = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    guard FileManager.default.createFile(
        atPath: output.path(percentEncoded: false),
        contents: nil,
        attributes: [.posixPermissions: 0o600]
    ) else { return nil }
    defer { try? FileManager.default.removeItem(at: output) }

    let process = Process()
    process.executableURL = URL(filePath: shell)
    process.arguments = ["-l", "-i", "-c", "/usr/bin/env"]
    process.environment = environment
    process.standardInput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    do {
        process.standardOutput = try FileHandle(forWritingTo: output)
        try process.run()
    } catch {
        return nil
    }
    let deadline = ContinuousClock.now + limit
    while process.isRunning, ContinuousClock.now < deadline {
        try? await Task.sleep(for: .milliseconds(20))
        if Task.isCancelled { break }
    }
    if process.isRunning {
        kill(process.processIdentifier, SIGKILL)
        return nil
    }
    guard let text = try? String(contentsOf: output, encoding: .utf8) else { return nil }
    let line = text.split(separator: "\n").last { $0.hasPrefix("PATH=") }
    return line.map { String($0.dropFirst("PATH=".count)) }
}
