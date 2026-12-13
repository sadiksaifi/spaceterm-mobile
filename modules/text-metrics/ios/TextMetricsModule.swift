import ExpoModulesCore
import UIKit

public class TextMetricsModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermTextMetrics")

    OnCreate {
      TextSize.follow()
    }

    Function("lineHeight") { (textStyle: String, weight: String) -> [String: Double] in
      guard let style = TextSize.styles[textStyle] else { throw UnknownTextStyleException(textStyle) }
      let fontWeight = TextSize.weights[weight] ?? .regular
      return [
        "current": TextSize.lineHeight(style, fontWeight, TextSize.current),
        "standard": TextSize.lineHeight(style, fontWeight, .large),
      ]
    }
  }
}

/// The text size the person chose, which UIKit gives on the main thread only. JavaScript asks
/// for line heights on its own thread, so the size is kept here as the system changes it.
private enum TextSize {
  private static let lock = NSLock()
  private static var category = UIContentSizeCategory.large
  private static var observer: NSObjectProtocol?

  static var current: UIContentSizeCategory {
    if Thread.isMainThread { return MainActor.assumeIsolated { UIApplication.shared.preferredContentSizeCategory } }
    return lock.withLock { category }
  }

  static func follow() {
    let read = {
      MainActor.assumeIsolated {
        let now = UIApplication.shared.preferredContentSizeCategory
        lock.withLock { category = now }
      }
    }
    if Thread.isMainThread { read() } else { DispatchQueue.main.async(execute: read) }
    lock.withLock {
      guard observer == nil else { return }
      observer = NotificationCenter.default.addObserver(
        forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: .main
      ) { _ in read() }
    }
  }

  /// The height of a line in SwiftUI's font for `style` at `weight`, at the text size `category`.
  static func lineHeight(
    _ style: UIFont.TextStyle, _ weight: UIFont.Weight, _ category: UIContentSizeCategory
  ) -> Double {
    let traits = UITraitCollection(preferredContentSizeCategory: category)
    let size = UIFont.preferredFont(forTextStyle: style, compatibleWith: traits).pointSize
    return Double(UIFont.systemFont(ofSize: size, weight: weight).lineHeight)
  }

  /// SwiftUI's names for the text styles and weights.
  static let styles: [String: UIFont.TextStyle] = [
    "largeTitle": .largeTitle, "title": .title1, "title2": .title2, "title3": .title3,
    "headline": .headline, "subheadline": .subheadline, "body": .body, "callout": .callout,
    "footnote": .footnote, "caption": .caption1, "caption2": .caption2,
  ]
  static let weights: [String: UIFont.Weight] = [
    "ultraLight": .ultraLight, "thin": .thin, "light": .light, "regular": .regular,
    "medium": .medium, "semibold": .semibold, "bold": .bold, "heavy": .heavy, "black": .black,
  ]
}

final class UnknownTextStyleException: GenericException<String>, @unchecked Sendable {
  override var reason: String {
    "'\(param)' is not a SwiftUI text style"
  }
}
