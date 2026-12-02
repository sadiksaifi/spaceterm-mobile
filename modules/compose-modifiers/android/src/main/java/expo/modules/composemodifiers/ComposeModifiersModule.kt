package expo.modules.composemodifiers

import android.graphics.Color as AndroidColor
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.records.recordFromMap
import expo.modules.kotlin.types.OptimizedRecord
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.rowScope

@OptimizedRecord
data class MaxWidthFractionParams(@Field val fraction: Float = 1f) : Record

@OptimizedRecord
data class AbsolutePaddingParams(
  @Field val left: Float = 0f,
  @Field val top: Float = 0f,
  @Field val right: Float = 0f,
  @Field val bottom: Float = 0f
) : Record

@OptimizedRecord
data class RoundedBorderParams(
  @Field val width: Float = 1f,
  @Field val color: AndroidColor? = null,
  @Field val corner: Float = 0f
) : Record

@OptimizedRecord
data class RadioSelectedParams(@Field val selected: Boolean = false) : Record

/** Caps the width at a fraction of the width offered. In a Row, that is the space left for the view. */
fun maxWidthFraction(fraction: Float): Modifier =
  Modifier.layout { measurable, constraints ->
    val maxWidth = (constraints.maxWidth * fraction).toInt().coerceAtLeast(constraints.minWidth)
    val placeable = measurable.measure(constraints.copy(maxWidth = maxWidth))
    layout(placeable.width, placeable.height) { placeable.place(0, 0) }
  }

/** Modifiers Expo UI leaves out. */
class ComposeModifiersModule : Module() {
  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermComposeModifiers")

    OnCreate {
      ModifierRegistry.register("maxWidthFraction") { map, _, converterContext, _ ->
        maxWidthFraction(recordFromMap<MaxWidthFractionParams>(map, converterContext).fraction)
      }
      ModifierRegistry.register("heading") { _, _, _, _ -> Modifier.semantics { heading() } }
      ModifierRegistry.register("radioSelected") { map, _, converterContext, _ ->
        val selected = recordFromMap<RadioSelectedParams>(map, converterContext).selected
        Modifier.semantics {
          role = Role.RadioButton
          this.selected = selected
        }
      }
      ModifierRegistry.register("hiddenFromAccessibility") { _, _, _, _ ->
        Modifier.clearAndSetSemantics {}
      }
      ModifierRegistry.register("disabled") { _, _, _, _ -> Modifier.semantics { disabled() } }
      // Outside a Row, there is nothing to share, so the view keeps its own width.
      ModifierRegistry.register("shrinkToFit") { _, scope, _, _ ->
        scope?.rowScope?.run { Modifier.weight(1f, fill = false) } ?: Modifier
      }
      // Expo UI's border is a rectangle, which a rounded clip cuts at the corners.
      ModifierRegistry.register("roundedBorder") { map, _, converterContext, _ ->
        val params = recordFromMap<RoundedBorderParams>(map, converterContext)
        val color = params.color?.let { Color(it.toArgb()) } ?: Color.Transparent
        Modifier.border(params.width.dp, color, RoundedCornerShape(params.corner.dp))
      }
      ModifierRegistry.register("absolutePadding") { map, _, converterContext, _ ->
        val params = recordFromMap<AbsolutePaddingParams>(map, converterContext)
        Modifier.absolutePadding(params.left.dp, params.top.dp, params.right.dp, params.bottom.dp)
      }
    }

    OnDestroy {
      ModifierRegistry.unregister("maxWidthFraction")
      ModifierRegistry.unregister("heading")
      ModifierRegistry.unregister("radioSelected")
      ModifierRegistry.unregister("hiddenFromAccessibility")
      ModifierRegistry.unregister("disabled")
      ModifierRegistry.unregister("shrinkToFit")
      ModifierRegistry.unregister("absolutePadding")
      ModifierRegistry.unregister("roundedBorder")
    }
  }
}
