//! The Pane's text as assistive technology reads it, which the Machine pushes while this device
//! asks, as Desktop's ADR 0062 lays out: revisions of a document of rows, each relative to the
//! one acknowledged last, staged until their tail and applied whole. Only a device that reads
//! the terminal aloud asks, so a terminal nobody reads that way costs nothing.
//!
//! New output is announced the way a terminal's reader follows a shell: the lines a program
//! wrote below the line the cursor was on, on the primary screen only. A full-screen program on
//! the alternate screen redraws in place, and the person explores it line by line instead; what
//! is typed on the cursor's line is the person's own, which the keyboard already speaks.
use spaceterm_protocol::pane::accessibility::{
    CellSpan, Demand, Header, MAX_ROW_TEXT_BYTES, MAX_TOPOLOGY_ROWS, Origin, RowUpdate, Screen,
    Splice, Tail, Update,
};
use std::sync::Arc;

/// A message that breaks the exchange. Demand starts again, so the next document is whole.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Broken;

/// One channel's demand and the document it last applied.
#[derive(Default)]
pub(crate) struct Semantics {
    /// The generation of the last start on the channel, or 0 before any.
    generation: u64,
    demanded: bool,
    applied: Option<Arc<Document>>,
    staging: Option<Staging>,
}

/// A revision applied whole: what to acknowledge, and the document before it.
pub(crate) struct Applied {
    pub(crate) generation: u64,
    pub(crate) revision: u64,
    pub(crate) previous: Option<Arc<Document>>,
    pub(crate) document: Arc<Document>,
}

impl Semantics {
    /// Starts or ends demand to match `wanted`, returning what to send the Machine, if anything.
    /// Each start names a generation greater than every earlier one on the channel.
    pub(crate) fn follow(&mut self, wanted: bool) -> Option<Demand> {
        if wanted == self.demanded {
            return None;
        }
        self.demanded = wanted;
        self.staging = None;
        self.applied = None;
        if !wanted {
            return Some(Demand::End);
        }
        self.generation += 1;
        Some(Demand::Start {
            generation: self.generation,
        })
    }

    /// Stages one message in channel order, and applies its revision at its tail. A message of
    /// another generation, or while demand is ended, is dropped unacknowledged.
    pub(crate) fn receive(&mut self, update: Update) -> Result<Option<Applied>, Broken> {
        let header = update.header;
        if !self.demanded || header.demand_generation != self.generation {
            return Ok(None);
        }
        update.validate().map_err(|_| Broken)?;
        let staging = match &mut self.staging {
            Some(staging) if staging.header == header => staging,
            Some(_) => return Err(Broken),
            None => {
                let base = match header.base {
                    None => None,
                    Some(base) => Some(
                        self.applied
                            .as_ref()
                            .filter(|applied| applied.revision == base)
                            .ok_or(Broken)?,
                    ),
                };
                self.staging.insert(Staging::new(header, base))
            }
        };
        staging.stage(update.splices, update.rows)?;
        let Some(tail) = update.tail else {
            return Ok(None);
        };
        let staging = self.staging.take().ok_or(Broken)?;
        let document = Arc::new(staging.finish(tail)?);
        let previous = self.applied.replace(Arc::clone(&document));
        Ok(Some(Applied {
            generation: header.demand_generation,
            revision: header.revision,
            previous,
            document,
        }))
    }
}

/// A revision's rows, the lines in view on the Machine, and the cursor.
#[derive(Debug)]
pub(crate) struct Document {
    revision: u64,
    pub(crate) screen: Screen,
    screen_generation: u64,
    rows: Vec<Arc<Row>>,
    tail: Tail,
}

#[derive(Debug)]
struct Row {
    text: String,
    /// Where each cell starts in `text`, by column, when the row is not one column per character.
    cells: Option<Vec<(u16, usize)>>,
}

impl Row {
    /// The text of the cells from column `column` on.
    fn cells_from(&self, column: u16) -> &str {
        let start = match &self.cells {
            None => self
                .text
                .char_indices()
                .nth(usize::from(column))
                .map_or(self.text.len(), |(start, _)| start),
            Some(cells) => cells
                .iter()
                .find(|(start, _)| *start >= column)
                .map_or(self.text.len(), |(_, offset)| *offset),
        };
        &self.text[start..]
    }
}

impl Document {
    /// Where line 0 sits among a screen's lines, as history epoch and line, when the Machine
    /// measured it. Otherwise the Machine's lines in view are the screen's rows, whose top is
    /// line `screen` of epoch `epoch`.
    pub(crate) fn origin(&self, epoch: u64, screen: u64) -> Origin {
        self.tail.origin.unwrap_or(Origin {
            epoch,
            first: screen.saturating_sub(u64::from(self.tail.visible_lines.start)),
        })
    }

    /// The text of the row at line `line` of the document, its trailing blanks left out.
    pub(crate) fn text(&self, line: usize) -> Option<&str> {
        self.rows.get(line).map(|row| blank_trimmed(&row.text))
    }

    pub(crate) fn len(&self) -> usize {
        self.rows.len()
    }

    pub(crate) fn cursor(&self) -> Option<usize> {
        self.tail.cursor.map(|point| point.line as usize)
    }

    /// What a program wrote since `previous`, with each document's line 0 at `origin` and
    /// `previous_origin`: once the cursor has gone on to a later line, what came after where it
    /// was, and the lines that changed up to where it is now. While it stays on its line, the
    /// change is the person's typing or a program redrawing that line in place.
    pub(crate) fn output_since(
        &self,
        origin: Origin,
        previous: &Document,
        previous_origin: Origin,
    ) -> Option<String> {
        let same_screen = self.screen == Screen::Primary
            && previous.screen == Screen::Primary
            && self.screen_generation == previous.screen_generation
            && origin.epoch == previous_origin.epoch;
        let (Some(before), Some(now)) = (previous.tail.cursor, self.tail.cursor) else {
            return None;
        };
        let was = previous_origin.first + u64::from(before.line);
        let is = origin.first + u64::from(now.line);
        if !same_screen || is <= was {
            return None;
        }
        let row = |at: u64| {
            self.rows
                .get(usize::try_from(at.checked_sub(origin.first)?).ok()?)
        };
        let old = |at: u64| {
            previous
                .rows
                .get(usize::try_from(at.checked_sub(previous_origin.first)?).ok()?)
        };
        // On the cursor's old line, only what is new: what follows the line as it was, or what
        // came after the cursor where the line changed before it.
        let mut lines = vec![row(was).map_or("", |row| {
            let kept = old(was).map_or("", |old| blank_trimmed(&old.text));
            row.text
                .strip_prefix(kept)
                .unwrap_or_else(|| row.cells_from(before.column))
        })];
        lines.extend((was + 1..=is).filter_map(|at| {
            let row = row(at)?;
            let unchanged =
                old(at).is_some_and(|old| Arc::ptr_eq(old, row) || old.text == row.text);
            (!unchanged).then_some(row.text.as_str())
        }));
        let text = lines
            .iter()
            .map(|line| blank_trimmed(line))
            .collect::<Vec<_>>()
            .join("\n");
        let text = text.trim_matches('\n');
        (!text.is_empty()).then(|| text.to_owned())
    }
}

/// The messages of one revision so far. Nothing of it shows before its tail.
struct Staging {
    header: Header,
    /// Each line's row: the base's, one this revision sent, or `None` for a line it inserted
    /// whose row has yet to come.
    rows: Vec<Option<Arc<Row>>>,
    /// Set by the first row, after which no splice may come.
    rowed: bool,
    last_line: Option<u32>,
    /// A row whose fragments are still coming.
    fragment: Option<RowUpdate>,
}

impl Staging {
    fn new(header: Header, base: Option<&Arc<Document>>) -> Self {
        Self {
            header,
            rows: base.map_or_else(Vec::new, |base| {
                base.rows.iter().cloned().map(Some).collect()
            }),
            rowed: false,
            last_line: None,
            fragment: None,
        }
    }

    fn stage(&mut self, splices: Vec<Splice>, rows: Vec<RowUpdate>) -> Result<(), Broken> {
        for splice in splices {
            check(!self.rowed)?;
            let end = splice
                .at
                .checked_add(splice.remove)
                .filter(|end| *end as usize <= self.rows.len())
                .ok_or(Broken)?;
            let inserted: usize = splice.insert.iter().map(|run| usize::from(run.count)).sum();
            check(
                self.rows.len() - splice.remove as usize + inserted <= MAX_TOPOLOGY_ROWS as usize,
            )?;
            self.rows.splice(
                splice.at as usize..end as usize,
                std::iter::repeat_n(None, inserted),
            );
        }
        for row in rows {
            self.row(row)?;
        }
        Ok(())
    }

    fn row(&mut self, row: RowUpdate) -> Result<(), Broken> {
        self.rowed = true;
        let row = match self.fragment.take() {
            // A row's fragments come one after another, each continuing its cells and text.
            Some(mut joined) => {
                let next_column = joined
                    .cells
                    .iter()
                    .flatten()
                    .last()
                    .map_or(0, |cell| cell.column + cell.width);
                let cells = row.cells.as_deref().ok_or(Broken)?;
                check(
                    row.line == joined.line
                        && row.revision == joined.revision
                        && row.soft_wrapped == joined.soft_wrapped
                        && cells.first().is_none_or(|cell| cell.column >= next_column)
                        && joined.text.len() + row.text.len() <= MAX_ROW_TEXT_BYTES,
                )?;
                joined.text.push_str(&row.text);
                joined
                    .cells
                    .get_or_insert_with(Vec::new)
                    .extend_from_slice(cells);
                joined.continues = row.continues;
                joined
            }
            None => {
                check(
                    (row.line as usize) < self.rows.len()
                        && self.last_line.is_none_or(|last| row.line > last),
                )?;
                self.last_line = Some(row.line);
                row
            }
        };
        if row.continues {
            self.fragment = Some(row);
            return Ok(());
        }
        self.rows[row.line as usize] = Some(Arc::new(row_of(&row)));
        Ok(())
    }

    /// The whole revision, once every line has its row and the tail fits the rows.
    fn finish(self, tail: Tail) -> Result<Document, Broken> {
        check(self.fragment.is_none())?;
        let rows = self
            .rows
            .into_iter()
            .collect::<Option<Vec<_>>>()
            .ok_or(Broken)?;
        let len = rows.len();
        check(tail.visible_lines.end as usize <= len)?;
        check(tail.cursor.is_none_or(|point| (point.line as usize) < len))?;
        Ok(Document {
            revision: self.header.revision,
            screen: self.header.screen,
            screen_generation: self.header.screen_generation,
            rows,
            tail,
        })
    }
}

/// A row as it reads: each cell's text, with blanks for columns no cell covers, as cells left
/// empty between others.
fn row_of(row: &RowUpdate) -> Row {
    let Some(cells) = &row.cells else {
        return Row {
            text: row.text.clone(),
            cells: None,
        };
    };
    let mut text = String::with_capacity(row.text.len());
    let mut starts = Vec::with_capacity(cells.len());
    let (mut column, mut offset) = (0, 0);
    for CellSpan {
        column: start,
        width,
        bytes,
    } in cells
    {
        for _ in column..*start {
            text.push(' ');
        }
        starts.push((*start, text.len()));
        let end = offset + usize::from(*bytes);
        text.push_str(row.text.get(offset..end).unwrap_or_default());
        (column, offset) = (start + width, end);
    }
    Row {
        text,
        cells: Some(starts),
    }
}

/// `text` without the blanks that end it, which a cell with nothing in it may carry as a control
/// character rather than a space.
fn blank_trimmed(text: &str) -> &str {
    text.trim_end_matches(|c: char| c.is_whitespace() || c.is_control())
}

fn check(condition: bool) -> Result<(), Broken> {
    condition.then_some(()).ok_or(Broken)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_protocol::pane::accessibility::{Packer, Point, Run};

    fn header(generation: u64, revision: u64, base: Option<u64>, screen: Screen) -> Header {
        Header {
            demand_generation: generation,
            revision,
            base,
            screen,
            screen_generation: 0,
        }
    }

    fn tail(len: u32, (line, column): (u32, u16), first: u64) -> Tail {
        Tail {
            visible_lines: 0..len,
            cursor: Some(Point { line, column }),
            selection: None,
            origin: Some(Origin { epoch: 1, first }),
        }
    }

    /// A whole document of `texts`, as the Machine packs it.
    fn complete(generation: u64, revision: u64, texts: &[&str], cursor: (u32, u16)) -> Vec<Update> {
        let mut packer = Packer::new(header(generation, revision, None, Screen::Primary));
        let run = Run {
            node_serial: 1,
            page_row: 0,
            count: texts.len() as u16,
        };
        let mut messages = packer.splice(0, 0, [run]);
        for (line, text) in texts.iter().enumerate() {
            let row = row(line as u32, 1, *text);
            messages.extend(packer.row(row));
        }
        messages.push(packer.finish(tail(texts.len() as u32, cursor, 100)));
        messages
    }

    /// A row of one cell per character.
    fn row(line: u32, revision: u64, text: impl Into<String>) -> RowUpdate {
        RowUpdate {
            line,
            revision,
            soft_wrapped: false,
            text: text.into(),
            cells: None,
            continues: false,
        }
    }

    fn apply(semantics: &mut Semantics, messages: Vec<Update>) -> Option<Applied> {
        let mut applied = None;
        for message in messages {
            applied = semantics.receive(message).unwrap();
        }
        applied
    }

    fn texts(document: &Document) -> Vec<&str> {
        (0..document.len())
            .filter_map(|line| document.text(line))
            .collect()
    }

    #[test]
    fn demand_starts_a_new_generation_each_time_and_drops_the_last_one_s_messages() {
        let mut semantics = Semantics::default();
        assert_eq!(
            semantics.follow(true),
            Some(Demand::Start { generation: 1 })
        );
        assert_eq!(semantics.follow(true), None);
        assert_eq!(semantics.follow(false), Some(Demand::End));
        assert_eq!(
            semantics.follow(true),
            Some(Demand::Start { generation: 2 })
        );
        // A document of the first generation arrives late, and is dropped unacknowledged.
        assert!(apply(&mut semantics, complete(1, 1, &["old"], (0, 0))).is_none());
        let applied = apply(&mut semantics, complete(2, 1, &["$ ls"], (0, 0))).unwrap();
        assert_eq!((applied.generation, applied.revision), (2, 1));
        assert_eq!(texts(&applied.document), ["$ ls"]);
    }

    #[test]
    fn a_delta_keeps_the_rows_it_does_not_send_and_applies_only_at_its_tail() {
        let mut semantics = Semantics::default();
        semantics.follow(true);
        apply(&mut semantics, complete(1, 1, &["$ ls", "a", "b"], (2, 0)));
        // The first row scrolls away, the last changes and a new one comes.
        let mut packer = Packer::new(header(1, 2, Some(1), Screen::Primary));
        let run = Run {
            node_serial: 1,
            page_row: 3,
            count: 1,
        };
        let mut messages = packer.splice(0, 1, []);
        messages.extend(packer.splice(2, 0, [run]));
        messages.extend(packer.row(row(1, 2, "b2")));
        messages.extend(packer.row(row(2, 1, "$ ")));
        let last = packer.finish(tail(3, (2, 0), 101));
        for message in messages {
            assert!(semantics.receive(message).unwrap().is_none());
        }
        let applied = semantics.receive(last).unwrap().unwrap();
        assert_eq!(texts(&applied.document), ["a", "b2", "$"]);
    }

    #[test]
    fn a_delta_on_a_revision_this_device_did_not_apply_breaks_the_exchange() {
        let mut semantics = Semantics::default();
        semantics.follow(true);
        apply(&mut semantics, complete(1, 1, &["a"], (0, 0)));
        let packer = Packer::new(header(1, 3, Some(2), Screen::Primary));
        assert!(
            semantics
                .receive(packer.finish(tail(1, (0, 0), 100)))
                .is_err()
        );
    }

    #[test]
    fn a_row_with_wide_characters_reads_with_its_cells_in_place() {
        let cells = [
            CellSpan {
                column: 0,
                width: 2,
                bytes: 3,
            },
            CellSpan {
                column: 4,
                width: 1,
                bytes: 1,
            },
        ];
        let row = row_of(&RowUpdate::new(0, 1, false, "日x".into(), cells));
        assert_eq!(row.text, "日  x");
        assert_eq!(row.cells_from(0), "日  x");
        assert_eq!(row.cells_from(4), "x");
    }

    #[test]
    fn new_output_is_what_a_program_wrote_once_the_cursor_went_on() {
        let origin = Origin {
            epoch: 1,
            first: 100,
        };
        let mut semantics = Semantics::default();
        semantics.follow(true);
        let mut document = |revision, texts: &[&str], cursor| {
            apply(&mut semantics, complete(1, revision, texts, cursor))
                .unwrap()
                .document
        };
        let typed = document(1, &["$ ls"], (0, 4));
        let listed = document(2, &["$ ls", "a  b", ""], (2, 0));
        assert_eq!(
            listed.output_since(origin, &typed, origin).as_deref(),
            Some("a  b")
        );
        // A line written where the cursor waited, and the prompt after it.
        let done = document(3, &["$ ls", "a  b", "c", "$"], (3, 2));
        assert_eq!(
            done.output_since(origin, &listed, origin).as_deref(),
            Some("c\n$")
        );
        // A line the cursor went back to the start of, once whole, is not read again.
        let returned = document(4, &["$ ls", "a  b", "c", "$", "d"], (4, 0));
        let resumed = document(5, &["$ ls", "a  b", "c", "$", "d", "$"], (5, 2));
        assert_eq!(
            resumed.output_since(origin, &returned, origin).as_deref(),
            Some("$")
        );
        // Typing on the cursor's line is the person's own.
        let typing = document(6, &["$ ls", "a  b", "c", "$", "d", "$ cd"], (5, 4));
        assert_eq!(typing.output_since(origin, &resumed, origin), None);
    }

    #[test]
    fn a_full_screen_program_announces_nothing() {
        let mut semantics = Semantics::default();
        semantics.follow(true);
        let before = apply(&mut semantics, complete(1, 1, &["$ top"], (0, 0)))
            .unwrap()
            .document;
        let mut packer = Packer::new(header(1, 2, None, Screen::Alternate));
        let run = Run {
            node_serial: 9,
            page_row: 0,
            count: 2,
        };
        let mut messages = packer.splice(0, 0, [run]);
        messages.extend(packer.row(row(0, 1, "PID")));
        messages.extend(packer.row(row(1, 1, "1")));
        messages.push(packer.finish(tail(2, (1, 0), 0)));
        let after = apply(&mut semantics, messages).unwrap().document;
        let origin = Origin {
            epoch: 1,
            first: 100,
        };
        assert_eq!(after.output_since(origin, &before, origin), None);
    }
}
