package expo.modules.swipegrid

import android.view.View
import android.view.ViewGroup
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector2D
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.spring
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.round
import androidx.compose.ui.zIndex
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.FunctionalComposableScope
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.UIComposableScope
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

@OptimizedComposeProps
data class SwipeGridProps(
  /** The space between the two columns. */
  val spacing: Float = 0f,
  /** The space between rows. */
  val rowSpacing: Float = 0f,
  /** Each child's height as a share of its column's width. */
  val aspect: Float = 1f,
  val modifiers: ModifierList = emptyList()
) : ComposeProps

/** What a card in the grid tells the grid. */
class SwipeSlot {
  /** It moves, so it draws above the cards it passes. */
  var raised by mutableStateOf(false)

  /** It is on its way off, so the cards after it take its place. */
  var leaving by mutableStateOf(false)
}

/** The slot of the grid a card sits in, if it sits in one. */
val LocalSwipeSlot = compositionLocalOf<SwipeSlot?> { null }

/**
 * Its children two to a row, left to right, each as wide as half the grid and `aspect` times as
 * tall. Each child keeps its identity wherever it moves, so when one leaves or arrives, the others
 * slide to their new places. A card on its way off gives up its place at once. The system's
 * animation scale applies, so Remove animations puts them there at once.
 */
@Composable
fun FunctionalComposableScope.SwipeGridContent(props: SwipeGridProps) {
  // Children come and go outside Compose, so their count is mirrored into state that recomposes
  // the grid. This view's container is its own, so the listener has no other owner.
  var children by remember { mutableIntStateOf(view.childCount) }
  DisposableEffect(view) {
    view.setOnHierarchyChangeListener(object : ViewGroup.OnHierarchyChangeListener {
      override fun onChildViewAdded(parent: View?, child: View?) {
        children = view.childCount
      }

      override fun onChildViewRemoved(parent: View?, child: View?) {
        children = view.childCount
      }
    })
    children = view.childCount
    onDispose { view.setOnHierarchyChangeListener(null) }
  }

  Layout(
    modifier = ModifierRegistry.applyModifiers(props.modifiers, appContext, composableScope, globalEventDispatcher),
    content = {
      for (index in 0 until minOf(children, view.childCount)) {
        key(view.getChildAt(index)) {
          val slot = remember { SwipeSlot() }
          CompositionLocalProvider(LocalSwipeSlot provides slot) {
            Box(
              Modifier.layoutId(slot).zIndex(if (slot.raised) 1f else 0f).animatePlacement(),
              propagateMinConstraints = true
            ) {
              Child(UIComposableScope(), index)
            }
          }
        }
      }
    }
  ) { measurables, constraints ->
    val spacing = props.spacing.dp.roundToPx()
    val rowSpacing = props.rowSpacing.dp.roundToPx()
    // The columns share the width the grid is given, which a sheet may cap below the window's.
    val column = ((constraints.maxWidth - spacing) / 2).coerceAtLeast(0)
    val height = (column * props.aspect).roundToInt()
    val placeables = measurables.map { it.measure(Constraints.fixed(column, height)) }
    val staying = measurables.map { (it.layoutId as? SwipeSlot)?.leaving != true }
    val rows = (staying.count { it } + 1) / 2
    val total = rows * height + (rows - 1).coerceAtLeast(0) * rowSpacing
    val at = { index: Int -> IntOffset((index % 2) * (column + spacing), (index / 2) * (height + rowSpacing)) }
    layout(constraints.maxWidth, total) {
      var next = 0
      placeables.forEachIndexed { index, placeable ->
        // A card on its way off keeps the place it had until it leaves the list.
        val place = if (staying[index]) at(next++) else at(index)
        placeable.place(place)
      }
    }
  }
}

/** Moves the view to each new place in its parent with a spring, from wherever it was. */
private fun Modifier.animatePlacement(): Modifier = composed {
  val scope = rememberCoroutineScope()
  var target by remember { mutableStateOf(IntOffset.Zero) }
  var animatable by remember { mutableStateOf<Animatable<IntOffset, AnimationVector2D>?>(null) }
  onPlaced { target = it.positionInParent().round() }
    // Absolute, as the grid places its children from the left in every layout direction.
    .absoluteOffset {
      val moving = animatable ?: Animatable(target, IntOffset.VectorConverter).also { animatable = it }
      if (moving.targetValue != target) {
        scope.launch {
          moving.animateTo(target, spring(stiffness = Spring.StiffnessMediumLow, visibilityThreshold = IntOffset(1, 1)))
        }
      }
      // The view sits at its new place less how far the spring has left to go.
      moving.value - target
    }
}
