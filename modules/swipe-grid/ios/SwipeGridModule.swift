import ExpoModulesCore
import ExpoUI

public class SwipeGridModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermSwipeGrid")

    OnCreate {
      ViewModifierRegistry.register(CloseActionModifier.type) { params, appContext, eventDispatcher in
        try CloseActionModifier(from: params, appContext: appContext, eventDispatcher: eventDispatcher)
      }
    }

    OnDestroy {
      ViewModifierRegistry.unregister(CloseActionModifier.type)
    }

    ExpoUIView(SwipeGridView.self)
    ExpoUIView(SwipeToCloseView.self)
  }
}
