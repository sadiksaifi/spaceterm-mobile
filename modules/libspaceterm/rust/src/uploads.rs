//! Attaching files to a Pane: the files a person picks upload to the Pane's Upload Staging on its
//! Machine (ADR 0070), and the staged paths paste into its terminal, as a drop does on Desktop.
//!
//! - Each pick becomes one transfer, or one per group of files whose names differ, since one
//!   transfer stages its files side by side. A Pane may run several at once, and they show as
//!   one upload.
//! - Once every transfer of a pick placed its files, the pick pastes all its staged paths, quoted
//!   for a POSIX shell, in the order picked, each followed by a space. A paste waits while the
//!   terminal is not live. While a transfer of the pick failed, nothing is pasted until Try
//!   Again places it.
//! - The upload shows once work has run for [`SHOW_AFTER`], so a quick one never shows, and at
//!   once when it fails, so Try Again is reachable. It leaves the moment every transfer
//!   succeeds, as the paths paste, and the moment the person cancels.
//! - Cancel cancels every transfer, which discards its partial files. Try Again starts each
//!   failed transfer over, and SpaceTerm Core continues the files it already holds.
//! - Letting the terminal go cancels its transfers, as closing a Pane does on Desktop.
use spaceterm_client::hierarchy::Id;
use spaceterm_client::transfer::{
    Destination, EntryPath, EntryStatus, Error, LocalKind, MachinePath, Mtime, Owner, ResumePolicy,
    SourceFile, SourceItem, Transfer, TransferError, TransferEvent, TransferPhase, TransferSummary,
    Transfers, UploadSource,
};
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How long work runs before the upload shows. Work that ends sooner never shows it.
pub(crate) const SHOW_AFTER: Duration = Duration::from_millis(500);
/// How long an upload keeps reconnecting after its connection ends, as while the phone is
/// locked or changes networks, as a drop on Desktop does.
const RECONNECT_FOR: Duration = Duration::from_secs(600);
/// The longest a name may be on the Machine, in bytes.
const MAX_NAME_BYTES: usize = 255;

/// One picked file, which the platform reads from wherever its picker left it. Calls come from
/// background threads, one at a time for each file.
#[uniffi::export(with_foreign)]
pub trait AttachmentFile: Send + Sync {
    /// Up to `length` bytes from `offset`: fewer only at the end of the file, none past it.
    fn read(&self, offset: u64, length: u32) -> Result<Vec<u8>, AttachmentError>;
}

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

/// What the upload shows while it shows.
#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct UploadStatus {
    pub phase: UploadPhase,
    /// Every picked file's bytes, or zero until the transfers know them.
    pub total: u64,
    /// The share of the phase done, from zero to one: bytes read to prepare them while
    /// preparing, bytes the Machine holds while uploading.
    pub fraction: f64,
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

/// What the uploads need from their terminal.
pub(crate) struct Terminal {
    pub(crate) pane: Id,
    /// Starts transfers with the Pane's Machine, `None` once the Machine is not paired.
    pub(crate) transfers: Box<dyn Fn(ResumePolicy) -> Option<Transfers> + Send + Sync>,
    /// Pastes text into the terminal now. False when it cannot take it yet, as while it is not
    /// live, so the paste waits for [`Uploads::flush`].
    pub(crate) paste: Box<dyn Fn(&str) -> bool + Send + Sync>,
    /// Tells the platform to read [`Uploads::status`] again.
    pub(crate) changed: Box<dyn Fn() + Send + Sync>,
}

/// One Pane terminal's uploads.
pub(crate) struct Uploads {
    terminal: Terminal,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    board: Board,
    transfers: Vec<Running>,
    /// Staged paths that wait for the terminal, oldest first.
    pastes: VecDeque<String>,
    next: u64,
    closed: bool,
}

/// One transfer a pick started.
struct Running {
    id: u64,
    /// The pick the transfer belongs to, named by its first transfer.
    pick: u64,
    /// The place of each of `files` among the pick's files.
    places: Vec<usize>,
    /// The picked files, kept so Try Again can send them again.
    files: Vec<Attachment>,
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
    pub(crate) fn new(terminal: Terminal) -> Arc<Self> {
        Arc::new(Self {
            terminal,
            state: Mutex::new(State::default()),
        })
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Uploads `files`, picked together, to the Pane's Upload Staging.
    pub(crate) fn attach(self: &Arc<Self>, files: Vec<Attachment>) {
        if files.is_empty() {
            return;
        }
        let files: Vec<Attachment> = files
            .into_iter()
            .map(|file| Attachment {
                name: plain(&file.name),
                ..file
            })
            .collect();
        let now = Instant::now();
        {
            let mut state = self.lock();
            if state.closed {
                return;
            }
            let pick = state.next;
            let names: Vec<&str> = files.iter().map(|file| file.name.as_str()).collect();
            for places in batches(&names) {
                let id = state.next;
                state.next += 1;
                state.board.begin(id, now);
                let batch: Vec<Attachment> = places.iter().map(|&p| files[p].clone()).collect();
                let transfer = self.start(id, 0, &batch);
                let failed = transfer.is_none();
                state.transfers.push(Running {
                    id,
                    pick,
                    staged: vec![None; batch.len()],
                    places,
                    files: batch,
                    finished: false,
                    attempt: 0,
                    transfer,
                });
                if failed {
                    state.board.failed(id, UploadFailure::ConnectionLost, now);
                }
            }
            self.wake_at(state.board.next_change(now));
        }
        (self.terminal.changed)();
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
    /// whose pick had not finished pastes nothing.
    pub(crate) fn cancel(&self) {
        let cancelled = {
            let mut state = self.lock();
            state.board.cancel();
            std::mem::take(&mut state.transfers)
        };
        drop(cancelled);
        (self.terminal.changed)();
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
                    state.board.failed(id, UploadFailure::ConnectionLost, now);
                }
            }
            self.wake_at(state.board.next_change(now));
        }
        (self.terminal.changed)();
    }

    /// Pastes the staged paths that wait, in turn, as far as the terminal takes them.
    pub(crate) fn flush(&self) {
        loop {
            let Some(text) = self.lock().pastes.pop_front() else {
                return;
            };
            if !(self.terminal.paste)(&text) {
                self.lock().pastes.push_front(text);
                return;
            }
        }
    }

    /// Cancels every transfer and takes no more: the terminal is gone.
    pub(crate) fn close(&self) {
        let cancelled = {
            let mut state = self.lock();
            state.closed = true;
            state.board = Board::default();
            state.pastes.clear();
            std::mem::take(&mut state.transfers)
        };
        drop(cancelled);
    }

    /// Starts the transfer of `files` and follows its events as attempt `attempt` of `id`.
    /// `None` when the Machine is not paired any more.
    fn start(
        self: &Arc<Self>,
        id: u64,
        attempt: u64,
        files: &[Attachment],
    ) -> Option<Transfer<MachinePath>> {
        let transfers = (self.terminal.transfers)(ResumePolicy {
            reconnect_for: RECONNECT_FOR,
            ..ResumePolicy::default()
        })?;
        let transfer = transfers.upload(
            Box::new(Picked::new(files.to_vec())),
            Destination::Staging {
                owner: Owner::Pane(self.terminal.pane),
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
        let paste = {
            let mut state = self.lock();
            let state = &mut *state;
            let Some(index) = state
                .transfers
                .iter()
                .position(|r| r.id == id && r.attempt == attempt)
            else {
                return;
            };
            let mut paste = false;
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
                    Some(failure) => state.board.failed(id, failure, now),
                    None => {
                        state.board.finished(id, now);
                        state.transfers[index].finished = true;
                        let pick = state.transfers[index].pick;
                        paste = state.queue_paste(pick);
                    }
                },
                TransferEvent::Failed(error) => match failure(error) {
                    Some(failure) => state.board.failed(id, failure, now),
                    // The person cancelled it, and the upload left already.
                    None => drop(state.transfers.remove(index)),
                },
            }
            paste
        };
        if paste {
            self.flush();
        }
        (self.terminal.changed)();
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
                    (uploads.terminal.changed)();
                }
            });
    }
}

impl State {
    /// Queues the staged paths of pick `pick`, in the order picked, once every transfer of the
    /// pick finished. True when it queued them.
    fn queue_paste(&mut self, pick: u64) -> bool {
        if self
            .transfers
            .iter()
            .any(|running| running.pick == pick && !running.finished)
        {
            return false;
        }
        let (placed, kept) = std::mem::take(&mut self.transfers)
            .into_iter()
            .partition::<Vec<_>, _>(|running| running.pick == pick);
        self.transfers = kept;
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
        match paths.and_then(|paths| remote_paths(&paths)) {
            Some(text) => {
                self.pastes.push_back(text);
                true
            }
            None => false,
        }
    }
}

/// The picked files of one transfer, read through the platform.
struct Picked {
    files: Vec<Attachment>,
    modified: Mtime,
}

impl Picked {
    fn new(files: Vec<Attachment>) -> Self {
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
            file: Arc::clone(&file.file),
            size: file.size,
        }))
    }
}

struct PickedFile {
    file: Arc<dyn AttachmentFile>,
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
            .read(offset, length)
            .map_err(|_| Error::Unavailable)?;
        // A file that ends before the size it was picked with changed since.
        if bytes.is_empty() || bytes.len() > length as usize {
            return Err(Error::SourceChanged);
        }
        into[..bytes.len()].copy_from_slice(&bytes);
        Ok(bytes.len())
    }

    fn check(&self) -> Result<(), Error> {
        Ok(())
    }
}

/// `name` as a name the Machine takes: no `/` or NUL, not `.` or `..`, and at most
/// [`MAX_NAME_BYTES`], cut before its extension where it can be.
fn plain(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| if c == '/' || c == '\0' { '_' } else { c })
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

/// Splits picked names into the fewest groups whose names all differ, in the order picked, as
/// the places of the names in `names`.
fn batches(names: &[&str]) -> Vec<Vec<usize>> {
    let mut batches: Vec<(HashSet<&str>, Vec<usize>)> = Vec::new();
    for (place, name) in names.iter().enumerate() {
        match batches.iter_mut().find(|(seen, _)| !seen.contains(name)) {
            Some((seen, batch)) => {
                seen.insert(name);
                batch.push(place);
            }
            None => batches.push((HashSet::from([*name]), vec![place])),
        }
    }
    batches.into_iter().map(|(_, batch)| batch).collect()
}

/// Paths on the Machine quoted for a POSIX shell, each followed by a space, so what is typed or
/// attached next stays a word of its own. `None` unless each is absolute and free of NUL.
fn remote_paths(paths: &[&str]) -> Option<String> {
    if paths.is_empty()
        || !paths
            .iter()
            .all(|p| p.starts_with('/') && !p.contains('\0'))
    {
        return None;
    }
    let words = paths
        .iter()
        .map(|path| format!("'{}' ", path.replace('\'', "'\"'\"'")))
        .collect::<String>();
    Some(words)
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
fn failure(error: TransferError) -> Option<UploadFailure> {
    Some(match error {
        TransferError::Cancelled => return None,
        TransferError::Core(error) => refused(error),
        TransferError::Source(_) => UploadFailure::Unreadable,
        TransferError::Sink(_) => UploadFailure::Failed,
        TransferError::Unsupported => UploadFailure::Unsupported,
        TransferError::Disconnected | TransferError::Route(_) => UploadFailure::ConnectionLost,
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
}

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

    fn failed(&mut self, id: u64, failure: UploadFailure, now: Instant) {
        let Some(upload) = self.upload(id) else {
            return;
        };
        upload.phase = Phase::Failed(failure);
        if let Some(timer) = &mut self.timer {
            timer.settle(now);
            timer.shown_at.get_or_insert(now);
            timer.activity = Activity::Failed;
        }
    }

    /// Every failed transfer prepares again. Returns the transfers to restart.
    fn retry(&mut self, now: Instant) -> Vec<u64> {
        let failed = self
            .uploads
            .iter_mut()
            .filter(|upload| matches!(upload.phase, Phase::Failed(_)))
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

    fn cancel(&mut self) {
        self.uploads.clear();
        if let Some(timer) = &mut self.timer {
            timer.activity = Activity::Cancelled;
        }
    }

    /// Every transfer's aggregate, `None` while there is none or every one is done.
    fn status(&self) -> Option<UploadStatus> {
        let phases = || self.uploads.iter().map(|upload| upload.phase);
        let failed = phases().find_map(|phase| match phase {
            Phase::Failed(failure) => Some(failure),
            _ => None,
        });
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
        let fraction = if total == 0 {
            0.0
        } else {
            (done as f64 / total as f64).clamp(0.0, 1.0)
        };
        Some(UploadStatus {
            phase,
            total,
            fraction,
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

    #[derive(Clone, Copy, Debug)]
    enum Event {
        Work,
        Fail,
        Succeed,
        Cancel,
    }

    use Event::{Cancel, Fail, Succeed, Work};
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
                        Fail => board.failed(0, UploadFailure::Failed, now),
                        Succeed => {
                            for id in 0..next {
                                board.finished(id, now);
                            }
                        }
                        Cancel => board.cancel(),
                    }
                }
                assert_eq!(board.visibility(at(*ms)), *expected, "{name} at {ms} ms");
            }
        }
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

        board.failed(2, UploadFailure::InsufficientSpace, at(200));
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
    fn picked_files_of_one_name_go_to_separate_transfers_in_the_order_picked() {
        let names = ["notes.txt", "notes.txt", "photo.heic", "notes.txt"];
        assert_eq!(batches(&names), [vec![0, 2], vec![1], vec![3]]);
        assert!(batches(&[]).is_empty());
    }

    #[test]
    fn staged_paths_paste_quoted_for_a_shell() {
        assert_eq!(
            remote_paths(&["/u/a b.png", "/u/it's.txt"]).as_deref(),
            Some(r#"'/u/a b.png' '/u/it'"'"'s.txt' "#)
        );
        assert_eq!(remote_paths(&["relative"]), None);
        assert_eq!(remote_paths(&[]), None);
    }

    #[test]
    fn a_name_the_machine_cannot_take_becomes_one_it_can() {
        assert_eq!(plain("a/b.txt"), "a_b.txt");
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
