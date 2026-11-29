package expo.modules.swipegrid

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntSize
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.FunctionalComposableScope
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.UIComposableScope
import kotlin.math.abs

@OptimizedComposeProps
data class SwipeToCloseProps(
  val enabled: Boolean = true,
  /** Each new value puts a card that went aside back. */
  val resetToken: Int = 0,
  val modifiers: ModifierList = emptyList()
) : ComposeProps

/**
 * A card that a swipe toward the start edge closes, as a tab card in Chrome's tab grid: it
 * follows the finger and fades as it goes. Material 3's swipe to dismiss sets the threshold and
 * the fling speed, as for Home's rows. Past them the card goes aside and reports it; short of
 * them it springs back. The caller puts the card back with a new `resetToken`.
 */
@Composable
fun FunctionalComposableScope.SwipeToCloseContent(props: SwipeToCloseProps, onSwipe: () -> Unit) {
  val state = rememberSwipeToDismissBoxState()
  val currentOnSwipe by rememberUpdatedState(onSwipe)
  var size by remember { mutableStateOf(IntSize.Zero) }
  // Aside, the card is invisible and holds only its place, so it takes no taps meant for the card
  // it overlaps.
  val aside = state.currentValue != SwipeToDismissBoxValue.Settled &&
    state.targetValue != SwipeToDismissBoxValue.Settled

  LaunchedEffect(props.resetToken) {
    if (state.currentValue != SwipeToDismissBoxValue.Settled) state.reset()
  }

  SwipeToDismissBox(
    state = state,
    modifier = ModifierRegistry.applyModifiers(props.modifiers, appContext, composableScope, globalEventDispatcher),
    enableDismissFromStartToEnd = false,
    enableDismissFromEndToStart = props.enabled,
    gesturesEnabled = props.enabled && !aside,
    onDismiss = { currentOnSwipe() },
    backgroundContent = {}
  ) {
    Box(
      Modifier
        .onSizeChanged { if (!aside) size = it }
        .graphicsLayer {
          val offset = runCatching { state.requireOffset() }.getOrDefault(0f)
          alpha = if (size.width == 0) 1f else (1f - abs(offset) / size.width).coerceIn(0f, 1f)
        }
    ) {
      if (aside) {
        with(LocalDensity.current) { Box(Modifier.size(size.width.toDp(), size.height.toDp())) }
      } else {
        Children(UIComposableScope())
      }
    }
  }
}
