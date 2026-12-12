package expo.modules.terminal

import expo.modules.keyrow.AttachmentPicker
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.ui.ExpoUIView
import uniffi.spaceterm_mobile.ClipboardAccess
import uniffi.spaceterm_mobile.FindStep
import uniffi.spaceterm_mobile.TerminalStyle

class TerminalModule : Module() {
  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermTerminal")

    // The key row's pickers hear their results here, as do those an activity recreated meanwhile.
    OnActivityResult { _, result -> AttachmentPicker.delivered(result.requestCode, result.resultCode, result.data) }

    View(TerminalView::class) {
      Prop("machineId") { view: TerminalView, id: String -> view.machineId = id }
      Prop("workspaceId") { view: TerminalView, id: String -> view.workspaceId = id }
      Prop("paneId") { view: TerminalView, id: String -> view.paneId = id }
      Prop("colors") { view: TerminalView, colors: TerminalColors -> view.style = colors.style }
      Prop("fontSize") { view: TerminalView, size: Double -> view.fontSize = size.toFloat() }
      Prop("inset") { view: TerminalView, inset: TerminalInset -> view.inset = inset }
      Prop("headerColor") { view: TerminalView, color: String -> view.headerColor = rgb(color).toInt() }
      Prop("active") { view: TerminalView, active: Boolean -> view.active = active }
      Prop("keyboardLabel") { view: TerminalView, label: String -> view.keyboardLabel = label }
      Prop("cursorLabel") { view: TerminalView, label: String -> view.cursorLabel = label }
      Prop("terminalLabel") { view: TerminalView, label: String -> view.terminalLabel = label }
      Prop("clipboard") { view: TerminalView, access: ClipboardPermissions ->
        view.clipboard = ClipboardAccess(writes = access.writes, reads = access.reads)
      }
      Prop("pasteText") { view: TerminalView, text: PasteText -> view.pasteText = text }
      Prop("pasteTooLargeText") { view: TerminalView, text: PasteTooLargeText -> view.pasteTooLargeText = text }
      Prop("copyTooLargeText") { view: TerminalView, text: CopyTooLargeText -> view.copyTooLargeText = text }
      Prop("copyFailedText") { view: TerminalView, text: CopyFailedText -> view.copyFailedText = text }
      Prop("uploadText") { view: TerminalView, text: UploadText -> view.uploadText = text }

      Events("onState", "onUnsent", "onPasteboard", "onOpenLink", "onFind", "onTakesBack", "onUpload")

      // The view lets go of its terminal on the main thread, so these reach it there too.
      AsyncFunction("start") { view: TerminalView -> view.start() }.runOnQueue(Queues.MAIN)
      AsyncFunction("retry") { view: TerminalView -> view.retry() }.runOnQueue(Queues.MAIN)
      AsyncFunction("cancelUpload") { view: TerminalView -> view.cancelUpload() }.runOnQueue(Queues.MAIN)
      // It reads the clipboard and may show a dialog, on the main thread.
      AsyncFunction("paste") { view: TerminalView -> view.paste() }.runOnQueue(Queues.MAIN)
      // Terminal Find, whose field is the top app bar's.
      AsyncFunction("find") { view: TerminalView -> view.find() }.runOnQueue(Queues.MAIN)
      AsyncFunction("findQuery") { view: TerminalView, query: String -> view.findQuery(query) }.runOnQueue(Queues.MAIN)
      AsyncFunction("findStep") { view: TerminalView, step: String ->
        view.findStep(if (step == "previous") FindStep.PREVIOUS else FindStep.NEXT)
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("closeFind") { view: TerminalView -> view.closeFind() }.runOnQueue(Queues.MAIN)
      AsyncFunction("back") { view: TerminalView -> view.back() }.runOnQueue(Queues.MAIN)

      OnViewDidUpdateProps { view: TerminalView -> view.connect() }
    }

    ExpoUIView<TerminalSnapshotProps>("TerminalSnapshotView") {
      Content { props -> TerminalSnapshotContent(props) }
    }

    // A cell of the live terminal at `fontSize`, in density-independent pixels: what a tile sizes
    // its snapshot by.
    Function("cellSize") { fontSize: Double ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val density = context.resources.displayMetrics.density
      val metrics = CellMetrics(CellMetrics.Faces.load(context.assets), (maxOf(fontSize, 1.0) * density).toFloat())
      mapOf("width" to (metrics.width / density).toDouble(), "height" to (metrics.height / density).toDouble())
    }
  }
}

/** The Terminal Theme as JavaScript gives it, colors as `#rrggbb`. */
data class TerminalColors(
  @Field val background: String = "#000000",
  @Field val foreground: String = "#ffffff",
  @Field val cursor: String = "#ffffff",
  @Field val normal: List<String> = emptyList(),
  @Field val bright: List<String> = emptyList(),
  @Field val dim: List<String> = emptyList(),
  @Field val dimForeground: String = "#808080",
  @Field val brightForeground: String = "#ffffff"
) : Record {
  val style: TerminalStyle
    get() = TerminalStyle(
      foreground = rgb(foreground), background = rgb(background), cursor = rgb(cursor),
      palette = (normal + bright).map(::rgb), dim = dim.map(::rgb),
      dimForeground = rgb(dimForeground), brightForeground = rgb(brightForeground)
    )
}

/** The words of the dialog before a paste that could run commands. */
data class PasteText(
  @Field val title: String = "",
  @Field val lines: String = "",
  @Field val risky: String = "",
  @Field val confirm: String = "",
  @Field val cancel: String = ""
) : Record

/** The words of the dialog that tells a paste was too large to send. */
data class PasteTooLargeText(
  @Field val title: String = "",
  /** `{limit}` stands for the most a paste may hold. */
  @Field val message: String = "",
  @Field val ok: String = ""
) : Record

/** The words of the dialog that tells a copy was too large for the clipboard. */
data class CopyTooLargeText(
  @Field val title: String = "",
  @Field val message: String = "",
  @Field val ok: String = ""
) : Record

/** The words of the dialog that tells a copy could not read all of its lines. */
data class CopyFailedText(
  @Field val title: String = "",
  @Field val message: String = "",
  @Field val ok: String = ""
) : Record

/**
 * The words of attaching files and of their upload. `{size}` in `uploading` stands for every
 * picked file's size.
 */
data class UploadText(
  @Field val attach: String = "",
  @Field val chooseFiles: String = "",
  @Field val photoLibrary: String = "",
  @Field val preparing: String = "",
  @Field val uploading: String = "",
  @Field val cancel: String = "",
  @Field val tryAgain: String = "",
  @Field val dismiss: String = "",
  @Field val insufficientSpace: String = "",
  @Field val notPermitted: String = "",
  @Field val inUse: String = "",
  @Field val damaged: String = "",
  @Field val unreadable: String = "",
  @Field val connectionLost: String = "",
  @Field val unsupported: String = "",
  @Field val failed: String = ""
) : Record

/** What programs may do with the clipboard, as the person set it. */
data class ClipboardPermissions(
  @Field val writes: Boolean = true,
  @Field val reads: Boolean = false
) : Record

/** In density-independent pixels: see the `inset` prop. */
data class TerminalInset(
  @Field val horizontal: Double = 0.0,
  @Field val vertical: Double = 0.0,
  @Field val top: Double = 0.0,
  @Field val bottom: Double = 0.0,
  @Field val lead: Double = 0.0
) : Record

/** `#rrggbb` as `0xRRGGBB`; black when it is not one. */
internal fun rgb(hex: String): UInt = hex.drop(1).toUIntOrNull(16) ?: 0u
