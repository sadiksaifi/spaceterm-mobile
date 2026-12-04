import ExpoModulesCore

public class KeyRowModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermKeyRow")

    View(KeyInputView.self) {
      Events("onSend")

      Prop("active") { (view: KeyInputView, active: Bool?) in
        view.active = active ?? true
      }
    }
  }
}
