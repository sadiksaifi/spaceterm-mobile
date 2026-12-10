//! A Pane's live terminal: this device claims the Pane on its Machine's connection, draws the
//! screens the Machine pushes, and sends what is typed. Any client may use any Pane, and the
//! Terminal Session takes the size of the client that last focused it or typed in it.
//!
//! One thread per terminal claims the Pane, applies its frames and claims it again after the
//! connection comes back. Until then the last screen stays, and typing goes nowhere, so nothing
//! typed is replayed onto a later screen. A Pane whose shell ended stays without one until the
//! person asks for a fresh one: selecting it, showing it again or reconnecting starts none.
//!
//! Over a slow connection, a key typed at the shell's prompt shows before the Machine echoes it,
//! as on Desktop under ADR 0051: predictions draw over the Machine's screen, underlined, and go as
//! its echo arrives or proves them wrong. A frozen screen shows only what the Machine sent.
pub(crate) mod draw;
mod graphics;
mod links;
mod reading;
mod requests;
mod semantics;
mod symbols;

pub use links::TerminalLink;
pub use requests::ClipboardAccess;

use graphics::{ChunkRequest, Graphics, Library, TerminalPicture};
use reading::{
    Copied, FindStep, PointerPhase, Reading, SwipePhase, TerminalScreen, TerminalSelection, Window,
};
use requests::{Action, Effects, Facts};
use semantics::{Document, Semantics};

use crate::keys::{Typed, Wire};
use crate::record_file::{publish_private, read_private};
use crate::uploads::{AttachmentPick, Terminal as UploadsShown, UploadStatus, Uploads};
use spaceterm_client::CoreError;
use spaceterm_client::DirectConnections;
use spaceterm_client::DirectRouteId;
use spaceterm_client::attachments::Attachment;
use spaceterm_client::connection::link::{
    ChannelEvent, ChannelHandle, ChannelSink, CoreLink, Health, RequestError,
};
use spaceterm_client::hierarchy::Id;
use spaceterm_client::pane::{
    AttachmentClaim, FocusTarget, InteractiveInput, Lease, PaneSize, PasteConfirmation,
    PasteOutcome, PasteRejection, PresentationStyle, Request, SessionEnd, effects,
};
use spaceterm_client::protocol::{
    ClaimReply, InputEvent, InputOutcome, Operation, Page, PaneEvent, Refusal, ReplyBody, Restored,
    limits,
};
use spaceterm_client::transfer::{TransferLink, TransferRoute, Transfers};
use spaceterm_protocol::pane::effects::Hyperlink;
use spaceterm_protocol::pane::graphics as images;
use spaceterm_terminal_client::prediction::Predictor;
use spaceterm_terminal_client::screen::ScreenDecoder;
use spaceterm_terminal_client::scrollback::PageRequest;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

/// How long a claim waits for the Machine's answer.
const CLAIM_WAIT: Duration = Duration::from_secs(10);
/// How long the terminal waits before it tries again a claim that got no answer, unless the
/// Machine's connection changes first.
const RETRY: Duration = Duration::from_secs(2);
/// How long after a paste is sent its confirmation stays open. The Machine drops a paste nobody
/// answers 30 seconds after it receives it, and says nothing; this ends the question first.
const PASTE_ANSWERABLE: Duration = Duration::from_secs(29);
/// How long one try of an upload's connection waits before it looks again for the Machine's
/// current connection.
const CONNECT_TRY: Duration = Duration::from_secs(15);

/// How long staged paths wait to paste again after the connection could not take them, as its
/// queue of input was full.
const PASTE_AGAIN_AFTER: Duration = Duration::from_millis(250);
/// How often scrolling through history, which the Machine does not see, makes this device the
/// Active Client.
const ACTIVATE_EVERY: Duration = Duration::from_secs(1);
/// Taken to submit a claim. A claim of a Pane takes it from an earlier claim of the Pane on the
/// same connection, so claims go one at a time: see `claim`.
static CLAIMS: Mutex<()> = Mutex::new(());

/// Told on a background thread when something changed; the platform reads it on its own.
#[uniffi::export(with_foreign)]
pub trait TerminalListener: Send + Sync {
    /// A new screen to draw: read `PaneTerminal::screen`.
    fn screen_changed(&self);
    /// Read `PaneTerminal::state` and `PaneTerminal::hidden_input`.
    fn state_changed(&self);
    /// A paste waits for the person to confirm it, or the one that waited went: read
    /// `PaneTerminal::paste_request`, then call `PaneTerminal::resolve_paste`.
    fn paste_requested(&self);
    /// Text for the pasteboard: what `PaneTerminal::copy` copied, as plain text and as HTML.
    fn copied(&self, text: String, html: Option<String>);
    /// `PaneTerminal::copy` copied nothing: some of its lines could not be read, as the Machine
    /// no longer keeps them or the connection ended first. The person selects them again to copy
    /// what can be read now.
    fn copy_failed(&self);
    /// A program copies text to the pasteboard: take it with `PaneTerminal::clipboard_write_text`,
    /// then answer `PaneTerminal::clipboard_written` with `id`.
    fn clipboard_write(&self, id: u64);
    /// A program asks for the pasteboard's text: answer `PaneTerminal::clipboard_text` with `id`.
    /// An answer after the second the Machine gives it goes nowhere.
    fn clipboard_read(&self, id: u64);
    /// A program rang the bell in the Pane on screen.
    fn bell(&self);
    /// The text assistive technology reads changed: read `PaneTerminal::text`. `announcement` is
    /// the output a program wrote since, to read aloud without interrupting.
    fn text_changed(&self, announcement: Option<String>);
    /// The Machine refused something already sent, as it is restarting, so it went nowhere and
    /// is never sent again. The terminal is connecting by then, and takes no typing until it is
    /// live again.
    fn unsent(&self);
    /// What the upload of attached files shows changed: read `PaneTerminal::upload`.
    fn upload_changed(&self);
}

/// The lines of the terminal as assistive technology reads them, as the Machine sends them while
/// `PaneTerminal::set_reading` asks: their whole text, which a screen's cells may shorten.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalText {
    /// Lines count within `epoch`, as a screen's do.
    pub epoch: u64,
    pub lines: Vec<TextLine>,
    /// The line the cursor is on.
    pub cursor: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TextLine {
    pub line: u64,
    /// Without its trailing blanks.
    pub text: String,
}

/// A paste the Machine holds until the person confirms it, as it could run commands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct PasteRequest {
    /// Names this request to `PaneTerminal::resolve_paste`, which answers no other.
    pub id: u64,
    pub lines: u32,
    pub bytes: u32,
    /// It holds control characters or would end a bracketed paste, so it can change the
    /// terminal's behavior as well as run commands.
    pub risky: bool,
}

/// What became of what `PaneTerminal::send` was given.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Delivery {
    Sent,
    /// It went nowhere: the terminal was not live, or the connection could not take it, which
    /// the terminal then claims the Pane again over, as it does after the connection is lost.
    Unsent,
    /// A paste of more than `limit` bytes, more than the Machine takes at once. Nothing was sent.
    TooLarge {
        limit: u32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TerminalState {
    /// Claiming the Pane, or waiting for its Machine's connection. A screen shown before stays,
    /// and typing goes nowhere.
    Connecting,
    /// Showing the Pane's Terminal Session and sending what is typed.
    Live,
    /// The Pane's Terminal Session ended, for `cause` where the Machine says, and no shell starts
    /// until `PaneTerminal::start`. It has no screen.
    Ended { cause: Option<SessionEnded> },
    /// The Pane's shell cannot start, as its directory is unavailable. `PaneTerminal::start`
    /// checks the directory again. It has no screen.
    DirectoryUnavailable,
    /// The person asked for a fresh shell, which the Machine has yet to show. It has no screen.
    Starting,
    /// The Pane is gone. It has no screen.
    Closed,
}

/// What ended a Pane's Terminal Session, in the bounded facts the Machine sends: never the shell's
/// output or a signal's name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SessionEnded {
    /// The shell exited with a code other than 0. One that exits with 0 closes its Pane.
    Exited { code: u32 },
    /// A signal ended the shell.
    Signaled,
    /// End All Sessions ended it and cleared its output.
    EndAllSessions,
}

impl From<SessionEnd> for SessionEnded {
    fn from(end: SessionEnd) -> Self {
        match end {
            SessionEnd::Exited { code } => Self::Exited { code },
            SessionEnd::Signaled => Self::Signaled,
            SessionEnd::EndAllSessions => Self::EndAllSessions,
        }
    }
}

/// The terminal's grid and its cells' size in pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TerminalSize {
    pub columns: u16,
    pub rows: u16,
    pub cell_width: u16,
    pub cell_height: u16,
}

/// The Terminal Theme the terminal draws with, colors as `0xRRGGBB`. The Machine answers a
/// program that asks for the terminal's colors with these.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalStyle {
    pub foreground: u32,
    pub background: u32,
    pub cursor: u32,
    /// The 16 ANSI colors: normal, then bright.
    pub palette: Vec<u32>,
    /// Faint text in each of the 8 normal ANSI colors. Any other length draws faint text at half
    /// strength.
    pub dim: Vec<u32>,
    /// Faint text in the foreground color.
    pub dim_foreground: u32,
    /// Bold text in the foreground color.
    pub bright_foreground: u32,
}

/// This device's Terminal Theme as the terminal draws it: what the Machine is told, and the colors
/// of faint and bold text, which only this device draws with.
#[derive(Debug, Clone)]
pub(crate) struct Theme {
    pub(crate) presentation: PresentationStyle,
    pub(crate) dim: Option<[[u8; 3]; 8]>,
    pub(crate) dim_foreground: [u8; 3],
    pub(crate) bright_foreground: [u8; 3],
}

impl From<&TerminalStyle> for Theme {
    fn from(style: &TerminalStyle) -> Self {
        let dim = <[u32; 8]>::try_from(style.dim.as_slice())
            .ok()
            .map(|dim| dim.map(rgb));
        Self {
            presentation: presentation(style),
            dim,
            dim_foreground: rgb(style.dim_foreground),
            bright_foreground: rgb(style.bright_foreground),
        }
    }
}

fn rgb(color: u32) -> [u8; 3] {
    let [_, r, g, b] = color.to_be_bytes();
    [r, g, b]
}

/// One Pane's live terminal. Calls come from the platform's main thread and never wait for the
/// Machine.
#[derive(uniffi::Object)]
pub struct PaneTerminal {
    shared: Arc<Shared>,
}

#[uniffi::export]
impl PaneTerminal {
    /// The screen to draw, `None` before the first and once the Pane has no Terminal Session.
    pub fn screen(&self) -> Option<TerminalScreen> {
        self.shared.lock().screen.clone()
    }

    /// Whether assistive technology reads the terminal. While it does, the Machine sends the
    /// terminal's text, `PaneTerminal::text` gives it, and new output comes to
    /// `TerminalListener::text_changed`. Otherwise the Machine sends no text at all.
    pub fn set_reading(&self, reading: bool) {
        let changed = {
            let mut view = self.shared.lock();
            let changed = view.reading != reading;
            view.reading = reading;
            if !reading {
                view.text = None;
            }
            changed
        };
        if changed {
            self.shared.inbox.push(Event::Reading);
        }
    }

    /// The lines from `first` through `last` that the Machine sent text for, numbered as the
    /// screen's are. `None` while it has sent none, or once the screen shows another epoch.
    pub fn text(&self, first: u64, last: u64) -> Option<TerminalText> {
        let view = self.shared.lock();
        let document = view.text.as_ref()?;
        let place = view.screen.as_ref()?.place;
        let origin = document.origin(place.epoch, place.screen);
        if origin.epoch != place.epoch {
            return None;
        }
        let count = document.len() as u64;
        let start = first.max(origin.first);
        let end = last.min((origin.first + count).checked_sub(1)?);
        let lines = (start..=end)
            .filter_map(|line| {
                let text = document.text(usize::try_from(line - origin.first).ok()?)?;
                Some(TextLine {
                    line,
                    text: text.to_owned(),
                })
            })
            .collect();
        Some(TerminalText {
            epoch: origin.epoch,
            lines,
            cursor: document.cursor().map(|line| origin.first + line as u64),
        })
    }

    pub fn state(&self) -> TerminalState {
        self.shared.lock().state
    }

    /// Whether the Pane's terminal hides what is typed, as at a password prompt, so the platform
    /// takes it as a password, as Desktop takes it with secure input. False without a channel.
    pub fn hidden_input(&self) -> bool {
        self.shared.lock().hidden
    }

    /// The pixels of image `image`, as a screen's `TerminalImage` names it, while a screen shows
    /// it or history keeps it. `None` once neither does.
    pub fn image(&self, image: u64) -> Option<Arc<TerminalPicture>> {
        self.shared.library.picture(image)
    }

    /// Sends a key, typed text or paste while the terminal is live, and says what became of it.
    /// What is not sent goes nowhere, and is never sent later. `claim` is the
    /// `TerminalScreen::claim` of the screen shown as it was typed, `None` with none shown: as
    /// with a touch, it goes nowhere unless the terminal is live in that claim, as the platform
    /// may not yet show the first screen of a claim that replaced it.
    pub fn send(&self, claim: Option<u64>, typed: Arc<Typed>) -> Delivery {
        self.shared.send(claim, &typed)
    }

    /// A pick of files to attach to the Pane, as the picker opens: the files the person picks
    /// paste into the Terminal Session the screen of `claim` shows, however long the platform
    /// takes to hand them over, and upload even once this terminal is gone. `None`, so no picker
    /// opens, unless the terminal is live in `claim`, the `TerminalScreen::claim` of the screen
    /// shown, as a screen left from an earlier claim may show another Session. See `uploads`.
    pub fn pick(&self, claim: Option<u64>) -> Option<Arc<AttachmentPick>> {
        let view = self.shared.lock();
        if view.state != TerminalState::Live
            || claim != Some(view.claim)
            || view.lease_claim != view.claim
        {
            return None;
        }
        let session = view.lease?.session;
        Some(AttachmentPick::new(
            Arc::clone(&self.shared.uploads),
            session,
        ))
    }

    /// What the upload of attached files shows, `None` while it shows nothing.
    pub fn upload(&self) -> Option<UploadStatus> {
        self.shared.uploads.status()
    }

    /// Cancels every upload of attached files, and discards what they sent.
    pub fn cancel_upload(&self) {
        self.shared.uploads.cancel();
    }

    /// Clears a failed upload Try Again cannot start over, and shows the rest, if any.
    pub fn dismiss_upload(&self) {
        self.shared.uploads.dismiss();
    }

    /// Starts the uploads that failed over, from what the Machine already holds.
    pub fn retry_upload(&self) {
        self.shared.uploads.retry();
    }

    /// Starts a fresh shell in a Pane whose Terminal Session ended, or checks an unavailable
    /// directory again and starts the shell there, as Start Session and Try Again do on Desktop.
    /// Otherwise it does nothing: a start is only ever asked for.
    pub fn start(&self) {
        let started = {
            let mut view = self.shared.lock();
            let dormant = matches!(
                view.state,
                TerminalState::Ended { .. } | TerminalState::DirectoryUnavailable
            );
            if dormant {
                view.state = TerminalState::Starting;
            }
            dormant
        };
        if started {
            self.shared.listener.state_changed();
            self.shared.inbox.push(Event::Start);
        }
    }

    /// Claims the Pane again now, rather than at the next try, while the terminal is connecting.
    /// It only looks: it never starts a shell.
    pub fn retry(&self) {
        if self.shared.lock().state == TerminalState::Connecting {
            self.shared.inbox.push(Event::Changed);
        }
    }

    /// A swipe of `rows` for the program that asked for the wheel, positive toward older rows,
    /// with the finger at `column` and `row`, in cells from the grid's top-left, of a touch that
    /// came down on a screen of `claim`, rows that coast on after it included. Like a touch, it
    /// goes nowhere unless the terminal is live in that claim.
    pub fn swipe(&self, claim: u64, rows: i32, phase: SwipePhase, column: f32, row: f32) {
        self.shared
            .inbox
            .push(Event::Swipe(claim, rows, phase, (column, row)));
    }

    /// A touch at `column` and `row`, in cells from the grid's top-left, for the program while it
    /// tracks the mouse: the finger coming down, moving or lifting, as the left button's press,
    /// motion and release, as Desktop's pointer is. A touch pressed while the program did not
    /// track the mouse sends nothing. `claim` is the `TerminalScreen::claim` of the screen the
    /// touch came down on, for each of its phases: a touch goes nowhere unless the terminal is
    /// live in that claim, as a screen left from an earlier one may not be what the Session shows
    /// now.
    pub fn pointer(&self, claim: u64, phase: PointerPhase, column: f32, row: f32) {
        self.shared
            .inbox
            .push(Event::Pointer(claim, phase, (column, row)));
    }

    /// The word under cell `column` of line `line`, or with `clicks` of 3 its logical line, as a
    /// double or triple click selects them on Desktop. `None` where the screen carries no text.
    /// The platform's every new Selection starts here, which ends a copy still waiting for rows
    /// of the one before: it copies nothing, as on Desktop.
    pub fn select(&self, line: u64, column: u16, clicks: u8) -> Option<TerminalSelection> {
        self.shared.inbox.push(Event::Selected);
        let mut view = self.shared.lock();
        let window = view.window.clone()?;
        view.kept = Some(window.clone());
        drop(view);
        window.select(line, column, clicks)
    }

    /// The person starts moving an end of the platform's Selection, as by its handle: a copy still
    /// waiting for rows of it copies nothing, as on Desktop.
    pub fn selection_changed(&self) {
        self.shared.inbox.push(Event::Selected);
    }

    /// `selection`, which the platform holds, as it stands on the latest screen: `None` once its
    /// text changed or its lines went, as when `clear` erases them, or once they are numbered
    /// anew. It may start further on, where the history it covered went. The platform asks with
    /// each screen while it has a Selection, which a touch made through `select`.
    pub fn keep(&self, selection: TerminalSelection) -> Option<TerminalSelection> {
        let mut view = self.shared.lock();
        let window = view.window.clone()?;
        let kept = window.keep(view.kept.as_ref(), selection);
        view.kept = Some(window);
        kept
    }

    /// The web link a tap on cell `column` of line `line` opens, as Open Link does on Desktop: a
    /// program's hyperlink or an address in the text, with all the cells it covers. `None` where
    /// the screen carries no link there.
    pub fn link_at(&self, line: u64, column: u16) -> Option<TerminalLink> {
        let window = self.shared.lock().window.clone()?;
        window.link_at(line, column)
    }

    /// Copies `selection` as Desktop does. What it copied comes to `TerminalListener::copied`,
    /// once the Machine sent any rows of it this device had not cached, or to
    /// `TerminalListener::copy_failed` when some could not be read.
    pub fn copy(&self, selection: TerminalSelection) {
        self.shared.lock().copy = Some(selection);
        self.shared.inbox.push(Event::Copy);
    }

    /// Moves the view to start at line `line` of the screen's `place`, or to follow the screen
    /// from the screen's line on. `serial` numbers the move: the screens after it tell the last
    /// applied. Scrolling makes this device the Active Client. Of moves that come faster than the
    /// worker, only the last is made.
    pub fn scroll(&self, line: u64, serial: u64) {
        self.shared.lock().scroll = Some((line, serial));
        self.shared.inbox.push(Event::Scroll);
    }

    /// A touch on the terminal makes this device the Active Client, so the Session takes its
    /// size, as a click on Desktop does.
    pub fn touched(&self) {
        self.shared.inbox.push(Event::Touched);
    }

    /// The terminal's new size. The Terminal Session takes it while this device is its Pane's
    /// Active Client.
    pub fn resize(&self, size: TerminalSize) {
        let Some(size) = pane_size(size) else {
            return;
        };
        let mut view = self.shared.lock();
        view.size = size;
        view.sync_size();
    }

    pub fn set_style(&self, style: TerminalStyle) {
        let theme = Theme::from(&style);
        let style = theme.presentation.clone();
        let mut view = self.shared.lock();
        view.style = theme;
        view.styles += 1;
        if let Some(channel) = &view.channel
            && let Ok(number) = channel.channel()
        {
            let _ = channel.request(Operation::Style {
                channel: number,
                style,
            });
        }
        drop(view);
        self.shared.inbox.push(Event::Restyled);
    }

    /// Whether the terminal shows. A hidden terminal receives no screens, and its Pane loses
    /// focus, as a window that goes to the background does on Desktop: a program that asked hears
    /// it. One shown again has focus again, and makes this device the Active Client, as bringing a
    /// window forward does. A paste that waited for the person goes as focus leaves.
    pub fn set_visible(&self, visible: bool) {
        let mut view = self.shared.lock();
        let shown = visible && !view.visible;
        let hidden = !visible && view.visible;
        // A paste confirmation holds the channel's focus whatever the terminal's own.
        let focused = view.has_focus() || view.paste.is_some();
        view.visible = visible;
        if shown {
            // A terminal that waited to claim while hidden claims now.
            self.shared.inbox.push(Event::Changed);
        }
        let Some(channel) = view.channel.clone() else {
            return;
        };
        // Focus leaves before the screens stop, and comes back after they start.
        let leaves = hidden && focused;
        if leaves {
            view.focus(&channel, FocusTarget::Unfocused);
        }
        let _ = channel.view(visible, view.frame_rate);
        let returns = shown && view.has_focus();
        if returns {
            view.focus(&channel, FocusTarget::Terminal);
        }
        if shown && let Ok(number) = channel.channel() {
            let _ = channel.request(Operation::Activate { channel: number });
        }
        // The Machine cancels a waiting paste as focus changes.
        let asked = (leaves || returns) && view.paste.take().is_some();
        drop(view);
        if asked && !self.shared.stopped() {
            self.shared.listener.paste_requested();
        }
    }

    /// Whether the terminal, rather than a view over it such as Terminal Find's query or another
    /// window, takes what the person types. Programs reach the clipboard only while it shows and
    /// does, as Clipboard Authority follows Terminal Input Focus on Desktop. While a paste
    /// confirmation holds the Pane's focus, which the dialog asking about it takes from the
    /// terminal, the focus stays the confirmation's, and goes where this says once the paste goes.
    pub fn set_focused(&self, focused: bool) {
        let mut view = self.shared.lock();
        let before = view.has_focus();
        view.focused = focused;
        let after = view.has_focus();
        if after && !before {
            // Staged paths that waited for focus paste now.
            view.upload_held = false;
            self.shared.inbox.push(Event::Paste);
        }
        let Some(channel) = view
            .channel
            .clone()
            .filter(|_| before != after && view.paste.is_none())
        else {
            return;
        };
        let target = if after {
            FocusTarget::Terminal
        } else {
            FocusTarget::Unfocused
        };
        view.focus(&channel, target);
    }

    /// The paste waiting for the person, if any.
    pub fn paste_request(&self) -> Option<PasteRequest> {
        self.shared
            .lock()
            .paste
            .map(|Asked { id, paste, .. }| PasteRequest {
                id,
                lines: paste.line_count,
                bytes: paste.byte_len,
                risky: paste.control_bytes || paste.closing_fence,
            })
    }

    /// Pastes the paste request `id` named, or drops it. A request that is no longer the one
    /// waiting, as one whose channel was lost, is gone already.
    pub fn resolve_paste(&self, id: u64, confirm: bool) {
        let mut view = self.shared.lock();
        if view.paste.is_none_or(|asked| asked.id != id) {
            return;
        }
        let (Some(Asked { paste, expires, .. }), Some(channel)) =
            (view.paste.take(), &view.channel)
        else {
            return;
        };
        let channel = Arc::clone(channel);
        if Instant::now() < expires {
            let resolve = InputEvent::ResolvePaste {
                id: paste.id,
                confirm,
            };
            let at = Instant::now();
            match channel.input(view.focus, vec![resolve.clone()]) {
                Ok(serial) => view.sent(&[resolve], serial, at),
                Err(_) => view.forget_unsent(),
            }
        }
        view.refocus(&channel);
        view.upload_held = false;
        drop(view);
        // Staged paths that waited for the person's answer paste now.
        self.shared.inbox.push(Event::Paste);
    }

    /// Opens Terminal Find on `query`, or changes its query, as Desktop's Find does: matching
    /// letters in either case, through the history this device can hold and the screen. Each
    /// screen after carries what it found. `None` ends Find. Find stays open across a reconnect.
    pub fn find(&self, query: Option<String>) {
        {
            let mut view = self.shared.lock();
            view.finds += 1;
            view.find = query;
        }
        self.shared.inbox.push(Event::Find);
    }

    /// Selects the next or previous match of Terminal Find and moves the view to show it.
    pub fn find_step(&self, step: FindStep) {
        self.shared.inbox.push(Event::FindStep(step));
    }

    /// The text a program copies as the write `TerminalListener::clipboard_write` named `id`, to
    /// put on the pasteboard, while the terminal still may: as long as it shows, has the focus
    /// the program copied under and no paste confirmation holds it, within the time the Machine
    /// gives. `None` once it may not, as the Machine has dropped the write.
    pub fn clipboard_write_text(&self, id: u64) -> Option<String> {
        let mut view = self.shared.lock();
        let write = view.write.as_mut().filter(|write| write.request.id == id)?;
        let text = write.text.take()?;
        let request = write.request;
        if view.current(&request) {
            return Some(text);
        }
        view.write = None;
        None
    }

    /// Answers the write `clipboard_write_text` gave the text of: `written` is whether the
    /// pasteboard took it, as a system may refuse text too large for it. Whether the answer went
    /// to the Machine, which it does only within the write's time.
    pub fn clipboard_written(&self, id: u64, written: bool) -> bool {
        let mut view = self.shared.lock();
        let Some(Write { request, .. }) = view
            .write
            .take_if(|write| write.request.id == id && write.text.is_none())
        else {
            return false;
        };
        let completion = if written {
            effects::Completion::Written
        } else {
            effects::Completion::Denied
        };
        match (view.current(&request), &view.channel) {
            (true, Some(channel)) => channel
                .effect_done(request.generation, request.id, completion)
                .is_ok(),
            _ => false,
        }
    }

    /// What programs may do with this device's clipboard, from their next request on.
    pub fn set_clipboard(&self, access: ClipboardAccess) {
        self.shared.lock().clipboard = access;
    }

    /// Whether the read `TerminalListener::clipboard_read` asked for as `id` may still be
    /// answered, so the platform reads the pasteboard only for one that may: see `clipboard_text`.
    pub fn clipboard_readable(&self, id: u64) -> bool {
        let view = self.shared.lock();
        view.read
            .is_some_and(|read| read.id == id && view.current(&read))
    }

    /// Answers the read `TerminalListener::clipboard_read` asked for as `id` with the pasteboard's
    /// text, empty when it has none, or `None` where the person kept it from this app. A read
    /// whose time ran out, or that the Pane's focus moved past, as to a paste confirmation, goes
    /// unanswered, as the Machine has dropped it. Whether the answer went to the Machine.
    pub fn clipboard_text(&self, id: u64, text: Option<String>) -> bool {
        let mut view = self.shared.lock();
        let Some(read) = view.read.take_if(|read| read.id == id) else {
            return false;
        };
        let (true, Some(channel)) = (view.current(&read), &view.channel) else {
            return false;
        };
        channel
            .effect_done(read.generation, read.id, requests::read_completion(text))
            .is_ok()
    }

    /// Lets the Pane go: its channel is released and nothing more is told. Idempotent.
    pub fn release(&self) {
        self.shared.stop();
    }
}

impl Drop for PaneTerminal {
    fn drop(&mut self) {
        self.shared.stop();
    }
}

/// The Pane a terminal claims: on the Machine of `route`, in the Workspace `attachment` names.
pub(crate) struct Target {
    pub(crate) route: DirectRouteId,
    pub(crate) attachment: Attachment,
    pub(crate) pane: Id,
}

/// The uploads of the Pane on `route`, which go on while no terminal shows it.
pub(crate) fn uploads(
    connections: &DirectConnections,
    route: DirectRouteId,
    pane: Id,
) -> Arc<Uploads> {
    let connections = connections.clone();
    Uploads::new(
        pane,
        Box::new(move |policy| {
            connections.core(&route)?;
            Some(Transfers::new(
                Arc::new(CurrentConnection {
                    connections: connections.clone(),
                    route,
                }),
                policy,
            ))
        }),
    )
}

/// Reaches a Machine through whichever connection it has when a transfer connects. A transfer
/// started on a connection Disconnect and Connect then replaced resumes on the new one, under
/// the same transfer on SpaceTerm Core, so Cancel still discards what it sent.
struct CurrentConnection {
    connections: DirectConnections,
    route: DirectRouteId,
}

impl TransferRoute for CurrentConnection {
    fn connect(&self, deadline: Instant) -> Result<Arc<dyn TransferLink>, CoreError> {
        // While the Machine is not connected the transfer tries again until its window ends.
        // Each try is short, so one through a connection replaced meanwhile gives way to the new.
        let core = self
            .connections
            .core(&self.route)
            .ok_or(CoreError::ServiceUnavailable)?;
        TransferRoute::connect(&core, deadline.min(Instant::now() + CONNECT_TRY))
    }
}

/// How `this` terminal shows its Pane's uploads: its worker pastes their paths, and it tells its
/// listener.
fn shows_uploads(this: &Weak<Shared>, listener: &Arc<dyn TerminalListener>) -> Arc<UploadsShown> {
    let paster = this.clone();
    let listener = Arc::clone(listener);
    Arc::new(UploadsShown {
        ready: Box::new(move || {
            if let Some(shared) = paster.upgrade() {
                shared.inbox.push(Event::Paste);
            }
        }),
        changed: Box::new(move || listener.upload_changed()),
    })
}

/// Opens a live terminal on `target`, which shows the Pane's `uploads`. `revisions` hears of each
/// new Inventory. `display` is the fastest the device's display refreshes, in frames per second.
#[allow(clippy::too_many_arguments)]
pub(crate) fn open(
    connections: DirectConnections,
    uploads: Arc<Uploads>,
    Target {
        route,
        attachment,
        pane,
    }: Target,
    size: TerminalSize,
    style: TerminalStyle,
    display: u32,
    listener: Arc<dyn TerminalListener>,
    revisions: async_channel::Receiver<()>,
) -> Arc<PaneTerminal> {
    let fallback = PaneSize {
        columns: 80,
        rows: 24,
        cell_width: 8,
        cell_height: 16,
    };
    let routes = connections.subscribe();
    let shared = Arc::new_cyclic(|this: &Weak<Shared>| Shared {
        shown: shows_uploads(this, &listener),
        uploads,
        connections,
        route,
        attachment,
        pane,
        listener,
        inbox: Inbox::default(),
        library: Arc::default(),
        stopped: AtomicBool::new(false),
        routes: routes.clone(),
        revisions: revisions.clone(),
        view: Mutex::new(View {
            size: pane_size(size).unwrap_or(fallback),
            style: Theme::from(&style),
            styles: 0,
            frame_rate: frame_rate(display),
            visible: true,
            focused: true,
            focus: 0,
            channel: None,
            lease: None,
            predictor: Predictor::default(),
            link: None,
            sent: None,
            pastes: Vec::new(),
            lease_claim: 0,
            upload_paste: None,
            upload_held: false,
            upload_after: None,
            paste: None,
            asks: 0,
            screen: None,
            state: TerminalState::Connecting,
            claim: 0,
            scroll: None,
            window: None,
            kept: None,
            copy: None,
            find: None,
            finds: 0,
            clipboard: ClipboardAccess::default(),
            read: None,
            write: None,
            reading: false,
            text: None,
            hidden: false,
        }),
    });
    // A change to the Machine's connection or Inventory wakes a terminal waiting for one.
    for changes in [routes, revisions] {
        let woken = Arc::clone(&shared);
        let _ = std::thread::Builder::new()
            .name("libspaceterm terminal changes".to_owned())
            .spawn(move || {
                while changes.recv_blocking().is_ok() {
                    woken.inbox.push(Event::Changed);
                }
            });
    }
    shared.uploads.show_in(Arc::clone(&shared.shown));
    let worker = Arc::clone(&shared);
    let _ = std::thread::Builder::new()
        .name("libspaceterm terminal".to_owned())
        .spawn(move || run(&worker));
    Arc::new(PaneTerminal { shared })
}

struct Shared {
    /// The uploads of files attached to the Pane, which this terminal shows until it stops.
    uploads: Arc<Uploads>,
    shown: Arc<UploadsShown>,
    connections: DirectConnections,
    route: DirectRouteId,
    attachment: Attachment,
    pane: Id,
    listener: Arc<dyn TerminalListener>,
    inbox: Inbox,
    /// The pixels of the images the worker's `Graphics` holds.
    library: Arc<Library>,
    stopped: AtomicBool,
    routes: async_channel::Receiver<()>,
    revisions: async_channel::Receiver<()>,
    view: Mutex<View>,
}

/// What the platform's calls and the worker share.
struct View {
    size: PaneSize,
    style: Theme,
    /// Counts the platform's changes to `style`.
    styles: u64,
    /// The most screens a second the Machine sends: see `frame_rate`.
    frame_rate: u8,
    visible: bool,
    /// See `PaneTerminal::set_focused`.
    focused: bool,
    /// The focus generation of `channel`, which every Input on it carries: one more with each
    /// change of focus, as the Machine takes only a later one and discards input of an earlier one.
    focus: u64,
    /// The claimed channel while the terminal is live. Dropping it releases the Pane.
    channel: Option<Arc<ChannelHandle>>,
    /// The lease `channel` holds the Pane under.
    lease: Option<Lease>,
    /// Predicts what `channel`'s Machine will echo of what is typed, from what goes to it and what
    /// comes back, in the order they do.
    predictor: Predictor,
    /// The connection `channel` is on, which keeps the input it could not send.
    link: Option<CoreLink>,
    /// The size `channel` was last sent.
    sent: Option<PaneSize>,
    /// The pastes `channel` sent that the Machine has not answered: their serial and when.
    pastes: Vec<(u32, Instant)>,
    /// The claim `lease` came with.
    lease_claim: u64,
    /// The serial and focus generation of the staged paths `channel` sent while its Machine has
    /// not answered: see `paste_upload`.
    upload_paste: Option<(u32, u64)>,
    /// The Machine refused staged paths until the focus or a paste confirmation changes.
    upload_held: bool,
    /// The connection could not take staged paths, as its queue was full: they wait until then.
    upload_after: Option<Instant>,
    /// The paste `channel`'s Machine holds for the person to confirm, numbered by `asks`.
    paste: Option<Asked>,
    asks: u64,
    screen: Option<TerminalScreen>,
    state: TerminalState,
    /// The claim whose Session the screens show: the last one a frame came on.
    claim: u64,
    /// The latest scroll the worker has yet to make: the line and its serial.
    scroll: Option<(u64, u64)>,
    /// The rows of `screen`'s lines.
    window: Option<Window>,
    /// The rows the platform's Selection last stood on: see `PaneTerminal::keep`.
    kept: Option<Window>,
    /// The Selection to copy next.
    copy: Option<TerminalSelection>,
    /// The Terminal Find query while Find is open, and the count of the platform's changes to it.
    find: Option<String>,
    finds: u64,
    clipboard: ClipboardAccess,
    /// The pasteboard read the platform has yet to answer.
    read: Option<Pending>,
    /// The program's copy to the pasteboard the platform has yet to answer.
    write: Option<Write>,
    /// Whether assistive technology reads the terminal: see `PaneTerminal::set_reading`.
    reading: bool,
    /// The text the Machine sent last while it does.
    text: Option<Arc<Document>>,
    /// Whether `channel`'s terminal hides what is typed: see `PaneTerminal::hidden_input`.
    hidden: bool,
}

/// A program's request of the pasteboard, raised in focus generation `generation`, which the
/// Machine drops at `deadline`.
#[derive(Clone, Copy)]
struct Pending {
    id: u64,
    generation: u64,
    deadline: Instant,
}

/// A program's copy to the pasteboard, with its text until the platform takes it.
struct Write {
    request: Pending,
    text: Option<String>,
}

/// A paste the Machine holds for the person to confirm.
#[derive(Clone, Copy)]
struct Asked {
    id: u64,
    paste: PasteConfirmation,
    /// When the Machine may have dropped it.
    expires: Instant,
}

impl View {
    /// Sends `size` to the channel unless it has it. A send the connection refuses goes again
    /// with the next.
    fn sync_size(&mut self) {
        let Some(channel) = &self.channel else {
            return;
        };
        if self.sent == Some(self.size) {
            return;
        }
        let channel = Arc::clone(channel);
        let resize = InputEvent::Resize(self.size);
        let at = Instant::now();
        match channel.input(self.focus, vec![resize.clone()]) {
            Ok(serial) => {
                self.sent = Some(self.size);
                self.sent(&[resize], serial, at);
            }
            Err(_) => self.forget_unsent(),
        }
    }

    /// Tells prediction that `events` went to the program as Input `serial`, which began sending
    /// at `at`. A printable key typed at the shell's prompt may show before its echo; anything
    /// else waits for the screen that shows what it did.
    fn sent(&mut self, events: &[InputEvent], serial: u32, at: Instant) {
        let Some(lease) = self.lease else {
            return;
        };
        let generation = self.focus;
        for event in events {
            let input = match event {
                // This device's own focus says nothing of what the program shows, as on Desktop.
                InputEvent::Focus(_) => continue,
                InputEvent::Resize(size) => {
                    let resize = Request::Resize { lease, size: *size };
                    self.predictor.sent(&resize, Some(serial), at);
                    continue;
                }
                InputEvent::Key(key) => InteractiveInput::Key(key.clone()),
                InputEvent::Pointer(pointer) => InteractiveInput::Pointer(*pointer),
                InputEvent::Wheel(wheel) => InteractiveInput::Wheel(*wheel),
                InputEvent::Paste { text, .. } => InteractiveInput::Paste { text: text.clone() },
                InputEvent::ResolvePaste { id, confirm } => InteractiveInput::ResolvePaste {
                    id: *id,
                    confirm: *confirm,
                },
                InputEvent::CopyOrForward { modifiers } => InteractiveInput::CopyOrForward {
                    modifiers: *modifiers,
                },
            };
            let request = Request::Input {
                lease,
                generation,
                input,
            };
            self.predictor.sent(&request, Some(serial), at);
        }
    }

    /// Whether the terminal shows and takes what the person types, so its channel has focus.
    fn has_focus(&self) -> bool {
        self.visible && self.focused
    }

    /// Whether a program's request of the pasteboard may still reach it: the channel holds the
    /// focus the request was raised in, no paste confirmation holds it, and its time is not up.
    fn current(&self, request: &Pending) -> bool {
        self.has_focus()
            && self.focus == request.generation
            && self.paste.is_none()
            && Instant::now() < request.deadline
    }

    /// Moves `channel`'s focus to `target`, in a generation of its own. Whether it was sent.
    fn focus(&mut self, channel: &ChannelHandle, target: FocusTarget) -> bool {
        self.focus += 1;
        // Focus goes first in an Input, which then moves the channel to its generation.
        let sent = channel
            .input(self.focus, vec![InputEvent::Focus(target)])
            .is_ok();
        if !sent {
            self.forget_unsent();
        }
        sent
    }

    /// Gives focus to the paste confirmation the Machine holds as `paste`, as Desktop's dialog
    /// takes it from the terminal: programs lose the clipboard while the person decides. It
    /// stays in the focus generation of the terminal it came from, as the Machine requires.
    fn confirm_paste(&mut self, channel: &ChannelHandle, paste: u64) {
        let target = FocusTarget::PasteConfirmation { id: paste };
        if channel
            .input(self.focus, vec![InputEvent::Focus(target)])
            .is_err()
        {
            self.forget_unsent();
        }
    }

    /// Gives focus back to the terminal once a paste confirmation went, while it has it, or to
    /// nothing while it does not, as when another window took it meanwhile.
    fn refocus(&mut self, channel: &ChannelHandle) {
        let target = if self.has_focus() {
            FocusTarget::Terminal
        } else {
            FocusTarget::Unfocused
        };
        self.focus(channel, target);
    }

    /// Drops the input the connection could not send: it is never sent later.
    fn forget_unsent(&self) {
        if let (Some(link), Some(channel)) = (&self.link, &self.channel)
            && let Ok(number) = channel.channel()
        {
            let _ = link.take_unsent_input(number);
        }
    }
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, View> {
        self.view.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Sends `typed`, as `PaneTerminal::send` does.
    fn send(&self, claim: Option<u64>, typed: &Typed) -> Delivery {
        let mut view = self.lock();
        if view.state != TerminalState::Live || claim != Some(view.claim) {
            return Delivery::Unsent;
        }
        let Some(channel) = view.channel.clone() else {
            return Delivery::Unsent;
        };
        if let Wire::Paste(text) = typed.wire()
            && text.len() > limits::MAX_PASTE_BYTES
        {
            return Delivery::TooLarge {
                limit: limits::MAX_PASTE_BYTES as u32,
            };
        }
        // Typing makes this device the Active Client, which the Session then takes the size of.
        view.sync_size();
        let focus = view.focus;
        let sent = match typed.wire() {
            // Once a batch is refused the rest stay, so no key goes after one that did not.
            Wire::Keys(keys) => keys.chunks(limits::MAX_INPUT_EVENTS).all(|batch| {
                let events: Vec<_> = batch.iter().cloned().map(InputEvent::Key).collect();
                let at = Instant::now();
                let sent = channel.input(focus, events.clone());
                if let Ok(serial) = sent {
                    view.sent(&events, serial, at);
                }
                sent.is_ok()
            }),
            Wire::Paste(text) if text.is_empty() => true,
            Wire::Paste(text) => {
                let at = Instant::now();
                let pasted = channel.paste(focus, &text);
                if let Ok(serial) = pasted {
                    view.pastes.push((serial, at));
                    view.sent(&[InputEvent::Paste { text, last: true }], serial, at);
                }
                pasted.is_ok()
            }
        };
        if !sent {
            // A send the connection refuses is lost, as typing into a frozen screen is, and the
            // connection with it, as on Desktop: the screen freezes until the Pane is claimed
            // again.
            view.forget_unsent();
            drop(view);
            self.set_state(TerminalState::Connecting);
            self.inbox.push(Event::Refused);
            return Delivery::Unsent;
        }
        drop(view);
        // Typing returns the view to the screen, as in a local terminal.
        self.inbox.push(Event::Follow);
        Delivery::Sent
    }

    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }

    fn stop(&self) {
        if !self.stopped.swap(true, Ordering::AcqRel) {
            // Under the view's lock, so it falls between the worker's sends, never while it
            // decides one: a paste it took and then could not send stays in the Pane's queue.
            {
                let _view = self.lock();
                self.uploads.leave(&self.shown);
            }
            self.connections.close_subscription(&self.routes);
            self.revisions.close();
            self.inbox.push(Event::Stop);
        }
    }

    /// Moves to `state`, dropping the screen when the Pane has none, and tells the listener.
    fn set_state(&self, state: TerminalState) {
        let (changed, cleared) = {
            let mut view = self.lock();
            let changed = view.state != state;
            view.state = state;
            let clears = !matches!(state, TerminalState::Connecting | TerminalState::Live);
            let cleared = clears && view.screen.take().is_some();
            (changed, cleared)
        };
        if self.stopped() {
            return;
        }
        if changed {
            self.listener.state_changed();
        }
        if cleared {
            self.listener.screen_changed();
        }
    }

    /// Drops the channel, so the Machine frees the Pane's binding, with the input the connection
    /// kept for it. A paste that waited for the person goes with it, and so does the text the
    /// channel sent: the next claim's lines may count in the same epoch as another Session's.
    fn retire(&self) {
        let (link, number, asked, hidden) = {
            let mut view = self.lock();
            let number = view
                .channel
                .as_ref()
                .and_then(|channel| channel.channel().ok());
            view.channel = None;
            view.lease = None;
            view.predictor = Predictor::default();
            view.sent = None;
            view.pastes.clear();
            // A paste of staged paths the Machine did not answer went with the channel, as on
            // Desktop: it may have been written, and pasting it again could double it.
            if view.upload_paste.take().is_some() {
                self.uploads.pasted(&self.shown, true);
            }
            view.upload_held = false;
            view.upload_after = None;
            view.read = None;
            view.write = None;
            view.text = None;
            let hidden = std::mem::take(&mut view.hidden);
            (
                view.link.take(),
                number,
                view.paste.take().is_some(),
                hidden,
            )
        };
        if let (Some(link), Some(number)) = (link, number) {
            let _ = link.take_unsent_input(number);
            let _ = link.take_unconfirmed_input(number);
        }
        if asked && !self.stopped() {
            self.listener.paste_requested();
        }
        if hidden && !self.stopped() {
            self.listener.state_changed();
        }
    }

    fn live_link(&self) -> Option<CoreLink> {
        self.connections.core(&self.route)?.work().live_link()
    }
}

/// What the Machine answered to a page of history.
enum Answer {
    Page(Page),
    Refused,
    /// The connection ended before the answer came.
    Lost,
}

/// Events for the worker: its channel's, the platform's, a change to the connections, or the end.
enum Event {
    /// An event of the channel of claim `claim`.
    Channel(u64, ChannelEvent),
    /// The answer to a page of history claim `claim` asked for.
    Page(u64, PageRequest, Answer),
    /// The answer to a chunk of an image claim `claim` asked for.
    Chunk(
        u64,
        ChunkRequest,
        Option<Result<images::Chunk, images::Error>>,
    ),
    /// A gesture made on a screen of the claim it names.
    Swipe(u64, i32, SwipePhase, (f32, f32)),
    Pointer(u64, PointerPhase, (f32, f32)),
    /// The platform moved the view: see `View::scroll`.
    Scroll,
    /// The platform copies: see `View::copy`.
    Copy,
    /// The person changed the platform's Selection: see `PaneTerminal::selection_changed`.
    Selected,
    /// Terminal Find's query changed: see `View::find`.
    Find,
    FindStep(FindStep),
    Touched,
    /// Something was typed: the view returns to the screen.
    Follow,
    /// The theme changed: the screen draws again in it.
    Restyled,
    /// A Machine's connection or Inventory changed, or the person asked to claim again now.
    Changed,
    /// The person asked for a fresh shell: see `PaneTerminal::start`.
    Start,
    /// The connection refused what was typed: see `PaneTerminal::send`.
    Refused,
    /// Staged paths may paste now: see `paste_upload`.
    Paste,
    /// Assistive technology started or stopped reading the terminal.
    Reading,
    Stop,
}

#[derive(Default)]
struct Inbox {
    events: Mutex<VecDeque<Event>>,
    ready: Condvar,
}

impl Inbox {
    fn push(&self, event: Event) {
        self.events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push_back(event);
        self.ready.notify_all();
    }

    /// The next event, or `None` once `wait` passes.
    fn next(&self, wait: Duration) -> Option<Event> {
        let deadline = Instant::now() + wait;
        let mut events = self.events.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(event) = events.pop_front() {
                return Some(event);
            }
            let remaining = deadline.checked_duration_since(Instant::now())?;
            events = self
                .ready
                .wait_timeout(events, remaining)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
    }
}

/// Forwards one claim's channel events to the worker, marked with the claim. The connection
/// holds it while the channel lasts, so it does not keep the terminal.
struct Sink {
    shared: Weak<Shared>,
    claim: u64,
}

impl ChannelSink for Sink {
    fn deliver(&self, event: ChannelEvent) {
        if let Some(shared) = self.shared.upgrade() {
            shared.inbox.push(Event::Channel(self.claim, event));
        }
    }
}

/// What a claim came to.
enum Claimed {
    /// The lease it attached under, the size the claim gave the Machine, and the count of the
    /// style it gave.
    Attached(ChannelHandle, Lease, PaneSize, u64),
    /// The Pane has no running shell.
    Restored(Box<Restored>),
    /// The Machine refused to start the shell, as the Pane's directory is unavailable.
    Unavailable,
    Gone,
    /// No answer, or the connection ended.
    Unanswered,
}

/// What ended a live channel.
enum Release {
    /// The connection ended or the Session changed: claim again.
    Reclaim,
    /// The Machine refused input as it is about to restart: claim again once it may have.
    Refused,
    /// The Pane closed, or the terminal stopped.
    Done,
}

fn run(shared: &Arc<Shared>) {
    claim_until_done(shared);
    shared.retire();
    shared.library.clear();
}

fn claim_until_done(shared: &Arc<Shared>) {
    let mut claims = 0;
    // Kept across claims, so a reconnect to the same Session keeps the history read.
    let mut reading = Reading::default();
    // Kept across claims only to draw the screen left while the next claim comes.
    let mut graphics = Graphics::new(Arc::clone(&shared.library));
    let mut intent = Intent::Open;
    while !shared.stopped() {
        // A claim makes this device the Active Client, which a hidden terminal must not become:
        // the Session would take its size while another client is in use.
        if !shared.lock().visible {
            wait(shared, None);
            continue;
        }
        let Some(link) = shared.live_link() else {
            shared.set_state(TerminalState::Connecting);
            // A start asked for goes with the connection it was asked on.
            if intent == Intent::Start {
                intent = Intent::Look;
            }
            wait(shared, None);
            continue;
        };
        claims += 1;
        let mut claimed = claim(shared, &link, claims, intent.select());
        // Selecting starts no shell, so a start goes as a claim of its own once the Machine has
        // said the Pane has none and why.
        if let Claimed::Restored(restored) = &claimed
            && let Dormant::Start(start) = dormant(restored, intent)
        {
            claims += 1;
            claimed = claim(shared, &link, claims, start);
        }
        match claimed {
            // A terminal released while it claimed drops the channel it got.
            Claimed::Attached(..) if shared.stopped() => return,
            Claimed::Attached(channel, lease, size, styles) => {
                shared.uploads.found(&shared.shown, Some(lease.session));
                reading.attach(lease.session);
                // A move the platform made while no channel was there applies now, so the screens
                // tell it was made: within the same Session's history, or nowhere in another's.
                let scroll = shared.lock().scroll.take();
                if let Some((line, serial)) = scroll {
                    reading.scroll(line, serial);
                }
                // Image keys mean something only within the lease that named them.
                graphics.clear();
                let claimed = (lease, size, styles);
                let release = live(
                    shared,
                    &link,
                    channel,
                    claims,
                    claimed,
                    &mut reading,
                    &mut graphics,
                );
                // A channel that ended releases its binding before the next claim takes one, and
                // its predictions go with it: the screen left shows only what the Machine sent.
                shared.retire();
                copied(shared, reading.disconnect());
                if reading.predict(None) {
                    show(shared, &mut reading, &graphics);
                }
                if let Release::Done = release {
                    return;
                }
                intent = Intent::Open;
                // Typing waits for the next claim's own screen: that claim may find a Session
                // another client started meanwhile, which the screen left does not show.
                shared.set_state(TerminalState::Connecting);
                if let Release::Refused = release {
                    if !shared.stopped() {
                        shared.listener.unsent();
                    }
                    // The Machine goes away soon; a claim before then would only be refused again.
                    wait(shared, Some(RETRY));
                }
            }
            Claimed::Restored(restored) => {
                graphics.clear();
                shared.uploads.found(&shared.shown, None);
                shared.set_state(shown(&restored));
                // Another client may start the Session, which a new Inventory shows.
                intent = wait(shared, None).intent();
            }
            Claimed::Unavailable => {
                graphics.clear();
                shared.uploads.found(&shared.shown, None);
                shared.set_state(TerminalState::DirectoryUnavailable);
                intent = wait(shared, None).intent();
            }
            Claimed::Gone => {
                graphics.clear();
                shared.set_state(TerminalState::Closed);
                return;
            }
            // A start that got no answer may have run, so the next claim only looks.
            Claimed::Unanswered => {
                shared.set_state(TerminalState::Connecting);
                if intent == Intent::Start {
                    intent = Intent::Look;
                }
                wait(shared, Some(RETRY));
            }
        }
    }
}

/// What a claim may start.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Intent {
    /// The person opened the Pane, or it was live: selecting it makes this device its Active
    /// Client, and a Pane the Machine restored after it restarted starts, as on first use.
    Open,
    /// The terminal looks again at a Pane it showed with no shell, as after the connection or the
    /// Inventory changed. It starts nothing, so it only observes: on the Machine an explicit
    /// selection starts the shell of a Pane whose directory came back.
    Look,
    /// The person asked for a fresh shell: Start Session or Try Again.
    Start,
}

impl Intent {
    fn select(self) -> AttachmentClaim {
        AttachmentClaim::Select {
            explicit: self != Self::Look,
        }
    }
}

/// What the terminal does with a Pane the Machine found with no running shell.
enum Dormant {
    /// Claims it again with this, which starts a shell.
    Start(AttachmentClaim),
    /// Shows that it has none, and waits for the person or another client.
    Wait,
}

/// Starts the shell of a Pane the Machine restored after it restarted, as on first use. One that
/// ended in this run of the Machine, or whose directory is unavailable, starts only when asked,
/// and one the terminal already showed with no shell starts only then too.
fn dormant(restored: &Restored, intent: Intent) -> Dormant {
    let start = AttachmentClaim::Start {
        core: restored.core,
    };
    let asked = intent == Intent::Start;
    if intent == Intent::Look {
        return Dormant::Wait;
    }
    if restored.directory_unavailable {
        return match (&restored.recovery, asked) {
            // Try Again checks the same directory: it chooses no other.
            (Some(target), true) => Dormant::Start(AttachmentClaim::Repair {
                target: target.clone(),
                replacement: None,
            }),
            (None, true) => Dormant::Start(start),
            (_, false) => Dormant::Wait,
        };
    }
    if restored.session_ended.is_none() || asked {
        Dormant::Start(start)
    } else {
        Dormant::Wait
    }
}

/// What a Pane with no running shell shows, as the claim that found it says. A start that came
/// back with no shell shows it ended, with no cause the Machine did not give.
fn shown(restored: &Restored) -> TerminalState {
    if restored.directory_unavailable {
        TerminalState::DirectoryUnavailable
    } else {
        TerminalState::Ended {
            cause: restored.session_ended.map(SessionEnded::from),
        }
    }
}

/// What ended a `wait`.
#[derive(PartialEq, Eq)]
enum Woken {
    /// The connections changed, the time passed, or the terminal stopped.
    Changed,
    /// The person asked for a fresh shell.
    Start,
}

impl Woken {
    /// What the next claim of a Pane shown with no shell may start.
    fn intent(self) -> Intent {
        match self {
            Self::Changed => Intent::Look,
            Self::Start => Intent::Start,
        }
    }
}

/// Waits for the connections to change, for a start, for `limit` when given, or for the end.
/// Channel events of an earlier claim are dropped.
fn wait(shared: &Shared, limit: Option<Duration>) -> Woken {
    let deadline = limit.map(|limit| Instant::now() + limit);
    loop {
        let wait = deadline.map_or(Duration::from_secs(3600), |deadline| {
            deadline.saturating_duration_since(Instant::now())
        });
        match shared.inbox.next(wait) {
            Some(Event::Start) => return Woken::Start,
            Some(Event::Changed | Event::Stop) => return Woken::Changed,
            Some(_) => {}
            None if deadline.is_some() => return Woken::Changed,
            None => {}
        }
    }
}

fn claim(shared: &Arc<Shared>, link: &CoreLink, number: u64, claim: AttachmentClaim) -> Claimed {
    let sink = Arc::new(Sink {
        shared: Arc::downgrade(shared),
        claim: number,
    });
    let Ok(channel) = link.open_channel(sink) else {
        return Claimed::Unanswered;
    };
    let (size, style, styles) = {
        let view = shared.lock();
        (view.size, view.style.presentation.clone(), view.styles)
    };
    // Submitted under the fence, and only while the terminal is not released: a terminal
    // released before its claim went cannot take the Pane from the one opened after it.
    let fence = CLAIMS.lock().unwrap_or_else(|e| e.into_inner());
    if shared.stopped() {
        return Claimed::Unanswered;
    }
    let Ok(reply) = channel.claim(shared.attachment, shared.pane, claim, size, Some(style)) else {
        return Claimed::Unanswered;
    };
    drop(fence);
    match reply.wait_for(CLAIM_WAIT) {
        Some(Ok(ReplyBody::Claim(ClaimReply::Attached { lease }))) => {
            Claimed::Attached(channel, lease, size, styles)
        }
        Some(Ok(ReplyBody::Claim(ClaimReply::Restored(restored)))) => Claimed::Restored(restored),
        Some(Err(RequestError::Refused(Refusal::Missing))) => Claimed::Gone,
        Some(Err(RequestError::Refused(Refusal::DirectoryUnavailable))) => Claimed::Unavailable,
        _ => Claimed::Unanswered,
    }
}

/// Shows the claimed channel's screens until it ends. `claimed` is the lease, and the size and the
/// count of the style the claim gave the Machine; the platform may have changed either since.
fn live(
    shared: &Arc<Shared>,
    link: &CoreLink,
    channel: ChannelHandle,
    claim: u64,
    claimed: (Lease, PaneSize, u64),
    reading: &mut Reading,
    graphics: &mut Graphics,
) -> Release {
    let (lease, size, styles) = claimed;
    let channel = Arc::new(channel);
    {
        // Under the lock, so no change from the platform falls between what the channel was told
        // and the channel being there to tell.
        let mut view = shared.lock();
        // There before anything is sent, so a send that fails leaves its input for `retire`.
        view.channel = Some(Arc::clone(&channel));
        view.link = Some(link.clone());
        view.lease = Some(lease);
        view.lease_claim = claim;
        // Focus comes first: input outside the channel's focus generation is discarded.
        let target = if view.has_focus() {
            FocusTarget::Terminal
        } else {
            FocusTarget::Unfocused
        };
        if channel.view(view.visible, view.frame_rate).is_err() || !view.focus(&channel, target) {
            return Release::Reclaim;
        }
        if view.styles != styles
            && let Ok(number) = channel.channel()
        {
            let _ = channel.request(Operation::Style {
                channel: number,
                style: view.style.presentation.clone(),
            });
        }
        view.sent = Some(size);
        view.sync_size();
        // A query set while the channel was away applies now.
        reading.find(view.finds, view.find.clone());
    }
    ask_pages(shared, &channel, claim, reading);
    let mut decoder: ScreenDecoder<Hyperlink> = ScreenDecoder::new();
    let mut policy = Effects::default();
    let mut semantics = Semantics::default();
    demand(shared, &channel, &mut semantics);
    let mut activated: Option<Instant> = None;
    // Scrolling through history and touches stay on this device, so they tell the Machine
    // themselves, at most once a second.
    let mut activate = || {
        if activated.is_some_and(|at| at.elapsed() < ACTIVATE_EVERY) {
            return;
        }
        activated = Some(Instant::now());
        if let Ok(number) = channel.channel() {
            let _ = channel.request(Operation::Activate { channel: number });
        }
    };
    loop {
        let again = paste_upload(shared, &channel);
        // A prediction whose echo is overdue goes, and a change shows without waiting for a frame.
        let (overlay, due) = {
            let mut view = shared.lock();
            view.predictor.expire(Instant::now());
            (view.predictor.overlay(), view.predictor.deadline())
        };
        if reading.predict(overlay) {
            show(shared, reading, graphics);
        }
        let expires = [expire_paste(shared), due, again]
            .into_iter()
            .flatten()
            .min();
        let wait = expires.map_or(Duration::from_secs(3600), |expires| {
            expires.saturating_duration_since(Instant::now())
        });
        let event = match shared.inbox.next(wait) {
            Some(Event::Channel(number, event)) if number == claim => event,
            Some(Event::Stop) => return Release::Done,
            Some(Event::Chunk(number, request, answer)) => {
                if number == claim {
                    if graphics.chunk(request, answer) {
                        show(shared, reading, graphics);
                    }
                    ask_chunks(shared, link, &channel, claim, graphics);
                }
                continue;
            }
            Some(Event::Page(number, request, answer)) => {
                if number == claim {
                    // A page the connection lost is no refusal: the next connection asks again.
                    if let Answer::Lost = answer {
                        copied(shared, reading.disconnect());
                    }
                    let page = match answer {
                        Answer::Page(page) => Some(page),
                        Answer::Refused | Answer::Lost => None,
                    };
                    let copy = reading.page(request, page);
                    show(shared, reading, graphics);
                    ask_pages(shared, &channel, claim, reading);
                    copied(shared, copy);
                }
                continue;
            }
            // A gesture made on a screen of another claim, as one left while the terminal
            // reconnected, is for a Session this channel's may not be: it goes nowhere, as typing
            // does until the channel's own screen.
            Some(Event::Swipe(on, ..) | Event::Pointer(on, ..))
                if on != claim || shared.lock().state != TerminalState::Live =>
            {
                continue;
            }
            Some(Event::Swipe(_, rows, phase, at)) => {
                match reading.swipe(rows, phase, at) {
                    Some(wheel) => input(shared, &channel, InputEvent::Wheel(wheel)),
                    None => activate(),
                }
                continue;
            }
            Some(Event::Pointer(_, phase, at)) => {
                if let Some(pointer) = reading.pointer(phase, at) {
                    input(shared, &channel, InputEvent::Pointer(pointer));
                }
                continue;
            }
            Some(Event::Scroll) => {
                activate();
                let scroll = shared.lock().scroll.take();
                if let Some((line, serial)) = scroll {
                    // Shown even where the view stays, so the platform learns its move was made.
                    reading.scroll(line, serial);
                    show(shared, reading, graphics);
                    ask_pages(shared, &channel, claim, reading);
                }
                continue;
            }
            Some(Event::Copy) => {
                let selection = shared.lock().copy.take();
                if let Some(selection) = selection {
                    let copy = reading.copy(selection);
                    if copy.is_none() {
                        ask_pages(shared, &channel, claim, reading);
                    }
                    copied(shared, copy);
                }
                continue;
            }
            Some(Event::Selected) => {
                reading.selected();
                continue;
            }
            Some(Event::Touched) => {
                activate();
                continue;
            }
            Some(Event::Find) => {
                let (number, query) = {
                    let view = shared.lock();
                    (view.finds, view.find.clone())
                };
                reading.find(number, query);
                show(shared, reading, graphics);
                ask_pages(shared, &channel, claim, reading);
                continue;
            }
            Some(Event::FindStep(step)) => {
                if reading.find_step(step) {
                    show(shared, reading, graphics);
                    ask_pages(shared, &channel, claim, reading);
                }
                continue;
            }
            Some(Event::Follow) => {
                if reading.follow() {
                    show(shared, reading, graphics);
                }
                continue;
            }
            Some(Event::Restyled) => {
                show(shared, reading, graphics);
                continue;
            }
            Some(Event::Reading) => {
                demand(shared, &channel, &mut semantics);
                continue;
            }
            // A connection that ended without telling the channel, as one the system cut while
            // the app was in the background, is claimed again on the next.
            Some(Event::Changed) => {
                if matches!(link.health(), Health::Closed(_)) {
                    shared.set_state(TerminalState::Connecting);
                    return Release::Reclaim;
                }
                continue;
            }
            Some(Event::Refused) => return Release::Reclaim,
            Some(Event::Start | Event::Paste | Event::Channel(..)) | None => continue,
        };
        match event {
            ChannelEvent::Frame(frame) => {
                let number = frame.frame;
                // The Machine builds its next frame on the one acknowledged, and sends none until
                // then. A frame that does not apply, or an acknowledgement the connection cannot
                // take, ends the channel, and the next claim starts from a whole screen.
                let Ok(decoded) =
                    decoder.apply(frame.frame, frame.base, frame.update, links::resolve)
                else {
                    return Release::Reclaim;
                };
                if channel.acknowledge(number).is_err() {
                    return Release::Reclaim;
                }
                let manifest = decoded
                    .graphics
                    .as_ref()
                    .and_then(|manifest| manifest.as_ref().ok());
                graphics.frame(
                    manifest,
                    decoded.history,
                    decoded.geometry,
                    decoded.modes.alternate_screen,
                );
                let screen = reading.frame(decoded);
                // The screens from here on show this claim's Session.
                shared.lock().claim = claim;
                // Each frame confirms the predictions it echoes and drops the rest it proves wrong.
                let overlay = {
                    let mut view = shared.lock();
                    view.predictor.frame(&screen, frame.input, Instant::now());
                    view.predictor.overlay()
                };
                reading.predict(overlay);
                // A frame may take rows a copy waits for out of the history. The copy settles
                // before the next pages are asked for, which then follow where it stands.
                let copy = reading.copied();
                show(shared, reading, graphics);
                ask_pages(shared, &channel, claim, reading);
                ask_chunks(shared, link, &channel, claim, graphics);
                copied(shared, copy);
                // Typing waits for the channel's own screen: the last one may be of a Session the
                // Machine has since replaced, as after it restarted.
                shared.set_state(TerminalState::Live);
            }
            ChannelEvent::Pane(PaneEvent::Ended) => {
                shared.set_state(TerminalState::Closed);
                return Release::Done;
            }
            // A new claim says why the Session ended, and starts nothing.
            ChannelEvent::Pane(event) if event.last() => return Release::Reclaim,
            ChannelEvent::Pane(PaneEvent::Effect(request)) => {
                effect(shared, &channel, &mut policy, &request);
            }
            // Predictions follow the shell's line editor, and none waits for input that never
            // reaches the program. The Machine sends the line state before the first screen, so
            // a password prompt is known before typing goes anywhere.
            ChannelEvent::Pane(PaneEvent::Line(line)) => {
                let changed = {
                    let mut view = shared.lock();
                    view.predictor.line(line);
                    let hidden = line.mode.hidden_input();
                    std::mem::replace(&mut view.hidden, hidden) != hidden
                };
                if changed && !shared.stopped() {
                    shared.listener.state_changed();
                }
            }
            ChannelEvent::Pane(PaneEvent::Input {
                serial,
                outcome: InputOutcome::Discarded(refusal),
            }) => {
                let mut view = shared.lock();
                view.predictor.discarded(serial);
                if let Some((_, generation)) =
                    view.upload_paste.take_if(|(sent, _)| *sent == serial)
                {
                    sent_paste(&mut view, serial);
                    // Refused for its focus generation, so nothing was written: it goes again.
                    // `Failed` may also mean the Machine's terminal was slow to answer and may
                    // write it yet, so it counts as written, as on Desktop.
                    if refusal == Refusal::Stale {
                        stale_upload(&mut view, &channel, generation);
                    }
                    shared
                        .uploads
                        .pasted(&shared.shown, refusal != Refusal::Stale);
                }
            }
            // Input the Machine refused as it restarts is lost, as Desktop never replays it. Typing
            // stops at once, and the person learns what was lost, rather than it seeming sent.
            ChannelEvent::Pane(PaneEvent::InputRestarting { serial, .. }) => {
                let mut view = shared.lock();
                view.predictor.discarded(serial);
                // Staged paths it refused wait for the Machine to be back.
                if view
                    .upload_paste
                    .take_if(|(sent, _)| *sent == serial)
                    .is_some()
                {
                    sent_paste(&mut view, serial);
                    shared.uploads.pasted(&shared.shown, false);
                }
                return Release::Refused;
            }
            // A paste that could run commands waits for the person.
            ChannelEvent::Pane(PaneEvent::Input {
                serial,
                outcome: InputOutcome::Paste(outcome),
            }) => {
                {
                    let mut view = shared.lock();
                    // Staged paths it took, holds for the person, or refused for good are done.
                    // Ones it refused for now, writing nothing, wait for the focus or the
                    // confirmation to change, or go again with the new focus, as on Desktop.
                    if let Some((_, generation)) =
                        view.upload_paste.take_if(|(sent, _)| *sent == serial)
                    {
                        if outcome == PasteOutcome::Stale {
                            stale_upload(&mut view, &channel, generation);
                        }
                        let held = matches!(
                            outcome,
                            PasteOutcome::Rejected(
                                PasteRejection::ConfirmationPending
                                    | PasteRejection::TerminalUnfocused
                            )
                        );
                        view.upload_held = held;
                        let taken = !held && outcome != PasteOutcome::Stale;
                        shared.uploads.pasted(&shared.shown, taken);
                    }
                }
                let PasteOutcome::ConfirmationRequired(paste) = outcome else {
                    sent_paste(&mut shared.lock(), serial);
                    continue;
                };
                {
                    let mut view = shared.lock();
                    let sent = sent_paste(&mut view, serial).unwrap_or_else(Instant::now);
                    view.asks += 1;
                    view.paste = Some(Asked {
                        id: view.asks,
                        paste,
                        expires: sent + PASTE_ANSWERABLE,
                    });
                    view.confirm_paste(&channel, paste.id);
                }
                if !shared.stopped() {
                    shared.listener.paste_requested();
                }
            }
            ChannelEvent::Accessibility(update) => match semantics.receive(*update) {
                Ok(Some(applied)) => {
                    // The Machine sends the next revision once this one is acknowledged.
                    if channel
                        .acknowledge_accessibility(applied.generation, applied.revision)
                        .is_err()
                    {
                        return Release::Reclaim;
                    }
                    published(shared, applied.previous.as_deref(), applied.document);
                }
                Ok(None) => {}
                // A broken exchange starts again from a whole document.
                Err(_) => {
                    semantics.follow(false);
                    demand(shared, &channel, &mut semantics);
                }
            },
            ChannelEvent::Pane(_) => {}
            ChannelEvent::Closed(_) => {
                shared.set_state(TerminalState::Connecting);
                return Release::Reclaim;
            }
        }
    }
}

/// Starts or ends the channel's demand for the terminal's text to match whether assistive
/// technology reads it. Ending it drops the text, so nothing reads a stale one.
fn demand(shared: &Shared, channel: &ChannelHandle, semantics: &mut Semantics) {
    let reading = shared.lock().reading;
    let Some(demand) = semantics.follow(reading) else {
        return;
    };
    if let Ok(number) = channel.channel() {
        let _ = channel.request(Operation::AccessibilityDemand {
            channel: number,
            demand,
        });
    }
}

/// Keeps `document`, the text the Machine sent, for the platform, and tells it what a program
/// wrote since `previous`.
fn published(shared: &Shared, previous: Option<&Document>, document: Arc<Document>) {
    let announcement = {
        let mut view = shared.lock();
        if !view.reading {
            return;
        }
        let place = view.screen.as_ref().map(|screen| screen.place);
        let announcement = previous.zip(place).and_then(|(previous, place)| {
            document.output_since(
                document.origin(place.epoch, place.screen),
                previous,
                previous.origin(place.epoch, place.screen),
            )
        });
        view.text = Some(document);
        announcement
    };
    if !shared.stopped() {
        shared.listener.text_changed(announcement);
    }
}

/// Pastes the Pane's next staged paths, once the terminal is live with focus, no paste waits for
/// the person, and the Machine answered the last: the Pane hands out one paste at a time, so they
/// paste in turn. Returns when the connection may take them, if it could not.
fn paste_upload(shared: &Shared, channel: &ChannelHandle) -> Option<Instant> {
    let mut view = shared.lock();
    let now = Instant::now();
    if let Some(after) = view.upload_after.filter(|after| now < *after) {
        return Some(after);
    }
    view.upload_after = None;
    if view.state != TerminalState::Live
        || !view.has_focus()
        || view.paste.is_some()
        || view.upload_paste.is_some()
        || view.upload_held
    {
        return None;
    }
    let session = view.lease.map(|lease| lease.session)?;
    // Sent while the paste is held, so Cancel cannot take it back between the two.
    let (sent, text) = shared.uploads.take_paste(&shared.shown, session, |text| {
        view.sync_size();
        (channel.paste(view.focus, text), text.to_owned())
    })?;
    match sent {
        Ok(serial) => {
            view.pastes.push((serial, now));
            view.sent(&[InputEvent::Paste { text, last: true }], serial, now);
            view.upload_paste = Some((serial, view.focus));
            drop(view);
            shared.inbox.push(Event::Follow);
            None
        }
        // Its queue is full, or the connection is ending, which claims again: the paths wait.
        Err(_) => {
            view.forget_unsent();
            shared.uploads.pasted(&shared.shown, false);
            let after = now + PASTE_AGAIN_AFTER;
            view.upload_after = Some(after);
            Some(after)
        }
    }
}

/// Staged paths the Machine refused for their focus generation go again with the current one.
/// Refused in the current one, the Machine never took it, as when the connection could not send
/// the focus: it is sent again, and the paths wait a moment, so they do not go round with it.
fn stale_upload(view: &mut View, channel: &ChannelHandle, generation: u64) {
    if generation != view.focus {
        return;
    }
    if view.paste.is_none() {
        view.refocus(channel);
    }
    view.upload_after = Some(Instant::now() + PASTE_AGAIN_AFTER);
}

/// Sends `event` to the program in the channel's focus. One the connection refuses is lost.
fn input(shared: &Shared, channel: &ChannelHandle, event: InputEvent) {
    let mut view = shared.lock();
    let at = Instant::now();
    match channel.input(view.focus, vec![event.clone()]) {
        Ok(serial) => view.sent(&[event], serial, at),
        Err(_) => view.forget_unsent(),
    }
}

/// Draws the view of `reading` in the current theme, with the images on its lines, and tells
/// the platform.
fn show(shared: &Shared, reading: &mut Reading, graphics: &Graphics) {
    let theme = shared.lock().style.clone();
    let Some((mut screen, window)) = reading.present(&theme) else {
        return;
    };
    let last = screen.first + (screen.lines.len() as u64).saturating_sub(1);
    screen.images = graphics.placements(screen.first, last);
    {
        let mut view = shared.lock();
        screen.claim = view.claim;
        view.screen = Some(screen);
        view.window = Some(window);
    }
    if !shared.stopped() {
        shared.listener.screen_changed();
    }
}

/// Gives the platform what a copy came to, if it came to anything.
fn copied(shared: &Shared, copy: Option<Copied>) {
    if shared.stopped() {
        return;
    }
    match copy {
        Some(Copied::Text(copy)) => {
            let html = copy.html.as_deref().map(str::to_owned);
            shared.listener.copied(copy.plain_text.to_string(), html);
        }
        Some(Copied::Failed) => shared.listener.copy_failed(),
        None => {}
    }
}

/// Asks the Machine for the pages of history the view needs. Each answer comes back to the
/// worker as `Event::Page`.
fn ask_pages(shared: &Arc<Shared>, channel: &ChannelHandle, claim: u64, reading: &mut Reading) {
    let requests = reading.requests();
    if requests.is_empty() {
        return;
    }
    let Ok(number) = channel.channel() else {
        return reading.unsent(&requests);
    };
    let mut unsent = Vec::new();
    for request in requests {
        let operation = Operation::ScrollbackPage {
            channel: number,
            epoch: request.epoch,
            start: request.start,
            rows: request.rows,
        };
        let Ok(reply) = channel.request(operation) else {
            unsent.push(request);
            continue;
        };
        let shared = Arc::downgrade(shared);
        let waited = std::thread::Builder::new()
            .name("libspaceterm page".to_owned())
            .spawn(move || {
                let answer = match reply.wait() {
                    Ok(ReplyBody::Page(page)) => Answer::Page(page),
                    Err(RequestError::Link(_)) => Answer::Lost,
                    _ => Answer::Refused,
                };
                if let Some(shared) = shared.upgrade() {
                    shared.inbox.push(Event::Page(claim, request, answer));
                }
            });
        if waited.is_err() {
            unsent.push(request);
        }
    }
    if !unsent.is_empty() {
        reading.unsent(&unsent);
    }
}

/// Asks the Machine for the chunks of images `graphics` wants. Each answer comes back to the
/// worker as `Event::Chunk`.
fn ask_chunks(
    shared: &Arc<Shared>,
    link: &CoreLink,
    channel: &ChannelHandle,
    claim: u64,
    graphics: &mut Graphics,
) {
    let Ok(number) = channel.channel() else {
        return;
    };
    for request in graphics.requests() {
        let operation = Operation::Graphics {
            channel: number,
            image: request.image,
            offset: request.offset as u64,
        };
        let shared = Arc::downgrade(shared);
        let sent = link.request_then(operation, move |reply| {
            let answer = match reply {
                Ok(ReplyBody::Graphics(chunk)) => Some(chunk),
                _ => None,
            };
            if let Some(shared) = shared.upgrade() {
                shared.inbox.push(Event::Chunk(claim, request, answer));
            }
        });
        if sent.is_err() {
            graphics.unsent(request);
            return;
        }
    }
}

/// When the paste of `serial` was sent, which the Machine has answered, as it has every one before.
fn sent_paste(view: &mut View, serial: u32) -> Option<Instant> {
    let sent = view
        .pastes
        .iter()
        .find(|(sent, _)| *sent == serial)
        .map(|(_, at)| *at);
    view.pastes.retain(|(sent, _)| *sent > serial);
    sent
}

/// Drops the waiting paste once the Machine may have, and tells the platform. Returns when the
/// paste still waiting expires.
fn expire_paste(shared: &Shared) -> Option<Instant> {
    {
        let mut view = shared.lock();
        let expires = view.paste.as_ref()?.expires;
        if Instant::now() < expires {
            return Some(expires);
        }
        view.paste = None;
        if let Some(channel) = view.channel.clone() {
            view.refocus(&channel);
        }
    }
    if !shared.stopped() {
        shared.listener.paste_requested();
    }
    None
}

/// Carries out a program's request, or answers that this device does not: see `Effects`.
fn effect(
    shared: &Shared,
    channel: &ChannelHandle,
    policy: &mut Effects,
    request: &effects::Request,
) {
    let action = {
        let mut view = shared.lock();
        let facts = Facts {
            focus: view.focus,
            visible: view.visible,
            confirming: view.paste.is_some(),
            access: view.clipboard,
        };
        let mut action = policy.decide(request, facts, Instant::now());
        let pending = |deadline| Pending {
            id: request.id,
            generation: request.generation,
            deadline,
        };
        match &mut action {
            Action::Read(deadline) => view.read = Some(pending(*deadline)),
            Action::Write(deadline, text) => {
                view.write = Some(Write {
                    request: pending(*deadline),
                    text: Some(std::mem::take(text)),
                });
            }
            _ => {}
        }
        action
    };
    let done = |completion| {
        let _ = channel.effect_done(request.generation, request.id, completion);
    };
    match action {
        Action::Complete(completion) => done(completion),
        _ if shared.stopped() => done(effects::Completion::Denied),
        Action::Write(..) => shared.listener.clipboard_write(request.id),
        Action::Read(_) => shared.listener.clipboard_read(request.id),
        Action::Bell => shared.listener.bell(),
        Action::Ignore => {}
    }
}

/// The file in which this device keeps the last attachment generation it used.
const GENERATION_FILE: &str = "attachment-generation";

/// The attachment generation of every terminal this run opens: the clock `now`, or one past the
/// last run's when the clock went back since. A Machine refuses a generation lower than one it
/// has seen from this device. It is kept in `directory` before it is used.
pub(crate) fn attachment_generation(directory: &std::path::Path, now: u64) -> u64 {
    let last = read_private(&directory.join(GENERATION_FILE))
        .ok()
        .flatten()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .and_then(|text| text.trim().parse::<u64>().ok());
    let generation = last
        .map_or(now, |last| now.max(last.saturating_add(1)))
        .max(1);
    let _ = publish_private(
        directory,
        GENERATION_FILE,
        generation.to_string().as_bytes(),
    );
    generation
}

/// The frame rate the terminal asks for on a display that refreshes `display` times a second: the
/// fastest a client may ask for that the display shows, as Desktop asks for its fastest display's.
fn frame_rate(display: u32) -> u8 {
    limits::FRAME_RATES
        .into_iter()
        .filter(|rate| u32::from(*rate) <= display)
        .max()
        .unwrap_or(limits::FRAME_RATES[0])
}

/// `size` within the grid budget, or `None` when it has no room for a terminal.
fn pane_size(size: TerminalSize) -> Option<PaneSize> {
    PaneSize {
        columns: size.columns.min(spaceterm_client::pane::MAX_COLUMNS),
        rows: size.rows.min(spaceterm_client::pane::MAX_ROWS),
        cell_width: size.cell_width.clamp(1, 256),
        cell_height: size.cell_height.clamp(1, 256),
    }
    .validate()
    .ok()
}

pub(crate) fn presentation(style: &TerminalStyle) -> PresentationStyle {
    let mut palette = [[0; 3]; 16];
    for (slot, color) in palette.iter_mut().zip(&style.palette) {
        *slot = rgb(*color);
    }
    let [r, g, b] = rgb(style.background).map(f32::from);
    PresentationStyle {
        // A program that asks whether the terminal is light or dark reads the background's.
        light: 0.2126 * r + 0.7152 * g + 0.0722 * b > 127.5,
        foreground: rgb(style.foreground),
        background: rgb(style.background),
        palette,
        cursor: rgb(style.cursor),
        cursor_text: None,
        // Bold text in the 8 normal colors takes their bright ones, as Desktop draws it by default.
        bold_as_bright: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::record_file::hex;

    fn directory() -> std::path::PathBuf {
        let mut nonce = [0u8; 8];
        getrandom::fill(&mut nonce).unwrap();
        let dir = std::env::temp_dir().join(format!("spaceterm-generation-{}", hex(&nonce)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn restored(session_ended: Option<SessionEnd>, unavailable: bool) -> Restored {
        Restored {
            fresh: false,
            session_ended,
            recovery: unavailable.then(|| spaceterm_client::pane::directories::Target {
                boot: [1; 32],
                pane: [2; 32],
                original: "/gone".into(),
            }),
            directory_unavailable: unavailable,
            core: [7; 32],
            workspace: [0; 32],
            tab: [0; 32],
            pane: [2; 32],
        }
    }

    #[test]
    fn a_shell_that_ended_starts_again_only_when_asked() {
        let ended = restored(Some(SessionEnd::Exited { code: 3 }), false);
        assert!(matches!(dormant(&ended, Intent::Open), Dormant::Wait));
        assert!(matches!(
            dormant(&ended, Intent::Start),
            Dormant::Start(AttachmentClaim::Start { core }) if core == [7; 32]
        ));
        assert_eq!(
            shown(&ended),
            TerminalState::Ended {
                cause: Some(SessionEnded::Exited { code: 3 })
            }
        );
    }

    #[test]
    fn a_shell_the_machine_restored_after_it_restarted_starts_on_first_use() {
        assert!(matches!(
            dormant(&restored(None, false), Intent::Open),
            Dormant::Start(AttachmentClaim::Start { core }) if core == [7; 32]
        ));
    }

    #[test]
    fn try_again_checks_the_same_unavailable_directory() {
        let unavailable = restored(None, true);
        assert!(matches!(dormant(&unavailable, Intent::Open), Dormant::Wait));
        assert!(matches!(
            dormant(&unavailable, Intent::Start),
            Dormant::Start(AttachmentClaim::Repair {
                replacement: None,
                ..
            })
        ));
        // The directory is what keeps the shell from starting, whatever ended the last one.
        let both = restored(Some(SessionEnd::Signaled), true);
        assert_eq!(shown(&both), TerminalState::DirectoryUnavailable);
    }

    #[test]
    fn a_pane_shown_with_no_shell_is_only_observed_until_the_person_asks() {
        // Selecting explicitly would start the shell of a Pane whose directory came back.
        assert!(matches!(
            Intent::Look.select(),
            AttachmentClaim::Select { explicit: false }
        ));
        assert!(matches!(
            Intent::Open.select(),
            AttachmentClaim::Select { explicit: true }
        ));
        for pane in [restored(None, false), restored(None, true)] {
            assert!(matches!(dormant(&pane, Intent::Look), Dormant::Wait));
        }
        assert_eq!(Woken::Changed.intent(), Intent::Look);
        assert_eq!(Woken::Start.intent(), Intent::Start);
    }

    #[test]
    fn each_run_attaches_after_the_last_even_when_the_clock_went_back() {
        let dir = directory();
        assert_eq!(attachment_generation(&dir, 500), 500);
        // The clock went back before the next run.
        assert_eq!(attachment_generation(&dir, 100), 501);
        assert_eq!(attachment_generation(&dir, 900), 900);
        assert_eq!(attachment_generation(&dir, 0), 901);
    }
}
