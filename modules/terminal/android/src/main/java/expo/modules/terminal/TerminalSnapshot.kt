package expo.modules.terminal

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.FunctionalComposableScope
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.DrawnScreen
import uniffi.spaceterm_mobile.RunColor
import uniffi.spaceterm_mobile.RunUnderline
import uniffi.spaceterm_mobile.ScreenColors
import uniffi.spaceterm_mobile.ScreenRun
import uniffi.spaceterm_mobile.drawScreen

/** What JavaScript gives a snapshot: see `TerminalSnapshotProps` in `ComposeTerminalSnapshot.tsx`. */
@OptimizedComposeProps
data class TerminalSnapshotProps(
  val rows: List<List<Map<String, Any?>>> = emptyList(),
  val columns: Int = 0,
  val sourceColumns: Int = 0,
  val screenColors: SessionColors = SessionColors(),
  val colors: TerminalColors = TerminalColors(),
  val fontSize: Double = 13.0,
  val scale: Double = 1.0,
  val inset: SnapshotInset = SnapshotInset(),
  val fade: String? = null,
  val modifiers: ModifierList = emptyList()
) : ComposeProps

/** The colors of a Pane's Terminal Session, as `LibspacetermModule` gives them to JavaScript. */
data class SessionColors(
  @Field val reversed: Boolean = false,
  @Field val foreground: Long = 0,
  @Field val background: Long = 0,
  @Field val cursor: Long = 0,
  @Field val cursorText: Long = 0,
  @Field val palette: List<Long> = emptyList(),
  @Field val foregroundOverridden: Boolean = false,
  @Field val backgroundOverridden: Boolean = false,
  @Field val cursorOverridden: Boolean = false,
  @Field val paletteOverridden: List<Int> = emptyList()
) : Record {
  val colors: ScreenColors
    get() = ScreenColors(
      reversed = reversed,
      foreground = foreground.toUInt(), background = background.toUInt(), cursor = cursor.toUInt(),
      cursorText = cursorText.toUInt(), palette = palette.map { it.toUInt() },
      foregroundOverridden = foregroundOverridden, backgroundOverridden = backgroundOverridden,
      cursorOverridden = cursorOverridden,
      paletteOverridden = paletteOverridden.map { it.coerceIn(0, 255).toUShort() }
    )
}

data class SnapshotInset(
  @Field val top: Double = 0.0,
  @Field val left: Double = 0.0
) : Record

/**
 * A Pane's last screen, drawn as the live terminal draws its lines on the page, `scale` times
 * smaller: its font, its rows stretched as its own, its colors and shapes, cut at the view's edges.
 */
@Composable
fun FunctionalComposableScope.TerminalSnapshotContent(props: TerminalSnapshotProps) {
  val context = LocalContext.current
  val drawing = remember { SnapshotDrawing(context) }
  val style = props.colors.style
  // A screen with no rows, as one a program cleared, still has its background.
  val drawn = remember(props.rows, props.sourceColumns, props.screenColors, style) {
    val sourceColumns = props.sourceColumns.coerceIn(0, UShort.MAX_VALUE.toInt()).toUShort()
    drawScreen(props.rows.map { it.map(::screenRun) }, sourceColumns, props.screenColors.colors, style)
  }
  Spacer(
    ModifierRegistry.applyModifiers(props.modifiers, appContext, composableScope, globalEventDispatcher)
      .clipToBounds()
      .drawBehind { drawIntoCanvas { drawing.draw(drawn, props, size.width, it.nativeCanvas) } }
  )
}

/** Draws a snapshot's lines, in pixels, as `TerminalCanvas` draws the live terminal's. */
private class SnapshotDrawing(context: Context) {
  private val density = context.resources.displayMetrics.density
  private val faces = CellMetrics.Faces.load(context.assets)
  private val symbols = TerminalSymbols(density)
  private var drawer: LineDrawer? = null
  private val fadePaint = Paint()

  fun draw(drawn: DrawnScreen, props: TerminalSnapshotProps, width: Float, canvas: Canvas) {
    val lines = drawn.lines
    // As the live terminal fills its own: the Session's background where its program chose one.
    canvas.drawColor(argb(drawn.background))
    val size = (props.fontSize * density).toFloat()
    val drawer = drawer?.takeIf { it.metrics.size == size } ?: LineDrawer(CellMetrics(faces, size), symbols)
    this.drawer = drawer
    val metrics = drawer.metrics
    // As the live terminal's rows: see `TerminalCanvas.rowHeight`.
    val rowHeight = metrics.height
    val scale = max(props.scale, 0.01).toFloat()
    // In the page's pixels from here, where the live terminal's grid starts on whole pixels.
    val top = (props.inset.top * density * scale).roundToInt()
    drawer.left = (props.inset.left * density * scale).roundToInt().toFloat()
    drawer.columns = props.columns
    drawer.right = width * scale
    drawer.baseline = metrics.baseline
    val bottom = canvas.clipBounds.bottom * scale
    canvas.save()
    canvas.scale(1 / scale, 1 / scale)
    // Each row starts and ends on one of the view's own pixels, where the next row starts. One on
    // whole pixels of the page alone falls between the view's, and the background under it shows
    // through the pixel two rows share, as a faint line between them.
    val pixel = { y: Int -> (y / scale).roundToInt() * scale }
    val rowTop = { row: Int -> pixel(top + (row.toDouble() * rowHeight).roundToInt()) }
    // A row on the view's pixels is the text's height in them rounded down or up, so the shortest
    // any can be comes of the text and the scale alone, and the lines under the text stay where
    // they are as the screen's rows come and go.
    drawer.room = floor(rowHeight / scale + 0.001f) * scale
    // Every row's backgrounds, then every row's text, so a glyph that reaches past a short row
    // keeps its ink over the next row's background.
    for (foreground in listOf(false, true)) {
      for ((row, line) in lines.withIndex()) {
        val y = rowTop(row)
        if (y >= bottom) break
        drawer.height = rowTop(row + 1) - y
        canvas.save()
        canvas.translate(0f, y)
        if (foreground) {
          // The symbols and lines keep to the row's own pixels, as `drawer` draws them, while the
          // text keeps the room it has on the page: a glyph that reaches near the bottom of a row
          // of the text's height isn't cut on a row a pixel shorter.
          canvas.clipRect(0f, 0f, drawer.right, max(drawer.height, rowHeight))
          drawer.drawForeground(line, canvas)
        } else {
          canvas.clipRect(0f, 0f, drawer.right, drawer.height)
          drawer.drawBackgrounds(line, canvas)
        }
        canvas.restore()
      }
    }
    canvas.restore()
    // The live terminal's fade into the top app bar, above its grid.
    val fade = props.fade ?: return
    val end = top / scale
    fadePaint.shader = fade(rgb(fade).toInt(), 0f, end)
    canvas.drawRect(0f, 0f, width, end, fadePaint)
  }
}

/** A run as `LibspacetermModule` gives it to JavaScript. */
private fun screenRun(run: Map<String, Any?>): ScreenRun {
  val flag = { key: String -> run[key] as? Boolean ?: false }
  return ScreenRun(
    text = run["text"] as? String ?: "",
    cells = (run["cells"] as? List<*>)?.mapNotNull { (it as? Number)?.toInt()?.toUShort() }.orEmpty(),
    foreground = runColor(run["foreground"]),
    background = runColor(run["background"]),
    inverse = flag("inverse"),
    bold = flag("bold"),
    faint = flag("faint"),
    italic = flag("italic"),
    underline = runUnderline(run["underline"] as? String),
    underlineColor = runColor(run["underlineColor"]),
    overline = flag("overline"),
    strikethrough = flag("strikethrough")
  )
}

/** `#rrggbb` as a string, a palette entry as its index, the terminal's own color as null. */
private fun runColor(value: Any?): RunColor? = when (value) {
  is String -> RunColor.Rgb(value)
  is Number -> RunColor.Palette(value.toInt().toUByte())
  else -> null
}

private fun runUnderline(name: String?): RunUnderline? = when (name) {
  "single" -> RunUnderline.SINGLE
  "double" -> RunUnderline.DOUBLE
  "curly" -> RunUnderline.CURLY
  "dotted" -> RunUnderline.DOTTED
  "dashed" -> RunUnderline.DASHED
  else -> null
}
