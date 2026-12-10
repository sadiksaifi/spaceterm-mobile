//! Attaching files to a Pane: the files a person picks upload to the Pane's Upload Staging on its
//! Machine (ADR 0070), and the staged paths paste into its terminal, as a drop does on Desktop.
//!
//! - Each pick becomes one transfer, or one per group of files whose names differ, since one
//!   transfer stages its files side by side. A Pane may run several at once, and they show as
//!   one upload.
//! - Once every transfer of a pick placed its files, the pick pastes all its staged paths, quoted
//!   for a POSIX shell, in the order picked, each followed by a space, into the Terminal Session
//!   shown live as the picker opened, and no picker opens without one: the Pane holds the paste
//!   until a terminal that shows that Session can take it, and drops it once another replaced it. While a transfer of the pick failed,
//!   nothing is pasted until Try Again places it.
//! - A paste leaves the Pane's queue once SpaceTerm Core took it, or may have, as when it
//!   answered `Failed` or the channel went before it answered: pasting it again could double it,
//!   as on Desktop. One Core refused without writing waits for the next chance.
//! - A pick with a file the platform could not read uploads none of its files and fails at once,
//!   so no paste leaves a file out. Try Again cannot read it again; the person picks again.
//! - The upload shows once work has run for [`SHOW_AFTER`], so a quick one never shows, and at
//!   once when it fails, so Try Again is reachable. It leaves the moment every transfer
//!   succeeds, as the paths paste, and the moment the person cancels. Dismiss clears a failure
//!   Try Again cannot mend, and the rest goes on.
//! - Cancel cancels every transfer, which discards its partial files. Try Again starts each
//!   failed transfer over, and SpaceTerm Core continues the files it already holds.
//! - The uploads belong to the Pane, not to the terminal that shows it: they go on while no
//!   terminal shows the Pane, as while the platform draws its screen again, and the next one
//!   shows them, and pastes what placed meanwhile. They end once the Pane or the Machine's pairing
//!   is gone.
use spaceterm_client::hierarchy::Id;
use spaceterm_client::protocol::limits::MAX_PASTE_BYTES;
use spaceterm_client::transfer::{
    Destination, EntryPath, EntryStatus, Error, LocalKind, MachinePath, Mtime, Owner, ResumePolicy,
    SourceFile, SourceItem, Transfer, TransferError, TransferEvent, TransferPhase, TransferSummary,
    Transfers, UploadSource,
};
use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use unicode_normalization::UnicodeNormalization;

/// How long work runs before the upload shows. Work that ends sooner never shows it.
pub(crate) const SHOW_AFTER: Duration = Duration::from_millis(500);
/// How long an upload keeps reconnecting after its connection ends, as while the phone is
/// locked or changes networks, as a drop on Desktop does.
const RECONNECT_FOR: Duration = Duration::from_secs(600);
/// How long a cancelled transfer has to let go of the picked files before they are released
/// under it, as one blocked in a read a provider holds up would keep them.
const RELEASE_AFTER: Duration = Duration::from_secs(3);
/// The longest a name may be on the Machine, in bytes.
const MAX_NAME_BYTES: usize = 255;

/// One picked file, which the platform reads from wherever its picker left it. Calls come from
/// background threads, one at a time for each file.
#[uniffi::export(with_foreign)]
pub trait AttachmentFile: Send + Sync {
    /// Up to `length` bytes from `offset`: fewer only at the end of the file, none past it.
    fn read(&self, offset: u64, length: u32) -> Result<Vec<u8>, AttachmentError>;
    /// Its size now, which differs from the size it was picked with once it changed since.
    fn size(&self) -> Result<u64, AttachmentError>;
    /// The uploads are done with it, so what the platform holds for it, as a copy, may go. Comes
    /// once, after the last read; no read comes after.
    fn release(&self);
}

/// The identity of a Terminal Session, from its lease.
pub(crate) type Session = [u8; 32];

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error, uniffi::Error)]
pub enum AttachmentError {
    #[error("the file could not be read")]
    Unreadable,
}

/// A file the person picked to attach.
#[derive(Clone, uniffi::Record)]
pub struct Attachment {
    /// Its name on the Machine. A name the Machine cannot take is made into one it can.
    pub name: String,
    pub size: u64,
    pub file: Arc<dyn AttachmentFile>,
}

/// A picked file the uploads hold, one transfer at a time.
#[derive(Clone)]
struct File {
    name: String,
    size: u64,
    held: Arc<Held>,
}

/// Lets the platform release a picked file once nothing holds it, or before: see
/// [`Uploads::release`].
struct Held {
    file: Arc<dyn AttachmentFile>,
    released: AtomicBool,
}

impl Held {
    fn new(file: Arc<dyn AttachmentFile>) -> Self {
        Self {
            file,
            released: AtomicBool::new(false),
        }
    }

    fn release(&self) {
        if !self.released.swap(true, Ordering::SeqCst) {
            self.file.release();
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        self.release();
    }
}

/// What the upload shows while it shows.
#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct UploadStatus {
    pub phase: UploadPhase,
    /// Every picked file's bytes, or zero until the transfers know them.
    pub total: u64,
    /// The share of the phase done, from zero to one: bytes read to prepare them while
    /// preparing, bytes the Machine holds while uploading.
    pub fraction: f64,
    /// Whether Try Again can start a failed upload over: a file that could not be read when it
    /// was picked cannot be.
    pub retryable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum UploadPhase {
    /// No bytes have moved yet: the files are read to hash them, or the Machine is planning.
    Preparing,
    /// Bytes are moving.
    Uploading,
    /// At least one transfer stopped. Others may still run.
    Failed { failure: UploadFailure },
}

/// Why an upload stopped, as far as the person can act on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum UploadFailure {
    /// The Machine has too little free space.
    InsufficientSpace,
    /// SpaceTerm Core may not write where the upload lands.
    NotPermitted,
    /// Another client is sending the same file now.
    InUse,
    /// The bytes failed verification again after one restart.
    Damaged,
    /// A picked file could not be read.
    Unreadable,
    /// The connection to SpaceTerm Core ended and did not come back in time.
    ConnectionLost,
    /// This Machine's SpaceTerm Core cannot receive files.
    Unsupported,
    /// Any other refusal.
    Failed,
}

/// The terminal that shows the Pane, which pastes the staged paths and shows the upload.
pub(crate) struct Terminal {
    /// Tells the terminal a paste waits: see [`Uploads::take_paste`]. Never calls back in.
    pub(crate) ready: Box<dyn Fn() + Send + Sync>,
    /// Tells the platform to read [`Uploads::status`] again.
    pub(crate) changed: Box<dyn Fn() + Send + Sync>,
}

/// A pick the person started, bound to the Pane and the Terminal Session shown live as the
/// picker opened, so the files go there however long the platform takes to hand them over.
#[derive(uniffi::Object)]
pub struct AttachmentPick {
    uploads: Arc<Uploads>,
    session: Session,
    /// The upload `selected` began, which `attach` takes over.
    selected: Mutex<Option<u64>>,
}

impl AttachmentPick {
    pub(crate) fn new(uploads: Arc<Uploads>, session: Session) -> Arc<Self> {
        Arc::new(Self {
            uploads,
            session,
            selected: Mutex::new(None),
        })
    }
}

#[uniffi::export]
impl AttachmentPick {
    /// The person picked something, which the platform now reads: the upload shows it as
    /// preparing, and Cancel cancels it before it reaches `attach`. Every call is followed by
    /// `attach`.
    pub fn selected(&self) {
        let mut selected = self.selected.lock().unwrap_or_else(|e| e.into_inner());
        if selected.is_none() {
            *selected = self.uploads.select();
        }
    }

    /// Whether the files `selected` began reading are wanted no more, as Cancel ended their
    /// upload or the Pane is gone. The platform then stops reading them, lets go of what it
    /// copied, and hands `attach` what it has, which uploads nothing. Cheap to ask often.
    pub fn cancelled(&self) -> bool {
        let selected = *self.selected.lock().unwrap_or_else(|e| e.into_inner());
        self.uploads.unwanted(selected)
    }

    /// Uploads `files`, picked together, to the Pane's Upload Staging on its Machine, and pastes
    /// their paths there once they are placed. `unreadable` says the platform could not read some
    /// of what was picked with them, so none uploads and the upload fails. Files whose Pane is
    /// gone, or whose pick was cancelled since `selected`, are released at once.
    pub fn attach(&self, files: Vec<Attachment>, unreadable: bool) {
        let selected = self
            .selected
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        self.uploads
            .attach(files, unreadable, self.session, selected);
    }
}

/// One Pane's uploads.
pub(crate) struct Uploads {
    pane: Id,
    /// Starts transfers with the Pane's Machine. They reconnect through whichever connection
    /// the Machine has then, so Disconnect and Connect keep them. `None` once the Machine is
    /// not connected.
    transfers: Box<dyn Fn(ResumePolicy) -> Option<Transfers> + Send + Sync>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    board: Board,
    transfers: Vec<Running>,
    next: u64,
    /// The terminal that shows the Pane now, if any.
    terminal: Option<Arc<Terminal>>,
    /// The pastes of picks that placed, oldest first. The first stays while a terminal sends it.
    pastes: VecDeque<Paste>,
    /// The terminal that took the first of `pastes` to send, until it says what became of it.
    sending: Option<Arc<Terminal>>,
    /// The Pane or its Machine's pairing is gone: nothing uploads or pastes again.
    retired: bool,
    /// The uploads of picks the platform still reads: see [`AttachmentPick::selected`].
    selected: HashSet<u64>,
    /// The Terminal Session the Pane runs, as its terminal last found.
    shell: Shell,
}

/// Which Terminal Session a Pane runs, so pastes for one that ended go nowhere.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
enum Shell {
    /// No terminal has looked yet.
    #[default]
    Unknown,
    /// The Pane has no running shell.
    Nothing,
    Session(Session),
}

impl Shell {
    /// Whether a paste for `session` may still go somewhere.
    fn takes(self, session: Session) -> bool {
        match self {
            Self::Unknown => true,
            Self::Nothing => false,
            Self::Session(running) => running == session,
        }
    }
}

/// One paste of a pick's staged paths.
struct Paste {
    /// The Terminal Session the pick was made in, the only one it goes to.
    session: Session,
    text: String,
    /// The upload that shows until this, the pick's last paste, leaves the queue.
    upload: Option<u64>,
    /// Cancel took it back as a terminal sent it: it goes even when that wrote nothing.
    cancelled: bool,
}

impl Paste {
    #[cfg(test)]
    fn new(session: Session, text: &str, upload: Option<u64>) -> Self {
        Self {
            session,
            text: text.to_owned(),
            upload,
            cancelled: false,
        }
    }
}

/// One transfer a pick started.
struct Running {
    id: u64,
    /// The pick the transfer belongs to, named by its first transfer.
    pick: u64,
    /// The Terminal Session the pick was made in.
    session: Session,
    /// The place of each of `files` among the pick's files.
    places: Vec<usize>,
    /// The picked files, kept so Try Again can send them again, until the transfer placed them.
    files: Vec<File>,
    /// Where each file landed, by its place in `files`.
    staged: Vec<Option<MachinePath>>,
    /// The transfer placed every file and waits for the rest of its pick.
    finished: bool,
    /// Counts the transfer's starts, so a late event of an earlier one changes nothing.
    attempt: u64,
    transfer: Option<Transfer<MachinePath>>,
}

impl Drop for Running {
    /// A transfer nobody follows would hold its place among the client's open transfers on
    /// SpaceTerm Core. Cancelling one that already ended changes nothing.
    fn drop(&mut self) {
        if let Some(transfer) = &self.transfer {
            transfer.cancel();
        }
    }
}

impl Uploads {
    pub(crate) fn new(
        pane: Id,
        transfers: Box<dyn Fn(ResumePolicy) -> Option<Transfers> + Send + Sync>,
    ) -> Arc<Self> {
        Arc::new(Self {
            pane,
            transfers,
            state: Mutex::new(State::default()),
        })
    }

    /// `terminal` shows the Pane from now on, in place of any other, and takes the pastes that
    /// wait.
    pub(crate) fn show_in(&self, terminal: Arc<Terminal>) {
        let waits = {
            let mut state = self.lock();
            state.terminal = Some(Arc::clone(&terminal));
            !state.pastes.is_empty()
        };
        if waits {
            (terminal.ready)();
        }
        (terminal.changed)();
    }

    /// `terminal` no longer shows the Pane. One that another took the place of shows nothing
    /// already. A paste it took leaves the queue, as it may have been written: the terminal
    /// leaves only between sends, never while it decides one.
    pub(crate) fn leave(&self, terminal: &Arc<Terminal>) {
        let mut state = self.lock();
        if state
            .terminal
            .as_ref()
            .is_some_and(|shown| Arc::ptr_eq(shown, terminal))
        {
            state.terminal = None;
        }
        let ready = state.settle(terminal, true);
        drop(state);
        if let Some(ready) = ready {
            (ready.ready)();
        }
        self.changed();
    }

    /// Hands `send` the next paste for `terminal` to send into the Terminal Session `session` it
    /// is live in, once it shows the Pane and no other paste waits for an answer, and returns
    /// what `send` did. Pastes for a Session that ended go nowhere, as on Desktop. Cancel waits
    /// while `send` runs, so a paste it takes back has either reached the connection or never
    /// will. Answer it with [`Self::pasted`].
    pub(crate) fn take_paste<R>(
        &self,
        terminal: &Arc<Terminal>,
        session: Session,
        send: impl FnOnce(&str) -> R,
    ) -> Option<R> {
        let mut guard = self.lock();
        let shown = guard
            .terminal
            .as_ref()
            .is_some_and(|shown| Arc::ptr_eq(shown, terminal));
        if !shown || guard.sending.is_some() {
            return None;
        }
        let now = Instant::now();
        let state = &mut *guard;
        let mut finished = false;
        state.pastes.retain(|paste| {
            let keep = paste.session == session;
            if !keep && let Some(upload) = paste.upload {
                state.board.finished(upload, now);
                finished = true;
            }
            keep
        });
        let sent = state.pastes.front().map(|paste| send(&paste.text));
        if sent.is_some() {
            state.sending = Some(Arc::clone(terminal));
        }
        drop(guard);
        if finished {
            self.changed();
        }
        sent
    }

    /// `terminal` found the Pane runs the Terminal Session `running`, or no shell. Pastes for any
    /// other go nowhere, as on Desktop, even while no terminal is live to take them, so their
    /// uploads leave. One a terminal sends now stays until it says what became of it.
    pub(crate) fn found(&self, terminal: &Arc<Terminal>, running: Option<Session>) {
        let mut guard = self.lock();
        let shown = guard
            .terminal
            .as_ref()
            .is_some_and(|shown| Arc::ptr_eq(shown, terminal));
        if !shown {
            return;
        }
        let state = &mut *guard;
        state.shell = running.map_or(Shell::Nothing, Shell::Session);
        let now = Instant::now();
        let sent = usize::from(state.sending.is_some());
        let mut finished = false;
        let mut place = 0;
        state.pastes.retain(|paste| {
            place += 1;
            let keep = place <= sent || state.shell.takes(paste.session);
            if !keep && let Some(upload) = paste.upload {
                state.board.finished(upload, now);
                finished = true;
            }
            keep
        });
        drop(guard);
        if finished {
            self.changed();
        }
    }

    /// What became of the paste `terminal` took last: `taken` once SpaceTerm Core wrote it, or
    /// may have, so it leaves the queue; otherwise it waits for the next chance.
    pub(crate) fn pasted(&self, terminal: &Arc<Terminal>, taken: bool) {
        let ready = self.lock().settle(terminal, taken);
        if let Some(ready) = ready {
            (ready.ready)();
        }
        self.changed();
    }

    /// The Pane or, when `unpaired`, its Machine's pairing is gone: the pastes go, and every
    /// transfer is cancelled, which discards what it sent. Those of a Machine no longer paired
    /// stop at once instead, as nothing reaches it to cancel, so what the platform holds for the
    /// files is released without waiting for a connection that never comes.
    pub(crate) fn retire(&self, unpaired: bool) {
        let mut stopped = {
            let mut state = self.lock();
            state.retired = true;
            state.board.cancel();
            state.pastes.clear();
            state.sending = None;
            state.selected.clear();
            std::mem::take(&mut state.transfers)
        };
        if unpaired {
            for running in &mut stopped {
                // Dropping a transfer detaches it.
                running.transfer.take();
            }
        }
        Self::release(stopped);
        self.changed();
    }

    /// Whether nothing would be lost were the uploads to go: nothing runs, waits to paste, or
    /// shows.
    pub(crate) fn idle(&self) -> bool {
        let state = self.lock();
        state.transfers.is_empty()
            && state.pastes.is_empty()
            && state.selected.is_empty()
            && state.board.status().is_none()
    }

    /// Tells the terminal that shows the Pane, if any, to read the status again.
    fn changed(&self) {
        let terminal = self.lock().terminal.clone();
        if let Some(terminal) = terminal {
            (terminal.changed)();
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether the pick whose upload [`Self::select`] began as `selected` is cancelled, or the
    /// Pane is gone.
    fn unwanted(&self, selected: Option<u64>) -> bool {
        let state = self.lock();
        state.retired || selected.is_some_and(|id| !state.selected.contains(&id))
    }

    /// Begins the upload of a pick the platform still reads, which shows as preparing. `None`
    /// once the Pane is gone.
    pub(crate) fn select(self: &Arc<Self>) -> Option<u64> {
        let now = Instant::now();
        let id = {
            let mut state = self.lock();
            if state.retired {
                return None;
            }
            let id = state.next;
            state.next += 1;
            state.board.begin(id, now);
            state.selected.insert(id);
            self.wake_at(state.board.next_change(now));
            id
        };
        self.changed();
        Some(id)
    }

    /// Uploads `files`, picked together in the Terminal Session `session`, to the Pane's Upload
    /// Staging. `unreadable` says the platform could not read some of what was picked with them.
    /// `selected` names the upload [`Self::select`] began for them, which they take the place of:
    /// once Cancel ended it, they upload nothing.
    pub(crate) fn attach(
        self: &Arc<Self>,
        files: Vec<Attachment>,
        unreadable: bool,
        session: Session,
        selected: Option<u64>,
    ) {
        // Each file is released once nothing below holds it, as when this returns early.
        let files: Vec<File> = files
            .into_iter()
            .map(|file| File {
                name: plain(&file.name),
                size: file.size,
                held: Arc::new(Held::new(file.file)),
            })
            .collect();
        let now = Instant::now();
        {
            let mut state = self.lock();
            if state.retired {
                return;
            }
            if let Some(selected) = selected
                && !state.selected.remove(&selected)
            {
                return;
            }
            if files.is_empty() && !unreadable {
                state.board.replace(selected, &[], now);
                drop(state);
                self.changed();
                return;
            }
            if unreadable {
                let id = state.next;
                state.next += 1;
                state.board.replace(selected, &[id], now);
                state
                    .board
                    .failed(id, UploadFailure::Unreadable, false, now);
                drop(state);
                self.changed();
                return;
            }
            let pick = state.next;
            let names: Vec<&str> = files.iter().map(|file| file.name.as_str()).collect();
            let batches = batches(&names);
            let ids: Vec<u64> = (pick..).take(batches.len()).collect();
            state.next += ids.len() as u64;
            state.board.replace(selected, &ids, now);
            for (places, id) in batches.into_iter().zip(ids) {
                let batch: Vec<File> = places.iter().map(|&p| files[p].clone()).collect();
                let transfer = self.start(id, 0, &batch);
                let failed = transfer.is_none();
                state.transfers.push(Running {
                    id,
                    pick,
                    session,
                    staged: vec![None; batch.len()],
                    places,
                    files: batch,
                    finished: false,
                    attempt: 0,
                    transfer,
                });
                if failed {
                    state
                        .board
                        .failed(id, UploadFailure::ConnectionLost, true, now);
                }
            }
            self.wake_at(state.board.next_change(now));
        }
        self.changed();
    }

    /// What the upload shows now, `None` while it does not show.
    pub(crate) fn status(&self) -> Option<UploadStatus> {
        let now = Instant::now();
        let mut state = self.lock();
        match state.board.visibility(now) {
            Visibility::Visible => state.board.status(),
            Visibility::Hidden => None,
            Visibility::Finished => {
                state.board = Board::default();
                None
            }
        }
    }

    /// Cancel: the upload leaves at once, and every transfer is cancelled. A finished transfer
    /// whose pick had not finished pastes nothing, and nor do placed picks whose paths wait to
    /// paste, but one a terminal sends now.
    pub(crate) fn cancel(&self) {
        let cancelled = {
            let mut state = self.lock();
            state.board.cancel();
            state.selected.clear();
            let sent = usize::from(state.sending.is_some());
            state.pastes.truncate(sent);
            if let Some(paste) = state.pastes.front_mut() {
                paste.cancelled = true;
            }
            std::mem::take(&mut state.transfers)
        };
        Self::release(cancelled);
        self.changed();
    }

    /// Cancels `cancelled`, the transfers the upload no longer follows, and lets go of their
    /// files. A transfer cancelled while its Machine is not connected stops at once all the same,
    /// as on Desktop: SpaceTerm Core keeps what it sent until its own sweep.
    fn release(cancelled: Vec<Running>) {
        Self::let_go(
            cancelled
                .iter()
                .flat_map(|running| &running.files)
                .cloned()
                .collect(),
        );
        drop(cancelled);
    }

    /// Releases the picked `files` once their transfers let go of them, or after
    /// [`RELEASE_AFTER`] even if they have not, as a read the platform's provider holds up
    /// would keep them. Nothing reads them for those transfers after.
    fn let_go(files: Vec<File>) {
        let held: Vec<Arc<Held>> = files.into_iter().map(|file| file.held).collect();
        if held.is_empty() {
            return;
        }
        let _ = std::thread::Builder::new()
            .name("libspaceterm upload release".to_owned())
            .spawn(move || {
                let until = Instant::now() + RELEASE_AFTER;
                while held.iter().any(|held| Arc::strong_count(held) > 1) && Instant::now() < until
                {
                    std::thread::sleep(Duration::from_millis(100));
                }
                for held in &held {
                    held.release();
                }
            });
    }

    /// Dismiss: a failure Try Again cannot mend leaves, and the upload shows the rest, if any.
    /// The rest of a pick with such a failure goes too, as its paths could never paste.
    pub(crate) fn dismiss(&self) {
        let dismissed = {
            let mut state = self.lock();
            let state = &mut *state;
            let failed = state.board.unmendable();
            let picks: Vec<u64> = state
                .transfers
                .iter()
                .filter(|running| failed.contains(&running.id))
                .map(|running| running.pick)
                .collect();
            let (dismissed, kept) = std::mem::take(&mut state.transfers)
                .into_iter()
                .partition::<Vec<_>, _>(|running| picks.contains(&running.pick));
            state.transfers = kept;
            let mut gone = failed;
            gone.extend(dismissed.iter().map(|running| running.id));
            state.board.forget(&gone);
            dismissed
        };
        Self::release(dismissed);
        self.changed();
    }

    /// Try Again: the failed transfers start over, and the upload stays.
    pub(crate) fn retry(self: &Arc<Self>) {
        let now = Instant::now();
        {
            let mut state = self.lock();
            let state = &mut *state;
            for id in state.board.retry(now) {
                let Some(running) = state.transfers.iter_mut().find(|r| r.id == id) else {
                    continue;
                };
                running.attempt += 1;
                running.staged = vec![None; running.files.len()];
                // The transfer that failed ended, so replacing it cancels nothing.
                running.transfer = self.start(id, running.attempt, &running.files);
                if running.transfer.is_none() {
                    state
                        .board
                        .failed(id, UploadFailure::ConnectionLost, true, now);
                }
            }
            self.wake_at(state.board.next_change(now));
        }
        self.changed();
    }

    /// Starts the transfer of `files` and follows its events as attempt `attempt` of `id`. `None`
    /// when the Machine is not connected.
    fn start(
        self: &Arc<Self>,
        id: u64,
        attempt: u64,
        files: &[File],
    ) -> Option<Transfer<MachinePath>> {
        let transfers = (self.transfers)(ResumePolicy {
            reconnect_for: RECONNECT_FOR,
            ..ResumePolicy::default()
        })?;
        let transfer = transfers.upload(
            Box::new(Picked::new(files.to_vec())),
            Destination::Staging {
                owner: Owner::Pane(self.pane),
            },
        );
        let events = transfer.events().clone();
        let uploads = Arc::downgrade(self);
        let _ = std::thread::Builder::new()
            .name("libspaceterm upload".to_owned())
            .spawn(move || {
                while let Ok(event) = events.recv_blocking() {
                    let Some(uploads) = uploads.upgrade() else {
                        return;
                    };
                    uploads.event(id, attempt, event);
                }
            });
        Some(transfer)
    }

    fn event(&self, id: u64, attempt: u64, event: TransferEvent<MachinePath>) {
        let now = Instant::now();
        let mut ready = None;
        let mut abandoned = Vec::new();
        let mut unread = Vec::new();
        {
            let mut state = self.lock();
            let state = &mut *state;
            let Some(index) = state
                .transfers
                .iter()
                .position(|r| r.id == id && r.attempt == attempt)
            else {
                return;
            };
            match event {
                TransferEvent::Progress(progress) if progress.phase == TransferPhase::Preparing => {
                    state
                        .board
                        .preparing(id, progress.transfer_done, progress.transfer_total);
                }
                TransferEvent::Progress(progress) => {
                    state
                        .board
                        .progress(id, progress.transfer_done, progress.transfer_total);
                }
                TransferEvent::Placed { item, path } => {
                    if let Some(staged) = state.transfers[index].staged.get_mut(item as usize) {
                        *staged = Some(path);
                    }
                }
                TransferEvent::Finished(summary) => match entry_failure(&summary) {
                    Some(failure) => state.board.failed(id, failure, true, now),
                    None => {
                        let running = &mut state.transfers[index];
                        running.finished = true;
                        // Its files are placed, so what the platform holds for them may go while
                        // the rest of the pick runs or waits for Try Again.
                        running.files = Vec::new();
                        running.transfer = None;
                        let pick = running.pick;
                        match state.take_pick(pick) {
                            Pick::Waiting => state.board.finished(id, now),
                            // Queued under the lock, so the picks paste in the order they placed.
                            // The upload shows until the paste leaves the queue, as one that
                            // waits for the terminal to take it has not reached the prompt.
                            // Its Session ended: as on Desktop, the paths go nowhere.
                            Pick::Placed(session, _) if !state.shell.takes(session) => {
                                state.board.finished(id, now)
                            }
                            Pick::Placed(session, texts) => {
                                state.board.sent(id);
                                let last = texts.len().saturating_sub(1);
                                state.pastes.extend(texts.into_iter().enumerate().map(
                                    |(place, text)| Paste {
                                        session,
                                        text,
                                        upload: (place == last).then_some(id),
                                        cancelled: false,
                                    },
                                ));
                                ready = state.terminal.clone();
                            }
                            // Placed, but with paths no shell could take: nothing to try again.
                            Pick::Unpastable => {
                                state.board.failed(id, UploadFailure::Failed, false, now)
                            }
                        }
                    }
                },
                TransferEvent::Failed(error) => match failure(error) {
                    Some((failure, retryable)) => {
                        state.board.failed(id, failure, retryable, now);
                        if !retryable {
                            // Nothing reads them again, so the platform may let them go, even
                            // while a read the transfer started is still held up.
                            unread = std::mem::take(&mut state.transfers[index].files);
                            // The pick can never paste, so the rest of it goes too, and Try
                            // Again does not send it again.
                            let pick = state.transfers[index].pick;
                            let (rest, kept) = std::mem::take(&mut state.transfers)
                                .into_iter()
                                .partition::<Vec<_>, _>(|r| r.pick == pick && r.id != id);
                            state.transfers = kept;
                            let gone: Vec<u64> = rest.iter().map(|r| r.id).collect();
                            state.board.forget(&gone);
                            abandoned = rest;
                        }
                    }
                    // The person cancelled it, and the upload left already.
                    None => drop(state.transfers.remove(index)),
                },
            }
        }
        Self::let_go(unread);
        Self::release(abandoned);
        if let Some(terminal) = ready {
            (terminal.ready)();
        }
        self.changed();
    }

    /// Tells the platform once the upload is due to show, unless something else does first.
    fn wake_at(self: &Arc<Self>, at: Option<Instant>) {
        let Some(at) = at else {
            return;
        };
        let uploads = Arc::downgrade(self);
        let _ = std::thread::Builder::new()
            .name("libspaceterm upload timer".to_owned())
            .spawn(move || {
                std::thread::sleep(at.saturating_duration_since(Instant::now()));
                if let Some(uploads) = Weak::upgrade(&uploads) {
                    uploads.changed();
                }
            });
    }
}

/// What a pick comes to as one of its transfers finishes.
enum Pick {
    /// Others of its transfers still run.
    Waiting,
    /// Every file is placed: the pastes of their paths, for the Session the pick was made in.
    Placed(Session, Vec<String>),
    /// Every file is placed, at paths that cannot be pasted.
    Unpastable,
}

impl State {
    /// Ends the send `terminal` took, if it took the one in progress, dropping its paste when
    /// `taken`. Returns the terminal that shows the Pane when another paste waits for it, as
    /// one that replaced `terminal` may have found the queue taken and gone back to waiting.
    fn settle(&mut self, terminal: &Arc<Terminal>, taken: bool) -> Option<Arc<Terminal>> {
        if !self
            .sending
            .as_ref()
            .is_some_and(|sender| Arc::ptr_eq(sender, terminal))
        {
            return None;
        }
        self.sending = None;
        let goes = taken
            || self
                .pastes
                .front()
                .is_some_and(|paste| paste.cancelled || !self.shell.takes(paste.session));
        if goes
            && let Some(Paste {
                upload: Some(upload),
                ..
            }) = self.pastes.pop_front()
        {
            self.board.finished(upload, Instant::now());
        }
        (!self.pastes.is_empty())
            .then(|| self.terminal.clone())
            .flatten()
    }

    /// Takes the transfers of pick `pick` once every one finished, with the pastes of their
    /// staged paths in the order picked.
    fn take_pick(&mut self, pick: u64) -> Pick {
        if self
            .transfers
            .iter()
            .any(|running| running.pick == pick && !running.finished)
        {
            return Pick::Waiting;
        }
        let (placed, kept) = std::mem::take(&mut self.transfers)
            .into_iter()
            .partition::<Vec<_>, _>(|running| running.pick == pick);
        self.transfers = kept;
        let Some(session) = placed.first().map(|running| running.session) else {
            return Pick::Unpastable;
        };
        let mut staged = placed
            .iter()
            .flat_map(|running| running.places.iter().zip(&running.staged))
            .collect::<Vec<_>>();
        staged.sort_by_key(|(place, _)| **place);
        let paths = staged
            .into_iter()
            .map(|(_, staged)| {
                staged
                    .as_ref()
                    .and_then(|path| std::str::from_utf8(&path.0).ok())
            })
            .collect::<Option<Vec<_>>>();
        match paths.and_then(|paths| remote_paths(&paths, MAX_PASTE_BYTES)) {
            Some(texts) => Pick::Placed(session, texts),
            None => Pick::Unpastable,
        }
    }
}

/// The picked files of one transfer, read through the platform.
struct Picked {
    files: Vec<File>,
    modified: Mtime,
}

impl Picked {
    fn new(files: Vec<File>) -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Self {
            files,
            modified: Mtime {
                seconds: i64::try_from(now.as_secs()).unwrap_or(i64::MAX),
                nanos: now.subsec_nanos(),
            },
        }
    }
}

impl UploadSource for Picked {
    fn entries(&mut self, _cancelled: &dyn Fn() -> bool) -> Result<Vec<SourceItem>, Error> {
        Ok(self
            .files
            .iter()
            .enumerate()
            .map(|(item, file)| SourceItem {
                item: item as u32,
                path: EntryPath(file.name.as_bytes().to_vec()),
                kind: LocalKind::File {
                    size: file.size,
                    // As a file a person saves: theirs to change, everyone's to read.
                    mode: 0o644,
                    mtime: self.modified,
                    hash: None,
                },
            })
            .collect())
    }

    fn open(&mut self, entry: u32) -> Result<Box<dyn SourceFile>, Error> {
        let file = self.files.get(entry as usize).ok_or(Error::NotFound)?;
        Ok(Box::new(PickedFile {
            file: Arc::clone(&file.held),
            size: file.size,
        }))
    }
}

struct PickedFile {
    file: Arc<Held>,
    size: u64,
}

impl SourceFile for PickedFile {
    fn read_at(&mut self, offset: u64, into: &mut [u8]) -> Result<usize, Error> {
        let left = self.size.saturating_sub(offset);
        let length = u32::try_from(into.len().min(usize::try_from(left).unwrap_or(usize::MAX)))
            .unwrap_or(u32::MAX);
        if length == 0 {
            return Ok(0);
        }
        let bytes = self
            .file
            .file
            .read(offset, length)
            .map_err(|_| Error::Unavailable)?;
        // A file that ends before the size it was picked with changed since.
        if bytes.is_empty() || bytes.len() > length as usize {
            return Err(Error::SourceChanged);
        }
        into[..bytes.len()].copy_from_slice(&bytes);
        Ok(bytes.len())
    }

    /// A file that grew since it was picked would otherwise upload as the part it had.
    fn check(&self) -> Result<(), Error> {
        match self.file.file.size() {
            Ok(size) if size == self.size => Ok(()),
            Ok(_) => Err(Error::SourceChanged),
            Err(_) => Err(Error::Unavailable),
        }
    }
}

/// `name` as a name the Machine takes and a paste keeps: no `/` or control character, as a
/// terminal's paste turns a carriage return into a newline, not `.` or `..`, and at most
/// [`MAX_NAME_BYTES`], cut before its extension where it can be.
fn plain(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| if c == '/' || c.is_control() { '_' } else { c })
        .collect();
    let name = match name.trim() {
        "" | "." | ".." => "File".to_owned(),
        _ => name,
    };
    if name.len() <= MAX_NAME_BYTES {
        return name;
    }
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 && name.len() - dot <= 16 => name.split_at(dot),
        _ => (name.as_str(), ""),
    };
    let mut end = MAX_NAME_BYTES - extension.len();
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{extension}", &stem[..end])
}

/// Splits picked names into the fewest groups whose names all differ, even in case and in how
/// accents are encoded, as a Mac's disk usually ignores both, in the order picked, as the places
/// of the names in `names`.
fn batches(names: &[&str]) -> Vec<Vec<usize>> {
    let mut batches: Vec<(HashSet<String>, Vec<usize>)> = Vec::new();
    for (place, name) in names.iter().enumerate() {
        // Full case folding of the decomposed name folds what the disk folds, as final and
        // medial sigma, or ß, ẞ and SS. A name folded further than the disk does only goes in a
        // batch of its own.
        let folded = caseless::default_case_fold_str(&name.nfd().collect::<String>());
        let name: String = folded.nfd().collect();
        match batches.iter_mut().find(|(seen, _)| !seen.contains(&name)) {
            Some((seen, batch)) => {
                seen.insert(name);
                batch.push(place);
            }
            None => batches.push((HashSet::from([name]), vec![place])),
        }
    }
    batches.into_iter().map(|(_, batch)| batch).collect()
}

/// Paths on the Machine quoted for a POSIX shell or fish, each followed by a space, so what is typed or
/// attached next stays a word of its own, as pastes of at most `limit` bytes that end between
/// words. `None` unless each is absolute and free of control characters, which a terminal's
/// paste would change, and fits a paste of its own.
fn remote_paths(paths: &[&str], limit: usize) -> Option<Vec<String>> {
    if paths.is_empty()
        || !paths
            .iter()
            .all(|p| p.starts_with('/') && !p.contains(char::is_control))
    {
        return None;
    }
    let mut pastes = vec![String::new()];
    for path in paths {
        let word = format!(
            "'{}' ",
            path.replace('\'', r#"'"'"'"#).replace('\\', r"'\\'")
        );
        if word.len() > limit {
            return None;
        }
        let last = pastes.last_mut()?;
        if last.len() + word.len() > limit {
            pastes.push(word);
        } else {
            last.push_str(&word);
        }
    }
    Some(pastes)
}

fn refused(error: Error) -> UploadFailure {
    match error {
        Error::InsufficientSpace => UploadFailure::InsufficientSpace,
        Error::NotPermitted => UploadFailure::NotPermitted,
        Error::UploadInProgress => UploadFailure::InUse,
        Error::IntegrityFailed => UploadFailure::Damaged,
        Error::SourceChanged => UploadFailure::Unreadable,
        Error::Unsupported => UploadFailure::Unsupported,
        _ => UploadFailure::Failed,
    }
}

/// Why a transfer stopped, as far as the person can act on it. `None` when the person
/// cancelled it.
/// What the upload shows for `error`, and whether Try Again could mend it; `None` for a cancel.
fn failure(error: TransferError) -> Option<(UploadFailure, bool)> {
    Some(match error {
        TransferError::Cancelled => return None,
        // The file is no longer what was picked, so only a fresh pick reads it again.
        TransferError::Source(Error::SourceChanged) => (UploadFailure::Unreadable, false),
        TransferError::Core(error) => (refused(error), true),
        TransferError::Source(_) => (UploadFailure::Unreadable, true),
        TransferError::Sink(_) => (UploadFailure::Failed, true),
        TransferError::Unsupported => (UploadFailure::Unsupported, true),
        TransferError::Disconnected | TransferError::Route(_) => {
            (UploadFailure::ConnectionLost, true)
        }
    })
}

/// The first entry SpaceTerm Core could not place, if any.
fn entry_failure(summary: &TransferSummary) -> Option<UploadFailure> {
    summary.entries.iter().find_map(|entry| match entry.status {
        EntryStatus::Failed(error) => Some(refused(error)),
        _ => None,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Preparing,
    Sending,
    Failed(UploadFailure),
    Done,
}

#[derive(Clone, Debug)]
struct Upload {
    id: u64,
    /// Bytes read to hash the files, while preparing.
    hashed: u64,
    /// Bytes the Machine holds.
    sent: u64,
    total: u64,
    phase: Phase,
    /// Whether Try Again can start it over once it failed.
    retryable: bool,
    /// Every file is placed, and the upload waits for its paths to paste.
    placed: bool,
}

/// The most an upload's share reaches before every transfer is placed.
const ALMOST_WHOLE: f64 = 0.99;

/// Every transfer one terminal holds as one upload, with when it shows. Time is an input, so
/// the rules hold without a clock.
///
/// Work that begins while nothing is outstanding starts a new batch, and the finished
/// transfers of the previous batch leave the upload.
#[derive(Debug, Default)]
struct Board {
    uploads: Vec<Upload>,
    timer: Option<Timer>,
}

impl Board {
    /// Records a transfer whose size is not known yet. The clock starts with the first
    /// outstanding transfer.
    fn begin(&mut self, id: u64, now: Instant) {
        if !self
            .uploads
            .iter()
            .any(|upload| upload.phase != Phase::Done)
        {
            self.uploads.clear();
        }
        self.uploads.push(Upload {
            id,
            hashed: 0,
            sent: 0,
            total: 0,
            phase: Phase::Preparing,
            retryable: true,
            placed: false,
        });
        self.work_started(now);
    }

    fn preparing(&mut self, id: u64, hashed: u64, total: u64) {
        if let Some(upload) = self.upload(id)
            && upload.phase == Phase::Preparing
        {
            upload.total = total;
            upload.hashed = hashed.min(total);
        }
    }

    /// A report after a failure or the end changes nothing.
    fn progress(&mut self, id: u64, sent: u64, total: u64) {
        if let Some(upload) = self.upload(id)
            && matches!(upload.phase, Phase::Preparing | Phase::Sending)
        {
            upload.phase = Phase::Sending;
            upload.total = total;
            upload.sent = sent.min(total);
        }
    }

    /// Every file of `id` is placed, though the Machine may not have reported the last of its
    /// bytes, or had none to send.
    fn sent(&mut self, id: u64) {
        if let Some(upload) = self.upload(id)
            && matches!(upload.phase, Phase::Preparing | Phase::Sending)
        {
            upload.phase = Phase::Sending;
            upload.sent = upload.total;
            upload.placed = true;
        }
    }

    fn finished(&mut self, id: u64, now: Instant) {
        let Some(upload) = self.upload(id) else {
            return;
        };
        upload.phase = Phase::Done;
        upload.sent = upload.total;
        if self
            .uploads
            .iter()
            .all(|upload| upload.phase == Phase::Done)
            && let Some(timer) = &mut self.timer
        {
            timer.activity = Activity::Succeeded;
            timer.settle(now);
        }
    }

    /// `retryable` says whether Try Again can start it over.
    fn failed(&mut self, id: u64, failure: UploadFailure, retryable: bool, now: Instant) {
        let Some(upload) = self.upload(id) else {
            return;
        };
        upload.phase = Phase::Failed(failure);
        upload.retryable = retryable;
        if let Some(timer) = &mut self.timer {
            timer.settle(now);
            timer.shown_at.get_or_insert(now);
            timer.activity = Activity::Failed;
        }
    }

    /// Every failed transfer Try Again can start over prepares again. Returns the transfers to
    /// restart.
    fn retry(&mut self, now: Instant) -> Vec<u64> {
        let failed = self
            .uploads
            .iter_mut()
            .filter(|upload| upload.retryable && matches!(upload.phase, Phase::Failed(_)))
            .map(|upload| {
                upload.phase = Phase::Preparing;
                upload.hashed = 0;
                upload.id
            })
            .collect::<Vec<_>>();
        if !failed.is_empty() {
            self.work_started(now);
        }
        failed
    }

    /// The transfers `to` begin in the place of `from`, the upload of a pick whose files
    /// arrived, which leaves without having run. The upload keeps its clock, so it does not hide
    /// between the two. With nothing left outstanding, it leaves.
    fn replace(&mut self, from: Option<u64>, to: &[u64], now: Instant) {
        for &id in to {
            self.begin(id, now);
        }
        let Some(from) = from else {
            return;
        };
        self.uploads.retain(|upload| upload.id != from);
        if let Some(timer) = &mut self.timer
            && timer.activity == Activity::Running
            && self
                .uploads
                .iter()
                .all(|upload| upload.phase == Phase::Done)
        {
            timer.settle(now);
            timer.activity = Activity::Cancelled;
        }
    }

    /// The failures Try Again cannot mend leave. The upload shows what remains, and leaves once
    /// nothing does.
    /// The failed transfers Try Again cannot start over.
    fn unmendable(&self) -> Vec<u64> {
        self.uploads
            .iter()
            .filter(|upload| !upload.retryable && matches!(upload.phase, Phase::Failed(_)))
            .map(|upload| upload.id)
            .collect()
    }

    /// Dismiss: the failures Try Again cannot mend leave.
    #[cfg(test)]
    fn dismiss(&mut self) {
        self.forget(&self.unmendable());
    }

    /// Transfers `ids` leave, and the upload shows the rest, if any.
    fn forget(&mut self, ids: &[u64]) {
        self.uploads.retain(|upload| !ids.contains(&upload.id));
        let Some(timer) = &mut self.timer else {
            return;
        };
        if self
            .uploads
            .iter()
            .any(|upload| matches!(upload.phase, Phase::Failed(_)))
        {
            return;
        }
        timer.activity = if self
            .uploads
            .iter()
            .any(|upload| upload.phase != Phase::Done)
        {
            Activity::Running
        } else {
            Activity::Cancelled
        };
    }

    fn cancel(&mut self) {
        self.uploads.clear();
        if let Some(timer) = &mut self.timer {
            timer.activity = Activity::Cancelled;
        }
    }

    /// Every transfer's aggregate, `None` while there is none or every one is done.
    fn status(&self) -> Option<UploadStatus> {
        let phases = || self.uploads.iter().map(|upload| upload.phase);
        // A failure Try Again can mend shows first, while Try Again does something.
        let mut failures = self
            .uploads
            .iter()
            .filter_map(|upload| match upload.phase {
                Phase::Failed(failure) => Some((failure, upload.retryable)),
                _ => None,
            })
            .collect::<Vec<_>>();
        failures.sort_by_key(|(_, retryable)| !retryable);
        let failed = failures.first().map(|(failure, _)| *failure);
        let retryable = failures.first().is_some_and(|(_, retryable)| *retryable);
        let sending = phases().any(|phase| phase == Phase::Sending);
        let phase = match failed {
            Some(failure) => UploadPhase::Failed { failure },
            None if sending => UploadPhase::Uploading,
            None if phases().any(|phase| phase == Phase::Preparing) => UploadPhase::Preparing,
            None => return None,
        };
        let sum = |field: fn(&Upload) -> u64| {
            self.uploads
                .iter()
                .fold(0u64, |sum, upload| sum.saturating_add(field(upload)))
        };
        let total = sum(|upload| upload.total);
        // While any bytes move, the share is of the bytes the Machine holds; before, of the
        // bytes read to prepare them.
        let done = if sending || failed.is_some() {
            sum(|upload| upload.sent)
        } else {
            sum(|upload| upload.hashed)
        };
        let placed = self
            .uploads
            .iter()
            .filter(|upload| !matches!(upload.phase, Phase::Done | Phase::Failed(_)))
            .all(|upload| upload.placed);
        let fraction = if total == 0 {
            if sending && placed { 1.0 } else { 0.0 }
        } else if placed {
            (done as f64 / total as f64).clamp(0.0, 1.0)
        } else {
            // What has yet to report its size adds nothing to `total`, so the share stays
            // short of whole while anything waits to be placed.
            (done as f64 / total as f64).clamp(0.0, ALMOST_WHOLE)
        };
        Some(UploadStatus {
            phase,
            total,
            fraction,
            retryable,
        })
    }

    fn visibility(&self, now: Instant) -> Visibility {
        self.timer
            .map_or(Visibility::Finished, |timer| timer.visibility(now))
    }

    /// When [`Self::visibility`] next changes without another event.
    fn next_change(&self, now: Instant) -> Option<Instant> {
        let timer = self.timer?;
        (timer.visibility(now) == Visibility::Hidden).then_some(timer.started + SHOW_AFTER)
    }

    fn upload(&mut self, id: u64) -> Option<&mut Upload> {
        self.uploads.iter_mut().find(|upload| upload.id == id)
    }

    /// New or restarted work: a pick, or Try Again. Work that starts again while the upload
    /// shows keeps it showing, with no new wait.
    fn work_started(&mut self, now: Instant) {
        match &mut self.timer {
            Some(timer) => {
                timer.settle(now);
                if timer.visibility(now) == Visibility::Finished {
                    timer.started = now;
                    timer.shown_at = None;
                }
                timer.activity = Activity::Running;
            }
            None => {
                self.timer = Some(Timer {
                    started: now,
                    shown_at: None,
                    activity: Activity::Running,
                })
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Activity {
    Running,
    Failed,
    Succeeded,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Visibility {
    /// The work has not run long enough to show.
    Hidden,
    Visible,
    /// Nothing remains to show.
    Finished,
}

/// When the upload shows.
#[derive(Clone, Copy, Debug)]
struct Timer {
    started: Instant,
    shown_at: Option<Instant>,
    activity: Activity,
}

impl Timer {
    fn visibility(&self, now: Instant) -> Visibility {
        match (self.activity, self.shown_at(now)) {
            (Activity::Cancelled | Activity::Succeeded, _) => Visibility::Finished,
            (Activity::Running, None) => Visibility::Hidden,
            (Activity::Running | Activity::Failed, _) => Visibility::Visible,
        }
    }

    /// When the upload showed, or when it would have by `now` had anyone looked.
    fn shown_at(&self, now: Instant) -> Option<Instant> {
        self.shown_at.or_else(|| {
            let due = self.started + SHOW_AFTER;
            (self.activity == Activity::Running && now >= due).then_some(due)
        })
    }

    fn settle(&mut self, now: Instant) {
        self.shown_at = self.shown_at(now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[derive(Clone, Copy, Debug)]
    enum Event {
        Work,
        Fail,
        Succeed,
        Cancel,
        /// The picked files arrive and take the place of the pick's upload.
        Arrive,
    }

    use Event::{Arrive, Cancel, Fail, Succeed, Work};
    use Visibility::{Finished, Hidden, Visible};

    #[test]
    fn the_upload_shows_and_leaves_by_the_timing_rules() {
        let base = Instant::now();
        let at = |ms: u64| base + Duration::from_millis(ms);
        // Each case picks at 0 ms. Before each read, the events due by then apply.
        type Case<'a> = (&'a str, &'a [(u64, Event)], &'a [(u64, Visibility)]);
        let cases: &[Case] = &[
            (
                "quick work never shows",
                &[(300, Succeed)],
                &[(0, Hidden), (300, Finished), (600, Finished)],
            ),
            (
                "running work shows at 500 ms",
                &[],
                &[(499, Hidden), (500, Visible), (5_000, Visible)],
            ),
            (
                "success leaves at once",
                &[(700, Succeed)],
                &[(699, Visible), (700, Finished)],
            ),
            (
                "failure shows at once and stays",
                &[(100, Fail)],
                &[(100, Visible), (60_000, Visible)],
            ),
            (
                "cancel leaves at once",
                &[(700, Cancel)],
                &[(600, Visible), (700, Finished)],
            ),
            (
                "cancel before showing never shows",
                &[(200, Cancel)],
                &[(200, Finished)],
            ),
            (
                "try again while shown stays shown until success",
                &[(100, Fail), (200, Work), (300, Succeed)],
                &[(200, Visible), (299, Visible), (300, Finished)],
            ),
            (
                "a second pick while hidden keeps the first clock",
                &[(300, Work)],
                &[(499, Hidden), (500, Visible)],
            ),
            (
                "picked files arriving while shown keep it shown",
                &[(700, Arrive)],
                &[(700, Visible), (701, Visible)],
            ),
            (
                "picked files arriving while hidden keep the first clock",
                &[(300, Arrive)],
                &[(499, Hidden), (500, Visible)],
            ),
            (
                "a pick after it finished starts a new clock",
                &[(100, Succeed), (1_000, Work)],
                &[(1_499, Hidden), (1_500, Visible)],
            ),
        ];
        for (name, events, reads) in cases {
            let mut board = Board::default();
            board.begin(0, base);
            let mut next = 1;
            let mut pending = events.iter().peekable();
            for (ms, expected) in *reads {
                while let Some((event_ms, event)) = pending.next_if(|(event_ms, _)| event_ms <= ms)
                {
                    let now = at(*event_ms);
                    match event {
                        // Try Again when a transfer failed, otherwise another pick.
                        Work => {
                            if board.retry(now).is_empty() {
                                board.begin(next, now);
                                next += 1;
                            }
                        }
                        Fail => board.failed(0, UploadFailure::Failed, true, now),
                        Succeed => {
                            for id in 0..next {
                                board.finished(id, now);
                            }
                        }
                        Cancel => board.cancel(),
                        Arrive => {
                            board.replace(Some(0), &[next], now);
                            next += 1;
                        }
                    }
                }
                assert_eq!(board.visibility(at(*ms)), *expected, "{name} at {ms} ms");
            }
        }
    }

    #[test]
    fn placed_files_show_as_sent_while_their_paths_wait() {
        let mut board = Board::default();
        board.begin(1, Instant::now());
        // An empty file is placed with no byte to send.
        board.sent(1);
        let status = board.status().unwrap();
        assert_eq!(
            (status.phase, status.total, status.fraction),
            (UploadPhase::Uploading, 0, 1.0)
        );
        // Another pick, still preparing, has yet to send anything.
        board.begin(2, Instant::now());
        assert_eq!(board.status().unwrap().fraction, 0.0);
    }

    #[test]
    fn a_pick_yet_to_report_its_size_keeps_progress_short_of_whole() {
        let now = Instant::now();
        let mut board = Board::default();
        board.begin(1, now);
        board.progress(1, 100, 100);
        board.sent(1);
        assert_eq!(board.status().unwrap().fraction, 1.0);
        board.begin(2, now);
        assert!(board.status().unwrap().fraction < 1.0);
    }

    #[test]
    fn a_file_that_changed_since_it_was_picked_is_not_tried_again() {
        assert_eq!(
            failure(TransferError::Source(Error::SourceChanged)),
            Some((UploadFailure::Unreadable, false))
        );
        assert_eq!(
            failure(TransferError::Source(Error::Unavailable)),
            Some((UploadFailure::Unreadable, true))
        );
        assert_eq!(failure(TransferError::Cancelled), None);
    }

    /// A transfer of pick `pick` whose file counts its release in `released`.
    fn counted_running(id: u64, pick: u64, released: &Arc<AtomicUsize>) -> Running {
        Running {
            id,
            pick,
            session: [1; 32],
            places: vec![0],
            files: vec![File {
                name: "a.txt".to_owned(),
                size: 1,
                held: Arc::new(Held::new(Arc::new(Counted(Arc::clone(released))))),
            }],
            staged: vec![None],
            finished: false,
            attempt: 0,
            transfer: None,
        }
    }

    fn wait_for(released: &AtomicUsize, count: usize) {
        let until = Instant::now() + RELEASE_AFTER + Duration::from_secs(1);
        while Instant::now() < until {
            if released.load(Ordering::SeqCst) == count {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(released.load(Ordering::SeqCst), count);
    }

    #[test]
    fn a_file_that_changed_ends_its_whole_pick() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        let released = Arc::new(AtomicUsize::new(0));
        {
            let now = Instant::now();
            let mut state = uploads.lock();
            state.transfers = [(1, 1), (2, 1), (3, 3)]
                .map(|(id, pick)| counted_running(id, pick, &released))
                .into();
            for id in [1, 2, 3] {
                state.board.begin(id, now);
            }
            state
                .board
                .failed(2, UploadFailure::InsufficientSpace, true, now);
        }
        // A read of the failed transfer the provider holds up keeps its file.
        let stalled = Arc::clone(&uploads.lock().transfers[0].files[0].held);
        uploads.event(
            1,
            0,
            TransferEvent::Failed(TransferError::Source(Error::SourceChanged)),
        );
        let state = uploads.lock();
        let left: Vec<u64> = state.transfers.iter().map(|r| r.id).collect();
        assert_eq!(left, [1, 3], "the rest of the pick could never paste");
        // Try Again would mend nothing in the pick, so Dismiss shows.
        assert!(!state.board.status().unwrap().retryable);
        drop(state);
        wait_for(&released, 2);
        drop(stalled);
    }

    #[test]
    fn dismiss_lets_go_of_the_pick_a_failure_ended() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        let released = Arc::new(AtomicUsize::new(0));
        let running = |id: u64, pick: u64| counted_running(id, pick, &released);
        {
            let now = Instant::now();
            let mut state = uploads.lock();
            state.transfers = vec![running(1, 1), running(2, 1), running(3, 3)];
            for id in [1, 2, 3] {
                state.board.begin(id, now);
            }
            state.board.failed(1, UploadFailure::Unreadable, false, now);
        }
        uploads.dismiss();
        let left: Vec<u64> = uploads.lock().transfers.iter().map(|r| r.id).collect();
        assert_eq!(left, [3], "the rest of the failed pick could never paste");
        wait_for(&released, 2);
    }

    #[test]
    fn concurrent_transfers_fold_into_one_upload() {
        let base = Instant::now();
        let at = |ms: u64| base + Duration::from_millis(ms);
        let mut board = Board::default();
        assert_eq!(board.status(), None);

        board.begin(1, at(0));
        board.preparing(1, 250, 1_000);
        let status = board.status().unwrap();
        assert_eq!(
            (status.phase, status.total, status.fraction),
            (UploadPhase::Preparing, 1_000, 0.25)
        );

        board.begin(2, at(100));
        board.progress(1, 500, 1_000);
        board.progress(2, 1_500, 3_000);
        let status = board.status().unwrap();
        assert_eq!(
            (status.phase, status.total, status.fraction),
            (UploadPhase::Uploading, 4_000, 0.5)
        );

        board.failed(2, UploadFailure::InsufficientSpace, true, at(200));
        assert_eq!(
            board.status().unwrap().phase,
            UploadPhase::Failed {
                failure: UploadFailure::InsufficientSpace
            }
        );
        assert_eq!(board.visibility(at(200)), Visible);
        assert_eq!(board.retry(at(300)), vec![2]);
        assert_eq!(board.status().unwrap().phase, UploadPhase::Uploading);

        board.finished(1, at(400));
        board.finished(2, at(500));
        assert_eq!(board.status(), None);
        assert_eq!(board.visibility(at(500)), Finished);

        // A pick after everything finished starts a fresh batch without the finished transfers.
        board.begin(3, at(2_000));
        assert_eq!(board.status().unwrap().total, 0);
        assert_eq!(board.next_change(at(2_000)), Some(at(2_500)));
    }

    #[test]
    fn try_again_starts_over_only_what_it_can() {
        let base = Instant::now();
        let mut board = Board::default();
        board.begin(1, base);
        board.failed(1, UploadFailure::Unreadable, false, base);
        let status = board.status().unwrap();
        assert_eq!(
            (status.phase, status.retryable),
            (
                UploadPhase::Failed {
                    failure: UploadFailure::Unreadable
                },
                false
            )
        );
        assert_eq!(board.visibility(base), Visible);

        // A failure Try Again can mend shows over one it cannot.
        board.begin(2, base);
        board.failed(2, UploadFailure::ConnectionLost, true, base);
        let status = board.status().unwrap();
        assert_eq!(
            (status.phase, status.retryable),
            (
                UploadPhase::Failed {
                    failure: UploadFailure::ConnectionLost
                },
                true
            )
        );
        assert_eq!(board.retry(base), vec![2]);
        board.finished(2, base);
        assert!(!board.status().unwrap().retryable);
        assert_eq!(board.visibility(base), Visible);
    }

    #[test]
    fn dismiss_clears_only_what_try_again_cannot_mend() {
        let base = Instant::now();
        let mut board = Board::default();
        board.begin(1, base);
        board.progress(1, 100, 1_000);
        board.begin(2, base);
        board.failed(2, UploadFailure::Unreadable, false, base);
        board.dismiss();
        let status = board.status().unwrap();
        assert_eq!(
            (status.phase, status.total, status.fraction),
            (UploadPhase::Uploading, 1_000, 0.1)
        );
        assert_eq!(board.visibility(base), Visible);

        // With nothing else outstanding, the upload leaves.
        board.finished(1, base);
        board.begin(3, base);
        board.failed(3, UploadFailure::Failed, false, base);
        board.dismiss();
        assert_eq!(board.status(), None);
        assert_eq!(board.visibility(base), Finished);
    }

    /// A terminal that counts how often it is told a paste waits.
    fn shown() -> (Arc<Terminal>, Arc<std::sync::atomic::AtomicUsize>) {
        let told = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = Arc::clone(&told);
        let terminal = Arc::new(Terminal {
            ready: Box::new(move || {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }),
            changed: Box::new(|| {}),
        });
        (terminal, told)
    }

    #[test]
    fn staged_paths_wait_in_the_pane_for_the_terminal_that_shows_it() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        let (a, b) = ([1; 32], [2; 32]);
        uploads.lock().pastes.extend([
            Paste::new(a, "first", None),
            Paste::new(b, "other session", None),
            Paste::new(a, "second", None),
            Paste::new(a, "third", None),
        ]);
        let ((old, _), (new, told)) = (shown(), shown());
        uploads.show_in(Arc::clone(&old));
        assert_eq!(
            uploads.take_paste(&new, a, str::to_owned),
            None,
            "not shown"
        );
        assert_eq!(
            uploads.take_paste(&old, a, str::to_owned).as_deref(),
            Some("first")
        );
        // One at a time.
        assert_eq!(uploads.take_paste(&old, a, str::to_owned), None);
        // Refused without a write: it waits for the next chance.
        uploads.pasted(&old, false);
        assert_eq!(
            uploads.take_paste(&old, a, str::to_owned).as_deref(),
            Some("first")
        );
        uploads.pasted(&old, true);

        // A terminal that replaces it waits for the old one's send, and is told once that send
        // ends with pastes left; an answer the old one hears after that changes nothing.
        assert_eq!(
            uploads.take_paste(&old, a, str::to_owned).as_deref(),
            Some("second"),
            "drops another Session's paste"
        );
        uploads.show_in(Arc::clone(&new));
        let before = told.load(std::sync::atomic::Ordering::SeqCst);
        assert_eq!(
            uploads.take_paste(&new, a, str::to_owned),
            None,
            "the old send is unanswered"
        );
        uploads.leave(&old);
        assert_eq!(told.load(std::sync::atomic::Ordering::SeqCst), before + 1);
        uploads.pasted(&old, false);
        assert_eq!(
            uploads.take_paste(&new, a, str::to_owned).as_deref(),
            Some("third")
        );
        uploads.pasted(&new, true);
        assert!(uploads.idle());
    }

    #[test]
    fn the_upload_stays_until_its_staged_paths_leave_the_queue() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        let (a, b) = ([1; 32], [2; 32]);
        let now = Instant::now();
        {
            let mut state = uploads.lock();
            for id in [1, 2] {
                state.board.begin(id, now);
                state.board.progress(id, 10, 10);
            }
            // A pick's paste in two parts, then a pick made in a Session that ended.
            state.pastes.extend([
                Paste::new(a, "first part", None),
                Paste::new(a, "last part", Some(1)),
                Paste::new(b, "ended", Some(2)),
            ]);
        }
        let sending = || uploads.lock().board.status().map(|status| status.phase);
        let (terminal, _) = shown();
        uploads.show_in(Arc::clone(&terminal));
        assert_eq!(
            uploads.take_paste(&terminal, a, str::to_owned).as_deref(),
            Some("first part")
        );
        assert_eq!(
            sending(),
            Some(UploadPhase::Uploading),
            "nothing pasted yet"
        );
        uploads.pasted(&terminal, true);
        assert_eq!(
            uploads.take_paste(&terminal, a, str::to_owned).as_deref(),
            Some("last part")
        );
        assert_eq!(
            sending(),
            Some(UploadPhase::Uploading),
            "the paste that goes nowhere left, the one sent waits"
        );
        uploads.pasted(&terminal, true);
        assert_eq!(sending(), None);

        // Cancel, while the upload shows, takes back the paths that have not gone, and the one
        // being sent goes even when that wrote nothing.
        uploads.lock().pastes.extend([
            Paste::new(a, "sending", None),
            Paste::new(a, "waiting", None),
        ]);
        assert_eq!(
            uploads.take_paste(&terminal, a, str::to_owned).as_deref(),
            Some("sending")
        );
        uploads.cancel();
        uploads.pasted(&terminal, false);
        assert_eq!(uploads.take_paste(&terminal, a, str::to_owned), None);
    }

    #[test]
    fn cancel_waits_for_a_paste_being_sent() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        let a = [1; 32];
        uploads.lock().pastes.extend([
            Paste::new(a, "sending", None),
            Paste::new(a, "waiting", None),
        ]);
        let (terminal, _) = shown();
        uploads.show_in(Arc::clone(&terminal));
        let order = Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            uploads.take_paste(&terminal, a, |_| {
                scope.spawn(|| {
                    uploads.cancel();
                    order.lock().unwrap().push("cancelled");
                });
                std::thread::sleep(Duration::from_millis(100));
                order.lock().unwrap().push("sent");
            });
        });
        assert_eq!(*order.lock().unwrap(), ["sent", "cancelled"]);
        uploads.pasted(&terminal, false);
        assert_eq!(uploads.take_paste(&terminal, a, str::to_owned), None);
    }

    #[test]
    fn staged_paths_of_a_shell_that_ended_go_nowhere() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        let a = [1; 32];
        let released = Arc::new(AtomicUsize::new(0));
        {
            let now = Instant::now();
            let mut state = uploads.lock();
            for id in [1, 2] {
                state.board.begin(id, now);
            }
            state.board.sent(1);
            state.pastes.extend([
                Paste::new(a, "sending", None),
                Paste::new(a, "waiting", Some(1)),
            ]);
            state.transfers = vec![counted_running(2, 2, &released)];
        }
        let (terminal, _) = shown();
        uploads.show_in(Arc::clone(&terminal));
        assert_eq!(
            uploads.take_paste(&terminal, a, str::to_owned).as_deref(),
            Some("sending")
        );
        uploads.found(&terminal, None);
        assert_eq!(uploads.lock().pastes.len(), 1, "the paste being sent waits");
        uploads.pasted(&terminal, false);
        assert!(uploads.lock().pastes.is_empty());

        // A pick made in that Session that places later pastes nothing, and its upload leaves.
        uploads.event(
            2,
            0,
            TransferEvent::Placed {
                item: 0,
                path: MachinePath(b"/staged/a.txt".to_vec()),
            },
        );
        uploads.event(
            2,
            0,
            TransferEvent::Finished(TransferSummary {
                entries: Vec::new(),
            }),
        );
        let state = uploads.lock();
        assert!(state.pastes.is_empty());
        assert_eq!(state.board.status(), None);
    }

    #[test]
    fn dropping_the_last_paste_of_an_ended_session_tells_the_terminal() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        let changed = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = Arc::clone(&changed);
        let terminal = Arc::new(Terminal {
            ready: Box::new(|| {}),
            changed: Box::new(move || {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }),
        });
        {
            let mut state = uploads.lock();
            state.board.begin(1, Instant::now());
            state
                .pastes
                .push_back(Paste::new([2; 32], "ended", Some(1)));
        }
        uploads.show_in(Arc::clone(&terminal));
        let before = changed.load(std::sync::atomic::Ordering::SeqCst);
        assert_eq!(uploads.take_paste(&terminal, [1; 32], str::to_owned), None);
        assert_eq!(
            changed.load(std::sync::atomic::Ordering::SeqCst),
            before + 1
        );
        assert_eq!(uploads.status(), None);
    }

    #[test]
    fn retired_uploads_take_no_picks() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        uploads.retire(false);
        uploads.attach(Vec::new(), true, [1; 32], None);
        assert_eq!(uploads.status(), None);
        assert!(uploads.idle());
    }

    /// A picked file that counts its releases.
    struct Counted(Arc<std::sync::atomic::AtomicUsize>);

    impl AttachmentFile for Counted {
        fn read(&self, _offset: u64, _length: u32) -> Result<Vec<u8>, AttachmentError> {
            Ok(Vec::new())
        }
        fn size(&self) -> Result<u64, AttachmentError> {
            Ok(1)
        }
        fn release(&self) {
            self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
    }

    #[test]
    fn a_pick_cancelled_while_the_platform_reads_it_uploads_nothing() {
        let uploads = Uploads::new([0; 32], Box::new(|_| None));
        let released = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let picked = || {
            vec![Attachment {
                name: "a.txt".to_owned(),
                size: 1,
                file: Arc::new(Counted(Arc::clone(&released))),
            }]
        };
        let pick = AttachmentPick::new(Arc::clone(&uploads), [1; 32]);
        pick.selected();
        assert!(!uploads.idle(), "it shows as preparing");
        assert!(!pick.cancelled());
        uploads.cancel();
        assert!(pick.cancelled(), "the platform stops reading");
        pick.attach(picked(), false);
        assert_eq!(released.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(uploads.idle());

        // Not cancelled, it goes on to start, which fails here with no Machine to reach.
        let pick = AttachmentPick::new(Arc::clone(&uploads), [1; 32]);
        pick.selected();
        pick.attach(picked(), false);
        assert!(!pick.cancelled());
        assert!(!uploads.idle());

        // A Pane that is gone takes nothing.
        let pick = AttachmentPick::new(Arc::clone(&uploads), [1; 32]);
        uploads.retire(false);
        pick.selected();
        assert!(pick.cancelled());
    }

    #[test]
    fn picked_files_of_one_name_go_to_separate_transfers_in_the_order_picked() {
        let names = ["notes.txt", "notes.txt", "photo.heic", "Notes.TXT"];
        assert_eq!(batches(&names), [vec![0, 2], vec![1], vec![3]]);
        // One accent composed, and the other as a letter and a combining mark.
        let names = ["Caf\u{e9}.txt", "Cafe\u{301}.txt", "CAF\u{c9}.TXT"];
        assert_eq!(batches(&names), [vec![0], vec![1], vec![2]]);
        // Letters whose cases fold together, as a Mac's disk folds them.
        let names = [
            "\u{3c3}.txt",
            "\u{3c2}.txt",
            "Stra\u{df}e.txt",
            "STRASSE.txt",
        ];
        assert_eq!(batches(&names), [vec![0, 2], vec![1, 3]]);
        let names = ["Stra\u{df}e.txt", "STRA\u{1e9e}E.txt"];
        assert_eq!(batches(&names), [vec![0], vec![1]]);
        assert!(batches(&[]).is_empty());
    }

    #[test]
    fn staged_paths_paste_quoted_for_a_shell() {
        assert_eq!(
            remote_paths(&["/u/a b.png", "/u/it's.txt"], MAX_PASTE_BYTES),
            Some(vec![r#"'/u/a b.png' '/u/it'"'"'s.txt' "#.to_owned()])
        );
        // Fish reads `\\` within single quotes as one backslash, so backslashes go outside them.
        assert_eq!(
            remote_paths(&[r"/u/a\\b.txt"], MAX_PASTE_BYTES),
            Some(vec![r"'/u/a'\\''\\'b.txt' ".to_owned()])
        );
        assert_eq!(remote_paths(&["relative"], MAX_PASTE_BYTES), None);
        // A terminal's paste turns a carriage return into a newline, even inside quotes.
        assert_eq!(remote_paths(&["/u/a\rb.txt"], MAX_PASTE_BYTES), None);
        assert_eq!(remote_paths(&[], MAX_PASTE_BYTES), None);
    }

    #[test]
    fn staged_paths_too_long_for_one_paste_split_between_words() {
        // Each word is the path, two quotes and a space: 9 bytes here.
        assert_eq!(
            remote_paths(&["/a.txt", "/b.txt", "/c.txt"], 18),
            Some(vec![
                "'/a.txt' '/b.txt' ".to_owned(),
                "'/c.txt' ".to_owned()
            ])
        );
        assert_eq!(remote_paths(&["/long.txt"], 8), None);
    }

    #[test]
    fn a_name_the_machine_cannot_take_becomes_one_it_can() {
        assert_eq!(plain("a/b.txt"), "a_b.txt");
        assert_eq!(plain("report\r2026\n.txt"), "report_2026_.txt");
        assert_eq!(plain(".."), "File");
        assert_eq!(plain(""), "File");
        let long = format!("{}.jpeg", "é".repeat(200));
        let cut = plain(&long);
        assert!(
            cut.len() <= MAX_NAME_BYTES && cut.ends_with(".jpeg"),
            "{cut}"
        );
    }
}
