package expo.modules.swiperow

import androidx.compose.foundation.layout.RowScope
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxState
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier

/**
 * Material 3's swipe to dismiss, from the end side only, as Home's rows and the Workspace's cards
 * use it. Past Material's threshold, or after a fling, the content stays aside and `onSwipe`
 * reports it; short of them it springs back. The caller decides, and puts the content back with a
 * new `resetToken`. `gesturesEnabled` stops new drags without changing where the content may rest.
 */
@Composable
fun SwipeAside(
  state: SwipeToDismissBoxState,
  enabled: Boolean,
  resetToken: Int,
  onSwipe: () -> Unit,
  modifier: Modifier = Modifier,
  gesturesEnabled: Boolean = enabled,
  background: @Composable RowScope.() -> Unit = {},
  content: @Composable RowScope.() -> Unit
) {
  val currentOnSwipe by rememberUpdatedState(onSwipe)

  LaunchedEffect(resetToken) {
    if (state.currentValue != SwipeToDismissBoxValue.Settled) state.reset()
  }

  SwipeToDismissBox(
    state = state,
    modifier = modifier,
    enableDismissFromStartToEnd = false,
    enableDismissFromEndToStart = enabled,
    gesturesEnabled = gesturesEnabled,
    onDismiss = { currentOnSwipe() },
    backgroundContent = background,
    content = content
  )
}
