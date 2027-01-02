// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "OpenAgent",
    platforms: [.macOS(.v26)],
    targets: [
        .target(name: "OpenAgentCore"),
        .testTarget(
            name: "OpenAgentCoreTests",
            dependencies: ["OpenAgentCore"],
            exclude: ["Shells"]
        ),
    ]
)

// The rest needs a Mac. Everything that talks to the engine also builds and is tested on Linux.
#if os(macOS)
package.targets += [
    .executableTarget(name: "OpenAgent", dependencies: ["OpenAgentCore", "Speech"]),
    .testTarget(name: "OpenAgentTests", dependencies: ["OpenAgent"]),
    // Made by "npm run app:prepare".
    .binaryTarget(name: "TinyASR", path: "vendor/TinyASR.xcframework"),
    .target(name: "Speech", dependencies: ["TinyASR"]),
    .testTarget(
        name: "SpeechTests",
        dependencies: ["Speech"],
        resources: [.copy("ask-not.wav")]
    ),
]
#endif
