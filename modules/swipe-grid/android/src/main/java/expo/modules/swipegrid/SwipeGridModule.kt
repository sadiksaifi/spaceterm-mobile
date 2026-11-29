package expo.modules.swipegrid

import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.records.recordFromMap
import expo.modules.kotlin.types.OptimizedRecord
import expo.modules.ui.ExpoUIView
import expo.modules.ui.ModifierRegistry

private const val CLOSE_ACTION = "spaceTermCloseAction"

@OptimizedRecord
data class CloseActionParams(@Field val label: String = "") : Record

class SwipeGridModule : Module() {
  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermSwipeGrid")

    OnCreate {
      // A TalkBack action named `label`, the swipe's twin on the card itself.
      ModifierRegistry.register(CLOSE_ACTION) { map, _, converterContext, dispatch ->
        val label = recordFromMap<CloseActionParams>(map, converterContext).label
        Modifier.semantics {
          customActions = listOf(
            CustomAccessibilityAction(label) {
              dispatch(CLOSE_ACTION, emptyMap())
              true
            }
          )
        }
      }
    }

    OnDestroy {
      ModifierRegistry.unregister(CLOSE_ACTION)
    }

    ExpoUIView<SwipeGridProps>("SwipeGridView") {
      Content { props -> SwipeGridContent(props) }
    }

    ExpoUIView<SwipeToCloseProps>("SwipeToCloseView") {
      val onSwipe by Event<Unit>()

      Content { props ->
        SwipeToCloseContent(props) { onSwipe(Unit) }
      }
    }
  }
}
