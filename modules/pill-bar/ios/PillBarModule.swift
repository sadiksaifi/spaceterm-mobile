import ExpoModulesCore

public class PillBarModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermPillBar")

    View(PillBarView.self) {
      Events("onSelect", "onReselect", "onLeading", "onTrailing")

      Prop("pills") { (view: PillBarView, pills: [Pill]?) in
        view.content.items = (pills ?? []).map {
          PillBar.Item(key: $0.key, name: $0.name, progress: $0.progress?.mark, status: $0.status)
        }
      }

      Prop("row") { (view: PillBarView, row: String?) in
        view.content.row = row ?? ""
      }

      Prop("selected") { (view: PillBarView, selected: String?) in
        view.content.selected = selected ?? ""
      }

      Prop("leading") { (view: PillBarView, button: BarButton?) in
        view.content.leading = button?.side
      }

      Prop("trailing") { (view: PillBarView, button: BarButton?) in
        view.content.trailing = button?.side
      }

      // The pills and the selection of one update show as one change.
      OnViewDidUpdateProps { (view: PillBarView) in
        view.commit()
      }
    }
  }
}
