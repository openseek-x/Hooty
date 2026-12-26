// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "HootyComputer",
    platforms: [.macOS("26.2")],
    products: [.library(name: "ComputerCore", targets: ["ComputerCore"])],
    targets: [
        .target(name: "ComputerCore"),
        .executableTarget(name: "ComputerLab", dependencies: ["ComputerCore"]),
        .executableTarget(name: "ComputerFixture", dependencies: ["ComputerCore"]),
        .executableTarget(name: "ComputerBridge", dependencies: ["ComputerCore"]),
        .testTarget(name: "ComputerCoreTests", dependencies: ["ComputerCore"]),
    ]
)
