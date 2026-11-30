package expo.modules.still

import android.content.Context
import android.graphics.Canvas
import android.graphics.Picture
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class StillModule : Module() {
  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermStill")

    View(StillSourceView::class) {
      AsyncFunction("take") { view: StillSourceView -> view.take() }.runOnQueue(Queues.MAIN)
      AsyncFunction("clear") { view: StillSourceView -> view.clear() }.runOnQueue(Queues.MAIN)
    }

    View(StillPictureView::class) {}
  }
}

/**
 * Its children, as usual, and on request a picture of them as they show now, which the first
 * `StillPictureView` among them shows at once and until cleared.
 */
class StillSourceView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /**
   * A recording of how its children draw now, not a copy of their pixels. It shows from the next
   * frame, before the content can change under it.
   */
  fun take() {
    val picture = Picture()
    val canvas = picture.beginRecording(width.coerceAtLeast(1), height.coerceAtLeast(1))
    draw(canvas)
    picture.endRecording()
    firstPicture(this)?.show(picture)
  }

  fun clear() {
    firstPicture(this)?.show(null)
  }

  private fun firstPicture(view: ViewGroup): StillPictureView? {
    for (index in 0 until view.childCount) {
      when (val child = view.getChildAt(index)) {
        is StillPictureView -> return child
        is ViewGroup -> firstPicture(child)?.let { return it }
      }
    }
    return null
  }
}

/** The picture its source took, from its top-left, at the size it was taken. */
class StillPictureView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var shown: Picture? = null

  init {
    setWillNotDraw(false)
  }

  fun show(picture: Picture?) {
    shown = picture
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    shown?.let { canvas.drawPicture(it) }
  }
}
