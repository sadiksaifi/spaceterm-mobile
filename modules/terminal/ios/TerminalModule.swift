import ExpoModulesCore
import ExpoUI
import Libspaceterm

public class TerminalModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermTerminal")

    View(TerminalView.self) {
      Prop("machineId") { (view: TerminalView, id: String) in view.machineId = id }
      Prop("workspaceId") { (view: TerminalView, id: String) in view.workspaceId = id }
      Prop("paneId") { (view: TerminalView, id: String) in view.paneId = id }
      Prop("colors") { (view: TerminalView, colors: TerminalColors) in view.style = colors.style }
      Prop("fontSize") { (view: TerminalView, size: Double) in view.fontSize = CGFloat(size) }
      Prop("inset") { (view: TerminalView, inset: TerminalInset) in
        view.header = CGFloat(inset.top)
        view.gap = CGFloat(inset.vertical)
        view.fade = CGFloat(inset.top + inset.lead)
        view.inset = UIEdgeInsets(
          top: CGFloat(inset.top + inset.lead), left: CGFloat(inset.horizontal),
          bottom: CGFloat(inset.bottom + inset.vertical), right: CGFloat(inset.horizontal))
      }
      Prop("active") { (view: TerminalView, active: Bool) in view.active = active }
      Prop("keyboardLabel") { (view: TerminalView, label: String) in
        view.input.accessibilityLabel = label
      }
      Prop("cursorLabel") { (view: TerminalView, label: String) in view.cursorLabel = label }
      Prop("pasteText") { (view: TerminalView, text: PasteText) in view.pasteText = text }
      Prop("pasteTooLargeText") { (view: TerminalView, text: PasteTooLargeText) in
        view.pasteTooLargeText = text
      }
      Prop("copyFailedText") { (view: TerminalView, text: CopyFailedText) in
        view.copyFailedText = text
      }
      Prop("clipboardReadText") { (view: TerminalView, text: ClipboardReadText) in
        view.clipboardReadText = text
      }
      Prop("uploadText") { (view: TerminalView, text: UploadText) in view.uploadText = text }
      Prop("clipboard") { (view: TerminalView, access: ClipboardPermissions) in
        view.clipboard = ClipboardAccess(writes: access.writes, reads: access.reads)
      }

      Events("onState", "onUnsent", "onPasteboard", "onOpenLink", "onUpload")

      // The view lets go of its terminal on the main thread, so these reach it there too.
      AsyncFunction("start") { (view: TerminalView) in view.start() }.runOnQueue(.main)
      AsyncFunction("retry") { (view: TerminalView) in view.retry() }.runOnQueue(.main)
      AsyncFunction("cancelUpload") { (view: TerminalView) in view.cancelUpload() }
        .runOnQueue(.main)
      // They read the pasteboard and move the keyboard, which only the main thread may.
      AsyncFunction("paste") { (view: TerminalView) in view.paste(nil) }.runOnQueue(.main)
      AsyncFunction("find") { (view: TerminalView) in view.openFind() }.runOnQueue(.main)

      OnViewDidUpdateProps { (view: TerminalView) in view.connect() }
    }

    ExpoUIView(TerminalSnapshotView.self)

    // A cell of the live terminal at `fontSize`, in points: what a tile sizes its snapshot by.
    // Made afresh, off the main thread the snapshots' shared metrics belong to.
    Function("cellSize") { (fontSize: Double) -> [String: Double] in
      let metrics = CellMetrics(size: CGFloat(max(fontSize, 1)))
      return ["width": Double(metrics.width), "height": Double(metrics.height)]
    }
  }
}

/** The Terminal Theme as JavaScript gives it, colors as `#rrggbb`. */
struct TerminalColors: Record {
  @Field var background = "#000000"
  @Field var foreground = "#ffffff"
  @Field var cursor = "#ffffff"
  @Field var normal: [String] = []
  @Field var bright: [String] = []
  @Field var dim: [String] = []
  @Field var dimForeground = "#808080"
  @Field var brightForeground = "#ffffff"

  var style: TerminalStyle {
    TerminalStyle(
      foreground: rgb(foreground), background: rgb(background), cursor: rgb(cursor),
      palette: (normal + bright).map(rgb), dim: dim.map(rgb),
      dimForeground: rgb(dimForeground), brightForeground: rgb(brightForeground))
  }
}

/** The words of the alert before a paste that could run commands. */
struct PasteText: Record {
  @Field var title = ""
  @Field var lines = ""
  @Field var risky = ""
  @Field var confirm = ""
  @Field var cancel = ""
}

/**
 * The words of attaching files and of their upload. `{size}` in `uploading` stands for every
 * picked file's size.
 */
struct UploadText: Record {
  @Field var attach = ""
  @Field var chooseFiles = ""
  @Field var photoLibrary = ""
  @Field var preparing = ""
  @Field var uploading = ""
  @Field var cancel = ""
  @Field var tryAgain = ""
  @Field var dismiss = ""
  @Field var insufficientSpace = ""
  @Field var notPermitted = ""
  @Field var inUse = ""
  @Field var damaged = ""
  @Field var unreadable = ""
  @Field var connectionLost = ""
  @Field var unsupported = ""
  @Field var failed = ""
}

/** The words of the alert that tells a paste was too large to send. */
struct PasteTooLargeText: Record {
  @Field var title = ""
  /** `{limit}` stands for the most a paste may hold. */
  @Field var message = ""
  @Field var ok = ""
}

/** The words of the alert that tells a copy could not read all of its lines. */
struct CopyFailedText: Record {
  @Field var title = ""
  @Field var message = ""
  @Field var ok = ""
}

/** The words of the alert that tells why programs' reads of the pasteboard are refused. */
struct ClipboardReadText: Record {
  @Field var title = ""
  @Field var message = ""
  @Field var settings = ""
  @Field var ok = ""
}

/** What programs may do with the pasteboard, as the person set it. */
struct ClipboardPermissions: Record {
  @Field var writes = true
  @Field var reads = false
}

struct TerminalInset: Record {
  @Field var horizontal: Double = 0
  @Field var vertical: Double = 0
  @Field var top: Double = 0
  @Field var bottom: Double = 0
  @Field var lead: Double = 0
}

/** `#rrggbb` as `0xRRGGBB`; black when it is not one. */
private func rgb(_ hex: String) -> UInt32 {
  UInt32(hex.dropFirst(), radix: 16) ?? 0
}
