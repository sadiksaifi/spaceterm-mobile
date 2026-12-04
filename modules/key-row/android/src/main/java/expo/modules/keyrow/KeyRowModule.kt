package expo.modules.keyrow

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KeyRowModule : Module() {
  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermKeyRow")

    View(KeyInputView::class) {
      Events("onSend")

      Prop("active") { view: KeyInputView, active: Boolean? ->
        view.active = active ?: true
      }
    }
  }
}
