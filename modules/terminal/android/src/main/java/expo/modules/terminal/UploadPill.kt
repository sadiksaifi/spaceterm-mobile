@file:OptIn(ExperimentalMaterial3ExpressiveApi::class, ExperimentalSharedTransitionApi::class)

package expo.modules.terminal

import android.content.Context
import android.graphics.RectF
import android.os.Build
import android.os.SystemClock
import android.text.format.Formatter
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.BoundsTransform
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.animateBounds
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.LookaheadScope
import androidx.compose.ui.layout.approachLayout
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import expo.modules.keyrow.AppTheme
import java.text.NumberFormat
import kotlin.math.ceil
import kotlin.math.floor
import uniffi.spaceterm_mobile.UploadFailure
import uniffi.spaceterm_mobile.UploadPhase
import uniffi.spaceterm_mobile.UploadStatus

/**
 * The upload of attached files, in a Material capsule under the top app bar: a ring that fills
 * with the share done, what it is doing and how much, and Cancel. A failed upload says why, with
 * Try again and Cancel, or only Dismiss when trying again cannot help. It shows only while
 * `UploadStatus` says so. The capsule fits its words up to most of the terminal's width and morphs
 * as they change. The view spans the terminal's width; touches outside the capsule reach the
 * terminal under it, and the terminal leaves those inside it to the capsule: see `hits`.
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
    // Away, the view takes no touch and offers nothing to TalkBack, but keeps the capsule built.
    visibility = View.INVISIBLE
  }

  /** When Cancel was tapped, in `SystemClock.uptimeMillis`, until the upload tells it ended. */
  private var cancelledAt: Long? = null

  /** Shows `status`, or leaves without it. */
  fun show(status: UploadStatus?) {
    if (status == null) {
      cancelledAt = null
    } else {
      // What the upload told before Cancel reached it does not bring the capsule back, unless the
      // upload goes on long after.
      val since = cancelledAt?.let { SystemClock.uptimeMillis() - it }
      if (since != null && since < CANCEL_WAIT) return
      cancelledAt = null
      view.visibility = View.VISIBLE
    }
    this.status = status
  }

  /** Leaves as the finger lifts, not once the upload has told it ended. */
  private fun cancel() {
    cancelledAt = SystemClock.uptimeMillis()
    status = null
    onCancel()
  }

  /** Whether the capsule shows at `x`, `y` in the coordinates of `view`'s parent. */
  fun hits(x: Float, y: Float): Boolean =
    status != null && capsule?.contains(x - view.left, y - view.top) == true

  @Composable
  private fun Pill() {
    // The capsule stays built while away, as building it takes longer than a frame: built anew
    // each time it came in, its first steps would stutter. It is built first, unseen, as the
    // terminal opens. What leaves keeps showing what it showed as it goes.
    var last by remember { mutableStateOf(UploadStatus(UploadPhase.Preparing, 0uL, 0.0, false)) }
    status?.let { last = it }
    val shows = status != null
    // How far the capsule has come in, from 0 away to 1 in place.
    val presence = remember { Animatable(0f) }
    // Away, the capsule changes to what it comes in with at once, rather than morphing as it does.
    var morphs by remember { mutableStateOf(false) }
    LaunchedEffect(shows) {
      if (shows) {
        // It changes, then starts to morph, unseen, and comes in from the frame after, so that
        // its first step is not a leap.
        morphs = true
        withFrameNanos {}
        presence.animateTo(1f, spring(dampingRatio = 0.8f, stiffness = ARRIVE))
      } else {
        presence.animateTo(0f, tween(LEAVE))
        // Unless an upload came to show as it finished leaving.
        if (status == null) {
          morphs = false
          view.visibility = View.INVISIBLE
        }
      }
    }
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
      val widest = maxWidth * MAX_SHARE
      Box(Modifier.padding(horizontal = 16.dp), contentAlignment = Alignment.TopCenter) {
        CompositionLocalProvider(LocalMorphs provides morphs) {
          Box(
            Modifier.graphicsLayer {
              val p = presence.value
              alpha = p.coerceIn(0f, 1f)
              scaleX = 0.9f + 0.1f * p
              scaleY = scaleX
              translationY = -(1 - p) * size.height / 3
            }
          ) {
            LookaheadScope { Capsule(last, widest) }
          }
        }
      }
    }
  }

  /**
   * The capsule and each part of its row move to where the next state puts them together, as
   * the system's own surfaces do, rather than the parts jumping there inside a capsule that
   * follows.
   */
  @Composable
  private fun LookaheadScope.Capsule(status: UploadStatus, widest: Dp) {
    val colors = MaterialTheme.colorScheme
    val context = LocalContext.current
    val view = LocalView.current
    val failure = (status.phase as? UploadPhase.Failed)?.failure
    // A failure buzzes as it shows: as it comes in, or as the capsule showing turns to it.
    val morphs = LocalMorphs.current
    LaunchedEffect(failure, morphs) {
      if (failure != null && morphs) {
        view.performHapticFeedback(
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
        )
      }
    }
    Surface(
      shape = CircleShape,
      color = colors.surfaceContainerHigh,
      shadowElevation = 3.dp,
      modifier = Modifier
        .morphing(this)
        .widthIn(max = widest)
        .onGloballyPositioned {
          val bounds = it.boundsInRoot()
          capsule = RectF(bounds.left, bounds.top, bounds.right, bounds.bottom)
        }
    ) {
      val failing = failure != null
      val uploading = status.phase is UploadPhase.Uploading
      // A file that could not be read cannot be tried again: the person picks again.
      val retries = failing && status.retryable
      Row(
        Modifier
          .heightIn(min = 48.dp)
          .padding(start = if (failing) GAP - WARNING_INSET else GAP)
          .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically
      ) {
        Part(this@Capsule, !failing) {
          val fraction = remember { Animatable(status.fraction.toFloat()) }
          LaunchedEffect(status.fraction, morphs) {
            val to = status.fraction.toFloat()
            if (morphs) fraction.animateTo(to) else fraction.snapTo(to)
          }
          CircularProgressIndicator(
            progress = { fraction.value },
            modifier = Modifier.padding(end = GAP).size(MARK),
            strokeWidth = 2.5.dp,
            trackColor = colors.secondaryContainer,
            gapSize = 0.dp
          )
        }
        Part(this@Capsule, failing) {
          Icon(painterResource(R.drawable.terminal_upload_error), contentDescription = null, tint = colors.error, modifier = Modifier.padding(end = GAP - WARNING_INSET).size(MARK))
        }
        val words = when {
          failure != null -> message(failure)
          status.phase is UploadPhase.Preparing -> text.preparing
          else -> text.uploading.replace("{size}", Formatter.formatShortFileSize(context, status.total.toLong()))
        }
        // The old words go at once, and the new ones fade in as the capsule makes room, laid out
        // at the width they settle at.
        val longest = remember { IntArray(1) }
        Text(
          words,
          style = MaterialTheme.typography.titleSmall,
          color = colors.onSurface,
          // A third line only at the largest text sizes, rather than cutting off why it failed.
          maxLines = 3,
          overflow = TextOverflow.Ellipsis,
          onTextLayout = { layout ->
            longest[0] = (0 until layout.lineCount).maxOf { ceil(layout.getLineRight(it) - layout.getLineLeft(it)).toInt() }
          },
          modifier = Modifier
            .weight(1f, fill = false)
            .morphing(this@Capsule)
            .atSettledSize()
            .then(arriving(words))
            .toLongestLine(longest)
        )
        Part(this@Capsule, uploading) {
          Text(
            percent(status.fraction),
            style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
            color = colors.onSurfaceVariant,
            maxLines = 1,
            modifier = Modifier.padding(start = GAP).atSettledSize()
          )
        }
        Part(this@Capsule, retries) {
          TextButton(onClick = onRetry, modifier = Modifier.padding(start = GAP - TRY_AGAIN_PADDING)) { Text(text.tryAgain) }
        }
        val dismisses = failing && !status.retryable
        val close = if (dismisses) text.dismiss else text.cancel
        // The close button takes the room from what comes before it to the capsule's end, its cross
        // a gap from each. Beside Try again, it takes the room that button leaves after its words.
        Box(
          contentAlignment = Alignment.Center,
          modifier = Modifier
            .overlapping(if (retries) TRY_AGAIN_PADDING else 0.dp)
            .morphing(this@Capsule)
            .size(width = GAP + CROSS + GAP, height = 48.dp)
            .clickable(
              interactionSource = null,
              indication = ripple(bounded = false, radius = 20.dp),
              role = Role.Button,
              onClick = if (dismisses) onDismiss else ::cancel
            )
        ) {
          Icon(painterResource(R.drawable.terminal_upload_close), contentDescription = close, tint = colors.onSurfaceVariant)
        }
      }
    }
  }

  /**
   * A part of the capsule's row. One leaving goes at once, as words or a part fading over those
   * moving into its room would cross them; one arriving takes its room at once and fades in.
   */
  @Composable
  private fun Part(scope: LookaheadScope, shows: Boolean, content: @Composable () -> Unit) {
    val fade = arriving(shows, after = MAKING_ROOM)
    if (shows) {
      Box(Modifier.morphing(scope).then(fade)) { content() }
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

/**
 * Lays words out at the width they settle at, not the width the capsule has on the way there, so
 * they are never cut short as it grows.
 */
private fun Modifier.atSettledSize() =
  approachLayout(isMeasurementApproachInProgress = { true }) { measurable, constraints ->
    val settled = measurable.measure(Constraints.fixed(lookaheadSize.width, lookaheadSize.height))
    layout(constraints.constrainWidth(settled.width), constraints.constrainHeight(settled.height)) {
      settled.place(0, 0)
    }
  }

/**
 * Fades in what `key` names when it changes after the first time, without the offscreen layer a
 * fade otherwise draws into, which would cut the words off at the room they have so far.
 */
@Composable
private fun arriving(key: Any, after: Int = SETTLING): Modifier {
  var started by remember { mutableStateOf(false) }
  val fades = started && LocalMorphs.current
  val alpha = remember(key) { Animatable(if (fades) 0f else 1f) }
  LaunchedEffect(key) {
    started = true
    alpha.animateTo(1f, tween(ARRIVING, delayMillis = after))
  }
  return Modifier.graphicsLayer {
    this.alpha = alpha.value
    compositingStrategy = CompositingStrategy.ModulateAlpha
  }
}

/**
 * Lays words that wrap out as wide as their longest line, which `longest` holds once they are
 * laid out, not as wide as the room they wrapped in, which leaves a gap after them.
 */
private fun Modifier.toLongestLine(longest: IntArray) = layout { measurable, constraints ->
  val placeable = measurable.measure(constraints)
  layout(minOf(longest[0], placeable.width), placeable.height) { placeable.place(0, 0) }
}

/** Lays this out `by` back over what comes before it, which then gives up that room to it. */
private fun Modifier.overlapping(by: Dp) = layout { measurable, constraints ->
  val shift = by.roundToPx()
  val placeable = measurable.measure(constraints)
  layout(placeable.width - shift, placeable.height) { placeable.place(-shift, 0) }
}

/** Whether the capsule shows, so that its changes morph rather than take place at once. */
private val LocalMorphs = compositionLocalOf { false }

/** Moves to where the next state puts it on `morph`, while the capsule shows. */
@Composable
private fun Modifier.morphing(scope: LookaheadScope): Modifier =
  if (LocalMorphs.current) animateBounds(scope, boundsTransform = morph) else this

/** How the capsule and its parts move between states: a spring that settles without a wobble. */
private val morph = BoundsTransform { _, _ ->
  spring(dampingRatio = 0.85f, stiffness = 300f, visibilityThreshold = Rect.VisibilityThreshold)
}
/** The stiffness of the spring the capsule arrives on. */
private const val ARRIVE = 300f
/** How long the capsule takes to leave, in ms. */
private const val LEAVE = 200
/** How long arriving words or a part take to fade in, in ms. */
private const val ARRIVING = 200
/** How long arriving words wait for the capsule to start making room, in ms. */
private const val SETTLING = 100
/**
 * How long an arriving part waits, in ms: longer than words, as the close button beside it is
 * still moving out of its room.
 */
private const val MAKING_ROOM = 200

/** The space between each thing the capsule shows, and between the capsule's ends and them. */
private val GAP = 14.dp
/** The ring's and the warning's size. */
private val MARK = 20.dp
/** How far in from its size the warning draws its circle: 80 of its 960 units. */
private val WARNING_INSET = MARK * 80 / 960
/** How wide the cross draws: 560 of the close icon's 960 units, at 24dp. */
private val CROSS = 24.dp * 560 / 960
/** The room a text button leaves around its words, as `ButtonDefaults.TextButtonContentPadding` has. */
private val TRY_AGAIN_PADDING = 12.dp

/** The share of the terminal's width the capsule grows to at most. */
private const val MAX_SHARE = 0.9f
/** How long the capsule stays away after Cancel for the upload to tell it ended, in ms. */
private const val CANCEL_WAIT = 2000L
