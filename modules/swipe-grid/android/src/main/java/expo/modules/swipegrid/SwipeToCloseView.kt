package expo.modules.swipegrid

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.SwipeToDismissBoxState
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.FunctionalComposableScope
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.swiperow.SwipeAside
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.UIComposableScope
import kotlin.math.abs

@OptimizedComposeProps
data class SwipeToCloseProps(
  val enabled: Boolean = true,
  /** Each new value puts a card that went aside back. */
  val resetToken: Int = 0,
  /** The card's corner radius, for the shadow it casts while it is picked up. */
  val cornerRadius: Float = 0f,
  val modifiers: ModifierList = emptyList()
) : ComposeProps

/** Material 3's elevation for a dragged card, level 3. */
private val DRAGGED_ELEVATION = 6.dp

/** How far the card moves before it reaches its dragged elevation. */
private val LIFT_DISTANCE = 12.dp

/**
 * A card that a swipe to the left closes, as a tab card in Chrome's tab grid: it rises
 * to Material's dragged elevation as it starts to move, follows the finger, and fades as it goes.
 * Material 3's swipe to dismiss sets the threshold and the fling speed, as for Home's rows. Past
 * them the card goes aside and reports it; short of them it springs back. The caller puts the
 * card back with a new `resetToken`.
 */
@Composable
fun FunctionalComposableScope.SwipeToCloseContent(props: SwipeToCloseProps, onSwipe: () -> Unit) {
  val state = rememberSwipeToDismissBoxState()
  val slot = LocalSwipeSlot.current
  var pressed by remember { mutableStateOf(false) }
  // Aside once the slide off has settled, and until a reset starts. The settled value changes
  // only after the finger lifts, so a card held past halfway keeps following the finger.
  val aside = state.settledValue != SwipeToDismissBoxValue.Settled &&
    state.targetValue != SwipeToDismissBoxValue.Settled
  // From the moment the finger lifts with the card on its way off, so the other cards close the
  // gap while it slides.
  val leaving = !pressed && state.targetValue != SwipeToDismissBoxValue.Settled
  val moving by remember(state) { derivedStateOf { offsetOf(state) != 0f } }
  SideEffect {
    slot?.leaving = leaving
    slot?.raised = moving || leaving
  }

  SwipeAside(
    state = state,
    enabled = props.enabled,
    resetToken = props.resetToken,
    onSwipe = onSwipe,
    gesturesEnabled = props.enabled && !aside,
    modifier = ModifierRegistry.applyModifiers(props.modifiers, appContext, composableScope, globalEventDispatcher)
      // Watches the finger without taking its events from the swipe.
      .pointerInput(Unit) {
        awaitPointerEventScope {
          while (true) {
            pressed = awaitPointerEvent(PointerEventPass.Initial).changes.any { it.pressed }
          }
        }
      }
  ) {
    Box(
      Modifier
        .fillMaxSize()
        .graphicsLayer {
          val offset = abs(offsetOf(state))
          val lift = (offset / LIFT_DISTANCE.toPx()).coerceAtMost(1f)
          shadowElevation = DRAGGED_ELEVATION.toPx() * lift
          shape = RoundedCornerShape(props.cornerRadius.dp)
          clip = false
          alpha = if (size.width == 0f) 1f else (1f - offset / size.width).coerceIn(0f, 1f)
        }
    ) {
      // Aside, the card is invisible and holds only its place, so it takes no taps meant for the
      // card that now sits there.
      if (!aside) Children(UIComposableScope())
    }
  }
}

private fun offsetOf(state: SwipeToDismissBoxState): Float =
  runCatching { state.requireOffset() }.getOrDefault(0f)
