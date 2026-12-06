//! A Pane's live terminal: this device claims the Pane on its Machine's connection, draws the
//! screens the Machine pushes, and sends what is typed. Any client may use any Pane, and the
//! Terminal Session takes the size of the client that last focused it or typed in it.
//!
//! One thread per terminal claims the Pane, applies its frames and claims it again after the
//! connection comes back. Until then the last screen stays, and typing goes nowhere, so nothing
//! typed is replayed onto a later screen.
mod draw;

use draw::TerminalScreen;

use crate::keys::{Typed, Wire};
use spaceterm_client::DirectConnections;
use spaceterm_client::DirectRouteId;
use spaceterm_client::attachments::Attachment;
use spaceterm_client::connection::link::{
    ChannelEvent, ChannelHandle, ChannelSink, CoreLink, RequestError,
};
use spaceterm_client::hierarchy::Id;
use spaceterm_client::pane::{
    AttachmentClaim, FocusTarget, PaneSize, PasteOutcome, PresentationStyle, effects,
};
use spaceterm_client::protocol::{
    ClaimReply, InputEvent, InputOutcome, Operation, PaneEvent, Refusal, ReplyBody, Restored,
    limits,
};
use spaceterm_protocol::pane::effects::Hyperlink;
use spaceterm_terminal_client::screen::ScreenDecoder;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// How long a claim waits for the Machine's answer.
const CLAIM_WAIT: Duration = Duration::from_secs(10);
/// How long the terminal waits before it tries again a claim that got no answer, unless the
/// Machine's connection changes first.
const RETRY: Duration = Duration::from_secs(2);
/// The focus generation of every Input on a channel: the terminal has focus whenever it shows.
const FOCUS: u64 = 1;
/// The frame rate the terminal asks for: the lowest a client may.
const FRAME_RATE: u8 = limits::FRAME_RATES[0];

/// Told on a background thread when something changed; the platform reads it on its own.
#[uniffi::export(with_foreign)]
pub trait TerminalListener: Send + Sync {
    /// A new screen to draw: read `PaneTerminal::screen`.
    fn screen_changed(&self);
    /// Read `PaneTerminal::state`.
    fn state_changed(&self);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TerminalState {
    /// Claiming the Pane, or waiting for its Machine's connection. A screen shown before stays,
    /// and typing goes nowhere.
    Connecting,
    /// Showing the Pane's Terminal Session and sending what is typed.
    Live,
    /// The Pane has no Terminal Session: it ended, failed or could not start. It has no screen.
    Ended,
    /// The Pane is gone. It has no screen.
    Closed,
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

    pub fn state(&self) -> TerminalState {
        self.shared.lock().state
    }

    /// Sends a key, typed text or paste while the terminal is live. Otherwise it goes nowhere.
    pub fn send(&self, typed: Arc<Typed>) {
        let view = self.shared.lock();
        let Some(channel) = view
            .channel
            .as_ref()
            .filter(|_| view.state == TerminalState::Live)
        else {
            return;
        };
        // A send the connection refuses is lost, as typing into a frozen screen is.
        match typed.wire() {
            Wire::Keys(keys) => {
                for batch in keys.chunks(limits::MAX_INPUT_EVENTS) {
                    let events = batch.iter().cloned().map(InputEvent::Key).collect();
                    let _ = channel.input(FOCUS, events);
                }
            }
            Wire::Paste(text) if text.is_empty() || text.len() > limits::MAX_PASTE_BYTES => {}
            Wire::Paste(text) => {
                let _ = channel.paste(FOCUS, &text);
            }
        }
    }

    /// The terminal's new size. The Terminal Session takes it while this device is its Pane's
    /// Active Client.
    pub fn resize(&self, size: TerminalSize) {
        let Some(size) = pane_size(size) else {
            return;
        };
        let mut view = self.shared.lock();
        if view.size == size {
            return;
        }
        view.size = size;
        if let Some(channel) = &view.channel {
            let _ = channel.input(FOCUS, vec![InputEvent::Resize(size)]);
        }
    }

    pub fn set_style(&self, style: TerminalStyle) {
        let style = presentation(&style);
        let mut view = self.shared.lock();
        view.style = style.clone();
        if let Some(channel) = &view.channel
            && let Ok(number) = channel.channel()
        {
            let _ = channel.request(Operation::Style {
                channel: number,
                style,
            });
        }
    }

    /// Whether the terminal shows. A hidden terminal receives no screens.
    pub fn set_visible(&self, visible: bool) {
        let mut view = self.shared.lock();
        view.visible = visible;
        if let Some(channel) = &view.channel {
            let _ = channel.view(visible, FRAME_RATE);
        }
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

/// Opens a live terminal on `target`. `revisions` hears of each new Inventory.
pub(crate) fn open(
    connections: DirectConnections,
    Target {
        route,
        attachment,
        pane,
    }: Target,
    size: TerminalSize,
    style: TerminalStyle,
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
    let shared = Arc::new(Shared {
        connections,
        route,
        attachment,
        pane,
        listener,
        inbox: Inbox::default(),
        stopped: AtomicBool::new(false),
        routes: routes.clone(),
        revisions: revisions.clone(),
        view: Mutex::new(View {
            size: pane_size(size).unwrap_or(fallback),
            style: presentation(&style),
            visible: true,
            channel: None,
            screen: None,
            state: TerminalState::Connecting,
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
    let worker = Arc::clone(&shared);
    let _ = std::thread::Builder::new()
        .name("libspaceterm terminal".to_owned())
        .spawn(move || run(&worker));
    Arc::new(PaneTerminal { shared })
}

struct Shared {
    connections: DirectConnections,
    route: DirectRouteId,
    attachment: Attachment,
    pane: Id,
    listener: Arc<dyn TerminalListener>,
    inbox: Inbox,
    stopped: AtomicBool,
    routes: async_channel::Receiver<()>,
    revisions: async_channel::Receiver<()>,
    view: Mutex<View>,
}

/// What the platform's calls and the worker share.
struct View {
    size: PaneSize,
    style: PresentationStyle,
    visible: bool,
    /// The claimed channel while the terminal is live.
    channel: Option<Arc<ChannelHandle>>,
    screen: Option<TerminalScreen>,
    state: TerminalState,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, View> {
        self.view.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }

    fn stop(&self) {
        if !self.stopped.swap(true, Ordering::AcqRel) {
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
            if state != TerminalState::Live {
                view.channel = None;
            }
            let clears = matches!(state, TerminalState::Ended | TerminalState::Closed);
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

    fn live_link(&self) -> Option<CoreLink> {
        self.connections.core(&self.route)?.work().live_link()
    }
}

/// Events for the worker: its channel's, a change to the connections, or the end.
enum Event {
    /// An event of the channel of claim `claim`.
    Channel(u64, ChannelEvent),
    /// A Machine's connection or Inventory changed.
    Changed,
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

/// Forwards one claim's channel events to the worker, marked with the claim.
struct Sink {
    shared: Arc<Shared>,
    claim: u64,
}

impl ChannelSink for Sink {
    fn deliver(&self, event: ChannelEvent) {
        self.shared.inbox.push(Event::Channel(self.claim, event));
    }
}

/// What a claim came to.
enum Claimed {
    Attached(ChannelHandle),
    /// The Pane has no running shell.
    Restored(Box<Restored>),
    Gone,
    /// No answer, or the connection ended.
    Unanswered,
}

/// What ended a live channel.
enum Release {
    /// The connection ended or the Session changed: claim again.
    Reclaim,
    /// The Pane closed, or the terminal stopped.
    Done,
}

fn run(shared: &Arc<Shared>) {
    let mut claims = 0;
    while !shared.stopped() {
        let Some(link) = shared.live_link() else {
            shared.set_state(TerminalState::Connecting);
            wait(shared, None);
            continue;
        };
        claims += 1;
        let claimed = claim(
            shared,
            &link,
            claims,
            AttachmentClaim::Select { explicit: true },
        );
        let claimed = match claimed {
            // A shell the Machine restored after it restarted starts on first use. One that ended
            // in this run of the Machine waits for Start Session on another client.
            Claimed::Restored(restored)
                if restored.session_ended.is_none() && !restored.directory_unavailable =>
            {
                claims += 1;
                let start = AttachmentClaim::Start {
                    core: restored.core,
                };
                claim(shared, &link, claims, start)
            }
            claimed => claimed,
        };
        match claimed {
            Claimed::Attached(channel) => {
                if let Release::Done = live(shared, channel, claims) {
                    return;
                }
            }
            Claimed::Restored(_) => {
                shared.set_state(TerminalState::Ended);
                // Another client may start the Session, which a new Inventory shows.
                wait(shared, None);
            }
            Claimed::Gone => {
                shared.set_state(TerminalState::Closed);
                return;
            }
            Claimed::Unanswered => {
                shared.set_state(TerminalState::Connecting);
                wait(shared, Some(RETRY));
            }
        }
    }
}

/// Waits for the connections to change, for `limit` when given, or for the end. Channel events
/// of an earlier claim are dropped.
fn wait(shared: &Shared, limit: Option<Duration>) {
    let deadline = limit.map(|limit| Instant::now() + limit);
    loop {
        let wait = deadline.map_or(Duration::from_secs(3600), |deadline| {
            deadline.saturating_duration_since(Instant::now())
        });
        match shared.inbox.next(wait) {
            Some(Event::Changed | Event::Stop) => return,
            Some(Event::Channel(..)) => {}
            None if deadline.is_some() => return,
            None => {}
        }
    }
}

fn claim(shared: &Arc<Shared>, link: &CoreLink, number: u64, claim: AttachmentClaim) -> Claimed {
    let sink = Arc::new(Sink {
        shared: Arc::clone(shared),
        claim: number,
    });
    let Ok(channel) = link.open_channel(sink) else {
        return Claimed::Unanswered;
    };
    let (size, style) = {
        let view = shared.lock();
        (view.size, view.style.clone())
    };
    let Ok(reply) = channel.claim(shared.attachment, shared.pane, claim, size, Some(style)) else {
        return Claimed::Unanswered;
    };
    match reply.wait_for(CLAIM_WAIT) {
        Some(Ok(ReplyBody::Claim(ClaimReply::Attached { .. }))) => Claimed::Attached(channel),
        Some(Ok(ReplyBody::Claim(ClaimReply::Restored(restored)))) => Claimed::Restored(restored),
        Some(Err(RequestError::Refused(Refusal::Missing))) => Claimed::Gone,
        _ => Claimed::Unanswered,
    }
}

/// Shows the claimed channel's screens until it ends.
fn live(shared: &Arc<Shared>, channel: ChannelHandle, claim: u64) -> Release {
    let channel = Arc::new(channel);
    let visible = shared.lock().visible;
    // Focus comes first: input outside the channel's focus generation is discarded.
    if channel.view(visible, FRAME_RATE).is_err()
        || channel
            .input(FOCUS, vec![InputEvent::Focus(FocusTarget::Terminal)])
            .is_err()
    {
        return Release::Reclaim;
    }
    shared.lock().channel = Some(Arc::clone(&channel));
    shared.set_state(TerminalState::Live);
    let mut decoder: ScreenDecoder<Hyperlink> = ScreenDecoder::new();
    loop {
        let event = match shared.inbox.next(Duration::from_secs(3600)) {
            Some(Event::Channel(number, event)) if number == claim => event,
            Some(Event::Stop) => return Release::Done,
            Some(Event::Changed | Event::Channel(..)) | None => continue,
        };
        match event {
            ChannelEvent::Frame(frame) => {
                let number = frame.frame;
                let drawn = decoder
                    .apply(frame.frame, frame.base, frame.update, |_| None)
                    .map(draw::draw);
                // A frame that cannot apply leaves the decoder empty, and the Machine's next
                // frame after the acknowledgement is a keyframe.
                let _ = channel.acknowledge(number);
                if let Ok(screen) = drawn {
                    shared.lock().screen = Some(screen);
                    if !shared.stopped() {
                        shared.listener.screen_changed();
                    }
                }
            }
            ChannelEvent::Pane(PaneEvent::Ended) => {
                shared.set_state(TerminalState::Closed);
                return Release::Done;
            }
            // A new claim says why the Session ended, and starts nothing.
            ChannelEvent::Pane(event) if event.last() => return Release::Reclaim,
            ChannelEvent::Pane(PaneEvent::Effect(request)) => deny(&channel, &request),
            // This device pastes without asking first, as it types.
            ChannelEvent::Pane(PaneEvent::Input {
                outcome: InputOutcome::Paste(PasteOutcome::ConfirmationRequired(paste)),
                ..
            }) => {
                let resolve = InputEvent::ResolvePaste {
                    id: paste.id,
                    confirm: true,
                };
                let _ = channel.input(FOCUS, vec![resolve]);
            }
            ChannelEvent::Pane(_) | ChannelEvent::Accessibility(_) => {}
            ChannelEvent::Closed(_) => {
                shared.set_state(TerminalState::Connecting);
                return Release::Reclaim;
            }
        }
    }
}

/// Answers a program's request this device does not carry out: reading or writing the clipboard,
/// and permission setup. A bell, a finished command and a revealed Pane need no answer.
fn deny(channel: &ChannelHandle, request: &effects::Request) {
    if matches!(
        request.effect,
        effects::Effect::ClipboardRead { .. }
            | effects::Effect::ClipboardWrite { .. }
            | effects::Effect::PermissionSetup { .. }
    ) {
        let _ = channel.effect_done(request.generation, request.id, effects::Completion::Denied);
    }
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

fn presentation(style: &TerminalStyle) -> PresentationStyle {
    let rgb = |color: u32| {
        let [_, r, g, b] = color.to_be_bytes();
        [r, g, b]
    };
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
        bold_as_bright: false,
    }
}
