import ExpoModulesCore
import ExpoUI
import SwiftUI

final class SwipeGridProps: UIBaseViewProps {
  /** The space between the two columns. */
  @Field var spacing: CGFloat = 0
  /** The space between rows. */
  @Field var rowSpacing: CGFloat = 0
}

/**
 * Its children two to a row, in order. Each child keeps its identity wherever it moves, so when
 * one leaves or arrives, the others slide to their new places. A card on its way off gives up its
 * place at once, and the card it passes over draws below it. Reduce Motion puts them there at
 * once.
 */
struct SwipeGridView: ExpoSwiftUI.View {
  @ObservedObject var props: SwipeGridProps
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /** Measured from Safari's tab overview: the next card is 90% of the way in 0.19 s, no bounce. */
  private static let reflow = Animation.spring(duration: 0.31, bounce: 0)

  var body: some View {
    let children = props.children ?? []
    let reflow = reduceMotion ? nil : Self.reflow
    TwoColumns(spacing: props.spacing, rowSpacing: props.rowSpacing) {
      ForEach(children, id: \.childIdentity) { child in
        let view: any View = child.childView
        Slot(content: AnyView(view), reflow: reflow)
      }
    }
    .animation(reflow, value: children.map(\.childIdentity))
  }
}

/** What a card tells the grid it sits in. */
struct SwipeSlotState: Equatable {
  /** It moves, so it draws above the cards it passes. */
  var raised = false
  /** It is on its way off, so the cards after it take its place. */
  var leaving = false
}

struct SwipeSlotKey: PreferenceKey {
  static let defaultValue = SwipeSlotState()

  static func reduce(value: inout SwipeSlotState, nextValue: () -> SwipeSlotState) {
    let next = nextValue()
    value.raised = value.raised || next.raised
    value.leaving = value.leaving || next.leaving
  }
}

/** One child of the grid, raised and taken out of the rows as its card reports. */
private struct Slot: View {
  let content: AnyView
  let reflow: Animation?
  @State private var state = SwipeSlotState()

  var body: some View {
    content
      .onPreferenceChange(SwipeSlotKey.self) { next in
        if next.leaving == state.leaving {
          state = next
        } else {
          withAnimation(reflow) { state = next }
        }
      }
      .zIndex(state.raised ? 1 : 0)
      .layoutValue(key: Leaving.self, value: state.leaving)
  }
}

private struct Leaving: LayoutValueKey {
  static let defaultValue = false
}

/**
 * Subviews two to a row from the left, each row as tall as the tallest subview. A subview on its
 * way off keeps the place it had and the others close up behind it.
 */
private struct TwoColumns: Layout {
  var spacing: CGFloat
  var rowSpacing: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let (column, row) = cell(subviews)
    let staying = subviews.filter { !$0[Leaving.self] }.count
    let rows = (staying + 1) / 2
    let content = CGFloat(min(staying, 2)) * column + (staying > 1 ? spacing : 0)
    return CGSize(
      width: proposal.width ?? content,
      height: CGFloat(rows) * row + CGFloat(max(rows - 1, 0)) * rowSpacing
    )
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let (column, row) = cell(subviews)
    var next = 0
    for (index, subview) in subviews.enumerated() {
      let place: Int
      if subview[Leaving.self] {
        place = index
      } else {
        place = next
        next += 1
      }
      subview.place(
        at: CGPoint(
          x: bounds.minX + CGFloat(place % 2) * (column + spacing),
          y: bounds.minY + CGFloat(place / 2) * (row + rowSpacing)
        ),
        proposal: ProposedViewSize(subview.sizeThatFits(.unspecified))
      )
    }
  }

  /** The widest subview's width and the tallest one's height. */
  private func cell(_ subviews: Subviews) -> (CGFloat, CGFloat) {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    return (sizes.map(\.width).max() ?? 0, sizes.map(\.height).max() ?? 0)
  }
}
