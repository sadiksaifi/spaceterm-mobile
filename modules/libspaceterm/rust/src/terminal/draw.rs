//! Rows as the platform draws them: each row's backgrounds, text and lines in cell columns, with
//! every color resolved.
use super::{Theme, links};
use spaceterm_protocol::pane::effects::Hyperlink;
use spaceterm_protocol::protocol::screen::Colors as SessionColors;
use spaceterm_terminal_client::render::{
    self, Cell, CellStyle, Color, ColorSource, Colors, DecorationKind, DecorationSpan,
    FindHighlight, HighlightColors, Underline,
};
use spaceterm_terminal_client::snapshot::{
    CellSemanticSnapshot, CellSnapshot, CursorShapeSnapshot, ScreenSnapshot, TerminalColor,
    TerminalUnderlineSnapshot,
};

/// One row. Draw its backgrounds, then its Find matches, then its underlines and overlines, then
/// its text, then its strikethroughs.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalLine {
    pub backgrounds: Vec<CellSpan>,
    /// Over the backgrounds, the current match last. Unlike a background, a match colors no margin.
    pub found: Vec<CellSpan>,
    pub text: Vec<TextRun>,
    pub lines: Vec<CellLine>,
    /// A muted underline under each cell a tap opens, its text's color at `LINK_STRENGTH`, drawn
    /// with the underlines: a phone has no pointer to hover a link and show it, as Desktop does.
    /// None shows under a cell with an underline of its own.
    pub links: Vec<CellLine>,
    /// Whether every cell of the screen's width has a background, as in a program's full-width band. Only then do the
    /// backgrounds at the row's ends color the margins beside it: a colored cell at an edge of an
    /// otherwise plain row, such as a program's own cursor, stays in its cell.
    pub edge_to_edge: bool,
}

/// `len` cells from column `start`, in one color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct CellSpan {
    pub start: u16,
    pub len: u16,
    pub color: u32,
}

/// A line drawn across `len` cells from column `start`. A blinking one shows only while blinking
/// text does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct CellLine {
    pub start: u16,
    pub len: u16,
    pub color: u32,
    pub kind: LineKind,
    pub blinking: bool,
}

/// What a line draws, in Desktop's styles: an underline as a program chose it, or an overline or
/// strikethrough.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum LineKind {
    Underline,
    DoubleUnderline,
    CurlyUnderline,
    DottedUnderline,
    DashedUnderline,
    Overline,
    Strikethrough,
}

/// Text from column `column`. With `per_cell`, each character takes the next column. Otherwise
/// the text is one cell's, `width` columns wide, shaped as a whole. Blinking text shows in the
/// visible half of each blink, as Desktop's does.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TextRun {
    pub column: u16,
    pub width: u16,
    pub text: String,
    pub per_cell: bool,
    pub color: u32,
    pub bold: bool,
    pub italic: bool,
    pub blinking: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum CursorShape {
    Block,
    Bar,
    Underline,
    HollowBlock,
}

/// The cursor on line `line`, `width` cells wide. A block cursor shows `text`, the cell's, in
/// `text_color`. A blinking one blinks while the terminal takes typing, as Desktop's does while it
/// has focus.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalCursor {
    pub line: u64,
    pub column: u16,
    pub width: u16,
    pub shape: CursorShape,
    pub color: u32,
    pub text_color: u32,
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub blinking: bool,
}

/// The color of a Find match, whatever the theme, as the mockups draw it.
const FOUND: Color = Color {
    r: 0xe0,
    g: 0xb4,
    b: 0x5a,
    a: 0xff,
};

/// Draws rows in `theme`, this device's Terminal Theme. `session` is the Session's colors, those of
/// the client that set its theme last, so a color only shows from them where a program chose it.
/// `reversed` is the program's reverse video.
pub(crate) struct Painter {
    palette: [Color; 256],
    overrides: [bool; 256],
    foreground: Color,
    background: Color,
    foreground_overridden: bool,
    reversed: bool,
    cursor: Color,
    cursor_text: Color,
    /// Faint text in each normal ANSI color, or `None` to draw it at half strength.
    dim: Option<[Color; 8]>,
    dim_foreground: Color,
    bright_foreground: Color,
}

impl Painter {
    pub(crate) fn new(session: &SessionColors, reversed: bool, theme: &Theme) -> Self {
        let Theme {
            presentation: theme,
            dim,
            dim_foreground,
            bright_foreground,
        } = theme;
        let rgba = |[r, g, b]: [u8; 3]| Color { r, g, b, a: 255 };
        let mut overrides = [false; 256];
        for (index, overridden) in overrides.iter_mut().enumerate() {
            *overridden = session.palette_overrides[index / 64] & (1 << (index % 64)) != 0;
        }
        let mut palette = [rgba([0; 3]); 256];
        for (index, slot) in palette.iter_mut().enumerate() {
            let own = theme.palette.get(index).filter(|_| !overrides[index]);
            *slot = rgba(*own.or(session.palette.get(index)).unwrap_or(&[0; 3]));
        }
        let chosen = |overridden: bool, session: [u8; 3], own: [u8; 3]| {
            rgba(if overridden { session } else { own })
        };
        Self {
            palette,
            overrides,
            foreground: chosen(
                session.foreground_overridden,
                session.foreground,
                theme.foreground,
            ),
            background: chosen(
                session.background_overridden,
                session.background,
                theme.background,
            ),
            foreground_overridden: session.foreground_overridden,
            reversed,
            cursor: chosen(session.cursor_overridden, session.cursor, theme.cursor),
            cursor_text: chosen(
                session.cursor_overridden,
                session.cursor_text,
                theme.cursor_text.unwrap_or(theme.background),
            ),
            dim: dim.map(|dim| dim.map(rgba)),
            dim_foreground: rgba(*dim_foreground),
            bright_foreground: rgba(*bright_foreground),
        }
    }

    fn colors(&self) -> Colors<'_> {
        let highlight = HighlightColors {
            background: self.foreground,
            foreground: Some(self.background),
        };
        // A match is tinted under its text; the current one is solid, its text dark on it.
        let found = |a: u8| Color { a, ..FOUND };
        Colors {
            foreground: self.foreground,
            background: self.background,
            foreground_overridden: self.foreground_overridden,
            palette: &self.palette,
            palette_overrides: &self.overrides,
            reversed: self.reversed,
            // As Desktop draws by default: bold text in a normal ANSI color takes its bright one.
            bold_as_bright: true,
            bright_foreground: self.bright_foreground,
            dim_foreground: self.dim_foreground,
            dim: self
                .dim
                .unwrap_or_else(|| std::array::from_fn(|index| half(self.palette[index]))),
            selection: highlight,
            find_match: HighlightColors {
                background: found(82),
                foreground: None,
            },
            active_match: HighlightColors {
                background: found(255),
                foreground: Some(Color {
                    r: 0,
                    g: 0,
                    b: 0,
                    a: 255,
                }),
            },
        }
    }

    /// What every cell without a background of its own shows.
    pub(crate) fn background(&self) -> u32 {
        pack(self.colors().effective_background())
    }

    /// `row` with the Find matches in it, `found`, whose `row` is 0.
    pub(crate) fn line(
        &self,
        row: &[CellSnapshot<Hyperlink>],
        found: &[FindHighlight],
    ) -> TerminalLine {
        let mut cells: Vec<Cell<'_>> = row.iter().map(cell).collect();
        // A link whose text hides its address takes the theme's blue, so it reads as a link.
        // Reverse video draws a cell's text in its background color, so the blue goes there then.
        for (cell, hides) in cells.iter_mut().zip(hidden_links(row)) {
            if !hides {
                continue;
            }
            if cell.style.inverse ^ self.reversed {
                cell.style.background = ColorSource::Palette(LINK_BLUE);
            } else {
                cell.style.foreground = ColorSource::Palette(LINK_BLUE);
            }
        }
        let mut line = line(&cells, &self.colors(), found, cells.len());
        line.links = link_lines(row, &line.text, pack(self.foreground));
        line
    }

    /// A row of `cells`, one per column, with no Find matches, on a screen `columns` wide. The
    /// row may end early: the columns past its cells are blank.
    pub(crate) fn cells_line(&self, cells: &[Cell<'_>], columns: u16) -> TerminalLine {
        line(cells, &self.colors(), &[], usize::from(columns))
    }

    /// The cursor of `screen`, whose top row is line `top`.
    pub(crate) fn cursor(
        &self,
        screen: &ScreenSnapshot<Hyperlink>,
        top: u64,
    ) -> Option<TerminalCursor> {
        cursor(screen, top, pack(self.cursor), pack(self.cursor_text))
    }
}

fn line(
    cells: &[Cell<'_>],
    colors: &Colors<'_>,
    found: &[FindHighlight],
    columns: usize,
) -> TerminalLine {
    let plan = render::plan_row(cells.iter().copied(), colors, 0, found);
    let span = |start: usize, len: usize, color: Color| CellSpan {
        start: column(start),
        len: column(len),
        color: pack(color),
    };
    let lines = plan
        .under_text_decorations
        .iter()
        .chain(&plan.over_text_decorations)
        .map(|decoration: &DecorationSpan| CellLine {
            start: column(decoration.start),
            len: column(decoration.len),
            color: pack(decoration.color),
            kind: match decoration.kind {
                DecorationKind::Underline(Underline::Double) => LineKind::DoubleUnderline,
                DecorationKind::Underline(Underline::Curly) => LineKind::CurlyUnderline,
                DecorationKind::Underline(Underline::Dotted) => LineKind::DottedUnderline,
                DecorationKind::Underline(Underline::Dashed) => LineKind::DashedUnderline,
                DecorationKind::Underline(_) => LineKind::Underline,
                DecorationKind::Overline => LineKind::Overline,
                DecorationKind::Strikethrough => LineKind::Strikethrough,
            },
            blinking: decoration.blinking,
        })
        .collect();
    let mut text = Vec::new();
    for fragment in &plan.fragments {
        if !fragment.simple_cells {
            let style = fragment.styles.first().map(|run| run.style);
            text.push(TextRun {
                column: column(fragment.start),
                width: column(fragment.width_cells),
                text: fragment.text.clone(),
                per_cell: false,
                color: style.map_or(0, |style| pack(style.color)),
                bold: style.is_some_and(|style| style.bold),
                italic: style.is_some_and(|style| style.italic),
                blinking: fragment.blinking,
            });
            continue;
        }
        // One run per style, each character in its own column. A space draws nothing, so the
        // spaces at either end of a run are left out.
        let mut from = 0;
        let mut at = fragment.start;
        for run in &fragment.styles {
            let piece = &fragment.text[from..run.end];
            let trimmed = piece.trim_start_matches(' ');
            let start = at + (piece.len() - trimmed.len());
            let trimmed = trimmed.trim_end_matches(' ');
            if !trimmed.is_empty() {
                text.push(TextRun {
                    column: column(start),
                    width: column(trimmed.chars().count()),
                    text: trimmed.to_owned(),
                    per_cell: true,
                    color: pack(run.style.color),
                    bold: run.style.bold,
                    italic: run.style.italic,
                    blinking: fragment.blinking,
                });
            }
            from = run.end;
            at += piece.chars().count();
        }
    }
    // Each box drawing, block or Powerline character is a run of its own, one cell's, so the
    // platform can draw it as shapes that fill the cell, as the desktop does.
    for symbol in &plan.symbols {
        let Some(cell) = cells.get(symbol.start) else {
            continue;
        };
        text.push(TextRun {
            column: column(symbol.start),
            width: u16::from(symbol.width_cells),
            text: cell.text.to_owned(),
            per_cell: false,
            color: pack(symbol.color),
            bold: cell.style.bold,
            italic: cell.style.italic,
            blinking: symbol.blinking,
        });
    }
    // The platform draws the Selection, as its own text selection.
    let backgrounds = plan
        .backgrounds
        .iter()
        .map(|background| span(background.start, background.len, background.color))
        .collect();
    let found = render::find_backgrounds(0, found, colors.find_match, colors.active_match)
        .iter()
        .map(|background| span(background.start, background.len, background.color))
        .collect();
    let covered = plan.backgrounds.iter().try_fold(0, |end, background| {
        (background.start == end).then_some(background.start + background.len)
    });
    TerminalLine {
        backgrounds,
        found,
        text,
        lines,
        links: Vec::new(),
        edge_to_edge: columns > 0 && covered.is_some_and(|end| end >= columns),
    }
}

/// The muted underline under the linked cells of `row`, whose text draws as `text`. A cell
/// without text of its own, as a space inside a link, takes the color of the link's text before
/// it, or else after it, or `foreground`. A wrap's spacer at the row's end, which shows nothing,
/// has none.
fn link_lines(row: &[CellSnapshot<Hyperlink>], text: &[TextRun], foreground: u32) -> Vec<CellLine> {
    if row.iter().all(|cell| cell.hyperlink.is_none()) {
        return Vec::new();
    }
    let mut colors: Vec<Option<u32>> = vec![None; row.len()];
    for run in text {
        let end = usize::from(run.column + run.width).min(row.len());
        for color in colors
            .get_mut(usize::from(run.column)..end)
            .into_iter()
            .flatten()
        {
            *color = Some(run.color);
        }
    }
    let same_link = |a: usize, b: usize| {
        row[a].hyperlink.is_some() && row[a].hyperlink.as_deref() == row[b].hyperlink.as_deref()
    };
    for at in 1..row.len() {
        if colors[at].is_none() && same_link(at, at - 1) {
            colors[at] = colors[at - 1];
        }
    }
    for at in (0..row.len().saturating_sub(1)).rev() {
        if colors[at].is_none() && same_link(at, at + 1) {
            colors[at] = colors[at + 1];
        }
    }
    let mut lines: Vec<CellLine> = Vec::new();
    for (at, cell) in row.iter().enumerate() {
        if cell.hyperlink.is_none()
            || cell.spacer_head
            || cell.invisible
            || cell.text.starts_with('\u{10eeee}')
            || cell.underline != TerminalUnderlineSnapshot::None
        {
            continue;
        }
        let color = muted(colors[at].unwrap_or(foreground));
        match lines.last_mut() {
            Some(last) if usize::from(last.start + last.len) == at && last.color == color => {
                last.len += 1;
            }
            _ => lines.push(CellLine {
                start: column(at),
                len: 1,
                color,
                kind: LineKind::Underline,
                blinking: false,
            }),
        }
    }
    lines
}

/// Whether each cell of `row` is in a link whose text, as far as it runs in the row, is no part of
/// its address, as a program's hyperlink on words: an address the text shows, wrapped or not, is
/// not hidden.
fn hidden_links(row: &[CellSnapshot<Hyperlink>]) -> Vec<bool> {
    let mut hidden = vec![false; row.len()];
    let mut start = 0;
    while start < row.len() {
        let Some(link) = row[start].hyperlink.as_deref() else {
            start += 1;
            continue;
        };
        let end = row[start..]
            .iter()
            .position(|cell| cell.hyperlink.as_deref() != Some(link))
            .map_or(row.len(), |len| start + len);
        let text: String = row[start..end]
            .iter()
            .filter(|cell| !cell.spacer_tail)
            .map(|cell| cell.text.as_str())
            .collect();
        let text = text.trim();
        let hides =
            !text.is_empty() && links::address(link).is_some_and(|address| !address.contains(text));
        hidden[start..end].fill(hides);
        start = end;
    }
    hidden
}

/// The ANSI color a link whose text hides its address takes, blue, in this device's theme.
const LINK_BLUE: u8 = 4;

/// How strong a link's underline is against its text, so it marks the link without reading as an
/// underline the program drew.
const LINK_STRENGTH: f32 = 0.4;

/// `color`, packed, at `LINK_STRENGTH` of its alpha.
fn muted(color: u32) -> u32 {
    let alpha = (color & 0xff) as f32 * LINK_STRENGTH;
    color & !0xff | alpha.round() as u32
}

fn cursor(
    screen: &ScreenSnapshot<Hyperlink>,
    top: u64,
    color: u32,
    text_color: u32,
) -> Option<TerminalCursor> {
    let position = screen.cursor.position.filter(|_| screen.cursor.visible)?;
    let cell = screen
        .state
        .rows
        .get(usize::from(position.row))
        .and_then(|row| row.get(usize::from(position.column)));
    Some(TerminalCursor {
        line: top + u64::from(position.row),
        column: position.column,
        width: u16::from(position.width_cells.max(1)),
        shape: match screen.cursor.shape {
            CursorShapeSnapshot::Bar => CursorShape::Bar,
            CursorShapeSnapshot::Underline => CursorShape::Underline,
            CursorShapeSnapshot::BlockHollow => CursorShape::HollowBlock,
            CursorShapeSnapshot::Block => CursorShape::Block,
        },
        color,
        text_color,
        text: cell
            .filter(|cell| !cell.invisible && !cell.spacer_tail)
            .map(|cell| cell.text.to_string())
            .unwrap_or_default(),
        bold: cell.is_some_and(|cell| cell.bold),
        italic: cell.is_some_and(|cell| cell.italic),
        blinking: screen.cursor.blinking,
    })
}

fn cell(cell: &CellSnapshot<Hyperlink>) -> Cell<'_> {
    Cell {
        text: &cell.text,
        style: CellStyle {
            foreground: source(cell.foreground_source),
            background: source(cell.background_source),
            underline_color: source(cell.underline_source),
            inverse: cell.inverse,
            bold: cell.bold,
            faint: cell.faint,
            italic: cell.italic,
            blinking: cell.blinking,
            invisible: cell.invisible,
            underline: match cell.underline {
                TerminalUnderlineSnapshot::None => Underline::None,
                TerminalUnderlineSnapshot::Single => Underline::Single,
                TerminalUnderlineSnapshot::Double => Underline::Double,
                TerminalUnderlineSnapshot::Curly => Underline::Curly,
                TerminalUnderlineSnapshot::Dotted => Underline::Dotted,
                TerminalUnderlineSnapshot::Dashed => Underline::Dashed,
            },
            strikethrough: cell.strikethrough,
            overline: cell.overline,
        },
        spacer_tail: cell.spacer_tail,
        selected: cell.selected,
        output: cell.semantic_content == CellSemanticSnapshot::Output,
        hyperlink: None,
    }
}

fn source(color: TerminalColor) -> ColorSource {
    match color {
        TerminalColor::Default => ColorSource::Default,
        TerminalColor::Palette(index) => ColorSource::Palette(index),
        TerminalColor::Rgb([r, g, b]) => ColorSource::Rgb(Color { r, g, b, a: 255 }),
    }
}

fn half(color: Color) -> Color {
    Color {
        a: color.a.div_ceil(2),
        ..color
    }
}

fn pack(color: Color) -> u32 {
    u32::from_be_bytes([color.r, color.g, color.b, color.a])
}

/// A column or a count of columns, which the grid budget keeps far under `u16::MAX`.
fn column(value: usize) -> u16 {
    u16::try_from(value).unwrap_or(u16::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_protocol::pane::Color as WireColor;
    use spaceterm_protocol::protocol::screen::{
        Cells, Colors as WireColors, Cursor, CursorPosition, Geometry, LinkDefinition, Modes, Row,
        Run, ScreenUpdate, Style, StyleRef,
    };
    use spaceterm_terminal_client::screen::ScreenDecoder;

    const WHITE: u32 = 0xffff_ffff;
    const BLACK: u32 = 0x0000_00ff;
    const BRIGHT_RED: u32 = 0xff80_80ff;
    const BLUE: u32 = 0x0000_ffff;
    const CURSOR: u32 = 0x00ff_00ff;

    fn run(text: &str, style: StyleRef, cells: Cells) -> Run {
        Run {
            style,
            link: None,
            text: text.to_owned(),
            cells,
        }
    }

    /// This device's theme in the tests: white on black, a green cursor, red and blue as ANSI's,
    /// with a lighter red as bright red.
    fn theme() -> Theme {
        let mut palette = [[0x80; 3]; 16];
        palette[1] = [0xff, 0, 0];
        palette[4] = [0, 0, 0xff];
        palette[9] = [0xff, 0x80, 0x80];
        Theme {
            presentation: spaceterm_protocol::pane::PresentationStyle {
                light: false,
                foreground: [0xff; 3],
                background: [0; 3],
                palette,
                cursor: [0, 0xff, 0],
                cursor_text: None,
                bold_as_bright: true,
            },
            dim: None,
            dim_foreground: [0x80; 3],
            bright_foreground: [0xff; 3],
        }
    }

    /// The Session's colors as the Machine sends them, the same as this device's theme.
    fn session_colors() -> WireColors {
        let mut palette = vec![[0x80; 3]; 256];
        palette[1] = [0xff, 0, 0];
        palette[4] = [0, 0, 0xff];
        WireColors {
            foreground: [0xff; 3],
            background: [0; 3],
            cursor: [0, 0xff, 0],
            cursor_text: [0; 3],
            palette,
            foreground_overridden: false,
            background_overridden: false,
            cursor_overridden: false,
            palette_overrides: [0; 4],
        }
    }

    /// A screen's rows and cursor as drawn, with what its cells show without a background.
    struct Drawn {
        background: u32,
        lines: Vec<TerminalLine>,
        cursor: Option<TerminalCursor>,
    }

    fn keyframe(rows: Vec<Row>, cursor: Cursor) -> Drawn {
        keyframe_in(rows, cursor, session_colors(), Vec::new())
    }

    fn keyframe_in(
        rows: Vec<Row>,
        cursor: Cursor,
        colors: WireColors,
        links: Vec<LinkDefinition>,
    ) -> Drawn {
        keyframe_reversed(rows, cursor, colors, links, false)
    }

    /// A keyframe as `keyframe_in` draws it, with the program's reverse video or not.
    fn keyframe_reversed(
        rows: Vec<Row>,
        cursor: Cursor,
        colors: WireColors,
        links: Vec<LinkDefinition>,
        reversed: bool,
    ) -> Drawn {
        keyframe_themed(rows, cursor, colors, links, reversed, &theme())
    }

    /// A keyframe as `keyframe_reversed` draws it, in `theme`.
    fn keyframe_themed(
        rows: Vec<Row>,
        cursor: Cursor,
        colors: WireColors,
        links: Vec<LinkDefinition>,
        reversed: bool,
        theme: &Theme,
    ) -> Drawn {
        let update = ScreenUpdate {
            cursor,
            geometry: Some(Geometry {
                columns: 10,
                rows: 2,
                cell_pixels: None,
            }),
            modes: Some(Modes::default()),
            colors: Some(colors),
            links,
            rows,
            ..ScreenUpdate::default()
        };
        update.validate().unwrap();
        let mut decoder: ScreenDecoder<Hyperlink> = ScreenDecoder::new();
        let decoded = decoder.apply(1, None, update, links::resolve).unwrap();
        let snapshot = super::super::reading::snapshot(decoded, Default::default());
        let painter = Painter::new(&decoded.colors, reversed, theme);
        Drawn {
            background: painter.background(),
            lines: snapshot
                .state
                .rows
                .iter()
                .map(|row| painter.line(row, &[]))
                .collect(),
            cursor: painter.cursor(&snapshot, 0),
        }
    }

    #[test]
    fn each_character_keeps_its_column_with_its_theme_colors_and_the_cursor_shows_its_cell() {
        let red_on_blue = StyleRef::Inline(Style {
            foreground: WireColor::Palette(1),
            background: WireColor::Rgb([0, 0, 0xff]),
            underline_color: WireColor::Default,
            flags: spaceterm_protocol::protocol::screen::flags::BOLD,
            underline: 0,
        });
        let row = Row {
            index: 0,
            wrapped: false,
            runs: vec![
                run("ab", StyleRef::Default, Cells::Narrow),
                run("cd", red_on_blue, Cells::Narrow),
            ],
        };
        let cursor = Cursor {
            position: Some(CursorPosition {
                column: 2,
                row: 0,
                width: 1,
            }),
            visible: true,
            blinking: false,
            shape: 0,
        };
        let screen = keyframe(vec![row], cursor);

        assert_eq!(screen.background, BLACK);
        let text = |column, text: &str, color, bold| TextRun {
            column,
            width: 2,
            text: text.to_owned(),
            per_cell: true,
            color,
            bold,
            italic: false,
            blinking: false,
        };
        assert_eq!(
            screen.lines[0],
            TerminalLine {
                backgrounds: vec![CellSpan {
                    start: 2,
                    len: 2,
                    color: BLUE,
                }],
                found: vec![],
                // Bold red shows as bright red, as Desktop draws it by default.
                text: vec![text(0, "ab", WHITE, false), text(2, "cd", BRIGHT_RED, true)],
                lines: vec![],
                links: vec![],
                edge_to_edge: false,
            }
        );
        assert_eq!(
            screen.cursor,
            Some(TerminalCursor {
                line: 0,
                column: 2,
                width: 1,
                shape: CursorShape::Block,
                color: CURSOR,
                text_color: BLACK,
                text: "c".to_owned(),
                bold: true,
                italic: false,
                blinking: false,
            })
        );
    }

    #[test]
    fn faint_and_bold_text_take_the_themes_own_colors() {
        use spaceterm_protocol::protocol::screen::flags::{BOLD, FAINT};
        let styled = |foreground, flags| {
            StyleRef::Inline(Style {
                foreground,
                background: WireColor::Default,
                underline_color: WireColor::Default,
                flags,
                underline: 0,
            })
        };
        let row = || Row {
            index: 0,
            wrapped: false,
            runs: vec![
                run("ab", styled(WireColor::Default, FAINT), Cells::Narrow),
                run("cd", styled(WireColor::Palette(1), FAINT), Cells::Narrow),
                run("ef", styled(WireColor::Default, BOLD), Cells::Narrow),
            ],
        };
        let hidden = Cursor {
            visible: false,
            ..Cursor::default()
        };
        let mut dim = [[0x40; 3]; 8];
        dim[1] = [0x90, 0x10, 0x10];
        let themed = Theme {
            dim: Some(dim),
            dim_foreground: [0x70; 3],
            bright_foreground: [0xf0; 3],
            ..theme()
        };
        let colors = |screen: Drawn| -> Vec<u32> {
            screen.lines[0].text.iter().map(|run| run.color).collect()
        };

        let drawn = keyframe_themed(
            vec![row()],
            hidden,
            session_colors(),
            Vec::new(),
            false,
            &themed,
        );
        assert_eq!(colors(drawn), vec![0x7070_70ff, 0x9010_10ff, 0xf0f0_f0ff]);

        // A theme without faint colors draws faint text at half strength.
        let drawn = keyframe_themed(
            vec![row()],
            hidden,
            session_colors(),
            Vec::new(),
            false,
            &Theme {
                dim: None,
                ..themed
            },
        );
        assert_eq!(colors(drawn), vec![0x7070_70ff, 0xff00_0080, 0xf0f0_f0ff]);
    }

    #[test]
    fn a_wide_character_is_one_run_two_columns_wide_and_a_hidden_cursor_shows_none() {
        let row = Row {
            index: 1,
            wrapped: false,
            runs: vec![run(
                "x界y",
                StyleRef::Default,
                Cells::Explicit(vec![1, 3, 0, 1]),
            )],
        };
        let screen = keyframe(vec![row], Cursor::default());

        let texts: Vec<_> = screen.lines[1]
            .text
            .iter()
            .map(|run| (run.column, run.width, run.text.as_str(), run.per_cell))
            .collect();
        assert_eq!(
            texts,
            [(0, 1, "x", true), (1, 2, "界", false), (3, 1, "y", true)]
        );
        assert_eq!(screen.cursor, None);
    }

    #[test]
    fn this_devices_theme_colors_the_screen_unless_the_program_chose_a_color() {
        // Another client's theme came with the frame. The program set ANSI red, and nothing else.
        let mut colors = session_colors();
        colors.foreground = [0x11; 3];
        colors.background = [0x22; 3];
        colors.cursor = [0x33; 3];
        colors.palette[1] = [0, 0, 0xff];
        colors.palette[2] = [0x44; 3];
        colors.palette_overrides[0] = 1 << 1;
        let palette = |index| {
            StyleRef::Inline(Style {
                foreground: WireColor::Palette(index),
                background: WireColor::Default,
                underline_color: WireColor::Default,
                flags: 0,
                underline: 0,
            })
        };
        let row = Row {
            index: 0,
            wrapped: false,
            runs: vec![
                run("a", StyleRef::Default, Cells::Narrow),
                run("b", palette(1), Cells::Narrow),
                run("c", palette(2), Cells::Narrow),
            ],
        };
        let cursor = Cursor {
            position: Some(CursorPosition {
                column: 5,
                row: 0,
                width: 1,
            }),
            visible: true,
            blinking: false,
            shape: 0,
        };
        let screen = keyframe_in(vec![row], cursor, colors, Vec::new());

        assert_eq!(screen.background, BLACK);
        let colors: Vec<_> = screen.lines[0]
            .text
            .iter()
            .map(|run| (run.text.as_str(), run.color))
            .collect();
        assert_eq!(colors, [("a", WHITE), ("b", BLUE), ("c", 0x8080_80ff)]);
        assert_eq!(screen.cursor.map(|cursor| cursor.color), Some(CURSOR));
    }

    #[test]
    fn only_a_row_with_a_background_in_every_cell_reaches_into_the_margins() {
        let on = |background| {
            StyleRef::Inline(Style {
                foreground: WireColor::Default,
                background,
                underline_color: WireColor::Default,
                flags: 0,
                underline: 0,
            })
        };
        let reversed = StyleRef::Inline(Style {
            foreground: WireColor::Default,
            background: WireColor::Default,
            underline_color: WireColor::Default,
            flags: spaceterm_protocol::protocol::screen::flags::INVERSE,
            underline: 0,
        });
        // A band in two colors, edge to edge; and a program's own cursor, a reversed cell, at the
        // start of an otherwise plain row.
        let band = Row {
            index: 0,
            wrapped: false,
            runs: vec![
                run("  hi ", on(WireColor::Rgb([0, 0, 0xff])), Cells::Narrow),
                run("     ", on(WireColor::Palette(1)), Cells::Narrow),
            ],
        };
        let cursor = Row {
            index: 1,
            wrapped: false,
            runs: vec![run(" ", reversed, Cells::Narrow)],
        };
        let screen = keyframe(vec![band, cursor], Cursor::default());

        assert!(screen.lines[0].edge_to_edge);
        assert_eq!(
            screen.lines[1].backgrounds.first().map(|span| span.start),
            Some(0)
        );
        assert!(!screen.lines[1].edge_to_edge);
    }

    #[test]
    fn a_link_is_underlined_muted_and_one_whose_text_hides_its_address_takes_the_themes_blue() {
        let red = |underline| {
            StyleRef::Inline(Style {
                foreground: WireColor::Palette(1),
                background: WireColor::Default,
                underline_color: WireColor::Default,
                flags: 0,
                underline,
            })
        };
        let linked = |text: &str, style, link| Run {
            link: Some(link),
            ..run(text, style, Cells::Narrow)
        };
        // "go ", then "a b", which hides its address, in red, its space too; then "cd" of the same
        // link, underlined by the program; then a file link, which opens nothing from this device.
        // Below, an address the text shows, wrapped from the row above.
        let rows = vec![
            Row {
                index: 0,
                wrapped: false,
                runs: vec![
                    run("go ", StyleRef::Default, Cells::Narrow),
                    linked("a b", red(0), 1),
                    linked("cd", red(1), 1),
                    linked("ef", StyleRef::Default, 2),
                ],
            },
            Row {
                index: 1,
                wrapped: false,
                runs: vec![linked("ple.com", StyleRef::Default, 3)],
            },
        ];
        let links = vec![
            LinkDefinition {
                id: 1,
                link: Hyperlink::Url("https://example.com/a".into()),
            },
            LinkDefinition {
                id: 2,
                link: Hyperlink::File("/etc/hosts".into()),
            },
            LinkDefinition {
                id: 3,
                link: Hyperlink::Url("https://example.com".into()),
            },
        ];
        let screen = keyframe_in(rows, Cursor::default(), session_colors(), links);
        let underline = |start, len, color| CellLine {
            start,
            len,
            color,
            kind: LineKind::Underline,
            blinking: false,
        };
        let colors = |line: &TerminalLine| -> Vec<_> {
            line.text
                .iter()
                .map(|run| (run.text.clone(), run.color))
                .collect()
        };

        // Each at 40% of its text's color.
        assert_eq!(screen.lines[0].links, [underline(3, 3, 0x0000_ff66)]);
        assert_eq!(
            colors(&screen.lines[0]),
            [
                ("go".to_owned(), WHITE),
                // One run: both are blue now.
                ("a bcd".to_owned(), BLUE),
                ("ef".to_owned(), WHITE),
            ]
        );
        assert_eq!(screen.lines[1].links, [underline(0, 7, 0xffff_ff66)]);
        assert_eq!(colors(&screen.lines[1]), [("ple.com".to_owned(), WHITE)]);
    }

    #[test]
    fn a_links_underline_keeps_its_own_color_and_skips_a_wraps_spacer() {
        let linked = |text: &str, style, link| Run {
            link: Some(link),
            ..run(text, style, Cells::Narrow)
        };
        let red = StyleRef::Inline(Style {
            foreground: WireColor::Palette(1),
            background: WireColor::Default,
            underline_color: WireColor::Default,
            flags: 0,
            underline: 0,
        });
        // A red address the text shows, then another link starting with a space, which hides its
        // address and so is blue; then text, and the spacer of a wide character that wrapped.
        let row = Row {
            index: 0,
            wrapped: true,
            runs: vec![
                linked("x", red, 1),
                linked(" ab", StyleRef::Default, 2),
                run("cdefg", StyleRef::Default, Cells::Narrow),
                Run {
                    link: Some(2),
                    ..run("", StyleRef::Default, Cells::SpacerHead)
                },
            ],
        };
        let links = vec![
            LinkDefinition {
                id: 1,
                link: Hyperlink::Url("https://x.org".into()),
            },
            LinkDefinition {
                id: 2,
                link: Hyperlink::Url("https://example.com/q".into()),
            },
        ];
        let screen = keyframe_in(vec![row], Cursor::default(), session_colors(), links);
        let underline = |start, len, color| CellLine {
            start,
            len,
            color,
            kind: LineKind::Underline,
            blinking: false,
        };

        assert_eq!(
            screen.lines[0].links,
            [underline(0, 1, 0xff00_0066), underline(1, 3, 0x0000_ff66)]
        );
    }

    #[test]
    fn under_reverse_video_a_link_that_hides_its_address_still_has_blue_text() {
        let row = Row {
            index: 0,
            wrapped: false,
            runs: vec![Run {
                link: Some(1),
                ..run("ab", StyleRef::Default, Cells::Narrow)
            }],
        };
        let links = vec![LinkDefinition {
            id: 1,
            link: Hyperlink::Url("https://example.com".into()),
        }];
        let screen = keyframe_reversed(vec![row], Cursor::default(), session_colors(), links, true);

        let line = &screen.lines[0];
        assert_eq!(
            line.text.iter().map(|run| run.color).collect::<Vec<_>>(),
            [BLUE]
        );
        // No blue behind it: the cells show reverse video's background, the theme's foreground,
        // as the whole screen does.
        assert_eq!(screen.background, WHITE);
        assert_eq!(line.backgrounds, []);
    }
}
