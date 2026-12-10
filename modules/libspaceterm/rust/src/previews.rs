//! A Pane's visible terminal text as its card draws it, read from the Machine without a channel.
use crate::record_file::hex;
use crate::terminal::draw::{Painter, TerminalLine};
use crate::terminal::{TerminalStyle, Theme};
use spaceterm_protocol::pane::Color;
use spaceterm_protocol::protocol::preview::{PanePreview, Screen, State};
use spaceterm_protocol::protocol::screen::{Cells, Colors, Row, Run, StyleRef, flags};
use spaceterm_terminal_client::render::{
    self, Cell, CellStyle, ColorSource, Underline as CellUnderline,
};

/// The last screen of a Pane, top-left first, cropped to the rows and columns the Machine sends.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PaneScreen {
    /// The Pane, as hexadecimal.
    pub pane: String,
    /// Where the Pane's Terminal Session is, which says why a screen is blank.
    pub session: PaneSession,
    /// The columns the Machine sends, at most the screen's: a background out to the last one
    /// reaches the screen's right edge unless the screen is wider. 0 with no screen.
    pub columns: u16,
    /// Each row's runs. A row with no runs is blank.
    pub rows: Vec<Vec<ScreenRun>>,
}

/// Where a Pane's Terminal Session is, as the Machine reports it with the screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum PaneSession {
    /// It runs.
    Live,
    /// No client has started it: the Machine starts a Terminal Session when a terminal attaches.
    NotStarted,
    /// It ended. The Machine keeps its last screen for a while.
    Ended,
}

/// Consecutive cells drawn alike. `None` is the terminal's own color.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ScreenRun {
    pub text: String,
    /// The length in bytes of each cell's text, a wide cell followed by an empty one, as the
    /// Machine sends them. Empty when each character of `text` fills one cell.
    pub cells: Vec<u16>,
    pub foreground: Option<RunColor>,
    pub background: Option<RunColor>,
    /// Foreground and background trade places, as the cell or the whole screen asks.
    pub inverse: bool,
    pub bold: bool,
    pub faint: bool,
    pub italic: bool,
    pub underline: Option<RunUnderline>,
    /// `None` is the text's color.
    pub underline_color: Option<RunColor>,
    pub overline: bool,
    pub strikethrough: bool,
}

/// An underline as the program chose it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum RunUnderline {
    Single,
    Double,
    Curly,
    Dotted,
    Dashed,
}

/// A run's color. A Machine before work 1.7 resolves palette entries itself, so only RGB arrives.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum RunColor {
    /// `#rrggbb`.
    Rgb { hex: String },
    /// An index into the 256-color palette, whose first 16 entries the Terminal Theme sets.
    Palette { index: u8 },
}

/// A Pane's last screen as the live terminal draws its lines: what every cell without a background
/// of its own shows, and each row's line. Colors are `0xRRGGBBAA`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DrawnScreen {
    pub background: u32,
    pub lines: Vec<TerminalLine>,
}

/// `rows`, a `PaneScreen`'s `columns` wide, drawn as the live terminal draws its lines in `style`,
/// this device's Terminal Theme: palette entries past the theme's 16 are xterm's.
#[uniffi::export]
pub fn draw_screen(rows: Vec<Vec<ScreenRun>>, columns: u16, style: TerminalStyle) -> DrawnScreen {
    let theme = Theme::from(&style);
    let own = &theme.presentation;
    let mut palette: Vec<[u8; 3]> = (0..=255).map(xterm).collect();
    palette[..16].copy_from_slice(&own.palette);
    let colors = Colors {
        foreground: own.foreground,
        background: own.background,
        cursor: own.cursor,
        cursor_text: own.background,
        palette,
        foreground_overridden: false,
        background_overridden: false,
        cursor_overridden: false,
        palette_overrides: [0; 4],
    };
    // A reversed screen arrives with each run's `inverse` flipped already.
    let painter = Painter::new(&colors, false, &theme);
    let mut cells = Vec::new();
    let lines = rows
        .iter()
        .map(|row| {
            cells.clear();
            for run in row {
                let style = cell_style(run);
                for text in run_cells(run) {
                    cells.push(Cell {
                        text,
                        style,
                        spacer_tail: text.is_empty(),
                        ..Cell::default()
                    });
                }
            }
            painter.cells_line(&cells, columns)
        })
        .collect();
    DrawnScreen {
        background: painter.background(),
        lines,
    }
}

/// The screens among `previews`. A Pane that has not started, or whose ended screen the Machine
/// discarded, shows a blank screen. A Pane whose screen did not arrive in time, or that is gone,
/// has none, so its card keeps the last one.
pub(crate) fn screens(previews: Vec<PanePreview>) -> Vec<PaneScreen> {
    previews
        .into_iter()
        .filter_map(|preview| {
            let (session, screen) = match preview.state {
                State::Live { screen, .. } => (PaneSession::Live, Some(screen?)),
                State::Ended { screen, .. } => (PaneSession::Ended, screen),
                State::NotStarted => (PaneSession::NotStarted, None),
                State::Missing => return None,
            };
            Some(PaneScreen {
                pane: hex(&preview.pane),
                session,
                columns: screen.as_ref().map_or(0, |screen| screen.columns),
                rows: screen.as_ref().map(rows).unwrap_or_default(),
            })
        })
        .collect()
}

fn rows(screen: &Screen) -> Vec<Vec<ScreenRun>> {
    let mut rows = Vec::new();
    for row in &screen.rows {
        rows.resize_with(usize::from(row.index), Vec::new);
        rows.push(runs(row, screen.reversed));
    }
    while rows.last().is_some_and(Vec::is_empty) {
        rows.pop();
    }
    rows
}

/// The row's runs, alike neighbors merged and the blank end dropped.
fn runs(row: &Row, reversed: bool) -> Vec<ScreenRun> {
    let mut runs: Vec<ScreenRun> = Vec::new();
    for run in &row.runs {
        let next = screen_run(run, reversed);
        match runs.last_mut() {
            Some(last) if alike(last, &next) => append(last, next),
            _ => runs.push(next),
        }
    }
    while let Some(last) = runs.last_mut().filter(|last| draws_no_cell(last)) {
        let kept = last.text.trim_end_matches(' ').len();
        if !last.cells.is_empty() {
            // Whole cells only: a wide cell keeps the empty one after it.
            let mut length: usize = last.cells.iter().map(|cell| usize::from(*cell)).sum();
            while length > kept {
                let Some(cell) = last.cells.pop() else { break };
                length -= usize::from(cell);
            }
            last.text.truncate(length);
        } else {
            last.text.truncate(kept);
        }
        if !last.text.is_empty() {
            break;
        }
        runs.pop();
    }
    runs
}

fn screen_run(run: &Run, reversed: bool) -> ScreenRun {
    let style = match run.style {
        StyleRef::Inline(style) => Some(style),
        StyleRef::Default | StyleRef::Id(_) => None,
    };
    let has = |flag: u16| style.is_some_and(|style| style.flags & flag != 0);
    let (text, cells) = match &run.cells {
        // Invisible cells keep their width.
        _ if has(flags::INVISIBLE) => (" ".repeat(run.width()), Vec::new()),
        Cells::Narrow => (run.text.clone(), Vec::new()),
        // The blank cell that ends a row the wide character after it did not fit on.
        Cells::SpacerHead => (" ".to_owned(), Vec::new()),
        Cells::Explicit(lengths) => {
            let mut text = String::with_capacity(run.text.len());
            let mut cells = Vec::with_capacity(lengths.len());
            let mut at = 0;
            for length in lengths {
                let end = at + usize::from(*length);
                let start = text.len();
                text.push_str(run.text.get(at..end).unwrap_or(""));
                cells.push(u16::try_from(text.len() - start).unwrap_or(u16::MAX));
                at = end;
            }
            (text, cells)
        }
    };
    ScreenRun {
        text,
        cells,
        foreground: style.and_then(|style| run_color(style.foreground)),
        background: style.and_then(|style| run_color(style.background)),
        inverse: has(flags::INVERSE) != reversed,
        bold: has(flags::BOLD),
        faint: has(flags::FAINT),
        italic: has(flags::ITALIC),
        underline: style.and_then(|style| match style.underline {
            1 => Some(RunUnderline::Single),
            2 => Some(RunUnderline::Double),
            3 => Some(RunUnderline::Curly),
            4 => Some(RunUnderline::Dotted),
            5 => Some(RunUnderline::Dashed),
            _ => None,
        }),
        underline_color: style.and_then(|style| run_color(style.underline_color)),
        overline: has(flags::OVERLINE),
        strikethrough: has(flags::STRIKETHROUGH),
    }
}

fn run_color(color: Color) -> Option<RunColor> {
    match color {
        Color::Rgb([red, green, blue]) => Some(RunColor::Rgb {
            hex: format!("#{red:02x}{green:02x}{blue:02x}"),
        }),
        Color::Palette(index) => Some(RunColor::Palette { index }),
        Color::Default => None,
    }
}

fn alike(a: &ScreenRun, b: &ScreenRun) -> bool {
    let style = |run: &ScreenRun| ScreenRun {
        text: String::new(),
        cells: Vec::new(),
        ..run.clone()
    };
    style(a) == style(b)
}

/// Puts `next`'s cells after `last`'s.
fn append(last: &mut ScreenRun, next: ScreenRun) {
    if !last.cells.is_empty() || !next.cells.is_empty() {
        let mut cells = cell_lengths(last);
        cells.extend(cell_lengths(&next));
        last.cells = cells;
    }
    last.text.push_str(&next.text);
}

/// The length in bytes of each of `run`'s cells.
fn cell_lengths(run: &ScreenRun) -> Vec<u16> {
    if run.cells.is_empty() {
        run.text
            .chars()
            .map(|character| character.len_utf8() as u16)
            .collect()
    } else {
        run.cells.clone()
    }
}

/// The text of each of `run`'s cells, empty for the one after a wide cell.
fn run_cells(run: &ScreenRun) -> impl Iterator<Item = &str> {
    let text = run.text.as_str();
    let mut at = 0;
    let mut cells = run.cells.iter();
    let narrow = run.cells.is_empty();
    std::iter::from_fn(move || {
        let length = if narrow {
            text[at..].chars().next()?.len_utf8()
        } else {
            usize::from(*cells.next()?)
        };
        let cell = text.get(at..at + length).unwrap_or("");
        at = (at + length).min(text.len());
        Some(cell)
    })
}

fn cell_style(run: &ScreenRun) -> CellStyle {
    let source = |color: &Option<RunColor>| match color {
        None => ColorSource::Default,
        Some(RunColor::Palette { index }) => ColorSource::Palette(*index),
        Some(RunColor::Rgb { hex }) => {
            let channel = |at: usize| {
                hex.get(at..at + 2)
                    .and_then(|digits| u8::from_str_radix(digits, 16).ok())
                    .unwrap_or(0)
            };
            ColorSource::Rgb(render::Color {
                r: channel(1),
                g: channel(3),
                b: channel(5),
                a: 255,
            })
        }
    };
    CellStyle {
        foreground: source(&run.foreground),
        background: source(&run.background),
        underline_color: source(&run.underline_color),
        inverse: run.inverse,
        bold: run.bold,
        faint: run.faint,
        italic: run.italic,
        blinking: false,
        invisible: false,
        underline: match run.underline {
            None => CellUnderline::None,
            Some(RunUnderline::Single) => CellUnderline::Single,
            Some(RunUnderline::Double) => CellUnderline::Double,
            Some(RunUnderline::Curly) => CellUnderline::Curly,
            Some(RunUnderline::Dotted) => CellUnderline::Dotted,
            Some(RunUnderline::Dashed) => CellUnderline::Dashed,
        },
        strikethrough: run.strikethrough,
        overline: run.overline,
    }
}

/// Entry `index` of xterm's 256-color palette past its first 16: the 6×6×6 color cube, then grays.
fn xterm(index: u8) -> [u8; 3] {
    const CUBE: [u8; 6] = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
    match index {
        0..=15 => [0; 3],
        16..=231 => {
            let cube = usize::from(index - 16);
            [CUBE[cube / 36], CUBE[cube / 6 % 6], CUBE[cube % 6]]
        }
        _ => [8 + 10 * (index - 232); 3],
    }
}

/// A space in this run draws nothing over the terminal's background.
fn draws_no_cell(run: &ScreenRun) -> bool {
    run.background.is_none()
        && !run.inverse
        && run.underline.is_none()
        && !run.overline
        && !run.strikethrough
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_protocol::protocol::screen::{Cells, Style};

    fn run(text: &str, style: StyleRef) -> Run {
        Run {
            style,
            link: None,
            text: text.to_owned(),
            cells: Cells::Narrow,
        }
    }

    fn inline(change: impl FnOnce(&mut Style)) -> StyleRef {
        let mut style = Style::DEFAULT;
        change(&mut style);
        StyleRef::Inline(style)
    }

    fn plain(text: &str) -> ScreenRun {
        ScreenRun {
            text: text.to_owned(),
            cells: Vec::new(),
            foreground: None,
            background: None,
            inverse: false,
            bold: false,
            faint: false,
            italic: false,
            underline: None,
            underline_color: None,
            overline: false,
            strikethrough: false,
        }
    }

    fn screen(rows: Vec<Row>, reversed: bool) -> Screen {
        Screen {
            columns: 80,
            row_count: 24,
            cropped: false,
            foreground: [255, 255, 255],
            background: [0, 0, 0],
            reversed,
            rows,
        }
    }

    fn row(index: u16, runs: Vec<Run>) -> Row {
        Row {
            index,
            wrapped: false,
            runs,
        }
    }

    #[test]
    fn a_screen_keeps_its_rows_in_place_and_its_runs_as_drawn() {
        let green = inline(|style| style.foreground = Color::Rgb([0x7b, 0xc4, 0x7f]));
        let hidden = inline(|style| style.flags = flags::INVISIBLE);
        let rows = vec![
            row(
                0,
                vec![
                    run("❯ ", green),
                    run("pnpm", StyleRef::Default),
                    run(" test", StyleRef::Default),
                    run("   ", StyleRef::Default),
                ],
            ),
            row(2, vec![run("pw", hidden), run("!", StyleRef::Default)]),
            row(3, vec![run("    ", StyleRef::Default)]),
            row(4, vec![run("\u{e0a0} main", StyleRef::Default)]),
        ];
        let shown = screens(vec![PanePreview {
            pane: [1; 32],
            state: State::Live {
                session: [2; 32],
                screen: Some(screen(rows, false)),
            },
        }]);

        assert_eq!(
            shown,
            vec![PaneScreen {
                pane: hex(&[1; 32]),
                session: PaneSession::Live,
                columns: 80,
                rows: vec![
                    vec![
                        ScreenRun {
                            foreground: Some(RunColor::Rgb {
                                hex: "#7bc47f".to_owned(),
                            }),
                            ..plain("❯ ")
                        },
                        plain("pnpm test"),
                    ],
                    vec![],
                    // Hidden text keeps its cells.
                    vec![plain("  !")],
                    vec![],
                    // Both platforms draw a Nerd Font icon in the terminal's font.
                    vec![plain("\u{e0a0} main")],
                ],
            }]
        );
    }

    #[test]
    fn a_palette_color_arrives_as_its_index_for_the_terminal_theme_to_color() {
        let red_on_gray = inline(|style| {
            style.foreground = Color::Palette(1);
            style.background = Color::Palette(244);
        });
        let shown = screens(vec![PanePreview {
            pane: [1; 32],
            state: State::Live {
                session: [2; 32],
                screen: Some(screen(vec![row(0, vec![run("error", red_on_gray)])], false)),
            },
        }]);

        assert_eq!(
            shown[0].rows[0],
            vec![ScreenRun {
                foreground: Some(RunColor::Palette { index: 1 }),
                background: Some(RunColor::Palette { index: 244 }),
                ..plain("error")
            }],
        );
    }

    #[test]
    fn a_discarded_screen_shows_blank_and_a_late_one_keeps_the_last() {
        let preview = |pane: u8, state| PanePreview {
            pane: [pane; 32],
            state,
        };
        let shown = screens(vec![
            preview(1, State::NotStarted),
            preview(
                2,
                State::Ended {
                    session: Some([9; 32]),
                    screen: None,
                },
            ),
            preview(
                3,
                State::Live {
                    session: [9; 32],
                    screen: None,
                },
            ),
            preview(4, State::Missing),
        ]);
        let blank = |pane: u8, session: PaneSession| PaneScreen {
            pane: hex(&[pane; 32]),
            session,
            columns: 0,
            rows: Vec::new(),
        };
        assert_eq!(
            shown,
            vec![
                blank(1, PaneSession::NotStarted),
                blank(2, PaneSession::Ended)
            ]
        );
    }

    #[test]
    fn a_reversed_screen_inverts_every_cell_but_those_that_invert_themselves() {
        let inverse = inline(|style| style.flags = flags::INVERSE);
        let rows = vec![row(0, vec![run("a", StyleRef::Default), run("b", inverse)])];
        let shown = screens(vec![PanePreview {
            pane: [1; 32],
            state: State::Ended {
                session: None,
                screen: Some(screen(rows, true)),
            },
        }]);
        let inverted = ScreenRun {
            inverse: true,
            ..plain("a")
        };
        assert_eq!(shown[0].rows, vec![vec![inverted, plain("b")]]);
    }

    fn live(rows: Vec<Row>) -> Vec<Vec<ScreenRun>> {
        let shown = screens(vec![PanePreview {
            pane: [1; 32],
            state: State::Live {
                session: [2; 32],
                screen: Some(screen(rows, false)),
            },
        }]);
        shown.into_iter().next().unwrap().rows
    }

    /// White on black, ANSI red as pure red.
    fn style() -> TerminalStyle {
        let mut palette = vec![0x80_8080; 16];
        palette[1] = 0xff_0000;
        TerminalStyle {
            foreground: 0xff_ffff,
            background: 0x00_0000,
            cursor: 0x00_ff00,
            palette,
            dim: Vec::new(),
            dim_foreground: 0x80_8080,
            bright_foreground: 0xff_ffff,
        }
    }

    #[test]
    fn a_wide_cell_keeps_its_two_columns_through_merging_and_trimming() {
        let rows = live(vec![row(
            0,
            vec![
                run("a", StyleRef::Default),
                Run {
                    cells: Cells::Explicit(vec![1, 3, 0, 1, 1]),
                    ..run("x界y ", StyleRef::Default)
                },
                run("  ", StyleRef::Default),
            ],
        )]);
        assert_eq!(
            rows,
            vec![vec![ScreenRun {
                cells: vec![1, 1, 3, 0, 1],
                ..plain("ax界y")
            }]]
        );

        let drawn = draw_screen(rows, 80, style());
        let texts: Vec<_> = drawn.lines[0]
            .text
            .iter()
            .map(|run| (run.column, run.width, run.text.as_str()))
            .collect();
        assert_eq!(texts, [(0, 2, "ax"), (2, 2, "界"), (4, 1, "y")]);
    }

    #[test]
    fn a_snapshot_draws_backgrounds_blocks_and_theme_colors_as_the_live_terminal_does() {
        // Claude Code's logo: orange blocks on black cells, then ANSI red on palette gray.
        let logo = inline(|style| {
            style.foreground = Color::Rgb([0xd7, 0x77, 0x57]);
            style.background = Color::Rgb([0, 0, 0]);
        });
        let red_on_gray = inline(|style| {
            style.foreground = Color::Palette(1);
            style.background = Color::Palette(244);
            style.underline = 3;
        });
        let rows = live(vec![row(0, vec![run("▐▛█", logo), run("hi", red_on_gray)])]);
        let drawn = draw_screen(rows, 80, style());

        assert_eq!(drawn.background, 0x0000_00ff);
        let line = &drawn.lines[0];
        let backgrounds: Vec<_> = line
            .backgrounds
            .iter()
            .map(|span| (span.start, span.len, span.color))
            .collect();
        assert_eq!(backgrounds, [(0, 3, 0x0000_00ff), (3, 2, 0x8080_80ff)]);
        let texts: Vec<_> = line
            .text
            .iter()
            .map(|run| (run.column, run.text.as_str(), run.per_cell, run.color))
            .collect();
        assert_eq!(
            texts,
            [
                (3, "hi", true, 0xff00_00ff),
                // Each block is a cell of its own, to draw as shapes that fill it.
                (0, "▐", false, 0xd777_57ff),
                (1, "▛", false, 0xd777_57ff),
                (2, "█", false, 0xd777_57ff),
            ]
        );
        assert_eq!(
            line.lines
                .iter()
                .map(|drawn| (drawn.start, drawn.len, drawn.kind))
                .collect::<Vec<_>>(),
            [(3, 2, crate::terminal::draw::LineKind::CurlyUnderline)]
        );
    }
    #[test]
    fn only_a_snapshot_row_colored_across_the_screen_reaches_into_the_margins() {
        let blue = inline(|style| style.background = Color::Rgb([0, 0, 0xff]));
        let reversed = inline(|style| style.flags = flags::INVERSE);
        // A band across all 80 columns, and Pi's own cursor at the start of a row the snapshot
        // trims to that one cell.
        let rows = live(vec![
            row(0, vec![run(&" ".repeat(80), blue)]),
            row(
                1,
                vec![run(" ", reversed), run(&" ".repeat(79), StyleRef::Default)],
            ),
        ]);
        assert_eq!(rows[1].len(), 1);

        let drawn = draw_screen(rows, 80, style());

        assert!(drawn.lines[0].edge_to_edge);
        assert!(!drawn.lines[1].edge_to_edge);
    }
}
