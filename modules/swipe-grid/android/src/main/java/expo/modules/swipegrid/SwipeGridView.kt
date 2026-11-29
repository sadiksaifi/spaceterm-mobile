package expo.modules.swipegrid

import android.view.View
import android.view.ViewGroup
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector2D
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.spring
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.round
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.FunctionalComposableScope
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.UIComposableScope
import kotlinx.coroutines.launch

@OptimizedComposeProps
data class SwipeGridProps(
  /** The space between the two columns. */
  val spacing: Float = 0f,
  /** The space between rows. */
  val rowSpacing: Float = 0f,
  val modifiers: ModifierList = emptyList()
) : ComposeProps

/**
 * Its children two to a row from the start edge, each row as tall as its taller child. Each
 * child keeps its identity wherever it moves, so when one leaves or arrives, the others slide to
 * their new places. The system's animation scale applies, so Remove animations puts them there at
 * once.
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
          Box(Modifier.animatePlacement()) {
            Child(UIComposableScope(), index)
          }
        }
      }
    }
  ) { measurables, constraints ->
    val placeables = measurables.map { it.measure(Constraints()) }
    val column = placeables.maxOfOrNull { it.width } ?: 0
    val spacing = props.spacing.dp.roundToPx()
    val rowSpacing = props.rowSpacing.dp.roundToPx()
    val rows = placeables.chunked(2).map { row -> row.maxOf { it.height } }
    val content = if (placeables.size > 1) 2 * column + spacing else column
    val width = if (constraints.hasBoundedWidth) constraints.maxWidth else content
    val height = rows.sum() + (rows.size - 1).coerceAtLeast(0) * rowSpacing
    layout(width, height) {
      var y = 0
      placeables.chunked(2).forEachIndexed { row, pair ->
        pair.forEachIndexed { side, placeable ->
          // Relative, so a right-to-left layout starts at the right.
          placeable.placeRelative(side * (column + spacing), y)
        }
        y += rows[row] + rowSpacing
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
    .offset {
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
