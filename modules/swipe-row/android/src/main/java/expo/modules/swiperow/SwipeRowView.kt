package expo.modules.swiperow

import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.FunctionalComposableScope
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.findChildSlotView
import expo.modules.ui.renderSlot

@OptimizedComposeProps
data class SwipeRowProps(
  val enabled: Boolean = true,
  /** Each new value puts a swiped row back. */
  val resetToken: Int = 0,
  val modifiers: ModifierList = emptyList()
) : ComposeProps

/** A row that swipes from the end side, over its `background` slot. */
@Composable
fun FunctionalComposableScope.SwipeRowContent(props: SwipeRowProps, onSwipe: () -> Unit) {
  SwipeAside(
    state = rememberSwipeToDismissBoxState(),
    enabled = props.enabled,
    resetToken = props.resetToken,
    onSwipe = onSwipe,
    modifier = ModifierRegistry.applyModifiers(props.modifiers, appContext, composableScope, globalEventDispatcher),
    background = { findChildSlotView(view, "background")?.renderSlot() }
  ) {
    findChildSlotView(view, "content")?.renderSlot()
  }
}
