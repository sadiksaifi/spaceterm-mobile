// swift-tools-version: 6.0
// The edge swipe's landing math, built on the Mac for its tests: `mise run test:swift`. The app
// builds the same file in the module's pod.
import PackageDescription

let package = Package(
  name: "EdgeSwipe",
  platforms: [.macOS(.v14)],
  targets: [
    .target(
      name: "SwipeFit",
      path: "ios",
      exclude: ["EdgeSwipe.podspec", "EdgeSwipeModule.swift"],
      sources: ["SwipeFit.swift"]
    ),
    .testTarget(name: "SwipeFitTests", dependencies: ["SwipeFit"], path: "tests"),
  ]
)
