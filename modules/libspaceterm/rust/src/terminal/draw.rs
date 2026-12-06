//! A decoded screen as the platform draws it: each row's backgrounds, text and lines in cell
//! columns, with every color resolved.
use spaceterm_protocol::pane::PresentationStyle;
use spaceterm_protocol::pane::effects::Hyperlink;
use spaceterm_protocol::protocol::screen::Colors as SessionColors;
use spaceterm_terminal_client::render::{
    self, Cell, CellStyle, Color, ColorSource, Colors, DecorationKind, DecorationSpan,
    HighlightColors, Underline,
};
use spaceterm_terminal_client::snapshot::{
    CellSemanticSnapshot, CellSnapshot, CursorShapeSnapshot, ScreenSnapshot, TerminalColor,
    TerminalUnderlineSnapshot,
};

/// A terminal's screen, top-left first, `columns` by `rows` cells. Colors are `0xRRGGBBAA`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalScreen {
    pub columns: u16,
    pub rows: u16,
    /// What every cell without a background of its own shows.
    pub background: u32,
    pub lines: Vec<TerminalLine>,
    pub cursor: Option<TerminalCursor>,
    /// The rows are history this device scrolled back to, not the live screen's.
    pub scrolled: bool,
}

/// One row. Draw its backgrounds, then its underlines and overlines, then its text, then its
/// strikethroughs.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalLine {
    pub backgrounds: Vec<CellSpan>,
    pub text: Vec<TextRun>,
    pub lines: Vec<CellLine>,
}

/// `len` cells from column `start`, in one color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct CellSpan {
    pub start: u16,
    pub len: u16,
    pub color: u32,
}

/// A line drawn across `len` cells from column `start`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct CellLine {
    pub start: u16,
    pub len: u16,
    pub color: u32,
    pub kind: LineKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum LineKind {
    Underline,
    Overline,
    Strikethrough,
}

/// Text from column `column`. With `per_cell`, each character takes the next column. Otherwise
/// the text is one cell's, `width` columns wide, shaped as a whole.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TextRun {
    pub column: u16,
    pub width: u16,
    pub text: String,
    pub per_cell: bool,
    pub color: u32,
    pub bold: bool,
    pub italic: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum CursorShape {
    Block,
    Bar,
    Underline,
    HollowBlock,
}

/// The cursor, `width` cells wide. A block cursor shows `text`, the cell's, in `text_color`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalCursor {
    pub row: u16,
    pub column: u16,
    pub width: u16,
    pub shape: CursorShape,
    pub color: u32,
    pub text_color: u32,
    pub text: String,
    pub bold: bool,
    pub italic: bool,
}

/// `screen` as the platform draws it in `theme`, this device's Terminal Theme. `session` is the
/// Session's colors, those of the client that set its theme last, so a color only shows from
/// them where a program chose it. `reversed` is the program's reverse video.
pub(crate) fn draw(
    screen: &ScreenSnapshot<Hyperlink>,
    session: &SessionColors,
    reversed: bool,
    theme: &PresentationStyle,
    scrolled: bool,
) -> TerminalScreen {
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
    let foreground = chosen(
        session.foreground_overridden,
        session.foreground,
        theme.foreground,
    );
    let background = chosen(
        session.background_overridden,
        session.background,
        theme.background,
    );
    let cursor_color = chosen(session.cursor_overridden, session.cursor, theme.cursor);
    let cursor_text = chosen(
        session.cursor_overridden,
        session.cursor_text,
        theme.cursor_text.unwrap_or(theme.background),
    );
    let highlight = HighlightColors {
        background: foreground,
        foreground: Some(background),
    };
    let colors = Colors {
        foreground,
        background,
        foreground_overridden: session.foreground_overridden,
        palette: &palette,
        palette_overrides: &overrides,
        reversed,
        bold_as_bright: false,
        bright_foreground: foreground,
        dim_foreground: half(foreground),
        dim: std::array::from_fn(|index| half(palette[index])),
        selection: highlight,
        find_match: highlight,
        active_match: highlight,
    };
    let lines = screen
        .state
        .rows
        .iter()
        .enumerate()
        .map(|(index, row)| line(row, &colors, index))
        .collect();
    TerminalScreen {
        columns: screen.state.size.cols,
        rows: screen.state.size.rows,
        background: pack(colors.effective_background()),
        lines,
        cursor: cursor(screen, pack(cursor_color), pack(cursor_text)),
        scrolled,
    }
}

fn line(row: &[CellSnapshot<Hyperlink>], colors: &Colors<'_>, index: usize) -> TerminalLine {
    let plan = render::plan_row(row.iter().map(cell), colors, index, &[]);
    let span = |start: usize, len: usize, color: Color| CellSpan {
        start: column(start),
        len: column(len),
        color: pack(color),
    };
    // A blinking line shows steadily: the screen does not blink.
    let lines = plan
        .under_text_decorations
        .iter()
        .chain(&plan.over_text_decorations)
        .map(|decoration: &DecorationSpan| CellLine {
            start: column(decoration.start),
            len: column(decoration.len),
            color: pack(decoration.color),
            kind: match decoration.kind {
                // Every underline style draws as one line.
                DecorationKind::Underline(_) => LineKind::Underline,
                DecorationKind::Overline => LineKind::Overline,
                DecorationKind::Strikethrough => LineKind::Strikethrough,
            },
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
                });
            }
            from = run.end;
            at += piece.chars().count();
        }
    }
    // The desktop draws box drawing and block characters as shapes; the device's font draws them.
    for symbol in &plan.symbols {
        let Some(cell) = row.get(symbol.start) else {
            continue;
        };
        text.push(TextRun {
            column: column(symbol.start),
            width: u16::from(symbol.width_cells),
            text: cell.text.to_string(),
            per_cell: false,
            color: pack(symbol.color),
            bold: cell.bold,
            italic: cell.italic,
        });
    }
    let mut backgrounds: Vec<CellSpan> = plan
        .backgrounds
        .iter()
        .map(|background| span(background.start, background.len, background.color))
        .collect();
    backgrounds.extend(
        plan.selections
            .iter()
            .map(|selection| span(selection.start, selection.len, selection.color)),
    );
    TerminalLine {
        backgrounds,
        text,
        lines,
    }
}

fn cursor(
    screen: &ScreenSnapshot<Hyperlink>,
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
        row: position.row,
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
    use spaceterm_protocol::pane::PresentationStyle;
    use spaceterm_protocol::protocol::screen::{
        Cells, Colors as WireColors, Cursor, CursorPosition, Geometry, Modes, Row, Run,
        ScreenUpdate, Style, StyleRef,
    };
    use spaceterm_terminal_client::screen::ScreenDecoder;

    const WHITE: u32 = 0xffff_ffff;
    const BLACK: u32 = 0x0000_00ff;
    const RED: u32 = 0xff00_00ff;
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

    /// This device's theme in the tests: white on black, a green cursor, red as ANSI red.
    fn theme() -> PresentationStyle {
        let mut palette = [[0x80; 3]; 16];
        palette[1] = [0xff, 0, 0];
        PresentationStyle {
            light: false,
            foreground: [0xff; 3],
            background: [0; 3],
            palette,
            cursor: [0, 0xff, 0],
            cursor_text: None,
            bold_as_bright: false,
        }
    }

    /// The Session's colors as the Machine sends them, the same as this device's theme.
    fn session_colors() -> WireColors {
        let mut palette = vec![[0x80; 3]; 256];
        palette[1] = [0xff, 0, 0];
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

    fn keyframe(rows: Vec<Row>, cursor: Cursor) -> TerminalScreen {
        keyframe_in(rows, cursor, session_colors())
    }

    fn keyframe_in(rows: Vec<Row>, cursor: Cursor, colors: WireColors) -> TerminalScreen {
        let update = ScreenUpdate {
            cursor,
            geometry: Some(Geometry {
                columns: 10,
                rows: 2,
                cell_pixels: None,
            }),
            modes: Some(Modes::default()),
            colors: Some(colors),
            rows,
            ..ScreenUpdate::default()
        };
        update.validate().unwrap();
        let mut decoder: ScreenDecoder<Hyperlink> = ScreenDecoder::new();
        let decoded = decoder.apply(1, None, update, |_| None).unwrap();
        let snapshot = super::super::reading::snapshot(decoded, Default::default());
        draw(&snapshot, &decoded.colors, false, &theme(), false)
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

        assert_eq!(
            (screen.columns, screen.rows, screen.background),
            (10, 2, BLACK)
        );
        let text = |column, text: &str, color, bold| TextRun {
            column,
            width: 2,
            text: text.to_owned(),
            per_cell: true,
            color,
            bold,
            italic: false,
        };
        assert_eq!(
            screen.lines[0],
            TerminalLine {
                backgrounds: vec![CellSpan {
                    start: 2,
                    len: 2,
                    color: BLUE,
                }],
                text: vec![text(0, "ab", WHITE, false), text(2, "cd", RED, true)],
                lines: vec![],
            }
        );
        assert_eq!(
            screen.cursor,
            Some(TerminalCursor {
                row: 0,
                column: 2,
                width: 1,
                shape: CursorShape::Block,
                color: CURSOR,
                text_color: BLACK,
                text: "c".to_owned(),
                bold: true,
                italic: false,
            })
        );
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
        let screen = keyframe_in(vec![row], cursor, colors);

        assert_eq!(screen.background, BLACK);
        let colors: Vec<_> = screen.lines[0]
            .text
            .iter()
            .map(|run| (run.text.as_str(), run.color))
            .collect();
        assert_eq!(colors, [("a", WHITE), ("b", BLUE), ("c", 0x8080_80ff)]);
        assert_eq!(screen.cursor.map(|cursor| cursor.color), Some(CURSOR));
    }
}
