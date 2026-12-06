import UIKit

/**
 * Reads the pasteboard's text for programs, off the main thread: the system may ask the person
 * first, and the read waits for their answer while the terminal goes on drawing.
 *
 * Where SpaceTerm's Paste from Other Apps is set to Ask, the answer often comes after the
 * Machine stopped waiting for it. Once one has, programs' reads are refused at once, without
 * reading or asking, until the app next comes to the front, when the setting may have changed.
 * Main thread only, but for the read itself.
 */
final class PasteboardReads {
  static let shared = PasteboardReads()
  /** A read that takes this long waited for the person: the system asked them first. */
  private static let askedAfter: TimeInterval = 0.3
  private let queue = DispatchQueue(label: "SpaceTerm.pasteboard-reads", qos: .userInitiated)
  private var reading = false
  private var refusing = false
  /** Whether the person was told why programs' reads are refused, which they are once. */
  private var told = false

  private init() {
    NotificationCenter.default.addObserver(
      self, selector: #selector(appShown), name: UIApplication.willEnterForegroundNotification,
      object: nil)
  }

  @objc private func appShown() {
    refusing = false
  }

  /**
   * Reads the text and gives it on the main thread: empty when the pasteboard has none, and `nil`
   * where the person keeps it from this app, while reads are refused, or while another is under
   * way. `asked` is whether the system asked the person first.
   */
  func read(_ done: @escaping (_ text: String?, _ asked: Bool) -> Void) {
    guard !reading, !refusing else { return done(nil, false) }
    reading = true
    let start = ProcessInfo.processInfo.systemUptime
    queue.async {
      // Whether it has text is known without asking.
      let pasteboard = UIPasteboard.general
      let text = pasteboard.hasStrings ? pasteboard.string : ""
      let asked = ProcessInfo.processInfo.systemUptime - start >= Self.askedAfter
      DispatchQueue.main.async {
        self.reading = false
        done(text, asked)
      }
    }
  }

  /**
   * Refuses programs' reads until the app next comes to the front, as an answer came too late.
   * Whether to tell the person why, which is so only the first time.
   */
  func refuse() -> Bool {
    refusing = true
    defer { told = true }
    return !told
  }
}
