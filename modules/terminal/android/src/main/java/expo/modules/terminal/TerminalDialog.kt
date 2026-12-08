package expo.modules.terminal

import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import expo.modules.keyrow.AppTheme

/**
 * A Material dialog over the terminal's screen, as the app's other dialogs are: the title, a
 * message that scrolls once the dialog runs out of height, and a filled action beside an outlined
 * Cancel, or alone where it only closes the dialog. One shows at a time: another takes its place.
 */
internal class TerminalDialog(private val host: View) {
  private var view: ComposeView? = null
  private var answer: ((Boolean) -> Unit)? = null

  /** Whether a dialog shows. */
  val shown: Boolean
    get() = view != null

  /**
   * Shows the dialog. `onAnswer` hears true for `confirm` and false for `cancel`, Back or a tap
   * outside, once; nothing once `dismiss` takes the dialog away first.
   */
  fun show(title: String, message: String, confirm: String, cancel: String?, onAnswer: (Boolean) -> Unit) {
    dismiss()
    val content = host.rootView.findViewById<ViewGroup>(android.R.id.content) ?: return onAnswer(false)
    answer = onAnswer
    val view = ComposeView(content.context).apply {
      setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
      setContent {
        AppTheme {
          AlertDialog(
            onDismissRequest = { answered(false) },
            title = { Text(title) },
            text = { Text(message, modifier = Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { Button(onClick = { answered(true) }) { Text(confirm) } },
            dismissButton = cancel?.let { { OutlinedButton(onClick = { answered(false) }) { Text(it) } } }
          )
        }
      }
    }
    content.addView(view, FrameLayout.LayoutParams(0, 0))
    this.view = view
  }

  /** Takes the dialog away without an answer. */
  fun dismiss() {
    answer = null
    val view = view ?: return
    this.view = null
    // The terminal may close while the window draws, as when its screen animates away, and a view
    // taken out then crashes the app; it goes once the frame is done.
    view.visibility = View.GONE
    view.post { (view.parent as? ViewGroup)?.removeView(view) }
  }

  private fun answered(confirm: Boolean) {
    val answer = answer ?: return
    dismiss()
    answer(confirm)
  }
}
