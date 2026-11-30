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
    }

    View(StillPictureView::class) {
      Prop("picture") { view: StillPictureView, picture: Int -> view.show(picture) }
    }
  }
}

/** The last picture taken. A new one replaces it; a view showing it keeps it. */
private object Stills {
  var count = 0
  var last: Pair<Int, Picture>? = null
}

/**
 * Its children, as usual, and a picture of them as they show now on request, which the first
 * `StillPictureView` among them shows at once.
 */
class StillSourceView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /**
   * A recording of how its children draw now, not a copy of their pixels. It shows from the next
   * frame, before the content can change under it.
   */
  fun take(): Int {
    val picture = Picture()
    val canvas = picture.beginRecording(width.coerceAtLeast(1), height.coerceAtLeast(1))
    draw(canvas)
    picture.endRecording()
    Stills.count += 1
    Stills.last = Stills.count to picture
    firstPicture(this)?.show(Stills.count)
    return Stills.count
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

/** The picture `picture` names, from its top-left, at the size it was taken. 0 shows none. */
class StillPictureView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var shown: Pair<Int, Picture>? = null

  init {
    setWillNotDraw(false)
  }

  fun show(picture: Int) {
    if (shown?.first == picture) return
    shown = Stills.last?.takeIf { it.first == picture }
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    shown?.let { canvas.drawPicture(it.second) }
  }
}
