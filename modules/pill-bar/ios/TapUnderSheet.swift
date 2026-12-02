import SwiftUI
import UIKit

/**
 * Gives the view it is behind a touch that lands on its place while a sheet on its way down still
 * covers that place. UIKit gives such a touch to nothing, so a tap on a button the falling sheet
 * has not cleared yet is lost. Who the touch is for is read from the sheet alone. A sheet that
 * stands, or that a finger holds, takes the touch itself, and this view is not asked. A sheet let
 * go to leave takes no touch on its rows, so a touch on the button's place is the button's.
 */
struct TapUnderSheet: UIViewRepresentable {
  func makeUIView(context: Context) -> Place { Place() }

  func updateUIView(_ place: Place, context: Context) {}

  /** Marks the place, and is asked for its window's touches while it is in one. */
  final class Place: UIView {
    private lazy var gate = Gate(place: self)

    override init(frame: CGRect) {
      super.init(frame: frame)
      isUserInteractionEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
      fatalError("init(coder:) has not been implemented")
    }

    override func willMove(toWindow next: UIWindow?) {
      super.willMove(toWindow: next)
      gate.removeFromSuperview()
      guard let next else { return }
      // Over the window's first view, which holds the screen, and under what is presented later.
      gate.frame = next.bounds
      next.insertSubview(gate, at: min(1, next.subviews.count))
    }

    /**
     * Called with each touch the window looks for a view under, at `point` in the window, once
     * what is presented over the screen has let it by. A presented view on its way out lets it by
     * the first time the window looks, to find the touch's window, and takes it the second time,
     * to give it to nothing. So it stops taking touches until the window has looked both times.
     */
    fileprivate func found(_ point: CGPoint) {
      guard let window, convert(bounds, to: nil).contains(point),
        var top = window.rootViewController
      else { return }
      while let next = top.presentedViewController { top = next }
      guard top !== window.rootViewController, top.isBeingDismissed,
        let cover = top.presentationController?.containerView, cover.isUserInteractionEnabled
      else { return }
      // A sheet a finger still holds, or one let go to come back, is not on its way out.
      if let leaving = top.transitionCoordinator, leaving.isInteractive || leaving.isCancelled {
        return
      }
      cover.isUserInteractionEnabled = false
      DispatchQueue.main.async { cover.isUserInteractionEnabled = true }
    }
  }

  /** In the window over the screen, where it sees each touch looked for there and takes none. */
  final class Gate: UIView {
    private weak var place: Place?

    init(place: Place) {
      self.place = place
      super.init(frame: .zero)
      autoresizingMask = [.flexibleWidth, .flexibleHeight]
      isUserInteractionEnabled = false
      isAccessibilityElement = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
      fatalError("init(coder:) has not been implemented")
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
      if event?.type == .touches { place?.found(convert(point, to: nil)) }
      return nil
    }
  }
}
