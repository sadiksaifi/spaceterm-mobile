@file:OptIn(ExperimentalMaterial3ExpressiveApi::class)

package expo.modules.terminal

import android.content.Context
import android.graphics.RectF
import android.os.Build
import android.text.format.Formatter
import android.view.HapticFeedbackConstants
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import expo.modules.keyrow.AppTheme
import java.text.NumberFormat
import kotlin.math.floor
import uniffi.spaceterm_mobile.UploadFailure
import uniffi.spaceterm_mobile.UploadPhase
import uniffi.spaceterm_mobile.UploadStatus

/**
 * The upload of attached files, in a Material capsule under the top app bar: a ring that fills
 * with the share done, what it is doing and how much, and Cancel. A failed upload says why, with
 * Try again and Cancel, or only Dismiss when trying again cannot help. It shows only while
 * `UploadStatus` says so. The view spans the terminal's width; touches outside the capsule reach
 * the terminal under it, and the terminal leaves those inside it to the capsule: see `hits`.
 */
internal class UploadPill(context: Context) {
  var text by mutableStateOf(UploadText())
  var onCancel: () -> Unit = {}
  /** Clears a failure Try Again cannot mend, leaving the rest of the upload. */
  var onDismiss: () -> Unit = {}
  var onRetry: () -> Unit = {}
  private var status by mutableStateOf<UploadStatus?>(null)
  /** Where the capsule is in `view`, while it shows. */
  private var capsule: RectF? = null

  val view = ComposeView(context).apply {
    setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
    setContent { AppTheme { Pill() } }
  }

  /** Shows `status`, or leaves without it. */
  fun show(status: UploadStatus?) {
    this.status = status
  }

  /** Whether the capsule shows at `x`, `y` in the coordinates of `view`'s parent. */
  fun hits(x: Float, y: Float): Boolean =
    status != null && capsule?.contains(x - view.left, y - view.top) == true

  @Composable
  private fun Pill() {
    // What leaves keeps showing what it showed as it goes.
    var last by remember { mutableStateOf<UploadStatus?>(null) }
    status?.let { last = it }
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp), contentAlignment = Alignment.TopCenter) {
      AnimatedVisibility(
        visible = status != null,
        enter = fadeIn() + scaleIn(initialScale = 0.9f) + slideInVertically { -it / 3 },
        exit = fadeOut() + scaleOut(targetScale = 0.9f) + slideOutVertically { -it / 3 }
      ) {
        last?.let { Capsule(it) }
      }
    }
  }

  @Composable
  private fun Capsule(status: UploadStatus) {
    val colors = MaterialTheme.colorScheme
    val context = LocalContext.current
    val view = LocalView.current
    val failure = (status.phase as? UploadPhase.Failed)?.failure
    LaunchedEffect(failure) {
      if (failure != null) {
        view.performHapticFeedback(
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
        )
      }
    }
    Surface(
      shape = CircleShape,
      color = colors.surfaceContainerHigh,
      shadowElevation = 3.dp,
      // One width whatever it says, so Cancel stays under the finger as the words change.
      modifier = Modifier.widthIn(max = WIDTH).fillMaxWidth().onGloballyPositioned {
        val bounds = it.boundsInRoot()
        capsule = RectF(bounds.left, bounds.top, bounds.right, bounds.bottom)
      }
    ) {
      Row(
        Modifier
          .fillMaxWidth()
          .heightIn(min = 48.dp)
          .padding(start = if (failure == null) 14.dp else 12.dp, end = 4.dp)
          .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
      ) {
        if (failure == null) {
          val fraction by animateFloatAsState(status.fraction.toFloat(), label = "upload")
          CircularProgressIndicator(
            progress = { fraction },
            modifier = Modifier.size(20.dp),
            strokeWidth = 2.5.dp,
            trackColor = colors.secondaryContainer,
            gapSize = 0.dp
          )
          val label = when (status.phase) {
            UploadPhase.Preparing -> text.preparing
            else -> text.uploading.replace("{size}", Formatter.formatShortFileSize(context, status.total.toLong()))
          }
          Text(label, style = MaterialTheme.typography.titleSmall, color = colors.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
          if (status.phase is UploadPhase.Uploading) {
            Text(percent(status.fraction), style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"), color = colors.onSurfaceVariant)
          }
        } else {
          Icon(painterResource(R.drawable.terminal_upload_error), contentDescription = null, tint = colors.error, modifier = Modifier.size(20.dp))
          Text(message(failure), style = MaterialTheme.typography.bodyMedium, color = colors.onSurface, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
          // A file that could not be read cannot be tried again: the person picks again.
          if (status.retryable) TextButton(onClick = onRetry) { Text(text.tryAgain) }
        }
        val dismisses = failure != null && !status.retryable
        val close = if (dismisses) text.dismiss else text.cancel
        IconButton(onClick = if (dismisses) onDismiss else onCancel) {
          Icon(painterResource(R.drawable.terminal_upload_close), contentDescription = close, tint = colors.onSurfaceVariant)
        }
      }
    }
  }

  private fun message(failure: UploadFailure) = when (failure) {
    UploadFailure.INSUFFICIENT_SPACE -> text.insufficientSpace
    UploadFailure.NOT_PERMITTED -> text.notPermitted
    UploadFailure.IN_USE -> text.inUse
    UploadFailure.DAMAGED -> text.damaged
    UploadFailure.UNREADABLE -> text.unreadable
    UploadFailure.CONNECTION_LOST -> text.connectionLost
    UploadFailure.UNSUPPORTED -> text.unsupported
    UploadFailure.FAILED -> text.failed
  }

  /** The whole share done, which reaches 100 only once every byte is there, as its paths wait. */
  private fun percent(fraction: Double): String =
    NumberFormat.getPercentInstance().format(
      if (fraction >= 1.0) 1.0 else floor(fraction * 100).coerceAtMost(99.0) / 100,
    )
}

/** The capsule's width where the terminal is wider, about a phone's in portrait less margins. */
private val WIDTH = 360.dp
