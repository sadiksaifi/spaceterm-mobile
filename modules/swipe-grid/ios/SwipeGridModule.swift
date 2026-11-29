import ExpoModulesCore
import ExpoUI

public class SwipeGridModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermSwipeGrid")

    OnCreate {
      ViewModifierRegistry.register(CardAccessibilityModifier.type) { params, appContext, eventDispatcher in
        try CardAccessibilityModifier(from: params, appContext: appContext, eventDispatcher: eventDispatcher)
      }
    }

    OnDestroy {
      ViewModifierRegistry.unregister(CardAccessibilityModifier.type)
    }

    ExpoUIView(SwipeGridView.self)
    ExpoUIView(SwipeToCloseView.self)
  }
}
