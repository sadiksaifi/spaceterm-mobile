package expo.modules.still

import android.content.Context
import android.graphics.Canvas
import android.graphics.Picture
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class StillModule : Module() {
  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermStill")

    View(StillSourceView::class) {
      // `moving` is for iOS, whose copy of moving views is a frame late; a recording never is.
      AsyncFunction("take") { view: StillSourceView, picture: Int, _: Boolean -> view.take(picture) }
        .runOnQueue(Queues.MAIN)
      AsyncFunction("clear") { view: StillSourceView -> view.clear() }.runOnQueue(Queues.MAIN)
    }

    View(StillPictureView::class) {}

    View(StillLayerView::class) {}
  }
}

/** The source has no picture view of that number to show its picture in. */
class StillNotTakenException : CodedException("The view has no picture view to show its picture in")

/**
 * Its children, as usual, and on request a picture of them as they show now, which one of the
 * `StillPictureView`s among them shows at once and until cleared.
 */
class StillSourceView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /**
   * A recording of how its children draw now, not a copy of their pixels, shown in the picture view
   * numbered `index` in the order the views were added, in place of any other's picture. It shows
   * from the next frame, before the content can change under it.
   */
  fun take(index: Int) {
    val all = pictures(this)
    if (index !in all.indices) throw StillNotTakenException()
    val picture = Picture()
    val canvas = picture.beginRecording(width.coerceAtLeast(1), height.coerceAtLeast(1))
    draw(canvas)
    picture.endRecording()
    all.forEachIndexed { each, view -> view.show(if (each == index) picture else null) }
  }

  fun clear() {
    pictures(this).forEach { it.show(null) }
  }

  private fun pictures(view: ViewGroup): List<StillPictureView> =
    (0 until view.childCount).flatMap { index ->
      when (val child = view.getChildAt(index)) {
        is StillPictureView -> listOf(child)
        is ViewGroup -> pictures(child)
        else -> emptyList()
      }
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
    layerView()?.shows = picture != null
  }

  /** The layer this picture is in, if any. */
  private fun layerView(): StillLayerView? {
    var view = parent
    while (view != null) {
      if (view is StillLayerView) return view
      view = view.parent
    }
    return null
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    shown?.let { canvas.drawPicture(it) }
  }
}

/**
 * What the app draws around one picture. It shows only while that picture has one, so a picture
 * taken into another layer takes this layer's place whole, in the same frame.
 */
class StillLayerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var shows = false
    set(value) {
      field = value
      alpha = if (value) 1f else 0f
    }

  init {
    alpha = 0f
  }
}
