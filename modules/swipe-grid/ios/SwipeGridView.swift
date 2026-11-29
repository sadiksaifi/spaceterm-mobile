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
 * one leaves or arrives, the others slide to their new places. Reduce Motion puts them there at
 * once.
 */
struct SwipeGridView: ExpoSwiftUI.View {
  @ObservedObject var props: SwipeGridProps
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private static let reflow = Animation.spring(response: 0.4, dampingFraction: 0.86)

  var body: some View {
    let children = props.children ?? []
    TwoColumns(spacing: props.spacing, rowSpacing: props.rowSpacing) {
      ForEach(children, id: \.childIdentity) { child in
        let view: any View = child.childView
        AnyView(view)
      }
    }
    .animation(reduceMotion ? nil : Self.reflow, value: children.map(\.childIdentity))
  }
}

/** Subviews two to a row from the leading edge, each row as tall as its taller subview. */
private struct TwoColumns: Layout {
  var spacing: CGFloat
  var rowSpacing: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let column = sizes.map(\.width).max() ?? 0
    let content = sizes.isEmpty ? 0 : min(CGFloat(sizes.count), 2) * column + (sizes.count > 1 ? spacing : 0)
    return CGSize(width: proposal.width ?? content, height: rows(sizes).reduce(0, +) + gaps(sizes))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let column = sizes.map(\.width).max() ?? 0
    let heights = rows(sizes)
    var y = bounds.minY
    for (row, height) in heights.enumerated() {
      for side in 0..<2 {
        let index = row * 2 + side
        guard index < subviews.count else { break }
        subviews[index].place(
          at: CGPoint(x: bounds.minX + CGFloat(side) * (column + spacing), y: y),
          proposal: ProposedViewSize(sizes[index])
        )
      }
      y += height + rowSpacing
    }
  }

  private func rows(_ sizes: [CGSize]) -> [CGFloat] {
    stride(from: 0, to: sizes.count, by: 2).map { at in
      sizes[at..<min(at + 2, sizes.count)].map(\.height).max() ?? 0
    }
  }

  private func gaps(_ sizes: [CGSize]) -> CGFloat {
    CGFloat(max((sizes.count + 1) / 2 - 1, 0)) * rowSpacing
  }
}
