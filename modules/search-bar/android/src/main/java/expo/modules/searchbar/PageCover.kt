package expo.modules.searchbar

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Picture
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.Window
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.android.awaitFrame
import kotlinx.coroutines.withTimeoutOrNull

/**
 * A still picture of a window, drawn over a page in the page's own overlay, so it moves with the
 * page in the stack's transitions. Until `unshield()`, the whole window takes no touch either, as
 * the next screen takes touches before it shows. The picture goes when the page leaves its window,
 * and `onRemoved` hears when it goes.
 */
internal class PageCover private constructor(
  private val page: View,
  private val picture: Picture?,
  private val pictureX: Float,
  private val pictureY: Float,
  color: Int,
  private val onRemoved: (PageCover) -> Unit
) : View.OnAttachStateChangeListener {
  private var removed = false
  private val shield = View(page.context)
  private val background = Paint().apply { this.color = color }
  private val drawable =
    object : Drawable() {
      override fun draw(canvas: Canvas) {
        canvas.drawRect(bounds, background)
        picture ?: return
        canvas.save()
        canvas.translate(pictureX, pictureY)
        canvas.drawPicture(picture)
        canvas.restore()
      }

      override fun setAlpha(alpha: Int) = Unit

      override fun setColorFilter(colorFilter: ColorFilter?) = Unit

      @Deprecated("Deprecated in Java")
      override fun getOpacity() = PixelFormat.OPAQUE
    }

  init {
    drawable.setBounds(0, 0, page.width, page.height)
    page.overlay.add(drawable)
    page.addOnAttachStateChangeListener(this)

    shield.isClickable = true
    shield.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    (page.rootView as? ViewGroup)?.let { root ->
      root.addView(shield, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
      // React Native ignores layout requests from inside its views, so the shield takes the
      // window's size here to take touches at once.
      shield.measure(
        View.MeasureSpec.makeMeasureSpec(root.width, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(root.height, View.MeasureSpec.EXACTLY)
      )
      shield.layout(0, 0, root.width, root.height)
    }
  }

  /** Waits until the screen shows the picture, at most `timeoutMs`. */
  suspend fun awaitShown(timeoutMs: Long) {
    withTimeoutOrNull(timeoutMs) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val observer = page.viewTreeObserver
        val committed = CompletableDeferred<Unit>()
        val onCommit = Runnable { committed.complete(Unit) }
        observer.registerFrameCommitCallback(onCommit)
        try {
          page.invalidate()
          committed.await()
        } finally {
          // A wait cut short leaves the callback with the window, and this cover with it, until the
          // next frame. The observer belongs to the main thread, where this coroutine resumes; a
          // cancellation handler can run on the timeout's thread.
          if (observer.isAlive) observer.unregisterFrameCommitCallback(onCommit)
        }
      } else {
        // Two frames: one draws the picture, and the next shows it.
        repeat(2) { awaitFrame() }
      }
    }
  }

  /** Lets the window take touches again. */
  fun unshield() {
    (shield.parent as? ViewGroup)?.removeView(shield)
  }

  /** Removes the picture and the shield. Doing it again does nothing. */
  fun remove() {
    if (removed) return
    removed = true
    unshield()
    page.removeOnAttachStateChangeListener(this)
    page.overlay.remove(drawable)
    onRemoved(this)
  }

  /**
   * `remove()` once the window is done drawing. Android can take a page out of its window while the
   * window draws, and no view may leave the window then.
   */
  fun removeLater() {
    Handler(Looper.getMainLooper()).post(::remove)
  }

  override fun onViewAttachedToWindow(view: View) = Unit

  // The stack takes a page out of the window once the next screen covers it, and nothing on the
  // page shows until the page is back.
  override fun onViewDetachedFromWindow(view: View) = removeLater()

  companion object {
    /**
     * Covers `page` with `color`, and with a picture of what `window` shows now when `recordWindow`
     * is true. Returns null when the page is out of its window, as the cover would never hear it
     * leave, or when either has no size.
     */
    fun over(
      page: View,
      window: Window,
      color: Int,
      recordWindow: Boolean,
      onRemoved: (PageCover) -> Unit
    ): PageCover? {
      val decor = window.decorView
      if (!page.isAttachedToWindow) return null
      if (page.width == 0 || page.height == 0 || decor.width == 0 || decor.height == 0) return null
      // A recording of the window's drawing, not a copy of its pixels: Android draws it again
      // with the page, which needs no copy from the screen and holds little memory.
      val picture =
        if (recordWindow) {
          Picture().apply {
            decor.draw(beginRecording(decor.width, decor.height))
            endRecording()
          }
        } else {
          null
        }
      val pageAt = IntArray(2).also { page.getLocationOnScreen(it) }
      val windowAt = IntArray(2).also { decor.getLocationOnScreen(it) }
      return PageCover(
        page,
        picture,
        (windowAt[0] - pageAt[0]).toFloat(),
        (windowAt[1] - pageAt[1]).toFloat(),
        color,
        onRemoved
      )
    }
  }
}
