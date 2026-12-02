import ExpoModulesCore
import ExpoUI
import SwiftUI

struct Pill: Record {
  @Field var key: String = ""
  @Field var name: String = ""
}

/** A round glass button beside the pills. */
struct BarButton: Record {
  @Field var systemImage: String = ""
  @Field var label: String = ""
  @Field var disabled: Bool = false
  /** Whether a tap on its place counts while a sheet on its way down still covers it. */
  @Field var underSheet: Bool = false
}

final class PillBarProps: UIBaseViewProps {
  @Field var pills: [Pill] = []
  /** What the pills are of. Those of another row come in placed, not moving from this row's. */
  @Field var row: String = ""
  @Field var selected: String = ""
  @Field var leading: BarButton?
  @Field var trailing: BarButton?
  /** The bar's distance from the bottom edge and from the sides. */
  @Field var bottom: CGFloat = 0
  @Field var side: CGFloat = 0
  var onSelect = EventDispatcher()
  var onReselect = EventDispatcher()
  var onLeading = EventDispatcher()
  var onTrailing = EventDispatcher()
}

/**
 * Pills in the system's tab bar, a glass capsule with one of them highlighted, between optional
 * round buttons. The pills share the width when every name fits its share; otherwise each takes
 * its name's width and the row scrolls. A long name is cut short so that, at rest, the pills beside
 * any pill still show. A tap moves the highlight to a pill, and a tap on the selected pill reports a
 * reselect of it. A touch and hold on the highlight lifts it into the system's lens, which a drag
 * moves over the row and which picks the pill under it when the finger lifts. A finger holding the
 * lens near either side of the capsule scrolls the row toward that side.
 */
struct PillBarView: ExpoSwiftUI.View {
  @ObservedObject var props: PillBarProps

  /** The buttons' diameter, the capsule's height. */
  private static let height: CGFloat = 48
  /** The space between a button and the capsule. */
  private static let gap: CGFloat = 12

  var body: some View {
    HStack(spacing: Self.gap) {
      if let leading = props.leading {
        button(leading) { props.onLeading() }
      }
      // The buttons stay as the row changes, so a touch on one lasts through the change.
      PillStrip(
        pills: props.pills,
        selected: props.selected,
        onSelect: { props.onSelect(["key": $0]) },
        onReselect: { props.onReselect(["key": $0]) }
      )
      .frame(height: Self.height)
      .id(props.row)
      if let trailing = props.trailing {
        button(trailing) { props.onTrailing() }
      }
    }
    .frame(maxWidth: .infinity)
    .frame(height: Self.height)
    .padding(.horizontal, props.side)
    .padding(.bottom, props.bottom)
  }

  /** A round glass button beside the capsule. */
  private func button(_ button: BarButton, action: @escaping () -> Void) -> some View {
    // An icon-only label names the control, so the symbol is not read as a second element.
    let icon = Label(button.label, systemImage: button.systemImage)
      .labelStyle(.iconOnly)
      .font(.system(size: 20, weight: .medium))
      .frame(width: Self.height - 16, height: Self.height - 16)
    return Button(action: action) { icon }
      .buttonStyle(.glass)
      .buttonBorderShape(.circle)
      .disabled(button.disabled)
      .frame(width: Self.height, height: Self.height)
      .background {
        if button.underSheet && !button.disabled { TapUnderSheet() }
      }
  }
}
