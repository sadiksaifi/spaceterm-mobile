//! The libspaceterm surface the mobile app uses: Invitation Links, pairing, the Machines this
//! device has paired, and their Workspaces. Each platform supplies its secret storage; everything
//! else is here.
uniffi::setup_scaffolding!();

mod edits;
mod inventories;
mod keys;
mod preview_reads;
mod previews;
mod record_file;
mod tabs;
mod terminal;
mod uploads;
mod workspaces;
mod worktrees;

use crate::uploads::Uploads;
use edits::{Edits, Repeat};
use inventories::Inventories;
use preview_reads::PreviewReads;
use previews::{PreviewTarget, PreviewWindows};
use record_file::{PrivateRecordFile, hex};
use spaceterm_client::direct::{DirectError, Endpoint, Invitation, default_port};
use spaceterm_client::hierarchy::{
    Axis, CloseTarget, CreateControl, Id, Mutation, Outcome, TabPosition,
};
use spaceterm_client::pane::control::ClientName;
use spaceterm_client::pane::directories;
use spaceterm_client::protocol::preview;
use spaceterm_client::protocol::{InventoryRevision, Operation, ReplyBody};
use spaceterm_client::records::PrivateRecords;
use spaceterm_client::{
    CredentialError, CredentialStore, DeviceName, DirectConnections, DirectRouteId,
    DirectRouteStatus, Interaction, JoinId, JoinStatus, RouteCleanup, UnpairKey,
};
use spaceterm_protocol::worktree::{self, Read, ReadReply};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tabs::read_confirmation;
use terminal::{PaneTerminal, TerminalListener, TerminalSize, TerminalStyle};
use workspaces::{Seen, WorkspaceSummary, summaries};
use worktrees::{
    NewWorktreeBranch, WorktreeContext, WorktreeCreation, WorktreeRemoval, WorktreeRemovalCheck,
    WorktreeRemovalFailure,
};
use zeroize::Zeroizing;

/// The build identity of released SpaceTerm. An Invitation Link names the identity of the Core
/// that made it; this app pairs only with released Cores.
const IDENTITY: &str = "spaceterm";
const ENDPOINT_SCHEME: &str = "quic://";
/// The pairings this device can hold, counting unpairs and cancelled pairings that wait for their
/// Machine: libspaceterm's `records::CAPACITY`, which it does not export.
const ROOM: usize = 128;
/// How long a read from a Machine waits for its answer.
const READ_WAIT: Duration = Duration::from_secs(10);
/// A card shows its last preview until the next one arrives, so a slow one is not worth a wait.
const PREVIEW_WAIT: Duration = Duration::from_secs(3);

/// The platform's secret storage: the Keychain on iOS, the Android Keystore on Android. Each
/// pairing keeps one immutable secret under its own key. Calls come from background threads.
#[uniffi::export(with_foreign)]
pub trait SecretStore: Send + Sync {
    fn read(&self, key: String) -> Result<Option<Vec<u8>>, SecretStoreError>;
    fn insert(&self, key: String, secret: Vec<u8>) -> Result<(), SecretStoreError>;
    fn remove(&self, key: String) -> Result<(), SecretStoreError>;
    /// Removes every secret this app saved. Runs only when no Saved Connections exist, so secrets
    /// a reinstall left behind name no pairing.
    fn clear(&self) -> Result<(), SecretStoreError>;
}

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum SecretStoreError {
    #[error("Secret storage is unavailable.")]
    Unavailable,
}

/// What an Invitation Link says about the Machine it pairs with.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct InvitedMachine {
    /// The Machine's SpaceTerm Core, as hexadecimal. The same Core always has the same id.
    pub machine_id: String,
    pub machine_name: String,
    /// Where the link says the Machine listens: a host name or IP address, with a port only when
    /// it is not the usual one.
    pub address: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum InvitationReading {
    Invitation {
        machine: InvitedMachine,
    },
    /// Not an Invitation Link, one for another edition of SpaceTerm, or one that has expired.
    Unusable,
    /// A link for a Machine this device has paired already.
    AlreadyPaired {
        machine: InvitedMachine,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum JoinState {
    /// Reaching the Machine, before it shows a Comparison Code.
    Reaching,
    /// The six digits the Machine shows too, waiting for approval there.
    Comparing {
        code: String,
    },
    /// The Machine did not answer. The join waits until `retry_join` or `cancel_join`.
    Paused,
    Paired {
        machine_id: String,
    },
    /// The Machine declined, or the Comparison Code expired.
    Declined,
    /// The Machine could not be reached, or pairing failed on this device.
    Unreachable,
    /// This device has no room for another pairing. `unfinished` of the pairings it holds are
    /// cancelled ones still waiting for their Machine to answer; `stop_unfinished_pairings` frees
    /// their room.
    Full {
        unfinished: u32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Connection {
    Connected,
    Connecting,
    Disconnected,
    /// The Machine refused this device, or this device cannot use the pairing.
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PairedMachine {
    /// The Saved Connection, as hexadecimal.
    pub id: String,
    pub name: String,
    pub address: String,
    pub connection: Connection,
    /// The Machine's Workspaces while it is connected and has sent them, `None` otherwise.
    pub workspaces: Option<Vec<WorkspaceSummary>>,
}

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum MachinesError {
    #[error("This text is not an Invitation Link this device can use.")]
    UnusableInvitation,
    #[error("Enter a DNS name or IP address, with an optional port.")]
    InvalidAddress,
    #[error("No paired Machine has this id.")]
    UnknownMachine,
    #[error("Pairing could not start.")]
    Unavailable,
}

/// The Machines this device has paired, and pairing with new ones.
/// What creating a Workspace came to.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum CreatedWorkspace {
    Created {
        workspace_id: String,
    },
    /// The directory does not exist, so nothing was created.
    MissingDirectory,
    /// The Machine did not create it, or did not answer.
    Failed,
}

#[derive(uniffi::Object)]
pub struct Machines {
    connections: DirectConnections,
    records: Arc<PrivateRecordFile>,
    device_name: String,
    inventories: Arc<Inventories>,
    edits: Arc<Edits>,
    /// The attachment generation of every terminal this process opens, after any an earlier run
    /// used, as each Machine requires.
    attachment_generation: u64,
    /// The uploads of each Pane a terminal opened on, by Machine and Pane, which outlive the
    /// terminal: the platform may draw the Pane's screen again, with a terminal of its own. See
    /// `sweep_uploads`.
    uploads: Arc<UploadsByPane>,
    /// Each Machine's Pane preview reads: see `pane_preview_windows`.
    preview_reads: Arc<PreviewReads>,
}

type UploadsByPane = Mutex<HashMap<(DirectRouteId, Id), Arc<Uploads>>>;

/// One listener's view of changes to the paired Machines, their Workspaces, and joins.
#[derive(uniffi::Object)]
pub struct Changes {
    connections: DirectConnections,
    /// Changes to the Machines and joins, which a thread forwards to `receiver`.
    routes: async_channel::Receiver<()>,
    receiver: async_channel::Receiver<()>,
}

#[uniffi::export]
impl Changes {
    /// Blocks until something about the paired Machines, their Workspaces, or a join changes.
    /// Returns `false` once `stop` has run, so a waiting thread can end.
    pub fn next(&self) -> bool {
        self.receiver.recv_blocking().is_ok()
    }

    /// Wakes and ends `next`. Later changes reach this listener no more.
    pub fn stop(&self) {
        self.connections.close_subscription(&self.routes);
        self.receiver.close();
    }
}

#[uniffi::export]
impl Machines {
    /// Opens the Saved Connections in `directory`, a private directory no backup copies, and
    /// starts connecting to the Machines left connected. `device_name` is what Machines call
    /// this device. Open one per process: two would write the same file.
    #[uniffi::constructor]
    pub fn new(directory: String, device_name: String, secrets: Arc<dyn SecretStore>) -> Arc<Self> {
        // A connection wakes its I/O thread through a socket pair whose reading end goes with the
        // connection, so a wake after it ended writes to a closed socket. A Rust program ignores
        // the signal that raises; an app does not unless told, and would end at once.
        // SAFETY: setting a signal's disposition to ignore touches no memory of this program.
        unsafe {
            libc::signal(libc::SIGPIPE, libc::SIG_IGN);
        }
        let directory = PathBuf::from(directory);
        let records = Arc::new(PrivateRecordFile::new(directory.clone()));
        if !records.exists() {
            let _ = secrets.clear();
        }
        let name = ClientName::for_computer(Some(&device_name), None);
        let names: DeviceName = Arc::new(move || name.clone());
        let connections = DirectConnections::with_credentials(
            IDENTITY,
            Arc::new(PrivateRecords::new(records.clone())),
            Arc::new(Secrets(secrets)),
            names,
            // Without a route-change signal, periodic path checks still run.
            Arc::new(|| None),
            None,
        );
        let edits = Arc::new(Edits::new(directory.clone()));
        let uploads: Arc<UploadsByPane> = Arc::default();
        let preview_reads = Arc::new(PreviewReads::default());
        connections.on_route_removed(route_cleanup(
            Arc::clone(&records),
            Arc::clone(&edits),
            Arc::clone(&uploads),
            Arc::clone(&preview_reads),
        ));
        connections.resume_retained();
        // After the Saved Connections are read, so only a durably removed pairing is swept.
        edits.sweep(|route| records.durably_without(route));
        let inventories = Arc::new(Inventories::new());
        // Each new Inventory may close Panes whose uploads then end, and so may the one a
        // connection that came back holds already, which it sent before anything followed it.
        let (_, revisions) = inventories.listen();
        let routes = connections.subscribe();
        for (changes, follows) in [(revisions, false), (routes, true)] {
            let swept = (
                connections.clone(),
                Arc::clone(&uploads),
                Arc::clone(&inventories),
            );
            std::thread::Builder::new()
                .name("libspaceterm uploads".to_owned())
                .spawn(move || {
                    while changes.recv_blocking().is_ok() {
                        if follows {
                            swept.2.follow(&swept.0);
                        }
                        sweep_uploads(&swept.0, &swept.1);
                    }
                })
                .ok();
        }
        Arc::new(Self {
            connections,
            records,
            device_name,
            inventories,
            edits,
            attachment_generation: terminal::attachment_generation(
                &directory,
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |now| u64::try_from(now.as_nanos()).unwrap_or(u64::MAX)),
            ),
            uploads,
            preview_reads,
        })
    }

    /// Reads an Invitation Link on this device, without asking the Machine.
    pub fn read_invitation(&self, link: String) -> InvitationReading {
        let Some(invitation) = usable(&link) else {
            return InvitationReading::Unusable;
        };
        let machine = invited(&invitation);
        let paired = self
            .connections
            .routes()
            .iter()
            .filter_map(|(id, _)| self.connections.route(id))
            .any(|route| route.paired.pin.core == invitation.machine_pin().core);
        if paired {
            InvitationReading::AlreadyPaired { machine }
        } else {
            InvitationReading::Invitation { machine }
        }
    }

    /// Starts pairing with the Machine of `link`, at `network_address` when it is given. Returns
    /// the join to follow with `join_state`.
    pub fn join(
        &self,
        link: String,
        network_address: Option<String>,
    ) -> Result<String, MachinesError> {
        let invitation = usable(&link).ok_or(MachinesError::UnusableInvitation)?;
        let endpoint = network_address
            .map(|address| {
                Endpoint::parse(
                    address.trim(),
                    default_port(&invitation.machine_pin().build),
                )
            })
            .transpose()
            .map_err(|_| MachinesError::InvalidAddress)?;
        let name = ClientName::for_computer(Some(&self.device_name), None);
        let id = self
            .connections
            .join(Zeroizing::new(link), endpoint, name)
            .map_err(|error| match error {
                DirectError::InvalidInvitation | DirectError::IdentityMismatch => {
                    MachinesError::UnusableInvitation
                }
                DirectError::InvalidAddress => MachinesError::InvalidAddress,
                _ => MachinesError::Unavailable,
            })?;
        Ok(hex(&id))
    }

    pub fn join_state(&self, join: String) -> JoinState {
        let Some((id, status)) =
            decode(&join).and_then(|id| Some((id, self.connections.join_status(id)?)))
        else {
            return JoinState::Unreachable;
        };
        match status {
            JoinStatus::Validating => JoinState::Reaching,
            JoinStatus::AwaitingApproval { comparison_code } => JoinState::Comparing {
                code: comparison_code.to_string(),
            },
            JoinStatus::Approved(route) | JoinStatus::ApprovedUncertain(route) => {
                JoinState::Paired {
                    machine_id: hex(&route),
                }
            }
            JoinStatus::Rejected | JoinStatus::Expired => JoinState::Declined,
            JoinStatus::Retryable { .. } => JoinState::Paused,
            JoinStatus::Failed(DirectError::Capacity) => {
                self.full(id).unwrap_or(JoinState::Unreachable)
            }
            JoinStatus::PublicationUnconfirmed | JoinStatus::Failed(_) => JoinState::Unreachable,
        }
    }

    /// Tries a paused join again. Returns `false` when the join is not paused or has expired.
    pub fn retry_join(&self, join: String) -> bool {
        decode(&join).is_some_and(|id| self.connections.retry_join(id).is_ok())
    }

    /// Ends a join. A join the Machine approved meanwhile is unpaired again.
    pub fn cancel_join(&self, join: String) {
        if let Some(id) = decode(&join) {
            let _ = self.connections.cancel_join(id);
        }
    }

    /// Stops waiting for the Machines of cancelled pairings to answer, which frees the room each
    /// holds. Returns whether every one stopped. A Machine that approved this device may still
    /// list it, as this does not ask the Machine to revoke it. Call only after the person confirms.
    pub fn stop_unfinished_pairings(&self) -> bool {
        // Every one is tried, so one that fails still frees the room of the others.
        let keys = self.unfinished();
        let stopped = keys
            .iter()
            .filter(|key| self.connections.abandon_enrollment_cleanup(**key).is_ok())
            .count();
        stopped == keys.len()
    }

    /// The paired Machines, in the order they were paired.
    pub fn paired(&self) -> Vec<PairedMachine> {
        let statuses = self.connections.routes();
        let mut order = self.records.order();
        for (id, _) in &statuses {
            if !order.contains(id) {
                order.push(*id);
            }
        }
        order
            .iter()
            .filter_map(|id| {
                let status = statuses.iter().find(|(route, _)| route == id)?.1;
                let route = self.connections.route(id)?;
                let connection = connection_of(status);
                let workspaces = match connection {
                    Connection::Connected => self.inventory(id).map(|revision| {
                        let client = self.connections.core(id).map(|core| core.paired().client);
                        summaries(&revision.inventory, client)
                    }),
                    _ => None,
                };
                Some(PairedMachine {
                    id: hex(id),
                    name: route.label,
                    address: address_of(&route.endpoint),
                    connection,
                    workspaces,
                })
            })
            .collect()
    }

    pub fn connect(&self, machine_id: String) -> Result<(), MachinesError> {
        self.connections.connect(&self.known(&machine_id)?);
        Ok(())
    }

    pub fn disconnect(&self, machine_id: String) -> Result<(), MachinesError> {
        self.connections.disconnect(&self.known(&machine_id)?);
        Ok(())
    }

    /// Removes the Machine from this device and asks it to revoke this device's pairing.
    pub fn unpair(&self, machine_id: String) -> Result<(), MachinesError> {
        let route = self.known(&machine_id)?;
        self.connections
            .unpair_self(&route)
            .map_err(|_| MachinesError::Unavailable)
    }

    /// Renames a Workspace, as listed with `seen`. Returns whether the Machine renamed it. A
    /// Machine whose Workspace was renamed since refuses.
    pub fn rename_workspace(
        &self,
        machine_id: String,
        workspace_id: String,
        seen: String,
        name: String,
    ) -> bool {
        let (Some(workspace), Some(seen)) = (decode(&workspace_id), Seen::read(&seen)) else {
            return false;
        };
        self.edit(
            &machine_id,
            Mutation::RenameWorkspace {
                workspace,
                version: seen.version,
                name,
            },
        )
    }

    /// Ends a Workspace, as listed with `seen`, and every Terminal Session in it. Returns whether
    /// the Machine ended it. A Machine whose Workspace gained or lost a Terminal Session since
    /// refuses, so no session ends that the person was not told about.
    pub fn kill_workspace(&self, machine_id: String, workspace_id: String, seen: String) -> bool {
        let Some(workspace) = decode(&workspace_id) else {
            return false;
        };
        let Some(confirmation) = Seen::read(&seen).and_then(|seen| seen.confirmation) else {
            return false;
        };
        self.edit(
            &machine_id,
            Mutation::Close {
                target: CloseTarget::KillWorkspace { workspace },
                confirmation,
            },
        )
    }

    /// The Machine's home directory, `None` without an answer.
    pub fn directory_home(&self, machine_id: String) -> Option<String> {
        match self.read_directory(&machine_id, directories::Operation::Home)? {
            Ok(directories::Value::Directory(home)) => home.to_str().map(str::to_owned),
            _ => None,
        }
    }

    /// The names of the directories in `path`, an absolute path on the Machine, unsorted. `None`
    /// when the Machine cannot list it or did not answer.
    pub fn list_directory(&self, machine_id: String, path: String) -> Option<Vec<String>> {
        let list = directories::Operation::List {
            path: PathBuf::from(path),
        };
        match self.read_directory(&machine_id, list)? {
            Ok(directories::Value::Listing { names, .. }) => Some(names),
            _ => None,
        }
    }

    /// Creates a Workspace named `name` in `path`, an absolute path on the Machine, with a shell
    /// there in its first Tab. A missing directory is created first only with
    /// `create_directory`. `again` is Try Again of a create that failed, which creates no second
    /// Workspace if the first one was created with its answer lost.
    pub fn create_workspace(
        &self,
        machine_id: String,
        path: String,
        name: String,
        create_directory: bool,
        again: bool,
    ) -> CreatedWorkspace {
        let directory = PathBuf::from(path);
        // Try Again of a create whose answer was lost goes again before the directory is checked:
        // the first one may have made the Workspace, and the directory may have moved since, which
        // would ask to create it and send a second create.
        if again {
            let resumed = self.resume(&machine_id, |pending| {
                matches!(pending, Mutation::CreateWorkspace {
                    name: named,
                    directory: Some(opened),
                    ..
                } if *named == name && *opened == directory)
            });
            if let Some(outcome) = resumed {
                return match outcome {
                    Some(Outcome::Accepted { target }) => CreatedWorkspace::Created {
                        workspace_id: hex(&target),
                    },
                    _ => CreatedWorkspace::Failed,
                };
            }
        }
        let ready = if create_directory {
            self.make_directory(&machine_id, directory.clone())
        } else {
            let validate = directories::Operation::Validate {
                path: directory.clone(),
            };
            match self.read_directory(&machine_id, validate) {
                Some(Err(directories::Error::Missing)) => {
                    return CreatedWorkspace::MissingDirectory;
                }
                Some(Ok(_)) => true,
                _ => false,
            }
        };
        if !ready {
            return CreatedWorkspace::Failed;
        }
        let mutation = Mutation::CreateWorkspace {
            name,
            directory: Some(directory),
            // New Workspace never places a Workspace in a Group.
            group: None,
            // No device controls the new shell, so whichever opens it first takes it.
            control: CreateControl::Unclaimed,
        };
        match self.outcome(&machine_id, mutation, repeat(again)) {
            Some(Outcome::Accepted { target }) => CreatedWorkspace::Created {
                workspace_id: hex(&target),
            },
            _ => CreatedWorkspace::Failed,
        }
    }

    /// Opens a Tab with a shell as the Workspace's last Tab. `again` is Try Again of a New Tab that
    /// failed, which opens no second Tab if the first one opened with its answer lost. Returns the
    /// new Tab, or `None` when the Machine did not open it.
    pub fn new_tab(&self, machine_id: String, workspace_id: String, again: bool) -> Option<String> {
        let mutation = Mutation::CreateTab {
            workspace: decode(&workspace_id)?,
            source: None,
            position: None,
            // No device controls the new shell, so whichever opens it first takes it.
            control: CreateControl::Unclaimed,
        };
        match self.outcome(&machine_id, mutation, repeat(again))? {
            Outcome::Accepted { target } => Some(hex(&target)),
            _ => None,
        }
    }

    /// Adds a Pane with a shell to a Tab, to the right of `source`, one of its Panes, or below it
    /// with `down`. `again` is Try Again of a New Pane that failed, with the same `source` and
    /// side, which adds no second Pane if the first one was added with its answer lost. Returns
    /// the new Pane, or `None` when the Machine did not add it.
    pub fn new_pane(
        &self,
        machine_id: String,
        workspace_id: String,
        tab_id: String,
        source: String,
        down: bool,
        again: bool,
    ) -> Option<String> {
        let (Some(workspace), Some(tab), Some(source)) =
            (decode(&workspace_id), decode(&tab_id), decode(&source))
        else {
            return None;
        };
        let mutation = Mutation::SplitPane {
            workspace,
            tab,
            source,
            axis: if down { Axis::Down } else { Axis::Right },
            control: CreateControl::Unclaimed,
        };
        match self.outcome(&machine_id, mutation, repeat(again))? {
            Outcome::Accepted { target } => Some(hex(&target)),
            _ => None,
        }
    }

    /// Moves a Tab beside `beside`, another Tab of its Workspace, in the order the Machine keeps
    /// for every device: after it when `after`, else before it. Returns whether the Machine
    /// moved it.
    pub fn move_tab(
        &self,
        machine_id: String,
        workspace_id: String,
        tab_id: String,
        beside: String,
        after: bool,
    ) -> bool {
        let (Some(workspace), Some(tab), Some(beside)) =
            (decode(&workspace_id), decode(&tab_id), decode(&beside))
        else {
            return false;
        };
        let position = if after {
            TabPosition::After(beside)
        } else {
            TabPosition::Before(beside)
        };
        self.edit(
            &machine_id,
            Mutation::ReorderTab {
                workspace,
                tab,
                position,
            },
        )
    }

    /// Closes a Tab, or one Pane of it when `pane_id` is given, as listed with `seen`. `asked` is
    /// whether the person agreed to close it. Returns whether the Machine closed it. A Machine
    /// whose Tab or Pane gained or lost a Terminal Session since refuses, and so does one where
    /// a close nobody was asked about would now end work it can guard.
    pub fn close(
        &self,
        machine_id: String,
        workspace_id: String,
        tab_id: String,
        pane_id: Option<String>,
        seen: String,
        asked: bool,
    ) -> bool {
        let (Some(workspace), Some(tab), Some(confirmation)) = (
            decode(&workspace_id),
            decode(&tab_id),
            read_confirmation(&seen, asked),
        ) else {
            return false;
        };
        let target = match pane_id {
            None => CloseTarget::Tab { workspace, tab },
            Some(pane) => {
                let Some(pane) = decode(&pane) else {
                    return false;
                };
                CloseTarget::Pane {
                    workspace,
                    tab,
                    pane,
                }
            }
        };
        self.edit(
            &machine_id,
            Mutation::Close {
                target,
                confirmation,
            },
        )
    }

    /// A window `columns` by `rows` from the top-left of each Pane's screen in `targets`, on a
    /// connected Machine, for their cards: in the order asked, without a Pane asked twice or one
    /// that is gone. A window of more cells than the Machine sends asks for less both ways, as its
    /// connection's work version tells. Up to [`preview::MAX_WINDOW_PANES`] Panes go in each request, and each request
    /// waits for the answer before the next, so large screens never fill the connection's queue.
    /// That holds across reads too: one Machine's reads run one at a time, and a request the read
    /// stopped waiting for keeps the next read from sending until the Machine answers it. A Machine
    /// before work 3.3 sends no previews: see [`PreviewWindows::Unsupported`].
    pub fn pane_preview_windows(
        &self,
        machine_id: String,
        targets: Vec<PreviewTarget>,
        columns: u16,
        rows: u16,
    ) -> PreviewWindows {
        let none = || PreviewWindows::Read {
            previews: Vec::new(),
        };
        let Ok(route) = self.known(&machine_id) else {
            return none();
        };
        let Some(link) = self
            .connections
            .core(&route)
            .and_then(|machine| machine.work().live_link())
        else {
            return none();
        };
        // Checked on each connection: a Machine can go back to an older SpaceTerm after pairing.
        let supported = link
            .work()
            .is_some_and(|work| Operation::PanePreviewWindows(Vec::new()).supported_at(work));
        if !supported {
            return PreviewWindows::Unsupported;
        }
        if columns == 0 || rows == 0 {
            return none();
        }
        // Every request shares one wait, the wait for an earlier read included.
        let deadline = Instant::now() + PREVIEW_WAIT;
        let mut asked: Vec<preview::Target> = Vec::new();
        for target in targets {
            let Some(pane) = decode(&target.pane) else {
                continue;
            };
            if asked.iter().any(|each| each.pane == pane) {
                continue;
            }
            asked.push(preview::Target {
                pane,
                anchor: preview::Anchor::TopLeft,
                columns,
                rows,
                known: target.known.as_deref().and_then(previews::read_stamp),
            });
        }
        let paired = |route: &DirectRouteId| self.connections.route(route).is_some();
        let found = self
            .preview_reads
            .read(route, paired, &link, &asked, deadline);
        PreviewWindows::Read { previews: found }
    }

    /// Opens a live terminal on a Pane of a paired Machine, drawn at `size` with `style` on a
    /// display that refreshes at most `max_frames_per_second` times a second. It claims the Pane
    /// once the Machine is connected, and claims it again after the connection comes back, until
    /// `PaneTerminal::close`.
    #[allow(clippy::too_many_arguments)]
    pub fn open_terminal(
        &self,
        machine_id: String,
        workspace_id: String,
        pane_id: String,
        size: TerminalSize,
        style: TerminalStyle,
        max_frames_per_second: u32,
        listener: Arc<dyn TerminalListener>,
    ) -> Result<Arc<PaneTerminal>, MachinesError> {
        let route = self.known(&machine_id)?;
        let (Some(workspace), Some(pane)) = (decode(&workspace_id), decode(&pane_id)) else {
            return Err(MachinesError::UnknownMachine);
        };
        let target = terminal::Target {
            route,
            attachment: spaceterm_client::attachments::Attachment {
                workspace,
                generation: self.attachment_generation,
            },
            pane,
        };
        self.inventories.follow(&self.connections);
        let (_, revisions) = self.inventories.listen();
        sweep_uploads(&self.connections, &self.uploads);
        let uploads = Arc::clone(
            self.uploads
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .entry((route, pane))
                .or_insert_with(|| terminal::uploads(&self.connections, route, pane)),
        );
        Ok(terminal::open(
            self.connections.clone(),
            uploads,
            target,
            size,
            style,
            max_frames_per_second,
            listener,
            revisions,
        ))
    }

    /// What New Worktree needs from the Machine for the repository whose Main Worktree is `root`.
    /// `None` when the Machine did not answer.
    pub fn worktree_context(&self, machine_id: String, root: String) -> Option<WorktreeContext> {
        let root = PathBuf::from(root);
        let Ok(ReadReply::Context {
            settings,
            home,
            branches,
            default_branch,
        }) = self.read_worktree(&machine_id, Read::Context { root: root.clone() })?
        else {
            return None;
        };
        let inventory = self
            .known(&machine_id)
            .ok()
            .and_then(|route| self.inventory(&route));
        Some(worktrees::context(
            &root,
            inventory.as_ref().map(|revision| &revision.inventory),
            settings.template,
            &home,
            branches,
            default_branch,
        ))
    }

    /// Where the Machine's rule places a Worktree of `root` for `branch`, from a
    /// `WorktreeContext`. Reads nothing from the Machine.
    pub fn worktree_location(
        &self,
        template: String,
        home: String,
        root: String,
        branch: String,
    ) -> Option<String> {
        worktrees::location(&template, &home, &root, &branch)
    }

    /// Creates a Worktree of the repository whose Main Worktree is `root` at `location`, which can
    /// start with `~/` for the Machine's `home`. The Machine makes a Workspace pinned there, in the
    /// Group of `workspace_id` or in a new Group named after the repository.
    pub fn create_worktree(
        &self,
        machine_id: String,
        workspace_id: String,
        root: String,
        home: String,
        location: String,
        branch: NewWorktreeBranch,
    ) -> WorktreeCreation {
        let Some(workspace) = decode(&workspace_id) else {
            return WorktreeCreation::Failed;
        };
        let root = PathBuf::from(root);
        let branch = worktrees::branch(branch);
        // A Create of this branch at this Location whose answer was lost may have made the
        // Worktree, which the Location check would then find not empty. It goes again instead,
        // as it would anyway before any other edit, and its answer is this one's.
        let resumed = self.resume(&machine_id, |pending| {
            matches!(pending, Mutation::Worktree(worktree::Operation::Create {
                workspace: listed,
                root: from,
                path,
                branch: checked_out,
                ..
            }) if *listed == workspace
                && *from == root
                && *checked_out == branch
                && worktrees::same_location(path, &home, &location))
        });
        if let Some(outcome) = resumed {
            return worktrees::creation(outcome);
        }
        // The Machine expands the Location and checks it is missing or empty.
        let path = match self.read_worktree(
            &machine_id,
            Read::Location {
                root: root.clone(),
                location,
            },
        ) {
            Some(Ok(ReadReply::Location(path))) => path,
            Some(Err(error)) => return worktrees::failure(error),
            _ => return WorktreeCreation::Failed,
        };
        worktrees::creation(self.outcome(
            &machine_id,
            Mutation::Worktree(worktree::Operation::Create {
                workspace,
                root,
                path,
                branch,
                control: CreateControl::Unclaimed,
            }),
            Repeat::Same,
        ))
    }

    /// What removing the Worktree at `path`, of the repository whose Main Worktree is `root`,
    /// deletes and closes, for the person to confirm. Changes nothing, except to send again a
    /// remove of it whose answer was lost.
    pub fn check_worktree_removal(
        &self,
        machine_id: String,
        root: String,
        path: String,
    ) -> WorktreeRemovalCheck {
        let (root, path) = (PathBuf::from(root), PathBuf::from(path));
        // A remove of this Worktree whose answer was lost may have removed it. It goes again
        // first, as it would before any other edit: the same remove changes nothing more, so its
        // answer is the lost one. The Machine kills the Workspaces pinned in it before Git removes
        // the Worktree, so that answer is the person's to see. Only a refusal
        // that comes before anything closes leaves the Worktree to check again.
        let resumed = self.resume(&machine_id, |pending| {
            matches!(pending, Mutation::Worktree(worktree::Operation::Remove {
                root: from,
                path: removed,
                ..
            }) if *from == root && *removed == path)
        });
        match resumed.map(worktrees::removal) {
            None
            | Some(WorktreeRemoval::Failed {
                failure:
                    WorktreeRemovalFailure::Main
                    | WorktreeRemovalFailure::Locked
                    | WorktreeRemovalFailure::Changed,
            }) => {}
            Some(removal) => return WorktreeRemovalCheck::Resumed { removal },
        }
        let read = Read::CheckRemoval { root, path };
        match self.read_worktree(&machine_id, read) {
            Some(Ok(ReadReply::Removal(removal))) => WorktreeRemovalCheck::Review {
                review: worktrees::review(removal),
            },
            Some(Err(error)) => WorktreeRemovalCheck::Failed {
                failure: worktrees::removal_failure(error),
            },
            _ => WorktreeRemovalCheck::Failed {
                failure: WorktreeRemovalFailure::Failed,
            },
        }
    }

    /// Removes the Worktree at `path` of the repository whose Main Worktree is `root`, as the
    /// check with `boot` and `confirmation` found it, killing the Workspaces pinned in it. The
    /// Machine refuses when any of that changed since the check.
    pub fn remove_worktree(
        &self,
        machine_id: String,
        root: String,
        path: String,
        boot: String,
        confirmation: String,
    ) -> WorktreeRemoval {
        let (Some(boot), Some(confirmation)) = (decode(&boot), decode(&confirmation)) else {
            return WorktreeRemoval::Failed {
                failure: WorktreeRemovalFailure::Failed,
            };
        };
        // Removing the same Worktree again changes nothing more, so a lost answer is this one's,
        // and the next check sends it again before anything else.
        worktrees::removal(self.outcome(
            &machine_id,
            Mutation::Worktree(worktree::Operation::Remove {
                root: PathBuf::from(root),
                path: PathBuf::from(path),
                boot,
                confirmation,
            }),
            Repeat::Same,
        ))
    }

    /// A new listener for changes, such as one per JavaScript runtime.
    pub fn changes(&self) -> Arc<Changes> {
        let routes = self.connections.subscribe();
        let (forward, receiver) = self.inventories.listen();
        self.inventories.follow(&self.connections);
        let connections = self.connections.clone();
        let inventories = Arc::clone(&self.inventories);
        let changes = routes.clone();
        // A connected Machine's revisions are followed before listeners read the change.
        std::thread::Builder::new()
            .name("libspaceterm routes".to_owned())
            .spawn(move || {
                while changes.recv_blocking().is_ok() {
                    inventories.follow(&connections);
                    let _ = forward.try_send(());
                }
                forward.close();
            })
            .ok();
        Arc::new(Changes {
            connections: self.connections.clone(),
            routes,
            receiver,
        })
    }
}

impl Machines {
    /// `Full` when `join` found no room for another pairing on this device. A Machine with too many
    /// pairings waiting for approval refuses with the same error, and freeing room here would not
    /// help it. A join that reached the Machine holds room of its own, under its own id, until
    /// libspaceterm cleans it up.
    fn full(&self, join: JoinId) -> Option<JoinState> {
        let pending = self.connections.pending_unpairs();
        let reached = pending.iter().any(|p| p.key == join);
        if reached || self.connections.routes().len() + pending.len() < ROOM {
            return None;
        }
        let unfinished = pending.iter().filter(|p| p.enrollment_cleanup).count();
        Some(JoinState::Full {
            unfinished: u32::try_from(unfinished).unwrap_or(u32::MAX),
        })
    }

    /// The cancelled pairings that still wait for their Machine to answer.
    fn unfinished(&self) -> Vec<UnpairKey> {
        self.connections
            .pending_unpairs()
            .into_iter()
            .filter(|pending| pending.enrollment_cleanup)
            .map(|pending| pending.key)
            .collect()
    }

    /// The Inventory a connected Machine sent last, `None` before its first.
    fn inventory(&self, id: &DirectRouteId) -> Option<Arc<InventoryRevision>> {
        inventory(&self.connections, id)
    }

    /// Sends `mutation` to a connected Machine and waits for its answer: whether it made the
    /// change. An identical edit whose answer was lost is this one, as asking for the same rename,
    /// move or close twice changes nothing more.
    fn edit(&self, machine_id: &str, mutation: Mutation) -> bool {
        matches!(
            self.outcome(machine_id, mutation, Repeat::Same),
            Some(Outcome::Accepted { .. })
        )
    }

    /// Sends `mutation` to a connected Machine and waits for its outcome, `None` without one.
    fn outcome(&self, machine_id: &str, mutation: Mutation, repeat: Repeat) -> Option<Outcome> {
        let route = self.known(machine_id).ok()?;
        let machine = self.connections.core(&route)?;
        self.edits.submit(route, &machine, mutation, repeat)
    }

    /// Sends again the edit to a connected Machine whose answer was lost, if `matches` takes it.
    fn resume(
        &self,
        machine_id: &str,
        matches: impl Fn(&Mutation) -> bool,
    ) -> Option<Option<Outcome>> {
        let route = self.known(machine_id).ok()?;
        let machine = self.connections.core(&route)?;
        self.edits.resume(route, &machine, matches)
    }

    /// Asks a connected Machine about its directories and waits for the answer, `None` without one.
    fn read_directory(
        &self,
        machine_id: &str,
        read: directories::Operation,
    ) -> Option<Result<directories::Value, directories::Error>> {
        self.directory_reply(machine_id, Operation::DirectoryRead(read))
    }

    /// Creates `path` on a connected Machine with any missing parents. Returns whether it is a
    /// directory there now.
    fn make_directory(&self, machine_id: &str, path: PathBuf) -> bool {
        let create = Operation::DirectoryCreate(directories::Creation { path });
        matches!(self.directory_reply(machine_id, create), Some(Ok(_)))
    }

    fn directory_reply(
        &self,
        machine_id: &str,
        operation: Operation,
    ) -> Option<Result<directories::Value, directories::Error>> {
        let route = self.known(machine_id).ok()?;
        let link = self.connections.core(&route)?.work().live_link()?;
        match link.request(operation).ok()?.wait_for(READ_WAIT)? {
            Ok(ReplyBody::Directory(reply)) => Some(reply),
            _ => None,
        }
    }

    /// Asks a connected Machine for Worktree facts and waits for the answer, `None` without one.
    fn read_worktree(
        &self,
        machine_id: &str,
        read: Read,
    ) -> Option<Result<ReadReply, worktree::Error>> {
        let route = self.known(machine_id).ok()?;
        let link = self.connections.core(&route)?.work().live_link()?;
        match link
            .request(Operation::WorktreeRead(read))
            .ok()?
            .wait_for(READ_WAIT)?
        {
            Ok(ReplyBody::Worktree(reply)) => Some(reply),
            _ => None,
        }
    }

    fn known(&self, machine_id: &str) -> Result<DirectRouteId, MachinesError> {
        decode(machine_id)
            .filter(|id| self.connections.route(id).is_some())
            .ok_or(MachinesError::UnknownMachine)
    }
}

/// An Invitation Link this app can pair with: one for released SpaceTerm that has not expired.
fn usable(link: &str) -> Option<Invitation> {
    let invitation = Invitation::parse(link.trim()).ok()?;
    if invitation.machine_pin().build != IDENTITY {
        return None;
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
    // The Machine decides expiry; a minute's grace keeps a slow clock from refusing early.
    if invitation.expires_at_unix_seconds().saturating_add(60) < now {
        return None;
    }
    Some(invitation)
}

fn invited(invitation: &Invitation) -> InvitedMachine {
    InvitedMachine {
        machine_id: hex(&invitation.machine_pin().core),
        machine_name: invitation.machine_name().to_owned(),
        address: address_of(invitation.endpoint()),
    }
}

/// `quic://mac-mini.local:9231` reads as `mac-mini.local`; another port stays.
fn address_of(endpoint: &str) -> String {
    let authority = endpoint.strip_prefix(ENDPOINT_SCHEME).unwrap_or(endpoint);
    let usual = format!(":{}", default_port(IDENTITY));
    authority
        .strip_suffix(&usual)
        .unwrap_or(authority)
        .to_owned()
}

fn connection_of(status: DirectRouteStatus) -> Connection {
    match status {
        DirectRouteStatus::Connected => Connection::Connected,
        DirectRouteStatus::Connecting | DirectRouteStatus::Reconnecting => Connection::Connecting,
        DirectRouteStatus::Disconnected => Connection::Disconnected,
        DirectRouteStatus::NeedsInteraction
        | DirectRouteStatus::Refused(_)
        | DirectRouteStatus::Unavailable(_) => Connection::Unavailable,
    }
}

/// An edit the person asks for again, as Try Again does, or asks for once more.
fn repeat(again: bool) -> Repeat {
    if again { Repeat::Same } else { Repeat::New }
}

/// The Inventory a connected Machine sent last, `None` before its first.
fn inventory(
    connections: &DirectConnections,
    id: &DirectRouteId,
) -> Option<Arc<InventoryRevision>> {
    let link = connections.core(id)?.work().live_link()?;
    Some(link.inventory()?.1)
}

/// Ends the uploads of the Panes a connected Machine's Inventory no longer has, and forgets the
/// uploads of Panes no terminal shows that have nothing left to lose. Uploads stay while their
/// Machine is not connected, as their transfers reconnect.
fn sweep_uploads(connections: &DirectConnections, uploads: &UploadsByPane) {
    let mut inventories = HashMap::new();
    retire_uploads(uploads, false, |route, pane| {
        inventories
            .entry(*route)
            .or_insert_with(|| inventory(connections, route))
            .as_ref()
            .is_some_and(|revision| {
                !revision
                    .inventory
                    .workspaces
                    .iter()
                    .flat_map(|workspace| &workspace.tabs)
                    .flat_map(|tab| &tab.panes)
                    .any(|shown| shown.id == *pane)
            })
    });
    // Held here alone, so no terminal shows it and no pick is open.
    uploads
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|_, entry| Arc::strong_count(entry) > 1 || !entry.idle());
}

/// What goes with a route the person removes, as by unpairing. libspaceterm reports a removal even
/// when saving it failed. A pairing still saved keeps its journal, as it comes back on the next
/// start. Its uploads end either way, as the Machine no longer takes them, and so do its preview
/// reads.
fn route_cleanup(
    records: Arc<PrivateRecordFile>,
    edits: Arc<Edits>,
    uploads: Arc<UploadsByPane>,
    preview_reads: Arc<PreviewReads>,
) -> Arc<RouteCleanup> {
    Arc::new(move |route| {
        if records.durably_without(route) {
            edits.forget(route);
        }
        retire_uploads(&uploads, true, |machine, _| machine == route);
        preview_reads.let_go(route);
    })
}

/// Ends and forgets the uploads of each Pane `gone` names, by Machine and Pane: see
/// [`Uploads::retire`] for `unpaired`.
fn retire_uploads(
    uploads: &UploadsByPane,
    unpaired: bool,
    mut gone: impl FnMut(&DirectRouteId, &Id) -> bool,
) {
    let mut retired = Vec::new();
    uploads
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|(route, pane), entry| {
            let ends = gone(route, pane);
            if ends {
                retired.push(Arc::clone(entry));
            }
            !ends
        });
    for entry in retired {
        entry.retire(unpaired);
    }
}

fn decode(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 {
        return None;
    }
    let mut out = [0; 32];
    for (index, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(text.get(index * 2..index * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

/// The platform's secret storage as libspaceterm asks for it. Mobile storage never asks the
/// person, so every interaction is quiet.
struct Secrets(Arc<dyn SecretStore>);

impl CredentialStore for Secrets {
    fn read(
        &self,
        key: &[u8; 32],
        _interaction: Interaction,
    ) -> Result<Option<Zeroizing<Vec<u8>>>, CredentialError> {
        self.0
            .read(hex(key))
            .map(|secret| secret.map(Zeroizing::new))
            .map_err(|_| CredentialError::Unavailable)
    }

    fn insert(&self, key: &[u8; 32], secret: &[u8]) -> Result<(), CredentialError> {
        self.0
            .insert(hex(key), secret.to_vec())
            .map_err(|_| CredentialError::Unavailable)
    }

    fn remove(&self, key: &[u8; 32], _interaction: Interaction) -> Result<(), CredentialError> {
        self.0
            .remove(hex(key))
            .map_err(|_| CredentialError::Unavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_usual_port_is_left_out_of_an_address() {
        assert_eq!(address_of("quic://mac-mini.local:9231"), "mac-mini.local");
        assert_eq!(address_of("quic://192.168.1.4:9300"), "192.168.1.4:9300");
    }

    #[test]
    fn an_id_reads_back_from_its_hexadecimal() {
        let id = [7u8; 32];
        assert_eq!(decode(&hex(&id)), Some(id));
        assert_eq!(decode("not an id"), None);
    }

    #[test]
    fn unpairing_lets_go_of_a_held_preview_request_and_a_read_under_way_sends_none() {
        use preview_reads::tests::{Core, soon, target};
        let mut nonce = [0u8; 8];
        getrandom::fill(&mut nonce).unwrap();
        let directory = std::env::temp_dir().join(format!("spaceterm-unpair-{}", hex(&nonce)));
        std::fs::create_dir_all(&directory).unwrap();
        let (connections, route) = spaceterm_client::tests::offline("mac");
        let preview_reads = Arc::new(PreviewReads::default());
        connections.on_route_removed(route_cleanup(
            Arc::new(PrivateRecordFile::new(directory.clone())),
            Arc::new(Edits::new(directory.clone())),
            Arc::default(),
            Arc::clone(&preview_reads),
        ));
        let paired = |route: &DirectRouteId| connections.route(route).is_some();
        let mut core = Core::new();
        let asked = [target(1)];
        preview_reads.read(route, paired, &core.link, &asked, soon());
        assert_eq!(
            core.requests().len(),
            1,
            "a request the Machine has yet to answer"
        );

        let _ = connections.unpair_self(&route);
        assert!(connections.route(&route).is_none());

        // A read that took the link before the unpair.
        preview_reads.read(route, paired, &core.link, &asked, soon());
        assert_eq!(
            core.requests(),
            [],
            "a read of an unpaired Machine sends nothing"
        );
        // One that still found the Machine paired would send at once: nothing is held any more.
        preview_reads.read(route, |_| true, &core.link, &asked, soon());
        assert_eq!(core.requests().len(), 1, "the held request is let go");
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn text_that_is_no_invitation_link_cannot_be_used() {
        assert!(usable("spaceterm://pair/not-a-payload").is_none());
        assert!(usable("hello").is_none());
    }
}
