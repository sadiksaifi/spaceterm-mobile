//! A window onto each Pane's visible terminal text as its card draws it, read from the Machine
//! without a channel.
use crate::record_file::hex;
use crate::terminal::draw::{Painter, TerminalLine};
use crate::terminal::{SessionEnded, TerminalStyle, Theme};
use spaceterm_protocol::pane::Color;
use spaceterm_protocol::protocol::preview::{Capture, PaneWindow, Stamp, Window, WindowState};
use spaceterm_protocol::protocol::screen::{Cells, Colors, Row, Run, StyleRef, flags};
use spaceterm_terminal_client::render::{
    self, Cell, CellStyle, ColorSource, Underline as CellUnderline,
};

/// A Pane to read, with the stamp of the screen the device holds of it, if any.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PreviewTarget {
    /// The Pane, as hexadecimal.
    pub pane: String,
    /// A [`PaneScreen::stamp`]: an unchanged screen is not sent again.
    pub known: Option<String>,
}

/// What a read of a Machine's Pane previews found.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum PreviewWindows {
    /// What each Pane that answered in time found. None while the Machine is not connected.
    Read { previews: Vec<PanePreview> },
    /// The Machine's SpaceTerm reads no previews, as one before work 3.3: its cards show none.
    Unsupported,
}

/// What a read found of one Pane.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PanePreview {
    /// The Pane, as hexadecimal.
    pub pane: String,
    pub read: PreviewRead,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum PreviewRead {
    /// The screen of the Pane's live Terminal Session.
    Screen { screen: PaneScreen },
    /// The screen still has the stamp the read sent.
    Unchanged,
    /// No screen this time, as the Session was busy: the card keeps the one it has.
    Unavailable,
    /// No client has started its Terminal Session: the Machine starts one when a terminal attaches.
    NotStarted,
    /// Its Terminal Session ended, for `cause` where the Machine says. The Machine never sends an
    /// ended Session's screen. One before work 3.4 never says why.
    Ended { cause: Option<SessionEnded> },
}

/// A window onto a Pane's screen from its top-left, at most the size the read asked for.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PaneScreen {
    /// Names this screen, to send back as [`PreviewTarget::known`]. Opaque.
    pub stamp: String,
    /// The columns and rows the Machine sent.
    pub columns: u16,
    pub row_count: u16,
    /// The Pane's own grid. A screen cut at its right edge has fewer `columns`.
    pub source_columns: u16,
    pub source_rows: u16,
    /// Each row's runs, without the blank rows after the last that shows something. A row with
    /// no runs is blank.
    pub rows: Vec<Vec<ScreenRun>>,
    pub colors: ScreenColors,
}

/// The Session's colors. Each is `0xRRGGBB`. Where the program chose none, the device's Terminal
/// Theme shows instead.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ScreenColors {
    /// The program's reverse video: foreground and background trade places across the whole
    /// screen, the cells the Machine did not send and the margins too.
    pub reversed: bool,
    pub foreground: u32,
    pub background: u32,
    pub cursor: u32,
    pub cursor_text: u32,
    /// All 256 palette entries.
    pub palette: Vec<u32>,
    pub foreground_overridden: bool,
    pub background_overridden: bool,
    pub cursor_overridden: bool,
    /// The palette entries the program chose, each from 0 to 255.
    pub palette_overridden: Vec<u16>,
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
    /// Foreground and background trade places, as the cell asks. The screen's
    /// [`ScreenColors::reversed`] trades them back.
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

/// A run's color.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum RunColor {
    /// `#rrggbb`.
    Rgb { hex: String },
    /// An index into the Session's 256-color palette.
    Palette { index: u8 },
}

/// A Pane's last screen as the live terminal draws its lines: what every cell without a background
/// of its own shows, and each row's line. Colors are `0xRRGGBBAA`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DrawnScreen {
    pub background: u32,
    pub lines: Vec<TerminalLine>,
}

/// `rows`, a `PaneScreen`'s `columns` wide of the Pane's `source_columns`, drawn as the live
/// terminal draws its lines: in `style`, this device's Terminal Theme, but for the `colors` the
/// program chose. A row's background reaches the right edge only when every column was sent.
#[uniffi::export]
pub fn draw_screen(
    rows: Vec<Vec<ScreenRun>>,
    source_columns: u16,
    colors: ScreenColors,
    style: TerminalStyle,
) -> DrawnScreen {
    let theme = Theme::from(&style);
    let painter = Painter::new(&Colors::from(&colors), colors.reversed, &theme);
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
            painter.cells_line(&cells, source_columns)
        })
        .collect();
    DrawnScreen {
        background: painter.background(),
        lines,
    }
}

/// A stamp as [`PaneScreen::stamp`] carries it.
pub(crate) fn stamp_text(stamp: Stamp) -> String {
    format!("{:016x}", stamp.0)
}

/// The stamp `text` names, from [`stamp_text`].
pub(crate) fn read_stamp(text: &str) -> Option<Stamp> {
    (text.len() == 16)
        .then(|| u64::from_str_radix(text, 16).ok())
        .flatten()
        .map(Stamp)
}

/// What each of `windows` found. A Pane that is gone is left out.
pub(crate) fn previews(windows: Vec<PaneWindow>) -> Vec<PanePreview> {
    windows
        .into_iter()
        .filter_map(|window| {
            let read = match window.state {
                WindowState::Live { capture, .. } => match capture {
                    Capture::Screen(screen) => PreviewRead::Screen {
                        screen: pane_screen(&screen),
                    },
                    Capture::Unchanged => PreviewRead::Unchanged,
                    Capture::Unavailable => PreviewRead::Unavailable,
                },
                WindowState::NotStarted => PreviewRead::NotStarted,
                WindowState::Ended { .. } => PreviewRead::Ended { cause: None },
                WindowState::EndedWithCause { cause, .. } => PreviewRead::Ended {
                    cause: cause.map(SessionEnded::from),
                },
                WindowState::Missing => return None,
            };
            Some(PanePreview {
                pane: hex(&window.pane),
                read,
            })
        })
        .collect()
}

fn pane_screen(window: &Window) -> PaneScreen {
    PaneScreen {
        stamp: stamp_text(window.stamp),
        columns: window.columns,
        row_count: window.row_count,
        source_columns: window.source_columns,
        source_rows: window.source_rows,
        rows: rows(window),
        colors: screen_colors(&window.colors, window.reversed),
    }
}

fn pack([red, green, blue]: [u8; 3]) -> u32 {
    u32::from_be_bytes([0, red, green, blue])
}

fn unpack(color: u32) -> [u8; 3] {
    let [_, red, green, blue] = color.to_be_bytes();
    [red, green, blue]
}

/// `colors`, on a screen in reverse video or not.
fn screen_colors(colors: &Colors, reversed: bool) -> ScreenColors {
    ScreenColors {
        reversed,
        foreground: pack(colors.foreground),
        background: pack(colors.background),
        cursor: pack(colors.cursor),
        cursor_text: pack(colors.cursor_text),
        palette: colors.palette.iter().copied().map(pack).collect(),
        foreground_overridden: colors.foreground_overridden,
        background_overridden: colors.background_overridden,
        cursor_overridden: colors.cursor_overridden,
        palette_overridden: (0..256u16)
            .filter(|&index| {
                let index = usize::from(index);
                colors.palette_overrides[index / 64] & (1 << (index % 64)) != 0
            })
            .collect(),
    }
}

impl From<&ScreenColors> for Colors {
    fn from(colors: &ScreenColors) -> Self {
        let mut palette_overrides = [0; 4];
        for index in colors
            .palette_overridden
            .iter()
            .map(|&index| usize::from(index))
        {
            if let Some(bits) = palette_overrides.get_mut(index / 64) {
                *bits |= 1 << (index % 64);
            }
        }
        Self {
            foreground: unpack(colors.foreground),
            background: unpack(colors.background),
            cursor: unpack(colors.cursor),
            cursor_text: unpack(colors.cursor_text),
            palette: colors.palette.iter().copied().map(unpack).collect(),
            foreground_overridden: colors.foreground_overridden,
            background_overridden: colors.background_overridden,
            cursor_overridden: colors.cursor_overridden,
            palette_overrides,
        }
    }
}

fn rows(screen: &Window) -> Vec<Vec<ScreenRun>> {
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

/// The row's runs, alike neighbors merged and the blank end dropped, on a screen in reverse
/// video or not.
fn runs(row: &Row, reversed: bool) -> Vec<ScreenRun> {
    let mut runs: Vec<ScreenRun> = Vec::new();
    for run in &row.runs {
        let next = screen_run(run);
        match runs.last_mut() {
            Some(last) if alike(last, &next) => append(last, next),
            _ => runs.push(next),
        }
    }
    while let Some(last) = runs.last_mut().filter(|last| draws_no_cell(last, reversed)) {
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

fn screen_run(run: &Run) -> ScreenRun {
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
        inverse: has(flags::INVERSE),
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

/// A space in this run draws nothing over the terminal's background.
/// Whether a blank `run` looks like the canvas it is drawn on. In reverse video a cell's own
/// foreground is its background, so one with a color of its own draws a cell.
fn draws_no_cell(run: &ScreenRun, reversed: bool) -> bool {
    run.background.is_none()
        && !(reversed && run.foreground.is_some())
        && !run.inverse
        && run.underline.is_none()
        && !run.overline
        && !run.strikethrough
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_protocol::pane::SessionEnd;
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

    /// White on black with a gray palette, none of it chosen by a program.
    fn colors() -> Colors {
        Colors {
            foreground: [255, 255, 255],
            background: [0, 0, 0],
            cursor: [255, 255, 255],
            cursor_text: [0, 0, 0],
            palette: vec![[0x80; 3]; 256],
            foreground_overridden: false,
            background_overridden: false,
            cursor_overridden: false,
            palette_overrides: [0; 4],
        }
    }

    fn window(rows: Vec<Row>, reversed: bool) -> Window {
        Window {
            stamp: Stamp(0xabc),
            source_columns: 80,
            source_rows: 24,
            columns: 80,
            row_count: 24,
            colors: colors(),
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

    fn live(pane: u8, capture: Capture) -> PaneWindow {
        PaneWindow {
            pane: [pane; 32],
            state: WindowState::Live {
                session: [9; 32],
                capture,
            },
        }
    }

    /// The screen a read brings of `window`.
    fn read(window: Window) -> PaneScreen {
        match previews(vec![live(1, Capture::Screen(window))])
            .remove(0)
            .read
        {
            PreviewRead::Screen { screen } => screen,
            other => panic!("no screen: {other:?}"),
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
        let shown = previews(vec![live(1, Capture::Screen(window(rows, false)))]);

        assert_eq!(
            shown,
            vec![PanePreview {
                pane: hex(&[1; 32]),
                read: PreviewRead::Screen {
                    screen: PaneScreen {
                        stamp: "0000000000000abc".to_owned(),
                        columns: 80,
                        row_count: 24,
                        source_columns: 80,
                        source_rows: 24,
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
                        colors: ScreenColors {
                            reversed: false,
                            foreground: 0xff_ffff,
                            background: 0,
                            cursor: 0xff_ffff,
                            cursor_text: 0,
                            palette: vec![0x80_8080; 256],
                            foreground_overridden: false,
                            background_overridden: false,
                            cursor_overridden: false,
                            palette_overridden: Vec::new(),
                        },
                    },
                },
            }]
        );
    }

    #[test]
    fn a_palette_color_arrives_as_its_index() {
        let red_on_gray = inline(|style| {
            style.foreground = Color::Palette(1);
            style.background = Color::Palette(244);
        });
        let screen = read(window(vec![row(0, vec![run("error", red_on_gray)])], false));

        assert_eq!(
            screen.rows[0],
            vec![ScreenRun {
                foreground: Some(RunColor::Palette { index: 1 }),
                background: Some(RunColor::Palette { index: 244 }),
                ..plain("error")
            }],
        );
    }

    #[test]
    fn only_a_live_session_brings_a_screen_and_a_pane_that_is_gone_is_left_out() {
        let shown = previews(vec![
            PaneWindow {
                pane: [1; 32],
                state: WindowState::NotStarted,
            },
            PaneWindow {
                pane: [2; 32],
                state: WindowState::Ended {
                    session: Some([9; 32]),
                },
            },
            live(3, Capture::Unavailable),
            live(4, Capture::Unchanged),
            PaneWindow {
                pane: [5; 32],
                state: WindowState::Missing,
            },
        ]);
        let preview = |pane: u8, read| PanePreview {
            pane: hex(&[pane; 32]),
            read,
        };
        assert_eq!(
            shown,
            vec![
                preview(1, PreviewRead::NotStarted),
                preview(2, PreviewRead::Ended { cause: None }),
                preview(3, PreviewRead::Unavailable),
                preview(4, PreviewRead::Unchanged),
            ]
        );
    }

    /// A Machine at work 3.4 or later says why a Session ended, unless it did not see why. One
    /// before it says only that it ended.
    #[test]
    fn an_ended_session_brings_its_cause_where_the_machine_says_one() {
        let ended = |pane: u8, cause| PaneWindow {
            pane: [pane; 32],
            state: WindowState::EndedWithCause {
                session: Some([9; 32]),
                cause,
            },
        };
        let shown = previews(vec![
            ended(1, Some(SessionEnd::Exited { code: 1 })),
            ended(2, Some(SessionEnd::Signaled)),
            ended(3, Some(SessionEnd::EndAllSessions)),
            ended(4, None),
            PaneWindow {
                pane: [5; 32],
                state: WindowState::Ended { session: None },
            },
        ]);
        let ended = |pane: u8, cause| PanePreview {
            pane: hex(&[pane; 32]),
            read: PreviewRead::Ended { cause },
        };
        assert_eq!(
            shown,
            vec![
                ended(1, Some(SessionEnded::Exited { code: 1 })),
                ended(2, Some(SessionEnded::Signaled)),
                ended(3, Some(SessionEnded::EndAllSessions)),
                ended(4, None),
                ended(5, None),
            ]
        );
    }

    #[test]
    fn a_stamp_goes_back_as_it_came() {
        let stamp = Stamp(u64::MAX - 1);
        assert_eq!(read_stamp(&stamp_text(stamp)), Some(stamp));
        assert_eq!(read_stamp("abc"), None);
        assert_eq!(read_stamp("not a stamp hex!"), None);
    }

    #[test]
    fn a_reversed_screen_keeps_each_cell_s_own_inverse_and_draws_the_whole_screen_reversed() {
        let inverse = inline(|style| style.flags = flags::INVERSE);
        let rows = vec![row(0, vec![run("a", StyleRef::Default), run("b", inverse)])];
        let screen = read(window(rows, true));
        assert!(screen.colors.reversed);
        let inverted = ScreenRun {
            inverse: true,
            ..plain("b")
        };
        assert_eq!(screen.rows, vec![vec![plain("a"), inverted]]);

        let drawn = draw_screen(screen.rows, 80, screen.colors, style());
        // The canvas, and so every cell and row not sent, takes the foreground.
        assert_eq!(drawn.background, 0xffff_ffff);
        let line = &drawn.lines[0];
        let texts: Vec<_> = line
            .text
            .iter()
            .map(|run| (run.text.as_str(), run.color))
            .collect();
        // A plain cell draws dark on the light canvas; one that inverts itself, light again.
        assert_eq!(texts, [("a", 0x0000_00ff), ("b", 0xffff_ffff)]);
        let backgrounds: Vec<_> = line
            .backgrounds
            .iter()
            .map(|span| (span.start, span.len, span.color))
            .collect();
        assert_eq!(backgrounds, [(1, 1, 0x0000_00ff)]);
    }

    #[test]
    fn a_reversed_screen_keeps_a_trailing_space_with_its_own_foreground_as_a_block_of_it() {
        let red = inline(|style| style.foreground = Color::Palette(1));
        let rows = vec![row(0, vec![run("a", StyleRef::Default), run("  ", red)])];
        let screen = read(window(rows, true));
        let spaces = ScreenRun {
            foreground: Some(RunColor::Palette { index: 1 }),
            ..plain("  ")
        };
        assert_eq!(screen.rows, vec![vec![plain("a"), spaces]]);

        let drawn = draw_screen(screen.rows, 80, screen.colors, style());
        let backgrounds: Vec<_> = drawn.lines[0]
            .backgrounds
            .iter()
            .map(|span| (span.start, span.len, span.color))
            .collect();
        assert_eq!(backgrounds, [(1, 2, 0xff00_00ff)]);

        // Not reversed, the same spaces show nothing and are dropped.
        let rows = vec![row(0, vec![run("a", StyleRef::Default), run("  ", red)])];
        assert_eq!(live_rows(rows), vec![vec![plain("a")]]);
    }

    fn live_rows(rows: Vec<Row>) -> Vec<Vec<ScreenRun>> {
        read(window(rows, false)).rows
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

    fn screen_colors() -> ScreenColors {
        super::screen_colors(&colors(), false)
    }

    #[test]
    fn a_wide_cell_keeps_its_two_columns_through_merging_and_trimming() {
        let rows = live_rows(vec![row(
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

        let drawn = draw_screen(rows, 80, screen_colors(), style());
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
        let rows = live_rows(vec![row(0, vec![run("▐▛█", logo), run("hi", red_on_gray)])]);
        let drawn = draw_screen(rows, 80, screen_colors(), style());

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
    fn a_snapshot_draws_the_colors_a_program_chose_over_the_terminal_theme() {
        let red = inline(|style| style.foreground = Color::Palette(1));
        let rows = live_rows(vec![row(
            0,
            vec![run("red", red), run(" text", StyleRef::Default)],
        )]);
        let mut chosen = colors();
        chosen.palette[1] = [0, 0xff, 0];
        chosen.palette_overrides[0] = 1 << 1;
        chosen.foreground = [0, 0, 0xff];
        chosen.foreground_overridden = true;
        chosen.background = [0x20; 3];
        chosen.background_overridden = true;
        let colors = super::screen_colors(&chosen, false);
        assert_eq!(colors.palette_overridden, [1]);
        assert_eq!(Colors::from(&colors), chosen);

        let drawn = draw_screen(rows, 80, colors, style());

        assert_eq!(drawn.background, 0x2020_20ff);
        let texts: Vec<_> = drawn.lines[0]
            .text
            .iter()
            .map(|run| (run.text.as_str(), run.color))
            .collect();
        assert_eq!(texts, [("red", 0x00ff_00ff), ("text", 0x0000_ffff)]);
    }

    #[test]
    fn only_a_snapshot_row_colored_across_the_whole_pane_reaches_into_the_margins() {
        let blue = inline(|style| style.background = Color::Rgb([0, 0, 0xff]));
        let reversed = inline(|style| style.flags = flags::INVERSE);
        // A band across all 80 columns, and Pi's own cursor at the start of a row the snapshot
        // trims to that one cell.
        let rows = live_rows(vec![
            row(0, vec![run(&" ".repeat(80), blue)]),
            row(
                1,
                vec![run(" ", reversed), run(&" ".repeat(79), StyleRef::Default)],
            ),
        ]);
        assert_eq!(rows[1].len(), 1);

        let drawn = draw_screen(rows.clone(), 80, screen_colors(), style());
        assert!(drawn.lines[0].edge_to_edge);
        assert!(!drawn.lines[1].edge_to_edge);

        // The same 80 columns of a Pane 120 wide: the band goes on past the card's edge.
        let cut = draw_screen(rows, 120, screen_colors(), style());
        assert!(!cut.lines[0].edge_to_edge);
    }
}
