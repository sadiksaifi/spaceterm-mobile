import ExpoModulesCore
import UIKit

struct Pill: Record {
  @Field var key: String = ""
  @Field var name: String = ""
  @Field var progress: PillProgress?
  @Field var status: String = ""
}

/** A pill's progress as JavaScript gives it. */
struct PillProgress: Record {
  @Field var kind: String = ""
  @Field var percent: Double = 0

  var mark: PillBar.Progress? {
    switch kind {
    case "busy": return .busy(CGFloat(percent / 100))
    case "indeterminate": return .indeterminate
    case "error": return .error
    case "paused": return .paused
    default: return nil
    }
  }
}

/** A round glass button beside the pills. */
struct BarButton: Record {
  @Field var systemImage: String = ""
  @Field var label: String = ""
  @Field var disabled: Bool = false
  /** Whether a tap on its place counts while a sheet on its way down still covers it. */
  @Field var underSheet: Bool = false

  var side: PillBar.Side {
    PillBar.Side(symbol: systemImage, label: label, disabled: disabled, underSheet: underSheet)
  }
}

/** The bar as a React Native view: it hands its props over together and reports what the bar does. */
final class PillBarView: ExpoView {
  let onSelect = EventDispatcher()
  let onReselect = EventDispatcher()
  let onLeading = EventDispatcher()
  let onTrailing = EventDispatcher()
  /** The props as they come in, shown once all of an update's are in. */
  var content = PillBar.Content()
  private let bar = PillBar()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addSubview(bar)
    bar.onSelect = { [weak self] key in self?.onSelect(["key": key]) }
    bar.onReselect = { [weak self] key in self?.onReselect(["key": key]) }
    bar.onLeading = { [weak self] in self?.onLeading() }
    bar.onTrailing = { [weak self] in self?.onTrailing() }
  }

  func commit() {
    bar.show(content)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    bar.frame = bounds
  }
}
