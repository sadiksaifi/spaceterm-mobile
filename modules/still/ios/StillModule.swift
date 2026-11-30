import ExpoModulesCore
import UIKit

public class StillModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermStill")

    View(StillSourceView.self) {
      AsyncFunction("take") { (view: StillSourceView) -> Int in
        view.take()
      }.runOnQueue(.main)
    }

    View(StillPictureView.self) {
      Prop("picture") { (view: StillPictureView, picture: Int) in
        view.show(picture)
      }
    }
  }
}

/** The last picture taken. A new one replaces it; a view showing it keeps it. */
private enum Stills {
  static var count = 0
  static var last: (id: Int, view: UIView)?
}

/**
 * Its children, as usual, and a picture of them as they show now on request, which the first
 * `StillPictureView` among them shows at once.
 */
class StillSourceView: ExpoView {
  /**
   * The render server's copy of what shows now, which never changes after. It shows in the frame
   * it is added in, as it needs no drawing, before the content can change under it.
   */
  func take() -> Int {
    let copy = snapshotView(afterScreenUpdates: false) ?? UIView()
    Stills.count += 1
    Stills.last = (Stills.count, copy)
    firstPicture(in: self)?.show(Stills.count)
    return Stills.count
  }

  private func firstPicture(in view: UIView) -> StillPictureView? {
    for child in view.subviews {
      if let picture = child as? StillPictureView { return picture }
      if let picture = firstPicture(in: child) { return picture }
    }
    return nil
  }
}

/** The picture `picture` names, from its top-left, at the size it was taken. 0 shows none. */
class StillPictureView: ExpoView {
  private var shown: (id: Int, view: UIView)?

  func show(_ picture: Int) {
    if shown?.id == picture { return }
    shown?.view.removeFromSuperview()
    shown = nil
    guard let last = Stills.last, last.id == picture else { return }
    shown = last
    addSubview(last.view)
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if let view = shown?.view {
      view.frame = CGRect(origin: .zero, size: view.bounds.size)
    }
  }
}
