import ExpoModulesCore
import Libspaceterm

public class KeyRowModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermKeyRow")

    View(KeyInputView.self) {
      Events("onSend")

      Prop("active") { (view: KeyInputView, active: Bool?) in
        view.active = active ?? true
      }

      Prop("modes") { (view: KeyInputView, modes: TerminalModes?) in
        view.modes = Modes(
          applicationCursor: modes?.applicationCursor ?? false,
          bracketedPaste: modes?.bracketedPaste ?? false)
      }
    }
  }
}

/** The terminal's input modes, as the view's `modes` prop gives them. */
struct TerminalModes: Record {
  @Field var applicationCursor = false
  @Field var bracketedPaste = false
}
