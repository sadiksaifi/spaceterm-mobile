import ExpoModulesCore
import UIKit

public class StillModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermStill")

    View(StillSourceView.self) {
      AsyncFunction("take") { (view: StillSourceView, picture: Int, moving: Bool) in
        try view.take(into: picture, moving: moving)
      }.runOnQueue(.main)

      AsyncFunction("clear") { (view: StillSourceView) in
        view.clear()
      }.runOnQueue(.main)
    }

    View(StillPictureView.self) {}

    View(StillLayerView.self) {}
  }
}

/// The source could not copy all of what shows, or has no picture view to show the copy in.
final class StillNotTakenException: Exception {
  override var reason: String {
    "The view's content could not be copied, or it has no picture view to show the copy in"
  }
}

/**
 * Its children, as usual, and on request a picture of them as they show now, which one of the
 * `StillPictureView`s among them shows at once and until cleared.
 */
class StillSourceView: ExpoView {
  /**
   * The pixels that show now, copied, and shown in the picture view numbered `index` in the order
   * the views were added, in place of any other's picture, in one frame. The render server's own
   * copy (`snapshotView`) shares the surfaces SwiftUI draws into, so text drawn after shows in it,
   * misplaced. Throws, and changes no picture, when UIKit could not copy every view.
   *
   * UIKit copies the frame on screen, which is one frame behind views that are `moving`: their
   * picture would step back by that frame. For those it draws the views as they are now instead,
   * which takes longer.
   */
  func take(into index: Int, moving: Bool) throws {
    let all = pictures(in: self)
    guard all.indices.contains(index) else { throw StillNotTakenException() }
    var whole = false
    let format = UIGraphicsImageRendererFormat.preferred()
    let image = UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
      whole = drawHierarchy(in: bounds, afterScreenUpdates: moving)
    }
    guard whole else { throw StillNotTakenException() }
    for (each, picture) in all.enumerated() {
      picture.show(each == index ? image : nil)
    }
  }

  func clear() {
    pictures(in: self).forEach { $0.show(nil) }
  }

  private func pictures(in view: UIView) -> [StillPictureView] {
    view.subviews.flatMap { child -> [StillPictureView] in
      if let picture = child as? StillPictureView { return [picture] }
      return pictures(in: child)
    }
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
    layerView?.shows = image != nil
  }

  /// The layer this picture is in, if any.
  private var layerView: StillLayerView? {
    var view = superview
    while let each = view {
      if let layer = each as? StillLayerView { return layer }
      view = each.superview
    }
    return nil
  }
}

/**
 * What the app draws around one picture. It shows only while that picture has one, so a picture
 * taken into another layer takes this layer's place whole, in the same frame. React Native sets
 * `isHidden` from the layout, so the layer shows by its alpha.
 */
class StillLayerView: ExpoView {
  var shows = false {
    didSet { alpha = shows ? 1 : 0 }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    alpha = 0
  }
}
