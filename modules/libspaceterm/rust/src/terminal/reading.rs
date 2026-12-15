//! This device's reading of a Pane: its Scrollback Cache, where the view is, and where a swipe
//! goes. The view moves through history with no round trip within cached rows, unless the program
//! asked for the wheel: then a swipe goes to the program, as Desktop's wheel does. A program that
//! tracks the mouse takes taps and drags as Desktop's pointer, too.
//!
//! The platform scrolls point by point, so a screen carries the lines around the view as well:
//! a screen's worth above and below it, drawn before the finger gets there.
use super::Theme;
use super::draw::{Painter, TerminalCursor, TerminalLine};
use super::graphics::TerminalImage;
use super::links;
use spaceterm_protocol::pane::effects::Hyperlink;
use spaceterm_protocol::pane::{self, Pointer, Wheel, WheelPhase};
use spaceterm_protocol::protocol::Page;
use spaceterm_protocol::protocol::screen::{Colors, Geometry, History, Modes};
use spaceterm_terminal_client::find::{FindDirection, FindQueryGeneration};
use spaceterm_terminal_client::prediction::Overlay;
use spaceterm_terminal_client::render::FindHighlight;
use spaceterm_terminal_client::screen::DecodedScreen;
use spaceterm_terminal_client::scrollback::{
    self, CopyOutcome, Grid, PageRequest, PointerEvent, Scrollback,
};
use spaceterm_terminal_client::selection::{SelectionCopy, SelectionCopyOptions};
use spaceterm_terminal_client::snapshot::{
    CellSnapshot, CursorSnapshot, HistorySnapshot, PresentationGeneration, RowSnapshot,
    ScreenSizeSnapshot, ScreenSnapshot, ScreenState,
};
use std::ops::Range;
use std::sync::Arc;
use std::time::Instant;

/// The most wheel steps one message carries: the Machine refuses more.
const MAX_WHEEL_STEPS: i32 = 100;

/// The most bytes of HTML a copy may build, and about the most a cell takes in it: a cell whose
/// style differs from the one before takes a styled element of its own. A Selection of more cells
/// copies its text alone, so how styled the output is never decides how much a copy holds. Its
/// text is bounded by the history the Machine keeps, and each platform's clipboard takes what it
/// can: Android falls back to the text alone, and refuses text past its own limit.
const HTML_BUDGET: u64 = 4 << 20;
const HTML_CELL_BYTES: u64 = 400;

/// The characters a word stops at, as Desktop's double click stops at them.
const WORD_BOUNDARIES: [char; 20] = [
    '\0', ' ', '\t', '\'', '"', '│', '`', '|', ':', ';', ',', '(', ')', '[', ']', '{', '}', '<',
    '>', '$',
];

/// The lines to draw, `columns` wide, from line `first`: a window around the view. Lines count
/// within one history epoch, oldest first, and the screen's rows follow its history.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalScreen {
    pub columns: u16,
    /// The screen's rows.
    pub rows: u16,
    /// What every cell without a background of its own shows. Colors are `0xRRGGBBAA`.
    pub background: u32,
    pub first: u64,
    pub lines: Vec<TerminalLine>,
    pub cursor: Option<TerminalCursor>,
    pub place: TerminalPlace,
    /// The program tracks the mouse, so taps and drags go to it: see `PaneTerminal::pointer`.
    pub mouse_tracking: bool,
    /// A program has the whole screen, on the alternate screen, which has no history.
    pub alternate_screen: bool,
    /// Terminal Find's results while it is open. Its matches show in `lines`.
    pub find: Option<TerminalFind>,
    /// The images on `lines`, in the order they draw within their layer. One may start above the
    /// first line or end below the last.
    pub images: Vec<TerminalImage>,
    /// Names the claim of the Pane whose Session the screen shows. A gesture made on the screen
    /// names it, so it reaches no other Session: see `PaneTerminal::pointer`.
    pub claim: u64,
}

/// What Terminal Find found, as Desktop finds it: in the history this device has read and the
/// screen, more as pages of history arrive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TerminalFind {
    pub matches: u64,
    /// The current match's place among them, from 1. `None` until a step selects one.
    pub current: Option<u64>,
    /// The lines the current match covers, both included, when the screen carries them.
    pub current_lines: Option<FoundLines>,
    /// Counts the steps made: one more shows the match a step selected.
    pub steps: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct FoundLines {
    pub first: u64,
    pub last: u64,
}

/// Which way a Find step goes: toward newer lines, or toward older ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum FindStep {
    Next,
    Previous,
}

/// Where the view is among the Session's lines, and what a swipe moves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TerminalPlace {
    /// Lines are numbered anew in each epoch, as when the Session's history is cleared.
    pub epoch: u64,
    /// The oldest line the view can show.
    pub oldest: u64,
    /// The line of the screen's top row.
    pub screen: u64,
    /// The line at the view's top: `screen` while the view follows the screen.
    pub top: u64,
    /// The last scroll applied, as `PaneTerminal::scroll` numbered it.
    pub scroll: u64,
    pub swipes: Swipes,
}

/// Cells from `start` through `end`, both included, as line and column. Lines count within
/// `epoch`, as a screen's do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TerminalSelection {
    pub epoch: u64,
    pub start_line: u64,
    pub start_column: u16,
    pub end_line: u64,
    pub end_column: u16,
}

/// The rows of the lines a screen carries, which a touch selects among.
#[derive(Clone)]
pub(crate) struct Window {
    epoch: u64,
    /// The lines a Selection may cover: back as far as a copy reads, through the screen's last.
    reach: Range<u64>,
    first: u64,
    columns: u16,
    rows: Arc<[RowSnapshot<Hyperlink>]>,
    wrapped: Arc<[bool]>,
    cursor: CursorSnapshot,
    /// The first cell of text above the first row of the logical line that runs on past it, and
    /// the last below the last row of the one that runs on past that, in rows this device holds.
    above: Option<(u64, u16)>,
    below: Option<(u64, u16)>,
    /// The same for the word that runs on past the first cell and the one past the last.
    word_above: Option<(u64, u16)>,
    word_below: Option<(u64, u16)>,
}

impl Window {
    /// The web link on cell `column` of line `line`, with the cells around it that carry the same
    /// link, on through the rows it wraps onto that this window holds.
    pub(crate) fn link_at(&self, line: u64, column: u16) -> Option<links::TerminalLink> {
        let row = usize::try_from(line.checked_sub(self.first)?).ok()?;
        // Hidden text, or a wrap's spacer at a row's end, shows nothing, so a tap there opens
        // nothing.
        let cell = self.rows.get(row)?.get(usize::from(column))?;
        let link = cell
            .hyperlink
            .clone()
            .filter(|_| !cell.spacer_head && !cell.invisible)?;
        let address = links::address(&link)?.to_owned();
        let same = |(row, column): (usize, usize)| {
            self.rows
                .get(row)
                .and_then(|cells| cells.get(column))
                .and_then(|cell| cell.hyperlink.as_deref())
                == Some(&*link)
        };
        let last = usize::from(self.columns.max(1) - 1);
        let wraps = |row: usize| self.wrapped.get(row).copied().unwrap_or(false);
        let before = |(row, column): (usize, usize)| match column {
            0 => row
                .checked_sub(1)
                .filter(|&above| wraps(above))
                .map(|above| (above, last)),
            _ => Some((row, column - 1)),
        };
        let after = |(row, column): (usize, usize)| {
            if column < last {
                Some((row, column + 1))
            } else {
                wraps(row).then_some((row + 1, 0))
            }
        };
        let mut start = (row, usize::from(column));
        while let Some(cell) = before(start).filter(|&cell| same(cell)) {
            start = cell;
        }
        let mut end = (row, usize::from(column));
        while let Some(cell) = after(end).filter(|&cell| same(cell)) {
            end = cell;
        }
        // A wrap's spacer carries the link on to the next row, but shows none of it.
        let spacer = |(row, column): (usize, usize)| {
            self.rows
                .get(row)
                .and_then(|cells| cells.get(column))
                .is_some_and(|cell| cell.spacer_head)
        };
        if spacer(start) {
            start = (start.0 + 1, 0);
        }
        if spacer(end) && end.1 > 0 {
            end.1 -= 1;
        }
        let line = |row: usize| self.first + row as u64;
        Some(links::TerminalLink {
            address,
            start_line: line(start.0),
            start_column: u16::try_from(start.1).ok()?,
            end_line: line(end.0),
            end_column: u16::try_from(end.1).ok()?,
        })
    }

    /// `selection` as it stands on these rows, from `previous`, the rows it last stood on. As on
    /// Desktop, it goes once its last line is out of reach or the lines are numbered anew, and it
    /// starts no further back than a copy reads. It goes too once text it covered changed, as when
    /// `clear` erases it: rows that held no text there, as rows yet to come, change nothing.
    pub(crate) fn keep(
        &self,
        previous: Option<&Window>,
        selection: TerminalSelection,
    ) -> Option<TerminalSelection> {
        if selection.epoch != self.epoch
            || !self.reach.contains(&selection.end_line)
            || selection.start_column >= self.columns
            || selection.end_column >= self.columns
        {
            return None;
        }
        if previous.is_some_and(|previous| self.rewritten(previous, &selection)) {
            return None;
        }
        if selection.start_line < self.reach.start {
            return Some(TerminalSelection {
                start_line: self.reach.start,
                start_column: 0,
                ..selection
            });
        }
        Some(selection)
    }

    /// Whether text `selection` covered in `previous`'s rows is not what these rows hold.
    fn rewritten(&self, previous: &Window, selection: &TerminalSelection) -> bool {
        if previous.epoch != self.epoch {
            return false;
        }
        let carried = |window: &Window| window.first..window.first + window.rows.len() as u64;
        let (before, after) = (carried(previous), carried(self));
        let first = selection.start_line.max(before.start).max(after.start);
        let end = (selection.end_line + 1).min(before.end).min(after.end);
        (first..end).any(|line| {
            let held = previous.text(line, selection);
            held.iter().any(|text| !text.trim().is_empty()) && held != self.text(line, selection)
        })
    }

    /// The text of each cell `selection` covers on line `line`, which these rows carry.
    fn text(&self, line: u64, selection: &TerminalSelection) -> Vec<&str> {
        let row = &self.rows[usize::try_from(line - self.first).unwrap_or(0)];
        let from = if line == selection.start_line {
            usize::from(selection.start_column)
        } else {
            0
        };
        let to = if line == selection.end_line {
            usize::from(selection.end_column) + 1
        } else {
            row.len()
        };
        row.get(from.min(row.len())..to.min(row.len()))
            .unwrap_or_default()
            .iter()
            .map(|cell| cell.text.as_str())
            .collect()
    }

    /// The word under cell `column` of line `line`, or with `clicks` of 3 its logical line, as a
    /// double or triple click selects them on Desktop: by Desktop's own rules, over these rows. A
    /// word or a line runs on past them as far as this device holds its rows, as on Desktop.
    pub(crate) fn select(&self, line: u64, column: u16, clicks: u8) -> Option<TerminalSelection> {
        let row = usize::try_from(line.checked_sub(self.first)?).ok()?;
        if row >= self.rows.len() || column >= self.columns {
            return None;
        }
        let rows = u16::try_from(self.rows.len()).ok()?;
        let state = ScreenState {
            rows: Arc::clone(&self.rows),
            row_soft_wrapped: Arc::clone(&self.wrapped),
            size: ScreenSizeSnapshot {
                cols: self.columns,
                rows,
            },
            history: HistorySnapshot {
                epoch: self.epoch,
                oldest: self.first,
                total: self.first,
            },
            ..ScreenState::default()
        };
        let mut scrollback: Scrollback<ScreenSnapshot<Hyperlink>> = Scrollback::default();
        scrollback.screen(Arc::new(ScreenSnapshot {
            state,
            cursor: self.cursor,
            palette: Arc::new([[0; 3]; 256]),
        }));
        let grid = Grid {
            columns: self.columns,
            rows,
            cell_width: 1.0,
            cell_height: 1.0,
        };
        let press = PointerEvent::Press {
            x: f32::from(column) + 0.5,
            y: row as f32 + 0.5,
        };
        let now = Instant::now();
        for _ in 0..clicks.clamp(2, 3) {
            scrollback.pointer(press, grid, now);
            scrollback.pointer(PointerEvent::Release, grid, now);
        }
        let selected = scrollback.accessibility_view().selection?;
        let (mut start, mut end) = (selected.start, selected.end);
        if clicks >= 3 {
            if let Some(above) = self
                .above
                .filter(|_| self.wrapped[..row].iter().all(|on| *on))
            {
                start = above;
            }
            if let Some(below) = self
                .below
                .filter(|_| self.wrapped[row..].iter().all(|on| *on))
            {
                end = below;
            }
        } else {
            let last = self.first + u64::from(rows) - 1;
            let ends = |column: u16| {
                self.rows
                    .last()
                    .is_some_and(|cells| cells.iter().skip(usize::from(column) + 1).all(spacer))
            };
            if let Some(above) = self.word_above.filter(|_| start == (self.first, 0)) {
                start = above;
            }
            if let Some(below) = self.word_below.filter(|_| end.0 == last && ends(end.1)) {
                end = below;
            }
        }
        Some(TerminalSelection {
            epoch: selected.epoch,
            start_line: start.0,
            start_column: start.1,
            end_line: end.0,
            end_column: end.1,
        })
    }
}

/// What a copy came to.
#[derive(PartialEq, Eq)]
pub(crate) enum Copied {
    Text(SelectionCopy),
    /// A row of the Selection could not be read: the Machine refused its page, it left the
    /// history, or the connection ended first.
    Failed,
}

/// Rows `start` up to `end` that `reach` runs through, each wrapped onto the next, with the first
/// cell of text among them, or the last when the run goes down, as found under `stamp`.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Run {
    reach: Reach,
    stamp: Stamp,
    start: u64,
    end: u64,
    text: Option<(u64, u16)>,
}

/// What runs on past the rows a screen carries.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Reach {
    /// A logical line.
    Line,
    /// A word: cells of text that are all word boundaries, or none of them.
    Word { boundary: bool },
}

impl Reach {
    /// The word that cell `cell` is in, `None` without text.
    fn word(cell: &CellSnapshot<Hyperlink>) -> Option<Self> {
        let text = cell.text.as_str();
        (!spacer(cell) && text != " ").then(|| Self::Word {
            boundary: text
                .chars()
                .next()
                .is_some_and(|first| WORD_BOUNDARIES.contains(&first)),
        })
    }

    /// Where this runs in `row`, entered from its end or, going `down`, from its start: the first
    /// or the last cell of text it takes there, and whether it takes the whole row, so it may run
    /// on into the next.
    fn within(self, row: &RowSnapshot<Hyperlink>, down: bool) -> (Option<u16>, bool) {
        if self == Self::Line {
            return (text_column(row, down), true);
        }
        let mut cells = row.iter().enumerate().filter(|(_, cell)| !spacer(cell));
        let take = |cells: &mut dyn Iterator<Item = (usize, &CellSnapshot<Hyperlink>)>| {
            let mut taken = None;
            for (column, cell) in cells {
                if Self::word(cell) != Some(self) {
                    return (taken, false);
                }
                taken = u16::try_from(column).ok();
            }
            (taken, true)
        };
        if down {
            take(&mut cells)
        } else {
            take(&mut cells.rev())
        }
    }
}

/// What the rows a run went through were read from: a run found under another may have changed.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    epoch: u64,
    oldest: u64,
    total: u64,
    pages: u64,
    frames: u64,
}

/// Whether `cell` only holds a place beside a wide character: the second half of one, or the
/// spacer head that ends a row the wide character after it did not fit on. Neither ends a word or
/// a line, as on Desktop.
fn spacer(cell: &CellSnapshot<Hyperlink>) -> bool {
    cell.spacer_tail || cell.spacer_head
}

/// The first or, `last`, the last column of `row` with text.
fn text_column(row: &RowSnapshot<Hyperlink>, last: bool) -> Option<u16> {
    let text = |cell: &CellSnapshot<Hyperlink>| {
        !spacer(cell) && !matches!(cell.text.as_str(), "" | " " | "\t")
    };
    let column = if last {
        row.iter().rposition(text)
    } else {
        row.iter().position(text)
    };
    column.and_then(|column| u16::try_from(column).ok())
}

/// What a vertical swipe on the terminal moves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Swipes {
    /// The view, through history.
    History,
    /// The program, which asked for the wheel.
    Program,
    /// Nothing: the alternate screen has no history, and its program asked for no wheel.
    Nothing,
}

/// Where a swipe of the terminal is in its course.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SwipePhase {
    /// The finger came down and started moving.
    Began,
    Moved,
    /// The finger lifted.
    Ended,
    /// The swipe coasts on after the finger lifted.
    CoastBegan,
    Coasted,
    CoastEnded,
}

/// Where a touch for a program that tracks the mouse is in its course, as the left button's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum PointerPhase {
    /// The finger came down.
    Press,
    /// The finger moved.
    Motion,
    /// The finger lifted, or the touch was cancelled.
    Release,
}

/// The last frame's state that drawing and the wheel need beyond its rows.
struct Frame {
    colors: Colors,
    modes: Modes,
    geometry: Geometry,
    history: History,
    /// The Machine's generation of the screen, which a wheel names.
    generation: u64,
}

impl Frame {
    fn cell_pixels(&self) -> (f32, f32) {
        let (width, height) = self.geometry.cell_pixels.unwrap_or((8, 16));
        (f32::from(width), f32::from(height))
    }

    /// `at`, in cells from the grid's top-left, in pixels within the grid, as the Machine measures
    /// the wheel and the pointer.
    fn pixels(&self, at: (f32, f32)) -> (f32, f32) {
        let (cell_width, cell_height) = self.cell_pixels();
        let width = f32::from(self.geometry.columns) * cell_width;
        let height = f32::from(self.geometry.rows) * cell_height;
        (
            (at.0 * cell_width).clamp(0.0, (width - 1.0).max(0.0)),
            (at.1 * cell_height).clamp(0.0, (height - 1.0).max(0.0)),
        )
    }

    /// The grid's cell at `at`, as column and row.
    fn cell(&self, at: (f32, f32)) -> (u16, u16) {
        let within = |at: f32, cells: u16| at.clamp(0.0, f32::from(cells.saturating_sub(1))) as u16;
        (
            within(at.0, self.geometry.columns),
            within(at.1, self.geometry.rows),
        )
    }
}

/// Rows the view would show from some line, and how far that is behind the screen.
struct Shown {
    screen: Arc<ScreenSnapshot<Hyperlink>>,
    behind: u64,
}

#[derive(Default)]
pub(crate) struct Reading {
    scrollback: Scrollback<ScreenSnapshot<Hyperlink>>,
    frame: Option<Frame>,
    /// The last frame's screen, whose cursor shows wherever the view is.
    screen: Option<Arc<ScreenSnapshot<Hyperlink>>>,
    presented: PresentationGeneration,
    /// The last scroll applied.
    scrolled: u64,
    /// Whether a copy waits for rows.
    copying: bool,
    /// The Terminal Find query while Find is open, numbered as the platform numbered it.
    find: Option<(FindQueryGeneration, String)>,
    /// The number of the last query the platform set or ended.
    finds: u64,
    /// The Find steps made.
    steps: u64,
    /// The current match as last presented, and the one to select again once the history read
    /// anew after the epoch changed holds as many matches.
    current: Option<Current>,
    restore: Option<Current>,
    /// The cell of the last report of a touch pressed on the program, while it lasts.
    pointing: Option<(u16, u16)>,
    /// The predictions of what the Machine will echo, drawn over the screen while the view
    /// follows it.
    prediction: Option<Overlay>,
    /// The last frame's screen with `prediction` drawn over it, kept until either changes.
    predicted: Option<Predicted>,
    /// The frames and pages taken, each of which may change the rows a `Run` went through.
    frames: u64,
    pages: u64,
    /// The runs of a line and of a word last found above a screen's lines and below them, which
    /// the next screen's lines mostly share as the view moves through a long line.
    up: Option<Run>,
    down: Option<Run>,
    word_up: Option<Run>,
    word_down: Option<Run>,
}

/// A screen with predictions drawn over it, and what it was drawn from.
struct Predicted {
    overlay: Overlay,
    screen: Arc<ScreenSnapshot<Hyperlink>>,
    drawn: Arc<ScreenSnapshot<Hyperlink>>,
}

/// The current match of a query, kept across a change of history epoch. A taller grid that takes
/// rows back from history starts a new epoch, as the keyboard going away does, which loses the
/// current match; the epoch numbers the same lines anew, so it comes back on its line.
#[derive(Clone, Copy)]
struct Current {
    generation: FindQueryGeneration,
    /// The match's first line, and the matches before it that start on that line.
    line: u64,
    before: usize,
    /// The query's matches when it was current.
    matches: usize,
}

impl Reading {
    /// Starts reading a channel of Session `session`. Rows already cached stay when it is the
    /// Session they came from.
    pub(crate) fn attach(&mut self, session: [u8; 32]) {
        self.scrollback.retain();
        self.scrollback.attach(session);
        // The Machine knows of no press made on another channel.
        self.pointing = None;
        // Retaining ends Find, which stays open across a reconnect.
        if let Some((generation, query)) = &self.find {
            self.scrollback.set_find_query(*generation, query.clone());
        }
    }

    /// Opens Terminal Find on `query`, or with `None` ends it, unless query `number` is the one
    /// set last. While Find is open, every page of history this device can hold is asked for.
    pub(crate) fn find(&mut self, number: u64, query: Option<String>) {
        if number == self.finds {
            return;
        }
        self.finds = number;
        let generation = FindQueryGeneration::from_counter(number);
        self.find = None;
        self.restore = None;
        match query {
            // A query past the limit ends Find.
            Some(query) if self.scrollback.set_find_query(generation, query.clone()) => {
                self.find = Some((generation, query));
            }
            Some(_) => {}
            None => {
                self.scrollback.end_find(generation);
            }
        }
    }

    /// Selects the next or previous match, as Desktop does, and moves the view to show it.
    /// Whether there was one.
    pub(crate) fn find_step(&mut self, step: FindStep) -> bool {
        let Some((generation, _)) = self.find else {
            return false;
        };
        let direction = match step {
            FindStep::Next => FindDirection::Next,
            FindStep::Previous => FindDirection::Previous,
        };
        self.restore = None;
        let stepped = self.scrollback.navigate_find(generation, direction);
        if stepped {
            self.steps += 1;
        }
        stepped
    }

    /// Takes a newly decoded frame, and returns its screen.
    pub(crate) fn frame(
        &mut self,
        decoded: &DecodedScreen<Hyperlink>,
    ) -> Arc<ScreenSnapshot<Hyperlink>> {
        self.presented = self.presented.next();
        self.frames += 1;
        let screen = Arc::new(snapshot(decoded, self.presented));
        let previous = self
            .frame
            .as_ref()
            .map(|frame| (frame.history, frame.geometry));
        // The line at the view's top, while it is in history.
        let view = self.scrollback.accessibility_view();
        let top = view
            .history
            .filter(|_| view.scrolled > 0)
            .map(|history| history.total - view.scrolled);
        let before = self
            .screen
            .as_ref()
            .zip(previous)
            .map(|(screen, (history, geometry))| cursor_line(screen, history, geometry));
        // A new epoch sends the view back to the screen and drops the current match, as the
        // Scrollback does, unless it numbers the same lines anew: then both stay on their lines.
        self.scrollback.screen(Arc::clone(&screen));
        if let Some((history, geometry)) =
            previous.filter(|(history, _)| history.epoch != decoded.history.epoch)
        {
            // A match still waiting from an earlier epoch goes on waiting.
            let current = self.restore.take().or(self.current.take());
            self.current = None;
            let after = cursor_line(&screen, decoded.history, decoded.geometry);
            let oldest = decoded.history.oldest;
            let rebase = before
                .filter(|_| renumbered((history, geometry), (decoded.history, decoded.geometry)))
                .map(|before| {
                    move |line: u64| {
                        (line + after)
                            .checked_sub(before)
                            .filter(|line| *line >= oldest)
                    }
                });
            if let Some(rebase) = rebase {
                if let Some(top) = top.and_then(rebase) {
                    self.scrollback.scroll_to(top - oldest);
                }
                self.restore = current.and_then(|current| {
                    let line = rebase(current.line)?;
                    Some(Current { line, ..current })
                });
            }
        }
        self.screen = Some(Arc::clone(&screen));
        self.frame = Some(Frame {
            colors: decoded.colors.clone(),
            modes: decoded.modes,
            geometry: decoded.geometry,
            history: decoded.history,
            generation: decoded.generation,
        });
        screen
    }

    /// Sets the predictions to draw over the screen. Whether they changed, so the view needs
    /// drawing again.
    pub(crate) fn predict(&mut self, overlay: Option<Overlay>) -> bool {
        let changed = self.prediction != overlay;
        if overlay.is_none() {
            self.predicted = None;
        }
        self.prediction = overlay;
        changed
    }

    /// A swipe of `rows` for the program, positive toward older rows, with the finger at `at`,
    /// in cells from the grid's top-left. `None` when the program did not ask for the wheel.
    pub(crate) fn swipe(&self, rows: i32, phase: SwipePhase, at: (f32, f32)) -> Option<Wheel> {
        let frame = self.frame.as_ref()?;
        if swipes(frame.modes) != Swipes::Program {
            return None;
        }
        let (x, y) = frame.pixels(at);
        Some(Wheel {
            screen_generation: frame.generation,
            horizontal_steps: 0,
            vertical_steps: rows.clamp(-MAX_WHEEL_STEPS, MAX_WHEEL_STEPS),
            phase: match phase {
                SwipePhase::Began => WheelPhase::GestureStarted,
                SwipePhase::Moved => WheelPhase::GestureChanged,
                SwipePhase::Ended => WheelPhase::GestureEnded,
                SwipePhase::CoastBegan => WheelPhase::MomentumStarted,
                SwipePhase::Coasted => WheelPhase::MomentumChanged,
                SwipePhase::CoastEnded => WheelPhase::MomentumEnded,
            },
            x,
            y,
            modifiers: 0,
            shift_selection: false,
        })
    }

    /// A touch at `at`, in cells from the grid's top-left, as the left button's press, motion or
    /// release for the program. A press decides where its whole touch goes, as on Desktop: one
    /// pressed while the program tracked the mouse ends there even if it stopped since, and one
    /// pressed while it did not sends nothing. Motion within the cell last reported sends nothing.
    pub(crate) fn pointer(&mut self, phase: PointerPhase, at: (f32, f32)) -> Option<Pointer> {
        let frame = self.frame.as_ref()?;
        let cell = frame.cell(at);
        match phase {
            PointerPhase::Press => {
                self.pointing = frame.modes.mouse_tracking.then_some(cell);
                self.pointing?;
            }
            PointerPhase::Motion => {
                if self.pointing? == cell {
                    return None;
                }
                self.pointing = Some(cell);
            }
            PointerPhase::Release => {
                self.pointing.take()?;
            }
        }
        let (x, y) = frame.pixels(at);
        Some(Pointer {
            screen_generation: frame.generation,
            phase: match phase {
                PointerPhase::Press => pane::PointerPhase::Press,
                PointerPhase::Motion => pane::PointerPhase::Motion,
                PointerPhase::Release => pane::PointerPhase::Release,
            },
            button: Some(pane::PointerButton::Left),
            x,
            y,
            modifiers: 0,
            shift_selection: false,
        })
    }

    /// Moves the view to start at line `line`, or to follow the screen from the screen's line on.
    /// `serial` numbers the move, which the next screen tells. Whether the view moved.
    pub(crate) fn scroll(&mut self, line: u64, serial: u64) -> bool {
        self.scrolled = serial;
        let Some(frame) = &self.frame else {
            return false;
        };
        let oldest = frame.history.oldest;
        self.scrollback.scroll_to(line.saturating_sub(oldest))
    }

    /// Copies `selection` as Desktop does, wrapped rows joined. `None` while some of its rows are
    /// not cached: they are asked for, and `copied` tells what the copy came to once they come. A
    /// Selection whose history went starts where history now starts, as `Window::keep` keeps it.
    pub(crate) fn copy(&mut self, selection: TerminalSelection) -> Option<Copied> {
        let oldest = self.frame.as_ref().map_or(0, |frame| frame.history.oldest);
        let start = if selection.start_line < oldest {
            (oldest, 0)
        } else {
            (selection.start_line, selection.start_column)
        };
        let selected = scrollback::EpochSelection {
            epoch: selection.epoch,
            start,
            end: (selection.end_line, selection.end_column),
        };
        self.copying = false;
        if !self.scrollback.select(Some(selected)) && !self.scrollback.selection_present() {
            return None;
        }
        let columns = self
            .frame
            .as_ref()
            .map_or(0, |frame| u64::from(frame.geometry.columns));
        let cells = (selection.end_line.saturating_sub(start.0) * columns
            + u64::from(selection.end_column)
            + 1)
        .saturating_sub(u64::from(start.1));
        let options = SelectionCopyOptions {
            include_html: cells.saturating_mul(HTML_CELL_BYTES) <= HTML_BUDGET,
            ..SelectionCopyOptions::default()
        };
        let outcome = self.scrollback.copy(options);
        self.settle(outcome)
    }

    /// What the copy that waited for rows came to, once it completed or failed.
    pub(crate) fn copied(&mut self) -> Option<Copied> {
        if !self.copying || !self.scrollback.copy_settled() {
            return None;
        }
        let outcome = self.scrollback.take_settled_copy();
        self.settle(outcome)
    }

    fn settle(&mut self, outcome: CopyOutcome) -> Option<Copied> {
        self.copying = outcome == CopyOutcome::Pending;
        if self.copying {
            return None;
        }
        // The platform shows the Selection; this one only copies.
        self.scrollback.select(None);
        match outcome {
            CopyOutcome::Ready(copy) => Some(Copied::Text(copy)),
            CopyOutcome::Failed => Some(Copied::Failed),
            CopyOutcome::Nothing | CopyOutcome::Pending => None,
        }
    }

    /// The person made another Selection or moved an end of this one: a copy that waits for rows
    /// of the one before copies nothing, as on Desktop, and its rows are no longer asked for.
    pub(crate) fn selected(&mut self) {
        if std::mem::take(&mut self.copying) {
            self.scrollback.select(None);
            if self.scrollback.copy_settled() {
                self.scrollback.take_settled_copy();
            }
        }
    }

    /// The channel's connection ended. A copy that waited for rows fails with it, and the pages
    /// still asked for settle as their answers come without counting as refused, so the next
    /// connection asks for their rows again. Cached rows stay for a reconnect to the same Session.
    pub(crate) fn disconnect(&mut self) -> Option<Copied> {
        self.scrollback.disconnect();
        if !std::mem::take(&mut self.copying) {
            return None;
        }
        self.scrollback.select(None);
        Some(Copied::Failed)
    }

    /// Returns the view to the screen, as typing does. Whether it moved.
    pub(crate) fn follow(&mut self) -> bool {
        self.scrollback.input()
    }

    /// The pages of history the view needs now.
    pub(crate) fn requests(&mut self) -> Vec<PageRequest> {
        self.scrollback.requests()
    }

    /// Forgets requests the connection could not send, so they are asked for again.
    pub(crate) fn unsent(&mut self, requests: &[PageRequest]) {
        self.scrollback.unsent(requests);
    }

    /// Settles `request` with the Machine's page, or with none when it refused or never answered,
    /// and returns what a copy that waited for rows came to. The copy reads the rows that came
    /// before the next pages are asked for, so they are the ones it needs next.
    pub(crate) fn page(&mut self, request: PageRequest, page: Option<Page>) -> Option<Copied> {
        let columns = self
            .frame
            .as_ref()
            .map_or(0, |frame| frame.geometry.columns);
        let decoded =
            page.and_then(|page| scrollback::decode_page(request, page, columns, links::resolve));
        self.scrollback.page(request, decoded);
        self.pages += 1;
        // A page that starts later than asked moves the oldest line on before a frame tells it,
        // and lines are read from the oldest the Scrollback keeps.
        let cached = self.scrollback.accessibility_view().history;
        if let (Some(frame), Some(cached)) = (self.frame.as_mut(), cached)
            && cached.epoch == frame.history.epoch
        {
            frame.history.oldest = frame.history.oldest.max(cached.oldest);
        }
        self.copied()
    }

    /// The lines to draw in `theme`: the view's, and a screen's worth above and below it, with
    /// their rows.
    pub(crate) fn present(&mut self, theme: &Theme) -> Option<(TerminalScreen, Window)> {
        self.restore_current();
        let frame = self.frame.as_ref()?;
        let painter = Painter::new(&frame.colors, frame.modes.reversed, theme);
        let columns = frame.geometry.columns;
        let height = u64::from(frame.geometry.rows);
        let history = frame.history;
        let swipes = swipes(frame.modes);
        let mouse_tracking = frame.modes.mouse_tracking;
        let alternate_screen = frame.modes.alternate_screen;
        // The alternate screen has no history.
        let oldest = if frame.modes.alternate_screen {
            history.total
        } else {
            history.oldest
        };
        let screen = Arc::clone(self.screen.as_ref()?);
        let view = self.shown(None)?;
        // While the view follows the screen, the predictions show in its rows and move the cursor
        // after them. What a touch selects or copies never holds them.
        let predicted = (view.behind == 0)
            .then(|| self.predicted(&screen))
            .flatten();
        let top = history.total.saturating_sub(view.behind);
        let first = top.saturating_sub(height).max(oldest);
        let end = top.saturating_add(height * 2).min(history.total + height);
        let mut rows: Vec<(RowSnapshot<Hyperlink>, bool)> = Vec::new();
        let generation = self.find.as_ref().map(|(generation, _)| *generation);
        // The matches in the rows taken, by line, as each view starting at `from` placed them.
        let mut found: Vec<(u64, FindHighlight)> = Vec::new();
        let mut take = |shown: &Shown, from: u64, skip: u64, count: u64| {
            let state = &shown.screen.state;
            if let Some(find) = state
                .find
                .as_ref()
                .filter(|find| Some(find.generation) == generation)
            {
                let taken = from + skip..from + skip + count;
                found.extend(
                    find.visible_spans
                        .iter()
                        .map(|span| (from + u64::from(span.row), span))
                        .filter(|(line, _)| taken.contains(line))
                        .map(|(line, span)| {
                            let highlight = FindHighlight {
                                row: 0,
                                start_column: span.start_column,
                                end_column: span.end_column,
                                current: span.current,
                            };
                            (line, highlight)
                        }),
                );
            }
            let skip = usize::try_from(skip).unwrap_or(usize::MAX);
            let count = usize::try_from(count).unwrap_or(usize::MAX);
            let wrapped = |index: usize| state.row_soft_wrapped.get(index).copied();
            rows.extend(
                state
                    .rows
                    .iter()
                    .enumerate()
                    .skip(skip)
                    .take(count)
                    .map(|(index, row)| (Arc::clone(row), wrapped(index).unwrap_or(false))),
            );
        };
        if first < top {
            let above = self.shown(Some(first - oldest))?;
            take(&above, first, 0, top - first);
        }
        take(&view, top, 0, height);
        let below = top + height;
        if below < end {
            // From a line on the screen, the view shows the screen's rows.
            let shown = self.shown(Some(below - oldest))?;
            let start = history.total.saturating_sub(shown.behind);
            take(&shown, start, below - start, end - below);
        }
        let mut highlights: Vec<FindHighlight> = Vec::new();
        let lines = (first..)
            .zip(&rows)
            .map(|(line, (row, _))| {
                // Only the rows a prediction touched differ from the screen's.
                let row = predicted
                    .as_ref()
                    .zip(line.checked_sub(top).filter(|row| *row < height))
                    .and_then(|(predicted, row)| {
                        let row = usize::try_from(row).ok()?;
                        let drawn = predicted.state.rows.get(row)?;
                        let touched = !Arc::ptr_eq(drawn, screen.state.rows.get(row)?);
                        touched.then_some(drawn)
                    })
                    .unwrap_or(row);
                highlights.clear();
                highlights.extend(
                    found
                        .iter()
                        .filter(|(at, _)| *at == line)
                        .map(|(_, highlight)| *highlight),
                );
                painter.line(row, &highlights)
            })
            .collect();
        let current = found.iter().filter(|(_, highlight)| highlight.current);
        let current_lines = current
            .clone()
            .map(|(line, _)| *line)
            .min()
            .zip(current.map(|(line, _)| *line).max())
            .map(|(first, last)| FoundLines { first, last });
        let snapshot = view
            .screen
            .state
            .find
            .as_ref()
            .filter(|find| Some(find.generation) == generation);
        self.current = generation
            .zip(snapshot)
            .filter(|(_, find)| find.current_match.is_some())
            .and_then(|(generation, find)| {
                let (line, at) = found.iter().find(|(_, highlight)| highlight.current)?;
                let before = found
                    .iter()
                    .filter(|(on, highlight)| {
                        on == line && highlight.start_column < at.start_column
                    })
                    .count();
                Some(Current {
                    generation,
                    line: *line,
                    before,
                    matches: find.total_matches,
                })
            });
        let find = snapshot.map(|find| TerminalFind {
            matches: find.total_matches as u64,
            current: find.current_match.map(|index| index as u64),
            current_lines,
            steps: self.steps,
        });
        // A Selection reads as far back as a copy does: any line of history the Machine keeps.
        let floor = oldest;
        let stamp = Stamp {
            epoch: history.epoch,
            oldest,
            total: history.total,
            pages: self.pages,
            frames: self.frames,
        };
        // The rows above the screen's lines are history, which a frame changes only as it moves.
        let history_stamp = Stamp { frames: 0, ..stamp };
        let above = self.above(first, floor, history_stamp, Reach::Line);
        let below = rows
            .last()
            .is_some_and(|(_, wrapped)| *wrapped)
            .then(|| self.below(end - 1, end, stamp, Reach::Line))
            .flatten();
        // A word runs on past the screen's lines only where its line does.
        let word_above = above
            .and(rows.first())
            .and_then(|(row, _)| Reach::word(row.first()?))
            .and_then(|reach| self.above(first, floor, history_stamp, reach));
        let word_below = below
            .and(rows.last())
            .and_then(|(row, _)| Reach::word(row.iter().rfind(|cell| !spacer(cell))?))
            .and_then(|reach| self.below(end - 1, end, stamp, reach));
        // Back to the view.
        self.scrollback.scroll_to(top - oldest);
        let window = Window {
            epoch: history.epoch,
            reach: floor..history.total + height,
            first,
            columns,
            wrapped: rows.iter().map(|(_, wrapped)| *wrapped).collect(),
            rows: rows.into_iter().map(|(row, _)| row).collect(),
            cursor: screen.cursor,
            above,
            below,
            word_above,
            word_below,
        };
        let screen = TerminalScreen {
            columns,
            rows: height as u16,
            background: painter.background(),
            first,
            lines,
            cursor: painter.cursor(predicted.as_deref().unwrap_or(&screen), history.total),
            place: TerminalPlace {
                epoch: history.epoch,
                oldest,
                screen: history.total,
                top,
                scroll: self.scrolled,
                swipes,
            },
            mouse_tracking,
            alternate_screen,
            find,
            images: Vec::new(),
            claim: 0,
        };
        Some((screen, window))
    }

    /// The first cell of text of the logical line or word, as `reach` tells, that runs on above
    /// line `first`, back to line `floor`, among the rows this device holds. Rows it does not hold
    /// end it, as on Desktop. Its rows above the screen take one read, wherever in it the view
    /// goes next.
    fn above(&mut self, first: u64, floor: u64, stamp: Stamp, reach: Reach) -> Option<(u64, u16)> {
        let known = self
            .runs(reach, false)
            .filter(|run| run.stamp == stamp && run.reach == reach);
        if let Some(run) = known.filter(|run| run.start <= first && first <= run.end) {
            return run.text.filter(|(line, _)| *line < first);
        }
        let mut start = first;
        let mut text = None;
        let mut joined = None;
        'read: while start > floor {
            let (from, shown) = self.rows_from(start.saturating_sub(self.height()).max(floor))?;
            // Rows that start no higher would read nothing new.
            if from >= start {
                break;
            }
            for line in (from..start).rev() {
                let index = usize::try_from(line - from).ok()?;
                let state = &shown.screen.state;
                if !state.row_soft_wrapped.get(index).copied().unwrap_or(false) {
                    break 'read;
                }
                let (column, whole) = reach.within(state.rows.get(index)?, false);
                if let Some(column) = column {
                    text = Some((line, column));
                }
                // Only rows a word fills join its run: another may run on above one it starts in.
                if !whole {
                    break 'read;
                }
                start = line;
                joined = known.filter(|run| run.start <= line && line < run.end);
                if joined.is_some() {
                    break 'read;
                }
            }
        }
        let run = match joined {
            Some(run) => Run {
                end: run.end.max(first),
                text: run.text.into_iter().chain(text).min(),
                ..run
            },
            None => Run {
                reach,
                stamp,
                start,
                end: first,
                text,
            },
        };
        *self.runs(reach, false) = Some(run);
        run.text.filter(|(line, _)| *line < first)
    }

    /// The last cell of text of the logical line or word that runs on below line `last`, which
    /// wraps, before line `end`, among the rows this device holds, as `above` finds it above.
    fn below(&mut self, last: u64, end: u64, stamp: Stamp, reach: Reach) -> Option<(u64, u16)> {
        let screen_end = self
            .frame
            .as_ref()
            .map(|frame| frame.history.total + u64::from(frame.geometry.rows))?;
        let known = self
            .runs(reach, true)
            .filter(|run| run.stamp == stamp && run.reach == reach);
        if let Some(run) = known.filter(|run| run.start <= last && last < run.end) {
            return run.text.filter(|(line, _)| *line > last);
        }
        let mut finish = last;
        let mut text = None;
        let mut joined = None;
        let mut next = end;
        'read: while next < screen_end {
            let (from, shown) = self.rows_from(next)?;
            let state = &shown.screen.state;
            let rows = u64::try_from(state.rows.len()).ok()?;
            if from + rows <= next {
                break;
            }
            for line in next..(from + rows).min(screen_end) {
                let index = usize::try_from(line - from).ok()?;
                let (column, whole) = reach.within(state.rows.get(index)?, true);
                if let Some(column) = column {
                    text = Some((line, column));
                }
                finish = line;
                joined = known.filter(|run| run.start <= line && line <= run.end);
                let wrapped = state.row_soft_wrapped.get(index).copied().unwrap_or(false);
                if joined.is_some() || !whole || !wrapped {
                    break 'read;
                }
            }
            next = from + rows;
        }
        if finish == last {
            return None;
        }
        let run = match joined {
            Some(run) => Run {
                start: run.start.min(last),
                text: run.text.into_iter().chain(text).max(),
                ..run
            },
            None => Run {
                reach,
                stamp,
                start: last,
                end: finish,
                text,
            },
        };
        *self.runs(reach, true) = Some(run);
        run.text.filter(|(line, _)| *line > last)
    }

    /// The run of `reach` last found above a screen's lines or, `down`, below them.
    fn runs(&mut self, reach: Reach, down: bool) -> &mut Option<Run> {
        match (reach, down) {
            (Reach::Line, false) => &mut self.up,
            (Reach::Line, true) => &mut self.down,
            (Reach::Word { .. }, false) => &mut self.word_up,
            (Reach::Word { .. }, true) => &mut self.word_down,
        }
    }

    /// The rows the view shows from line `line` or, from a line on the screen, the screen's own,
    /// with the line of the first of them.
    fn rows_from(&mut self, line: u64) -> Option<(u64, Shown)> {
        let frame = self.frame.as_ref()?;
        let (oldest, total) = (frame.history.oldest, frame.history.total);
        let shown = self.shown(Some(line.saturating_sub(oldest)))?;
        Some((total.saturating_sub(shown.behind), shown))
    }

    /// The screen's rows.
    fn height(&self) -> u64 {
        self.frame
            .as_ref()
            .map_or(1, |frame| u64::from(frame.geometry.rows).max(1))
    }

    /// Selects again the match that was current before the epoch changed, once the history read
    /// anew holds as many matches, and leaves the view where it is.
    fn restore_current(&mut self) {
        let (Some(restore), Some((generation, _)), Some(frame)) =
            (self.restore, &self.find, &self.frame)
        else {
            return;
        };
        let (generation, oldest, total) = (*generation, frame.history.oldest, frame.history.total);
        if restore.generation != generation {
            self.restore = None;
            return;
        }
        let Some(view) = self.shown(None) else {
            return;
        };
        let read = view
            .screen
            .state
            .find
            .as_ref()
            .map(|find| find.total_matches);
        if read.is_none_or(|read| read < restore.matches) {
            return;
        }
        self.restore = None;
        let top = total.saturating_sub(view.behind);
        // From a view starting on its line, the next match is the first that ends there or after.
        self.scrollback
            .scroll_to(restore.line.saturating_sub(oldest));
        for _ in 0..=restore.before {
            self.scrollback
                .navigate_find(generation, FindDirection::Next);
        }
        self.scrollback.scroll_to(top.saturating_sub(oldest));
    }

    /// The rows the view shows `offset` rows below the oldest line, or where it is.
    /// `screen` with the predictions drawn over it, drawn again only once either changes.
    /// Rows no prediction touches stay the screen's own.
    fn predicted(
        &mut self,
        screen: &Arc<ScreenSnapshot<Hyperlink>>,
    ) -> Option<Arc<ScreenSnapshot<Hyperlink>>> {
        let overlay = self.prediction.as_ref()?;
        let kept = self.predicted.as_ref().filter(|predicted| {
            predicted.overlay == *overlay && Arc::ptr_eq(&predicted.screen, screen)
        });
        if let Some(kept) = kept {
            return Some(Arc::clone(&kept.drawn));
        }
        let mut drawn = (**screen).clone();
        overlay.apply(&mut drawn);
        let drawn = Arc::new(drawn);
        self.predicted = Some(Predicted {
            overlay: overlay.clone(),
            screen: Arc::clone(screen),
            drawn: Arc::clone(&drawn),
        });
        Some(drawn)
    }

    fn shown(&mut self, offset: Option<u64>) -> Option<Shown> {
        if let Some(offset) = offset {
            self.scrollback.scroll_to(offset);
        }
        self.presented = self.presented.next();
        let presented = self.scrollback.present(self.presented)?;
        Some(Shown {
            screen: presented.screen,
            behind: presented.scrolled_rows,
        })
    }
}

/// Whether a new epoch, going from `previous` to `next`, numbers the same lines anew: a taller
/// screen of the same width took rows back from history, as when the keyboard goes away. Lines
/// then keep their place from the cursor's line. Any other new epoch rewrapped history, which
/// moves lines apart, or cleared it, as `clear` or a reset does, which leaves none of them.
fn renumbered(previous: (History, Geometry), next: (History, Geometry)) -> bool {
    let ((before, was), (after, now)) = (previous, next);
    let retained = |history: History| history.total - history.oldest;
    now.columns == was.columns && now.rows > was.rows && retained(after) < retained(before)
}

/// The cursor's line in `screen`, or without a cursor the line below the screen's last.
fn cursor_line(screen: &ScreenSnapshot<Hyperlink>, history: History, geometry: Geometry) -> u64 {
    history.total
        + screen
            .cursor
            .position
            .map_or(u64::from(geometry.rows), |position| u64::from(position.row))
}

/// What a swipe moves in `modes`. A program that reports the mouse takes the wheel; on the
/// alternate screen, which has no Scrollback, one that asked for alternate scrolling takes it as
/// arrow keys.
fn swipes(modes: Modes) -> Swipes {
    if modes.mouse_tracking || modes.alternate_screen && modes.alternate_scroll {
        Swipes::Program
    } else if modes.alternate_screen {
        Swipes::Nothing
    } else {
        Swipes::History
    }
}

/// `decoded` as the Scrollback reads it. Colors are resolved when the screen is drawn, from this
/// device's theme.
pub(crate) fn snapshot(
    decoded: &DecodedScreen<Hyperlink>,
    generation: PresentationGeneration,
) -> ScreenSnapshot<Hyperlink> {
    let mut state = ScreenState::default();
    decoded.apply_to_rows(&mut state, generation);
    ScreenSnapshot {
        state,
        cursor: decoded.cursor_snapshot([0; 3], [0; 3]),
        palette: Arc::new([[0; 3]; 256]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_protocol::protocol::Page;
    use spaceterm_protocol::protocol::screen::{
        Cells, Cursor, LinkDefinition, Row, Run, ScreenUpdate, StyleRef,
    };
    use spaceterm_terminal_client::screen::ScreenDecoder;

    /// A reading of a 10x4 screen with 5000 rows of history above it, in `modes`.
    fn reading(modes: Modes) -> Reading {
        reading_with(modes, Vec::new())
    }

    /// A reading as `reading` gives, its screen's top rows `rows`.
    fn reading_with(modes: Modes, rows: Vec<Row>) -> Reading {
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        frame(&mut reading, 1, modes, rows);
        reading
    }

    /// Gives `reading` a whole frame of history epoch `epoch`, as `reading_with` describes.
    fn frame(reading: &mut Reading, epoch: u64, modes: Modes, rows: Vec<Row>) {
        frame_with(reading, epoch, modes, rows, Cursor::default());
    }

    /// Gives `reading` a frame as `frame` does, with `cursor`, and returns its screen.
    fn frame_with(
        reading: &mut Reading,
        epoch: u64,
        modes: Modes,
        rows: Vec<Row>,
        cursor: Cursor,
    ) -> Arc<ScreenSnapshot<Hyperlink>> {
        let history = History {
            epoch,
            oldest: 0,
            total: 5000,
        };
        frame_at(reading, history, 4, modes, rows, cursor)
    }

    /// Gives `reading` a frame of a screen `height` rows tall below `history`, as `frame_with`
    /// describes.
    fn frame_at(
        reading: &mut Reading,
        history: History,
        height: u16,
        modes: Modes,
        rows: Vec<Row>,
        cursor: Cursor,
    ) -> Arc<ScreenSnapshot<Hyperlink>> {
        let update = keyframe(history, height, modes, rows, cursor);
        let mut decoder: ScreenDecoder<Hyperlink> = ScreenDecoder::new();
        reading.frame(decoder.apply(1, None, update, |_| None).unwrap())
    }

    /// A whole frame of a screen `height` rows tall below `history`, its top rows `rows`.
    fn keyframe(
        history: History,
        height: u16,
        modes: Modes,
        rows: Vec<Row>,
        cursor: Cursor,
    ) -> ScreenUpdate {
        let update = ScreenUpdate {
            rows,
            cursor,
            history,
            geometry: Some(Geometry {
                columns: 10,
                rows: height,
                cell_pixels: Some((8, 16)),
            }),
            modes: Some(modes),
            colors: Some(Colors {
                foreground: [0xff; 3],
                background: [0; 3],
                cursor: [0xff; 3],
                cursor_text: [0; 3],
                palette: vec![[0; 3]; 256],
                foreground_overridden: false,
                background_overridden: false,
                cursor_overridden: false,
                palette_overrides: [0; 4],
            }),
            generation: 7,
            ..ScreenUpdate::default()
        };
        update.validate().unwrap();
        update
    }

    fn theme() -> Theme {
        Theme {
            presentation: spaceterm_protocol::pane::PresentationStyle {
                light: false,
                foreground: [0xff; 3],
                background: [0; 3],
                palette: [[0x80; 3]; 16],
                cursor: [0xff; 3],
                cursor_text: None,
                bold_as_bright: true,
            },
            dim: None,
            dim_foreground: [0x80; 3],
            bright_foreground: [0xff; 3],
        }
    }

    /// The lines a screen of `reading` carries, and the line at its view's top.
    fn window(reading: &mut Reading) -> (std::ops::Range<u64>, u64, u64) {
        let (screen, _) = reading.present(&theme()).unwrap();
        let first = screen.first;
        let lines = first..first + screen.lines.len() as u64;
        (lines, screen.place.top, screen.place.scroll)
    }

    #[test]
    fn a_screen_carries_a_screen_of_lines_either_side_of_the_view_wherever_it_is() {
        let mut reading = reading(Modes::default());
        // Following, the screen's rows at 5000 and the history above them.
        assert_eq!(window(&mut reading), (4996..5004, 5000, 0));

        assert!(reading.scroll(3000, 1));
        assert_eq!(window(&mut reading), (2996..3008, 3000, 1));
        // Presenting leaves the view where it was.
        assert_eq!(window(&mut reading), (2996..3008, 3000, 1));

        // A view near the screen shows the screen's rows below it.
        assert!(reading.scroll(4998, 2));
        assert_eq!(window(&mut reading), (4994..5004, 4998, 2));

        // From the screen's line on, the view follows the screen; typing returns it there too.
        assert!(reading.scroll(9000, 3));
        assert_eq!(window(&mut reading), (4996..5004, 5000, 3));
        assert!(reading.scroll(10, 4));
        assert!(reading.follow());
        assert_eq!(window(&mut reading), (4996..5004, 5000, 4));
    }

    #[test]
    fn a_scroll_made_between_claims_moves_only_the_same_sessions_view() {
        let mut reading = reading(Modes::default());
        // The same Session again: the move applies to its history.
        reading.attach([1; 32]);
        assert!(reading.scroll(3000, 1));
        frame(&mut reading, 1, Modes::default(), Vec::new());
        assert_eq!(window(&mut reading), (2996..3008, 3000, 1));
        // Another Session's view starts at its screen, and still tells the move was made.
        reading.attach([2; 32]);
        reading.scroll(2000, 2);
        frame(&mut reading, 1, Modes::default(), Vec::new());
        assert_eq!(window(&mut reading), (4996..5004, 5000, 2));
    }

    /// The text a copy copied, `None` when it copied nothing.
    fn copied(copy: Option<Copied>) -> Option<String> {
        match copy? {
            Copied::Text(copy) => Some(copy.plain_text.to_string()),
            Copied::Failed => None,
        }
    }

    /// Screen row `index` showing `text`, wrapped onto the next row or not.
    fn row(index: u16, text: &str, wrapped: bool) -> Row {
        Row {
            index,
            wrapped,
            runs: vec![Run {
                style: StyleRef::Default,
                link: None,
                text: text.to_owned(),
                cells: Cells::Narrow,
            }],
        }
    }

    #[test]
    fn a_touch_selects_desktops_word_or_wrapped_line_and_a_copy_joins_the_wrap() {
        // Lines 5000 and 5001 are one logical line, wrapped at the screen's 10 columns.
        let rows = vec![
            row(0, "ls ~/a.txt", true),
            row(1, " -l x/y", false),
            row(2, "next", false),
        ];
        let mut reading = reading_with(Modes::default(), rows);
        let (_, window) = reading.present(&theme()).unwrap();
        let selection = |start: (u64, u16), end: (u64, u16)| TerminalSelection {
            epoch: 1,
            start_line: start.0,
            start_column: start.1,
            end_line: end.0,
            end_column: end.1,
        };

        // A path is one word, as Desktop's boundaries leave `/` and `.` inside it.
        assert_eq!(
            window.select(5000, 5, 2),
            Some(selection((5000, 3), (5000, 9)))
        );
        assert_eq!(
            window.select(5001, 5, 2),
            Some(selection((5001, 4), (5001, 6)))
        );
        // Three taps take the whole logical line, across the wrap.
        assert_eq!(
            window.select(5001, 1, 3),
            Some(selection((5000, 0), (5001, 6)))
        );
        // History above the screen that has not come yet holds no word.
        assert_eq!(window.select(4999, 0, 2), None);

        let copy = copied(reading.copy(selection((5000, 0), (5001, 6))));
        assert_eq!(copy.as_deref(), Some("ls ~/a.txt -l x/y"));
    }

    #[test]
    fn a_tap_on_a_link_finds_all_its_cells_across_the_rows_it_wraps_onto() {
        let linked = |text: &str, link| Run {
            style: StyleRef::Default,
            link: Some(link),
            text: text.to_owned(),
            cells: Cells::Narrow,
        };
        // Line 5000 wraps onto 5001, the link running across the wrap; 5002 starts another link to
        // the same address, which is a link of its own, as no wrap joins it.
        let rows = vec![
            Row {
                index: 0,
                wrapped: true,
                runs: vec![row(0, "go ", false).runs.remove(0), linked("abcdefg", 1)],
            },
            Row {
                index: 1,
                wrapped: false,
                runs: vec![linked("hij", 1), row(1, " x", false).runs.remove(0)],
            },
            Row {
                index: 2,
                wrapped: false,
                runs: vec![linked("abc", 1)],
            },
        ];
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        let history = History {
            epoch: 1,
            oldest: 0,
            total: 5000,
        };
        let update = ScreenUpdate {
            links: vec![LinkDefinition {
                id: 1,
                link: Hyperlink::Url("https://example.com/a".into()),
            }],
            ..keyframe(history, 4, Modes::default(), rows, Cursor::default())
        };
        update.validate().unwrap();
        let mut decoder: ScreenDecoder<Hyperlink> = ScreenDecoder::new();
        reading.frame(decoder.apply(1, None, update, links::resolve).unwrap());
        let (_, window) = reading.present(&theme()).unwrap();
        let link = |start: (u64, u16), end: (u64, u16)| links::TerminalLink {
            address: "https://example.com/a".to_owned(),
            start_line: start.0,
            start_column: start.1,
            end_line: end.0,
            end_column: end.1,
        };

        let wrapped = Some(link((5000, 3), (5001, 2)));
        assert_eq!(window.link_at(5000, 3), wrapped);
        assert_eq!(window.link_at(5001, 1), wrapped);
        assert_eq!(window.link_at(5002, 0), Some(link((5002, 0), (5002, 2))));
        assert_eq!(window.link_at(5000, 1), None);
        assert_eq!(window.link_at(5001, 4), None);
    }

    #[test]
    fn a_link_opens_from_no_cell_that_shows_nothing_and_its_press_starts_where_it_shows() {
        let linked = |text: &str, style, cells| Run {
            style,
            link: Some(1),
            text: text.to_owned(),
            cells,
        };
        let hidden = StyleRef::Inline(spaceterm_protocol::protocol::screen::Style {
            foreground: spaceterm_protocol::pane::Color::Default,
            background: spaceterm_protocol::pane::Color::Default,
            underline_color: spaceterm_protocol::pane::Color::Default,
            flags: spaceterm_protocol::protocol::screen::flags::INVISIBLE,
            underline: 0,
        });
        // Line 5000 ends with a wrap's spacer, as the wide character that starts the link did not
        // fit; 5001 carries it on. Line 5002 hides its linked text.
        let rows = vec![
            Row {
                index: 0,
                wrapped: true,
                runs: vec![
                    row(0, "abcdefghi", false).runs.remove(0),
                    linked("", StyleRef::Default, Cells::SpacerHead),
                ],
            },
            Row {
                index: 1,
                wrapped: false,
                runs: vec![linked(
                    "界x",
                    StyleRef::Default,
                    Cells::Explicit(vec![3, 0, 1]),
                )],
            },
            Row {
                index: 2,
                wrapped: false,
                runs: vec![linked("hid", hidden, Cells::Narrow)],
            },
        ];
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        let history = History {
            epoch: 1,
            oldest: 0,
            total: 5000,
        };
        let update = ScreenUpdate {
            links: vec![LinkDefinition {
                id: 1,
                link: Hyperlink::Url("https://example.com/a".into()),
            }],
            ..keyframe(history, 4, Modes::default(), rows, Cursor::default())
        };
        update.validate().unwrap();
        let mut decoder: ScreenDecoder<Hyperlink> = ScreenDecoder::new();
        reading.frame(decoder.apply(1, None, update, links::resolve).unwrap());
        let (_, window) = reading.present(&theme()).unwrap();

        assert_eq!(
            window.link_at(5001, 0),
            Some(links::TerminalLink {
                address: "https://example.com/a".to_owned(),
                start_line: 5001,
                start_column: 0,
                end_line: 5001,
                end_column: 2,
            })
        );
        assert_eq!(window.link_at(5000, 9), None);
        assert_eq!(window.link_at(5002, 1), None);
    }

    #[test]
    fn a_selection_goes_once_its_text_is_erased_or_its_lines_go() {
        let rows = || vec![row(0, "keep me", false), row(1, "and me", false)];
        let mut reading = reading_with(Modes::default(), rows());
        let (_, shown) = reading.present(&theme()).unwrap();
        let word = TerminalSelection {
            epoch: 1,
            start_line: 5000,
            start_column: 0,
            end_line: 5000,
            end_column: 3,
        };
        assert_eq!(shown.keep(Some(&shown), word), Some(word));

        // Another line's text changing leaves it.
        frame(
            &mut reading,
            1,
            Modes::default(),
            vec![row(0, "keep me", false), row(1, "or not", false)],
        );
        let (_, changed) = reading.present(&theme()).unwrap();
        assert_eq!(changed.keep(Some(&shown), word), Some(word));

        // Erased, as `clear` erases the screen, it goes.
        frame(&mut reading, 1, Modes::default(), Vec::new());
        let (_, cleared) = reading.present(&theme()).unwrap();
        assert_eq!(cleared.keep(Some(&changed), word), None);
        // Cells that held no text, as rows yet to come, change nothing.
        assert_eq!(changed.keep(Some(&cleared), word), Some(word));

        // Lines numbered anew, or past the screen's last, are not its own.
        let renumbered = TerminalSelection { epoch: 2, ..word };
        assert_eq!(changed.keep(None, renumbered), None);
        let below = TerminalSelection {
            start_line: 5004,
            end_line: 5004,
            ..word
        };
        assert_eq!(changed.keep(None, below), None);

        // History it covered that went takes its start with it.
        let history = History {
            epoch: 1,
            oldest: 4990,
            total: 5000,
        };
        frame_at(
            &mut reading,
            history,
            4,
            Modes::default(),
            rows(),
            Cursor::default(),
        );
        let (_, trimmed) = reading.present(&theme()).unwrap();
        let long = TerminalSelection {
            start_line: 4980,
            start_column: 4,
            ..word
        };
        let start = TerminalSelection {
            start_line: 4990,
            start_column: 0,
            ..word
        };
        assert_eq!(trimmed.keep(None, long), Some(start));
    }

    /// A line of history's text, and whether it wraps onto the next.
    type HistoryLine = fn(u64) -> (&'static str, bool);

    /// Answers every page `reading` asks for with `line`, or refuses them all. What a copy that
    /// waited for rows came to, if it settled.
    fn answer(reading: &mut Reading, line: Option<HistoryLine>) -> Option<Copied> {
        let mut copy = None;
        loop {
            let requests = reading.requests();
            if requests.is_empty() {
                return copy;
            }
            copy = answer_each(reading, requests, line).or(copy);
        }
    }

    /// Answers `requests` with `line`, or refuses them. What a copy that waited for rows came to,
    /// if it settled.
    fn answer_each(
        reading: &mut Reading,
        requests: Vec<PageRequest>,
        line: Option<HistoryLine>,
    ) -> Option<Copied> {
        let mut copy = None;
        for request in requests {
            copy = reading
                .page(request, line.map(|line| page(request, line)))
                .or(copy);
        }
        copy
    }

    /// The page of `request`, its lines `line`.
    fn page(request: PageRequest, line: HistoryLine) -> Page {
        Page {
            epoch: request.epoch,
            start: request.start,
            rows: (0..request.rows)
                .map(|index| {
                    let (text, wrapped) = line(request.start + u64::from(index));
                    row(index, text, wrapped)
                })
                .collect(),
            styles: Vec::new(),
            links: Vec::new(),
        }
    }

    #[test]
    fn three_taps_take_a_long_line_past_the_screens_lines_as_far_as_its_rows_are_held() {
        // One logical line from history line 4900, its text from column 2, to the screen's
        // second row.
        let history = |line: u64| match line {
            4900 => ("  aaaaaaaa", true),
            4901.. => ("aaaaaaaaaa", true),
            _ => ("x", false),
        };
        let rows = || vec![row(0, "aaaaaaaaaa", true), row(1, "end", false)];
        let line = TerminalSelection {
            epoch: 1,
            start_line: 4900,
            start_column: 2,
            end_line: 5001,
            end_column: 2,
        };
        let mut reading = reading_with(Modes::default(), rows());
        answer(&mut reading, Some(history));
        let (_, window) = reading.present(&theme()).unwrap();
        assert_eq!(window.select(5000, 1, 3), Some(line));
        let copy = copied(reading.copy(line)).unwrap();
        assert_eq!(copy.len(), 8 + 100 * 10 + 3);

        // From within the line, it runs on below the screen's lines too, the same wherever the
        // view goes in it.
        for top in [4950, 4960, 4940] {
            assert!(reading.scroll(top, 1));
            answer(&mut reading, Some(history));
            let (_, window) = reading.present(&theme()).unwrap();
            assert_eq!(window.select(top, 0, 3), Some(line));
        }

        // Rows this device does not hold end the line, as on Desktop.
        let mut reading = reading_with(Modes::default(), rows());
        answer(&mut reading, None);
        let (_, window) = reading.present(&theme()).unwrap();
        assert_eq!(
            window.select(5000, 1, 3),
            Some(TerminalSelection {
                start_line: 5000,
                start_column: 0,
                ..line
            })
        );
    }

    #[test]
    fn two_taps_take_a_long_word_past_the_screens_lines_as_far_as_its_rows_are_held() {
        // One word from column 2 of history line 4900 to column 2 of the screen's second row,
        // wrapped on every row between.
        let history = |line: u64| match line {
            4900 => ("x aaaaaaaa", true),
            4901.. => ("aaaaaaaaaa", true),
            _ => ("x", false),
        };
        let rows = || vec![row(0, "aaaaaaaaaa", true), row(1, "aaa b", false)];
        let word = TerminalSelection {
            epoch: 1,
            start_line: 4900,
            start_column: 2,
            end_line: 5001,
            end_column: 2,
        };
        let mut reading = reading_with(Modes::default(), rows());
        answer(&mut reading, Some(history));
        let (_, window) = reading.present(&theme()).unwrap();
        assert_eq!(window.select(4997, 1, 2), Some(word));
        let copy = copied(reading.copy(word)).unwrap();
        assert_eq!(copy.len(), 8 + 100 * 10 + 3);
        // An ordinary word is the same as ever, as is the one a long line starts with.
        let single = |line: u64, start: u16, end: u16| TerminalSelection {
            epoch: 1,
            start_line: line,
            start_column: start,
            end_line: line,
            end_column: end,
        };
        assert_eq!(window.select(5001, 4, 2), Some(single(5001, 4, 4)));

        // From within the word, it runs on below the screen's lines too, wherever the view goes.
        for top in [4950, 4960, 4940] {
            assert!(reading.scroll(top, 1));
            answer(&mut reading, Some(history));
            let (_, window) = reading.present(&theme()).unwrap();
            assert_eq!(window.select(top, 5, 2), Some(word));
        }
        assert!(reading.scroll(4896, 2));
        answer(&mut reading, Some(history));
        let (_, window) = reading.present(&theme()).unwrap();
        assert_eq!(window.select(4900, 0, 2), Some(single(4900, 0, 0)));
        assert_eq!(window.select(4900, 5, 2), Some(word));

        // A word stops where another starts, past the screen's lines as within them.
        let spaced = |line: u64| match line {
            4990 => ("aaaaa bbbb", true),
            4991.. => ("bbbbbbbbbb", true),
            _ => ("x", false),
        };
        let mut reading = reading_with(Modes::default(), rows());
        answer(&mut reading, Some(spaced));
        let (_, window) = reading.present(&theme()).unwrap();
        let selected = window.select(4996, 3, 2).unwrap();
        assert_eq!((selected.start_line, selected.start_column), (4990, 6));

        // Rows this device does not hold end the word, as on Desktop.
        let mut reading = reading_with(Modes::default(), rows());
        answer(&mut reading, None);
        let (_, window) = reading.present(&theme()).unwrap();
        assert_eq!(
            window.select(5000, 1, 2),
            Some(TerminalSelection {
                start_line: 5000,
                start_column: 0,
                ..word
            })
        );
    }

    /// A row of `wide`'s four wide characters after an `a`, which leaves the last column to the
    /// spacer head of the wide character that went on to the next row.
    fn headed(index: u16) -> Row {
        Row {
            index,
            wrapped: true,
            runs: vec![
                Run {
                    style: StyleRef::Default,
                    link: None,
                    text: "aあいうえ".to_owned(),
                    cells: Cells::Explicit(vec![1, 3, 0, 3, 0, 3, 0, 3, 0]),
                },
                Run {
                    style: StyleRef::Default,
                    link: None,
                    text: String::new(),
                    cells: Cells::SpacerHead,
                },
            ],
        }
    }

    #[test]
    fn a_spacer_head_draws_blank_and_neither_ends_a_word_nor_copies_as_a_space() {
        // One word of wide characters from history line 4990 to the screen's second row.
        let mut reading = reading_with(Modes::default(), vec![headed(0), row(1, "x y", false)]);
        loop {
            let requests = reading.requests();
            if requests.is_empty() {
                break;
            }
            for request in requests {
                let rows = (0..request.rows)
                    .map(|index| match request.start + u64::from(index) {
                        4990.. => headed(index),
                        _ => row(index, "z", false),
                    })
                    .collect();
                let page = Page {
                    epoch: request.epoch,
                    start: request.start,
                    rows,
                    styles: Vec::new(),
                    links: Vec::new(),
                };
                reading.page(request, Some(page));
            }
        }
        let (screen, window) = reading.present(&theme()).unwrap();
        assert_eq!(drawn(&screen, 5000).0, "aあいうえ");
        let word = TerminalSelection {
            epoch: 1,
            start_line: 4990,
            start_column: 0,
            end_line: 5001,
            end_column: 0,
        };
        assert_eq!(window.select(5000, 3, 2), Some(word));
        assert_eq!(
            window.select(5000, 3, 3).map(|line| line.start_line),
            Some(4990)
        );
        let copy = copied(reading.copy(word)).unwrap();
        assert_eq!(copy, format!("{}x", "aあいうえ".repeat(11)));
    }

    #[test]
    fn a_selection_and_its_copy_reach_back_past_the_rows_this_device_holds() {
        let history = History {
            epoch: 1,
            oldest: 0,
            total: 20_000,
        };
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        let rows = vec![row(0, "aaaa", false)];
        frame_at(
            &mut reading,
            history,
            4,
            Modes::default(),
            rows,
            Cursor::default(),
        );
        let line = TerminalSelection {
            epoch: 1,
            start_line: 2000,
            start_column: 0,
            end_line: 20_000,
            end_column: 3,
        };
        let (_, window) = reading.present(&theme()).unwrap();
        assert_eq!(window.keep(None, line), Some(line));
        assert!(reading.copy(line).is_none());
        let wrapped: HistoryLine = |_| ("aaaaaaaaaa", true);
        let mut copy = None;
        while copy.is_none() {
            let requests = reading.requests();
            assert!(!requests.is_empty());
            copy = answer_each(&mut reading, requests, Some(wrapped));
        }
        assert_eq!(copied(copy).map(|copy| copy.len()), Some(18_000 * 10 + 4));
    }

    /// Answers `request` with `line` as the terminal's worker does: the page, then the pages the
    /// reading needs next, which join `asked`. What the copy came to, if it settled.
    fn settle(
        reading: &mut Reading,
        request: PageRequest,
        line: HistoryLine,
        asked: &mut Vec<PageRequest>,
    ) -> Option<Copied> {
        let copy = reading.page(request, Some(page(request, line)));
        asked.extend(reading.requests());
        copy
    }

    #[test]
    fn a_long_copy_goes_on_once_the_page_of_its_first_rows_comes_last() {
        let history = History {
            epoch: 1,
            oldest: 0,
            total: 20_000,
        };
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        let rows = vec![row(0, "aaaa", false)];
        frame_at(
            &mut reading,
            history,
            4,
            Modes::default(),
            rows,
            Cursor::default(),
        );
        let line = TerminalSelection {
            epoch: 1,
            start_line: 2000,
            start_column: 0,
            end_line: 20_000,
            end_column: 3,
        };
        assert!(reading.copy(line).is_none());
        let wrapped: HistoryLine = |_| ("aaaaaaaaaa", true);
        let mut asked = reading.requests();
        asked.sort_by_key(|request| request.start);
        let first = asked.remove(0);
        // Every other page comes first, so the rows this device holds for the copy all come
        // before the copy can read any of them.
        while !asked.is_empty() {
            let request = asked.remove(0);
            assert!(settle(&mut reading, request, wrapped, &mut asked).is_none());
        }
        let mut copy = settle(&mut reading, first, wrapped, &mut asked);
        while copy.is_none() {
            assert!(
                !asked.is_empty(),
                "the copy waits for rows nobody asked for"
            );
            let request = asked.remove(0);
            copy = settle(&mut reading, request, wrapped, &mut asked);
        }
        assert_eq!(copied(copy).map(|copy| copy.len()), Some(18_000 * 10 + 4));
    }

    #[test]
    fn a_copy_too_large_for_its_html_copies_its_text_alone() {
        let history: HistoryLine = |_| ("aaaaaaaaaa", true);
        let html = |copy: Option<Copied>| match copy {
            Some(Copied::Text(copy)) => copy.html.is_some(),
            _ => panic!("nothing was copied"),
        };
        let mut reading = reading_with(Modes::default(), vec![row(0, "aaaa", false)]);
        answer(&mut reading, Some(history));
        let mut line = TerminalSelection {
            epoch: 1,
            start_line: 4990,
            start_column: 0,
            end_line: 5000,
            end_column: 3,
        };
        assert!(html(reading.copy(line)));
        line.start_line = 3000;
        assert!(reading.copy(line).is_none());
        assert!(!html(answer(&mut reading, Some(history))));
    }

    #[test]
    fn a_copy_waiting_for_rows_copies_nothing_once_the_person_selects_again() {
        let line = TerminalSelection {
            epoch: 1,
            start_line: 3000,
            start_column: 0,
            end_line: 5000,
            end_column: 3,
        };
        let history: HistoryLine = |_| ("aaaaaaaaaa", true);
        let mut reading = reading_with(Modes::default(), vec![row(0, "aaaa", false)]);
        assert!(reading.copy(line).is_none());
        reading.selected();
        assert!(answer(&mut reading, Some(history)).is_none());
        // Its rows are no longer asked for.
        assert!(reading.requests().is_empty());

        // A copy made after it copies as ever.
        assert!(reading.copy(line).is_none());
        assert!(copied(answer(&mut reading, Some(history))).is_some());
    }

    #[test]
    fn a_page_that_starts_later_than_asked_moves_the_oldest_line_before_the_next_frame() {
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut reading = reading_with(Modes::default(), vec![row(0, "aaaa", false)]);
            assert!(reading.scroll(4000, 1));
            let mut requests = reading.requests();
            let request = requests.remove(0);
            // The Machine discarded the rows before its answer's start meanwhile.
            let start = request.start + 50;
            let page = Page {
                epoch: request.epoch,
                start,
                rows: (0..request.rows - 50)
                    .map(|index| row(index, "aaaaaaaaaa", true))
                    .collect(),
                styles: Vec::new(),
                links: Vec::new(),
            };
            reading.page(request, Some(page));
            let (screen, _) = reading.present(&theme()).unwrap();
            done.send((screen.place.oldest, screen.place.top, start))
                .unwrap();
        });
        let (oldest, top, start) = finished
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("presenting stopped making progress");
        assert_eq!(oldest, start);
        assert!(top >= oldest);
    }

    #[test]
    fn a_copy_the_machine_cannot_answer_fails_and_one_a_connection_lost_is_asked_again() {
        let line = TerminalSelection {
            epoch: 1,
            start_line: 3000,
            start_column: 0,
            end_line: 5000,
            end_column: 3,
        };
        let history: HistoryLine = |_| ("aaaaaaaaaa", true);
        let mut reading = reading_with(Modes::default(), vec![row(0, "aaaa", false)]);
        answer(&mut reading, Some(history));
        assert!(reading.copy(line).is_none());
        assert!(matches!(answer(&mut reading, None), Some(Copied::Failed)));

        // A copy waiting when the connection ends fails with it, and the pages it asked for are
        // no refusal: once the Pane is claimed again, the view's rows among them come.
        let mut reading = reading_with(Modes::default(), vec![row(0, "aaaa", false)]);
        answer(&mut reading, Some(history));
        assert!(reading.copy(line).is_none());
        let asked = reading.requests();
        let first = asked.iter().map(|request| request.start).min().unwrap();
        assert!(matches!(reading.disconnect(), Some(Copied::Failed)));
        assert!(reading.disconnect().is_none());
        answer_each(&mut reading, asked, None);
        reading.attach([1; 32]);
        frame(
            &mut reading,
            1,
            Modes::default(),
            vec![row(0, "aaaa", false)],
        );
        assert!(reading.scroll(first, 1));
        let held = |request: &PageRequest| {
            (request.start..request.start + u64::from(request.rows)).contains(&first)
        };
        let again = reading.requests();
        assert!(again.iter().any(held));
        answer_each(&mut reading, again, Some(history));
        assert!(reading.copy(line).is_none());
        let copy = copied(answer(&mut reading, Some(history))).unwrap();
        assert_eq!(copy.len(), 2000 * 10 + 4);
    }

    /// Answers every page `reading` asks for, line `found` of history reading `foo 42` and every
    /// other line `.`.
    fn read_history(reading: &mut Reading, found: u64) {
        loop {
            let requests = reading.requests();
            if requests.is_empty() {
                return;
            }
            for request in requests {
                let rows = (0..request.rows)
                    .map(|index| {
                        let line = request.start + u64::from(index);
                        row(index, if line == found { "foo 42" } else { "." }, false)
                    })
                    .collect();
                let page = Page {
                    epoch: request.epoch,
                    start: request.start,
                    rows,
                    styles: Vec::new(),
                    links: Vec::new(),
                };
                reading.page(request, Some(page));
            }
        }
    }

    /// The lines of `screen` that show a match, with each match's columns and whether it is the
    /// current one.
    fn found(screen: &TerminalScreen) -> Vec<(u64, u16, u16, bool)> {
        (screen.first..)
            .zip(&screen.lines)
            .flat_map(|(line, drawn)| {
                drawn
                    .found
                    .iter()
                    .map(move |span| (line, span.start, span.len, span.color & 0xff == 0xff))
            })
            .collect()
    }

    #[test]
    fn find_counts_matches_in_history_and_on_screen_and_a_step_shows_the_current_one() {
        let mut reading = reading_with(Modes::default(), vec![row(0, "x 42 y", false)]);
        reading.find(1, Some("42".to_owned()));
        read_history(&mut reading, 4990);

        // Nothing is current before a step, and only the lines a screen carries draw matches.
        let (screen, _) = reading.present(&theme()).unwrap();
        let find = screen.find.unwrap();
        assert_eq!((find.matches, find.current, find.steps), (2, None, 0));
        assert_eq!(found(&screen), vec![(5000, 2, 2, false)]);

        // Previous takes the newest match at or above the view's bottom: the screen's.
        assert!(reading.find_step(FindStep::Previous));
        let (screen, _) = reading.present(&theme()).unwrap();
        let find = screen.find.unwrap();
        assert_eq!((find.current, find.steps), (Some(2), 1));
        assert_eq!(
            find.current_lines,
            Some(FoundLines {
                first: 5000,
                last: 5000
            })
        );
        assert_eq!(found(&screen), vec![(5000, 2, 2, true)]);

        // The one before is in history: the view moves to it, and its line draws it current.
        assert!(reading.find_step(FindStep::Previous));
        let (screen, _) = reading.present(&theme()).unwrap();
        let find = screen.find.unwrap();
        assert_eq!((find.current, screen.place.top), (Some(1), 4990));
        assert_eq!(
            find.current_lines,
            Some(FoundLines {
                first: 4990,
                last: 4990
            })
        );
        assert!(found(&screen).contains(&(4990, 4, 2, true)));

        // A query set again under the number already applied changes nothing.
        reading.find(1, Some("foo".to_owned()));
        assert_eq!(
            reading.present(&theme()).unwrap().0.find.unwrap().matches,
            2
        );

        // Ended, Find draws nothing and steps nowhere.
        reading.find(2, None);
        let (screen, _) = reading.present(&theme()).unwrap();
        assert_eq!((screen.find, found(&screen)), (None, Vec::new()));
        assert!(!reading.find_step(FindStep::Next));
    }

    /// Gives `reading` a frame of a shell's screen `height` rows tall, its cursor on row `cursor`,
    /// below history of epoch, oldest line and total `history`.
    fn shell(
        reading: &mut Reading,
        (epoch, oldest, total): (u64, u64, u64),
        height: u16,
        rows: Vec<Row>,
        cursor: u16,
    ) {
        let history = History {
            epoch,
            oldest,
            total,
        };
        let cursor = Cursor {
            position: Some(spaceterm_protocol::protocol::screen::CursorPosition {
                column: 0,
                row: cursor,
                width: 1,
            }),
            visible: true,
            blinking: false,
            shape: 0,
        };
        frame_at(reading, history, height, Modes::default(), rows, cursor);
    }

    #[test]
    fn a_taller_screen_that_takes_rows_back_from_history_keeps_the_view_on_its_lines() {
        let rows = || vec![row(0, "$", false)];
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        shell(&mut reading, (1, 1000, 5000), 4, rows(), 3);
        assert!(reading.scroll(3000, 1));
        assert_eq!(window(&mut reading).1, 3000);

        // The keyboard goes away: two more rows take the two newest rows of history back onto
        // the screen, and the new epoch counts lines from the oldest again, 1000 lines back.
        shell(&mut reading, (2, 0, 3998), 6, rows(), 5);
        let (screen, _) = reading.present(&theme()).unwrap();
        assert_eq!((screen.place.top, screen.place.screen), (2000, 3998));

        // A view that followed the screen goes on following it.
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        shell(&mut reading, (1, 1000, 5000), 4, rows(), 3);
        shell(&mut reading, (2, 0, 3998), 6, rows(), 5);
        let (screen, _) = reading.present(&theme()).unwrap();
        assert_eq!((screen.place.top, screen.place.screen), (3998, 3998));
    }

    #[test]
    fn a_taller_screen_keeps_the_current_match_once_history_is_read_again() {
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        let rows = vec![row(0, "x 42 y", false)];
        shell(&mut reading, (1, 1000, 5000), 4, rows, 3);
        reading.find(1, Some("42".to_owned()));
        read_history(&mut reading, 4990);
        assert!(reading.find_step(FindStep::Previous));
        assert!(reading.find_step(FindStep::Previous));
        assert_eq!(reading.present(&theme()).unwrap().0.place.top, 4990);

        // The grid grows, taking two rows back from history: the view stays on its lines
        // meanwhile, which the new epoch numbers 1000 lower.
        let rows = vec![
            row(0, ".", false),
            row(1, ".", false),
            row(2, "x 42 y", false),
        ];
        shell(&mut reading, (2, 0, 3998), 6, rows, 5);
        let (screen, _) = reading.present(&theme()).unwrap();
        assert_eq!(screen.place.top, 3990);
        assert_eq!(screen.find.unwrap().current, None);

        read_history(&mut reading, 3990);
        let (screen, _) = reading.present(&theme()).unwrap();
        let find = screen.find.unwrap();
        assert_eq!((find.current, screen.place.top), (Some(1), 3990));
        assert_eq!(
            find.current_lines,
            Some(FoundLines {
                first: 3990,
                last: 3990
            })
        );
    }

    #[test]
    fn a_new_epoch_that_clears_history_sends_the_view_to_the_screen_and_drops_the_match() {
        // As the screen stays, and as it grows in the same frame.
        for height in [4, 6] {
            let mut reading = Reading::default();
            reading.attach([1; 32]);
            let rows = vec![row(0, "x 42 y", false)];
            shell(&mut reading, (1, 0, 5000), 4, rows, 3);
            reading.find(1, Some("42".to_owned()));
            read_history(&mut reading, 4990);
            assert!(reading.find_step(FindStep::Previous));
            assert!(reading.find_step(FindStep::Previous));
            assert_eq!(reading.present(&theme()).unwrap().0.place.top, 4990);

            // `clear` with the Scrollback, or a reset: no line of history is left.
            let rows = vec![row(0, "x 42 y", false)];
            shell(&mut reading, (2, 0, 0), height, rows, 1);
            read_history(&mut reading, 4990);
            let (screen, _) = reading.present(&theme()).unwrap();
            assert_eq!((screen.place.top, screen.place.screen), (0, 0));
            let find = screen.find.unwrap();
            assert_eq!((find.matches, find.current), (1, None));
        }
    }

    #[test]
    fn find_stays_open_when_the_terminal_claims_the_pane_again() {
        let mut reading = reading_with(Modes::default(), vec![row(0, "x 42 y", false)]);
        reading.find(1, Some("42".to_owned()));
        reading.attach([1; 32]);
        let (screen, _) = reading.present(&theme()).unwrap();
        assert_eq!(screen.find.map(|find| find.matches), Some(1));
        assert!(reading.find_step(FindStep::Next));
    }

    #[test]
    fn a_program_that_reports_the_mouse_takes_the_swipe_as_the_wheel_where_the_finger_is() {
        let modes = Modes {
            mouse_tracking: true,
            ..Modes::default()
        };
        let mut reading = reading(modes);

        let wheel = reading.swipe(250, SwipePhase::Began, (2.5, 1.0)).unwrap();
        assert_eq!(
            (
                wheel.screen_generation,
                wheel.vertical_steps,
                wheel.x,
                wheel.y
            ),
            (7, 100, 20.0, 16.0)
        );
        assert!(matches!(wheel.phase, WheelPhase::GestureStarted));
        assert_eq!(
            reading.present(&theme()).unwrap().0.place.swipes,
            Swipes::Program
        );
    }

    #[test]
    fn the_alternate_screen_has_no_history_unless_the_program_scrolls_it() {
        let alternate = Modes {
            alternate_screen: true,
            ..Modes::default()
        };
        let mut plain = reading(alternate);
        assert!(plain.swipe(3, SwipePhase::Moved, (0.0, 0.0)).is_none());
        let (screen, _) = plain.present(&theme()).unwrap();
        assert!(screen.alternate_screen);
        assert_eq!(
            (screen.first, screen.lines.len(), screen.place.oldest),
            (5000, 4, 5000)
        );
        assert_eq!(screen.place.swipes, Swipes::Nothing);
        let scrolled = Modes {
            alternate_scroll: true,
            ..alternate
        };
        assert!(
            reading(scrolled)
                .swipe(3, SwipePhase::Moved, (0.0, 0.0))
                .is_some()
        );
    }

    /// The press, motion or release `pointer` came to, where, in pixels, and of which screen.
    fn reported(pointer: Option<Pointer>) -> Option<(&'static str, f32, f32, u64)> {
        let pointer = pointer?;
        assert!(matches!(pointer.button, Some(pane::PointerButton::Left)));
        let phase = match pointer.phase {
            pane::PointerPhase::Press => "press",
            pane::PointerPhase::Motion => "motion",
            pane::PointerPhase::Release => "release",
        };
        Some((phase, pointer.x, pointer.y, pointer.screen_generation))
    }

    #[test]
    fn a_program_that_tracks_the_mouse_takes_a_tap_as_a_click_where_the_finger_is() {
        let tracking = Modes {
            mouse_tracking: true,
            ..Modes::default()
        };
        let mut program = reading(tracking);
        assert!(program.present(&theme()).unwrap().0.mouse_tracking);
        assert_eq!(
            reported(program.pointer(PointerPhase::Press, (2.5, 1.25))),
            Some(("press", 20.0, 20.0, 7))
        );
        // Past the grid's edge, as at the margin beside it, it lands on the last cell.
        assert_eq!(
            reported(program.pointer(PointerPhase::Release, (12.0, -1.0))),
            Some(("release", 79.0, 0.0, 7))
        );

        // A shell that does not track the mouse keeps taps for this device.
        let mut shell = reading(Modes::default());
        let (plain, _) = shell.present(&theme()).unwrap();
        assert!(!plain.mouse_tracking && !plain.alternate_screen);
        assert!(shell.pointer(PointerPhase::Press, (2.5, 1.0)).is_none());
        assert!(shell.pointer(PointerPhase::Release, (2.5, 1.0)).is_none());
    }

    #[test]
    fn a_press_decides_where_its_whole_touch_goes() {
        let tracking = Modes {
            mouse_tracking: true,
            ..Modes::default()
        };
        let mut reading = reading(tracking);
        assert!(reading.pointer(PointerPhase::Press, (1.0, 1.0)).is_some());
        // Motion within the cell last reported tells the program nothing new.
        assert!(reading.pointer(PointerPhase::Motion, (1.9, 1.5)).is_none());
        assert_eq!(
            reported(reading.pointer(PointerPhase::Motion, (3.0, 2.0))),
            Some(("motion", 24.0, 32.0, 7))
        );
        // The program stops tracking the mouse mid-drag: the button it saw go down comes up.
        frame(&mut reading, 1, Modes::default(), Vec::new());
        assert!(reading.pointer(PointerPhase::Motion, (4.0, 2.0)).is_some());
        assert!(reading.pointer(PointerPhase::Release, (4.0, 2.0)).is_some());

        // One pressed before the program tracked the mouse sends nothing as it goes on.
        assert!(reading.pointer(PointerPhase::Press, (1.0, 1.0)).is_none());
        frame(&mut reading, 1, tracking, Vec::new());
        assert!(reading.pointer(PointerPhase::Motion, (3.0, 1.0)).is_none());
        assert!(reading.pointer(PointerPhase::Release, (3.0, 1.0)).is_none());

        // Another channel's Machine saw no press, so its release goes nowhere.
        assert!(reading.pointer(PointerPhase::Press, (1.0, 1.0)).is_some());
        reading.attach([1; 32]);
        assert!(reading.pointer(PointerPhase::Release, (1.0, 1.0)).is_none());
    }

    /// The screen's top row showing `text` at a shell's prompt, the cursor after it.
    fn prompt(reading: &mut Reading, text: &str) -> Arc<ScreenSnapshot<Hyperlink>> {
        let cursor = Cursor {
            position: Some(spaceterm_protocol::protocol::screen::CursorPosition {
                column: text.len() as u16,
                row: 0,
                width: 1,
            }),
            visible: true,
            blinking: false,
            shape: 0,
        };
        let rows = vec![row(0, text, false)];
        frame_with(reading, 1, Modes::default(), rows, cursor)
    }

    /// Line `line` of `screen` as drawn: its text, and the columns its underlines cover.
    fn drawn(screen: &TerminalScreen, line: u64) -> (String, Vec<(u16, u16)>) {
        let drawn = &screen.lines[usize::try_from(line - screen.first).unwrap()];
        let text = drawn.text.iter().map(|run| run.text.as_str()).collect();
        let underlines = drawn
            .lines
            .iter()
            .filter(|line| line.kind == super::super::draw::LineKind::Underline)
            .map(|line| (line.start, line.len))
            .collect();
        (text, underlines)
    }

    #[test]
    fn a_prediction_draws_underlined_over_the_screen_and_never_reaches_what_is_copied() {
        use spaceterm_protocol::pane::{
            InteractiveInput, Key, Lease, LineMode, LineState, Request,
        };
        use spaceterm_terminal_client::prediction::Predictor;
        use std::time::Duration;

        let mut reading = reading(Modes::default());
        let mut predictor: Predictor<ScreenSnapshot<Hyperlink>> = Predictor::default();
        let editor = LineMode {
            canonical: false,
            echo: false,
            signals: true,
            shell_foreground: true,
        };
        predictor.line(LineState {
            epoch: 1,
            mode: editor,
        });
        let lease = Lease {
            core: [0; 32],
            session: [1; 32],
            control: [2; 32],
            connection: [3; 32],
        };
        let key = |text: &str| Request::Input {
            lease,
            generation: 1,
            input: InteractiveInput::Key(Key {
                physical: 0,
                action: 0,
                logical: "text-input".to_owned(),
                text: Some(text.to_owned()),
                unshifted: None,
                modifiers: 0,
                consumed: 0,
                option_as_alt: true,
            }),
        };
        // A round trip of 50 ms, over prediction's threshold.
        let start = Instant::now();
        let round_trip = Duration::from_millis(50);
        let at = |step: u32| start + round_trip * step;
        predictor.frame(&prompt(&mut reading, "$ "), 0, at(0));
        // The first key measures the round trip, and the echo of the next confirms the prompt.
        predictor.sent(&key("a"), Some(1), at(0));
        predictor.frame(&prompt(&mut reading, "$ a"), 1, at(1));
        predictor.sent(&key("b"), Some(2), at(1));
        predictor.frame(&prompt(&mut reading, "$ ab"), 2, at(2));
        assert!(!reading.predict(predictor.overlay()));
        predictor.sent(&key("c"), Some(3), at(2));

        assert!(reading.predict(predictor.overlay()));
        let (screen, window) = reading.present(&theme()).unwrap();
        assert_eq!(drawn(&screen, 5000), ("$ abc".to_owned(), vec![(4, 1)]));
        assert_eq!(screen.cursor.as_ref().map(|cursor| cursor.column), Some(5));
        // A touch and a copy read the Machine's screen.
        assert_eq!(window.select(5000, 4, 2), None);
        let copy = reading.copy(TerminalSelection {
            epoch: 1,
            start_line: 5000,
            start_column: 0,
            end_line: 5000,
            end_column: 9,
        });
        assert_eq!(copied(copy), Some("$ ab".to_owned()));

        // Output on another row comes with the predictions still out: both show.
        let rows = vec![row(0, "$ ab", false), row(1, "done", false)];
        let cursor = Cursor {
            position: Some(spaceterm_protocol::protocol::screen::CursorPosition {
                column: 4,
                row: 0,
                width: 1,
            }),
            visible: true,
            blinking: false,
            shape: 0,
        };
        frame_with(&mut reading, 1, Modes::default(), rows, cursor);
        let (screen, _) = reading.present(&theme()).unwrap();
        assert_eq!(drawn(&screen, 5000), ("$ abc".to_owned(), vec![(4, 1)]));
        assert_eq!(drawn(&screen, 5001), ("done".to_owned(), vec![]));
        assert_eq!(screen.cursor.as_ref().map(|cursor| cursor.column), Some(5));

        // History shows unmarked, with the Machine's cursor.
        assert!(reading.scroll(4999, 1));
        let (scrolled, _) = reading.present(&theme()).unwrap();
        assert_eq!(drawn(&scrolled, 5000), ("$ ab".to_owned(), vec![]));
        assert_eq!(
            scrolled.cursor.as_ref().map(|cursor| cursor.column),
            Some(4)
        );

        // Without predictions, as when the connection is lost, the screen is the Machine's.
        assert!(reading.follow());
        assert!(reading.predict(None));
        let (frozen, _) = reading.present(&theme()).unwrap();
        assert_eq!(drawn(&frozen, 5000), ("$ ab".to_owned(), vec![]));
        assert_eq!(frozen.cursor.as_ref().map(|cursor| cursor.column), Some(4));
    }
}
