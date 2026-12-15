@file:OptIn(ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)

package expo.modules.keyrow

import android.content.Context
import android.os.Build
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.PopupProperties
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import uniffi.spaceterm_mobile.Key
import uniffi.spaceterm_mobile.Latch
import uniffi.spaceterm_mobile.Latches
import uniffi.spaceterm_mobile.Modifier as KeyModifier

/** What the row's controls do, and the modifiers it shows. */
interface RowActions {
  val latches: Latches
  /** A key tapped: sent, or for a modifier, turned on, locked, or off. */
  fun press(key: RowKey)
  /** A modifier locked, or turned off, at once: for TalkBack, whose double tap is one tap. */
  fun lock(modifier: KeyModifier)
  fun turnOff(modifier: KeyModifier)
  /** A key sent once, apart from the row's keys, as TalkBack sends the stick's arrows. */
  fun send(key: Key)
  /**
   * A held gesture, as Delete and the stick repeat: its keys go through what this returns, each
   * with the modifiers its first took. Each gesture has its own, so two held at once share none.
   */
  fun hold(): (Key) -> Unit
  /** A held gesture let go. */
  fun letGo()
  fun hide()
  /** The system keyboard went down by itself, as Back takes it down. */
  fun keyboardGone()
  /** The words of Attach and its menu. */
  val attachText: AttachText
  /** Attach's menu chose where to pick files to attach from. */
  fun attach(source: AttachmentSource)
  /** Whether Attach's menu is open. Back closes it, which takes no focus to hear Back itself. */
  var attachMenuOpen: Boolean
}

/** A key in the row. */
sealed interface RowKey {
  /** Its name for assistive technologies. */
  val label: String

  /** A key that is not a character, with its symbol or, without one, its short name. */
  data class Named(val key: Key, val icon: Int?, val text: String?, override val label: String) : RowKey

  data class Text(val text: String, override val label: String) : RowKey

  data class Toggle(val modifier: KeyModifier, override val label: String) : RowKey

  /** Types what is on the clipboard. */
  data object Paste : RowKey {
    override val label = "Paste"
  }

  companion object {
    /** The row's keys in order, as on iOS. Material Symbols has no Escape, so it is a name. */
    val all = listOf(
      Named(Key.ESCAPE, null, "esc", "Escape"),
      Toggle(KeyModifier.CONTROL, "Control"),
      Toggle(KeyModifier.OPTION, "Alt"),
      Toggle(KeyModifier.SHIFT, "Shift"),
      Named(Key.TAB, R.drawable.key_row_tab, null, "Tab"),
      Text("~", "Tilde"),
      Text("|", "Pipe"),
      Text("/", "Slash"),
      Text("-", "Hyphen"),
      Named(Key.BACKSPACE, R.drawable.key_row_backspace, null, "Delete"),
      Paste
    )
  }
}

/** The bar's height, as the pill bar's, and the space between its parts. */
private val HEIGHT = 56.dp
private val GAP = 8.dp
/** The row's space from the screen's sides and from the keyboard under it. */
private val SIDE = 8.dp
private val BELOW = 8.dp
/** Without the system keyboard, the row takes the pill bar's place, and its space from the
 * screen's sides and bottom, over a surface that hides the bar. */
private val DOCKED_SIDE = 16.dp
private val DOCKED_BELOW = 16.dp
/** Room over the row for the stick's well, which swells past it. */
private val ABOVE = 12.dp
/**
 * How far over the keys the surface under a docked row reaches: less than the terminal keeps
 * clear over the row, so the surface never covers the grid's last row.
 */
private val DOCKED_COVER = 8.dp

/**
 * How far the top of the row's keys is from the top of the system keyboard, or of the navigation
 * bar while there is no system keyboard and the row takes the pill bar's place.
 */
internal fun rowHeight(imeVisible: Boolean): Dp = HEIGHT + if (imeVisible) BELOW else DOCKED_BELOW
/** The space around each key's fill: from the capsule's top, bottom and ends, and between keys. */
private val INSET = 4.dp
/** A key's round fill, and the least width of a key. */
private val FILL = HEIGHT - INSET * 2
/** A character that does not fit its fill has this much room either side. */
private val PAD = 8.dp
/** An end with keys past it fades over this width. */
private val FADE = 14.dp
/** A held Delete repeats after this many milliseconds, then every `REPEAT_EVERY`. */
private const val REPEAT_DELAY = 400L
private const val REPEAT_EVERY = 83L

/** The app's Material colors: the wallpaper's where there are any, as Expo UI's. */
fun appColorScheme(context: Context, dark: Boolean): ColorScheme = when {
  Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
  dark -> darkColorScheme()
  else -> lightColorScheme()
}

/** The app's Material theme, for what native views draw in Compose beside Expo UI's. */
@Composable
fun AppTheme(content: @Composable () -> Unit) {
  val colors = appColorScheme(LocalContext.current, isSystemInDarkTheme())
  MaterialExpressiveTheme(colorScheme = colors, motionScheme = MotionScheme.expressive(), content = content)
}

/**
 * The row over the system keyboard: the round Attach button, the keys in a capsule that scrolls,
 * then the stick and Hide Keyboard in a capsule of their own. Attach opens a menu of where to pick
 * files from. It rides on the keyboard's top edge,
 * or, while a hardware keyboard stands in for the system's, covers the pill bar in its place.
 */
@Composable
internal fun KeyRow(actions: RowActions) {
  val colors = MaterialTheme.colorScheme
  val imeVisible = WindowInsets.isImeVisible
  var shown by remember { mutableStateOf(false) }
  LaunchedEffect(imeVisible) {
    if (imeVisible) {
      shown = true
    } else if (shown) {
      shown = false
      actions.keyboardGone()
    }
  }
  val side = if (imeVisible) SIDE else DOCKED_SIDE
  Row(
    Modifier
      .fillMaxWidth()
      .then(
        if (imeVisible) Modifier
        else Modifier.drawBehind {
          val top = (ABOVE - DOCKED_COVER).toPx()
          drawRect(colors.surface, Offset(0f, top), Size(size.width, size.height - top))
        }
      )
      // A touch between the controls stops here rather than reaching what the row covers, as the
      // pill bar's tabs while it is docked over them.
      .pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } }
      .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
      .padding(start = side, end = side, top = ABOVE, bottom = if (imeVisible) BELOW else DOCKED_BELOW)
      .height(HEIGHT),
    horizontalArrangement = Arrangement.spacedBy(GAP),
    verticalAlignment = Alignment.CenterVertically
  ) {
    Attach(actions)
    Keys(
      actions,
      Modifier
        .weight(1f)
        .fillMaxHeight()
    )
    Controls(actions)
  }
}

/** The round Attach button, and its menu of where to pick files from. */
@Composable
private fun Attach(actions: RowActions) {
  val colors = MaterialTheme.colorScheme
  val text = actions.attachText
  val open = actions.attachMenuOpen
  Box {
    FilledIconButton(
      onClick = { actions.attachMenuOpen = true },
      modifier = Modifier.size(HEIGHT),
      colors = IconButtonDefaults.filledIconButtonColors(
        containerColor = colors.surfaceContainerHigh,
        contentColor = colors.onSurface
      )
    ) {
      Icon(painterResource(R.drawable.key_row_attach_file), contentDescription = text.attach)
    }
    // It leaves the keyboard its focus, as the row's keys do, so the keyboard stays up under it.
    DropdownMenu(
      expanded = open,
      onDismissRequest = { actions.attachMenuOpen = false },
      properties = PopupProperties(focusable = false)
    ) {
      for ((source, label, icon) in listOf(
        Triple(AttachmentSource.FILES, text.chooseFiles, R.drawable.key_row_folder),
        Triple(AttachmentSource.PHOTOS, text.photoLibrary, R.drawable.key_row_photo_library)
      )) {
        DropdownMenuItem(
          text = { Text(label) },
          leadingIcon = { Icon(painterResource(icon), contentDescription = null) },
          onClick = {
            actions.attachMenuOpen = false
            actions.attach(source)
          }
        )
      }
    }
  }
}

@Composable
private fun Keys(actions: RowActions, modifier: Modifier) {
  val colors = MaterialTheme.colorScheme
  val scroll = rememberScrollState()
  val density = LocalDensity.current
  val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
  Surface(modifier = modifier, shape = CircleShape, color = colors.surfaceContainerHigh) {
    Row(
      Modifier
        .fillMaxSize()
        // Each end fades while there are keys past it.
        .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
        .drawWithContent {
          drawContent()
          val start = if (scroll.value > 0) 0f else 1f
          val end = if (scroll.value < scroll.maxValue) 0f else 1f
          val (left, right) = if (rtl) end to start else start to end
          val edge = with(density) { FADE.toPx() } / size.width.coerceAtLeast(1f)
          drawRect(
            Brush.horizontalGradient(
              0f to Color.Black.copy(alpha = left),
              edge to Color.Black,
              1 - edge to Color.Black,
              1f to Color.Black.copy(alpha = right)
            ),
            blendMode = BlendMode.DstIn
          )
        }
        .horizontalScroll(scroll)
        .padding(horizontal = INSET),
      horizontalArrangement = Arrangement.spacedBy(INSET),
      verticalAlignment = Alignment.CenterVertically
    ) {
      val latches = actions.latches
      for (key in RowKey.all) {
        KeyButton(key, if (key is RowKey.Toggle) latches[key.modifier] else Latch.OFF, actions)
      }
    }
  }
}

/**
 * One key: its symbol or character over a round fill. The fill is a faint tint of the symbol's
 * color while the key is pressed, and a stronger one while its modifier is on: seen, but quiet.
 * A key goes when let go, so a scroll that starts on it sends nothing; a held Delete repeats.
 */
@Composable
private fun KeyButton(key: RowKey, latch: Latch, actions: RowActions) {
  val colors = MaterialTheme.colorScheme
  val haptics = LocalHapticFeedback.current
  val scope = rememberCoroutineScope()
  val dark = isSystemInDarkTheme()
  var pressed by remember { mutableStateOf(false) }
  val on = latch != Latch.OFF
  // The symbol's color, as strong as `share` in the dark and half that in the light, where a dark
  // tint shows more.
  val share = if (on) 0.22f else 0.12f
  val tint = colors.onSurface.copy(alpha = if (dark) share else share / 2)
  val shown by animateFloatAsState(if (on || pressed) 1f else 0f, if (pressed) snap() else tween(200), label = "fill")
  val repeating = (key as? RowKey.Named)?.key?.takeIf { it == Key.BACKSPACE }
  val tap = {
    haptics.performHapticFeedback(
      when {
        key !is RowKey.Toggle -> HapticFeedbackType.KeyboardTap
        on -> HapticFeedbackType.ToggleOff
        else -> HapticFeedbackType.ToggleOn
      }
    )
    actions.press(key)
  }

  Box(
    Modifier
      .fillMaxHeight()
      .widthIn(min = FILL)
      .semantics {
        role = Role.Button
        contentDescription = key.label
        if (key is RowKey.Toggle) {
          selected = on
          if (latch == Latch.LOCKED) stateDescription = "Locked"
          // TalkBack's double tap is one activation, so locking has actions of its own.
          customActions = listOf(
            CustomAccessibilityAction("Lock") {
              actions.lock(key.modifier)
              true
            },
            CustomAccessibilityAction("Turn off") {
              actions.turnOff(key.modifier)
              true
            }
          )
        }
        onClick {
          tap()
          true
        }
      }
      .pointerInput(key) {
        detectTapGestures(
          onPress = {
            pressed = true
            var repeated = false
            val repeater: Job? = repeating?.let { held ->
              scope.launch {
                delay(REPEAT_DELAY)
                repeated = true
                val hold = actions.hold()
                while (true) {
                  haptics.performHapticFeedback(HapticFeedbackType.KeyboardTap)
                  hold(held)
                  delay(REPEAT_EVERY)
                }
              }
            }
            // Also when the row goes while the key is held, so the repeats stop.
            val up = try {
              tryAwaitRelease()
            } finally {
              repeater?.cancel()
              pressed = false
              if (repeated) actions.letGo()
            }
            if (up && !repeated) tap()
          }
        )
      }
      .padding(vertical = INSET)
      .clip(CircleShape)
      .drawBehind { drawRect(tint, alpha = shown) },
    contentAlignment = Alignment.Center
  ) {
    when (key) {
      is RowKey.Named -> if (key.icon != null) KeyIcon(key.icon) else KeyText(key.text.orEmpty(), 17)
      is RowKey.Text -> KeyText(key.text, 20)
      is RowKey.Toggle -> {
        KeyIcon(
          when (key.modifier) {
            KeyModifier.CONTROL -> R.drawable.key_row_control
            KeyModifier.OPTION -> R.drawable.key_row_alt
            KeyModifier.SHIFT -> if (latch == Latch.LOCKED) R.drawable.key_row_shift_lock else R.drawable.key_row_shift
          }
        )
        // Shift Lock has a symbol of its own; Control and Alt take a bar under theirs, as Caps
        // Lock's arrow has, so locked reads apart from on.
        if (latch == Latch.LOCKED && key.modifier != KeyModifier.SHIFT) {
          Box(
            Modifier
              .offset(y = 16.dp)
              .size(width = 10.dp, height = 2.5.dp)
              .background(colors.onSurface, CircleShape)
          )
        }
      }
      RowKey.Paste -> KeyIcon(R.drawable.key_row_paste)
    }
  }
}

@Composable
private fun KeyIcon(icon: Int) {
  // The key's name is on the key as a whole.
  Icon(painterResource(icon), contentDescription = null, tint = MaterialTheme.colorScheme.onSurface)
}

@Composable
private fun KeyText(text: String, size: Int) {
  Text(
    text,
    modifier = Modifier.padding(horizontal = PAD),
    color = MaterialTheme.colorScheme.onSurface,
    style = MaterialTheme.typography.titleMedium.copy(fontSize = size.sp)
  )
}

/** The stick and Hide Keyboard, in one capsule. The stick's well swells past it when touched. */
@Composable
private fun Controls(actions: RowActions) {
  val colors = MaterialTheme.colorScheme
  val haptics = LocalHapticFeedback.current
  Box(Modifier.height(HEIGHT)) {
    Surface(Modifier.matchParentSize(), shape = CircleShape, color = colors.surfaceContainerHigh) {}
    Row(verticalAlignment = Alignment.CenterVertically) {
      // The hold of the push under way, made by its first arrow.
      val pushing = remember { arrayOfNulls<(Key) -> Unit>(1) }
      Stick(
        onPush = { key ->
          haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
          val hold = pushing[0] ?: actions.hold().also { pushing[0] = it }
          hold(key)
        },
        onLetGo = { pushed ->
          pushing[0] = null
          if (pushed) actions.letGo()
        },
        onArrow = actions::send
      )
      IconButton(
        onClick = {
          haptics.performHapticFeedback(HapticFeedbackType.KeyboardTap)
          actions.hide()
        },
        modifier = Modifier
          .padding(end = INSET)
          .size(FILL)
      ) {
        Icon(painterResource(R.drawable.key_row_hide), contentDescription = "Hide keyboard", tint = colors.onSurface)
      }
    }
  }
}

/** The ball's size, and how much it and its well grow while touched. */
private val BALL = 18.dp
private const val BALL_LIFT = 1.3f
private const val SWELL = 1.36f
/** The ball stays this far inside the well's edge; past there it gives a little, up to the edge. */
private val RIM = 4.dp
private const val GIVE = 0.18f
/** The ball this far from the middle pushes the stick; back within `REST`, it lets go. */
private val PUSH = 9.dp
private val REST = 6.dp
/** A held push repeats after `STICK_DELAY` milliseconds, then from every `SLOWEST` near the push
 * to every `FASTEST` at the rim. */
private const val STICK_DELAY = 380L
private const val SLOWEST = 100L
private const val FASTEST = 38L

/**
 * The stick, which stands in for the four arrow keys: a ball in a well. Neither system has one, so
 * it is ours. Touched, the well swells and the ball follows the finger inside it. Pushed far
 * enough up, down, left, or right, it sends that arrow, and held there it repeats it, faster the
 * further it is pushed. Let go, the ball springs back to the middle.
 */
@Composable
private fun Stick(onPush: (Key) -> Unit, onLetGo: (Boolean) -> Unit, onArrow: (Key) -> Unit) {
  val colors = MaterialTheme.colorScheme
  val motion = MaterialTheme.motionScheme
  val density = LocalDensity.current
  val haptics = LocalHapticFeedback.current
  var touched by remember { mutableStateOf(false) }
  var offset by remember { mutableStateOf(Offset.Zero) }
  var direction by remember { mutableStateOf<Key?>(null) }
  val push by rememberUpdatedState(onPush)
  val letGo by rememberUpdatedState(onLetGo)
  val arrow by rememberUpdatedState(onArrow)
  val px = remember(density) {
    with(density) {
      object {
        // From the well as drawn, swollen.
        val reach = (FILL.toPx() / 2 * SWELL) - BALL.toPx() * BALL_LIFT / 2 - RIM.toPx()
        val rim = RIM.toPx()
        val push = PUSH.toPx()
        val rest = REST.toPx()
      }
    }
  }
  val swell by animateFloatAsState(if (touched) SWELL else 1f, motion.fastSpatialSpec(), label = "swell")
  val well by animateFloatAsState(if (touched) 1f else 0f, motion.fastEffectsSpec(), label = "well")
  val ballX by animateFloatAsState(offset.x, if (touched) snap() else motion.fastSpatialSpec(), label = "ballX")
  val ballY by animateFloatAsState(offset.y, if (touched) snap() else motion.fastSpatialSpec(), label = "ballY")
  val ballScale by animateFloatAsState(if (touched) BALL_LIFT else 1f, motion.fastSpatialSpec(), label = "ball")

  // The repeats of a held push, which come sooner the further the ball is pushed.
  LaunchedEffect(direction) {
    val key = direction ?: return@LaunchedEffect
    delay(STICK_DELAY)
    while (true) {
      push(key)
      val depth = ((hypot(offset.x, offset.y) - px.push) / (px.reach - px.push).coerceAtLeast(1f)).coerceIn(0f, 1f)
      delay((SLOWEST + (FASTEST - SLOWEST) * depth).toLong())
    }
  }

  Box(
    Modifier
      .size(HEIGHT)
      .semantics {
        contentDescription = "Arrow keys"
        customActions = listOf("Up" to Key.UP, "Down" to Key.DOWN, "Left" to Key.LEFT, "Right" to Key.RIGHT).map { (name, key) ->
          CustomAccessibilityAction(name) {
            arrow(key)
            true
          }
        }
      }
      .pointerInput(Unit) {
        awaitEachGesture {
          val down = awaitFirstDown()
          down.consume()
          touched = true
          offset = Offset.Zero
          var pushed = false
          haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
          // Also when the row goes mid-push, so its repeats stop and its hold ends.
          try {
            while (true) {
              val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
              if (!change.pressed) break
              change.consume()
              val finger = change.position - down.position
              val distance = finger.getDistance()
              // Up to the rim the ball sits under the finger; past it, it gives a little.
              // Past the rim it stops at the well's edge.
              val travel = if (distance <= px.reach) distance else minOf(px.reach + (distance - px.reach) * GIVE, px.reach + px.rim)
              offset = if (distance > 0) finger * (travel / distance) else Offset.Zero
              val moved = hypot(offset.x, offset.y)
              val next = when {
                moved < px.rest || (direction == null && moved < px.push) -> null
                abs(offset.x) > abs(offset.y) -> if (offset.x > 0) Key.RIGHT else Key.LEFT
                else -> if (offset.y > 0) Key.DOWN else Key.UP
              }
              if (next != direction) {
                direction = next
                if (next != null) {
                  pushed = true
                  push(next)
                }
              }
            }
          } finally {
            touched = false
            direction = null
            offset = Offset.Zero
            letGo(pushed)
          }
        }
      },
    contentAlignment = Alignment.Center
  ) {
    Box(
      Modifier
        .size(FILL)
        .graphicsLayer {
          scaleX = swell
          scaleY = swell
          alpha = well
        }
        .background(colors.surfaceContainerHighest, CircleShape)
    )
    Box(
      Modifier
        .offset { IntOffset(ballX.roundToInt(), ballY.roundToInt()) }
        .size(BALL)
        .graphicsLayer {
          scaleX = ballScale
          scaleY = ballScale
        }
        .background(colors.onSurface, CircleShape)
    )
  }
}
