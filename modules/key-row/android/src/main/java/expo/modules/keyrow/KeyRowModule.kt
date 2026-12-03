package expo.modules.keyrow

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import uniffi.spaceterm_mobile.Modes

class KeyRowModule : Module() {
  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermKeyRow")

    View(KeyInputView::class) {
      Events("onSend")

      Prop("active") { view: KeyInputView, active: Boolean? ->
        view.active = active ?: true
      }

      Prop("modes") { view: KeyInputView, modes: TerminalModes? ->
        view.modes = Modes(
          applicationCursor = modes?.applicationCursor ?: false,
          bracketedPaste = modes?.bracketedPaste ?: false
        )
      }
    }
  }
}

/** The terminal's input modes, as the view's `modes` prop gives them. */
class TerminalModes : Record {
  @Field val applicationCursor: Boolean = false

  @Field val bracketedPaste: Boolean = false
}
