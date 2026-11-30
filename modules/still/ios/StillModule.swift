import ExpoModulesCore
import UIKit

public class StillModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermStill")

    View(StillSourceView.self) {
      AsyncFunction("take") { (view: StillSourceView) in
        view.take()
      }.runOnQueue(.main)

      AsyncFunction("clear") { (view: StillSourceView) in
        view.clear()
      }.runOnQueue(.main)
    }

    View(StillPictureView.self) {}
  }
}

/**
 * Its children, as usual, and on request a picture of them as they show now, which the first
 * `StillPictureView` among them shows at once and until cleared.
 */
class StillSourceView: ExpoView {
  /**
   * The pixels that show now, copied. The render server's own copy (`snapshotView`) shares the
   * surfaces SwiftUI draws into, so text drawn after shows in it, misplaced.
   */
  func take() {
    let format = UIGraphicsImageRendererFormat.preferred()
    let image = UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
      _ = drawHierarchy(in: bounds, afterScreenUpdates: false)
    }
    firstPicture(in: self)?.show(image)
  }

  func clear() {
    firstPicture(in: self)?.show(nil)
  }

  private func firstPicture(in view: UIView) -> StillPictureView? {
    for child in view.subviews {
      if let picture = child as? StillPictureView { return picture }
      if let picture = firstPicture(in: child) { return picture }
    }
    return nil
  }
}

/**
 * The picture its source took, from its top-left, at the size it was taken. It shows in the
 * frame it is added in, as it needs no drawing, before the content can change under it.
 */
class StillPictureView: ExpoView {
  private let picture = UIImageView()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    picture.contentMode = .topLeft
    addSubview(picture)
  }

  func show(_ image: UIImage?) {
    picture.image = image
    picture.frame = CGRect(origin: .zero, size: image?.size ?? .zero)
  }
}
