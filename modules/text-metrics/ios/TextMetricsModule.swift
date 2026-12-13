import CoreText
import ExpoModulesCore
import UIKit

public class TextMetricsModule: Module {
  private var textSize: TextSize?

  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermTextMetrics")

    Events("onTextSizeChange")

    OnCreate { [weak self] in
      self?.textSize = TextSize { [weak self] in
        self?.sendEvent("onTextSizeChange", [:])
      }
    }

    OnDestroy { [weak self] in
      self?.textSize = nil
    }

    // See `measureNames` in index.ts.
    Function("measure") { (textStyle: String, weight: String, texts: [String]) -> [String: Double] in
      guard let style = TextSize.styles[textStyle] else { throw UnknownTextStyleException(textStyle) }
      let fontWeight = TextSize.weights[weight] ?? .regular
      let category = textSize?.current ?? .large
      let font = TextSize.font(style, fontWeight, category)
      // SwiftUI sets a line as tall as the tallest font in it, a fallback font for another
      // script included, so a text is measured with the fonts it falls back to.
      let current = texts.reduce(Double(font.lineHeight)) { tallest, text in
        max(tallest, TextSize.lineHeight(of: text, in: font))
      }
      return [
        "current": current,
        "standard": Double(TextSize.font(style, fontWeight, .large).lineHeight),
        "above": 0,
        "below": 0,
      ]
    }
  }
}

/// The text size the person chose. UIKit gives it on the main thread only, and JavaScript asks
/// for measures on its own thread, so it is kept here as the system changes it, and `changed`
/// runs after each change. Each measure then reads the size the last `changed` told of.
private final class TextSize {
  private let lock = NSLock()
  private var category = UIContentSizeCategory.large
  private var observers: [NSObjectProtocol] = []
  private let changed: () -> Void

  init(changed: @escaping () -> Void) {
    self.changed = changed
    // The size can change while the app is in the background, which the app hears of as it
    // comes back.
    let center = NotificationCenter.default
    for name in [UIContentSizeCategory.didChangeNotification, UIApplication.didBecomeActiveNotification] {
      observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.read()
      })
    }
    if Thread.isMainThread {
      read()
    } else {
      DispatchQueue.main.async { [weak self] in self?.read() }
    }
  }

  deinit {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
  }

  var current: UIContentSizeCategory {
    lock.withLock { category }
  }

  /// On the main thread.
  private func read() {
    let now = MainActor.assumeIsolated { UIApplication.shared.preferredContentSizeCategory }
    let before = lock.withLock {
      let before = category
      category = now
      return before
    }
    if now != before { changed() }
  }

  /// SwiftUI's font for `style` at `weight`, at the text size `category`.
  static func font(
    _ style: UIFont.TextStyle, _ weight: UIFont.Weight, _ category: UIContentSizeCategory
  ) -> UIFont {
    let traits = UITraitCollection(preferredContentSizeCategory: category)
    let size = UIFont.preferredFont(forTextStyle: style, compatibleWith: traits).pointSize
    return UIFont.systemFont(ofSize: size, weight: weight)
  }

  /// The height of `text` on one line in `font` and the fonts the system falls back to for it.
  static func lineHeight(of text: String, in font: UIFont) -> Double {
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
    var ascent: CGFloat = 0
    var descent: CGFloat = 0
    var leading: CGFloat = 0
    CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
    return Double(ascent + descent + leading)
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
