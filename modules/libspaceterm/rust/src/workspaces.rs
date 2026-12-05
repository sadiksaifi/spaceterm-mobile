//! A Machine's Workspaces as Home lists them, read from the Inventory its Core publishes.
use crate::record_file::hex;
use crate::tabs::{TabSummary, tabs};
use spaceterm_client::hierarchy::{CloseConfirmation, CloseTarget, Id, Inventory, Workspace};
use spaceterm_protocol::repository::{
    RepositoryHead, RepositoryReadError, Snapshot as Repositories, WorktreeHead,
};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct WorkspaceSummary {
    /// The Workspace, as hexadecimal.
    pub id: String,
    pub name: String,
    /// The Pinned Directory, or else where the Workspace's first shell is. It starts with `~`
    /// inside the Machine's home directory.
    pub directory: String,
    /// `None` outside a repository and on a detached `HEAD`.
    pub branch: Option<String>,
    /// The Terminal Sessions that Kill Workspace ends.
    pub terminal_sessions: u32,
    /// The Workspace as listed, which Rename and Kill send back, so the Machine refuses a change
    /// the person did not see. Opaque outside this crate.
    pub seen: String,
    /// In the order the Machine keeps them.
    pub tabs: Vec<TabSummary>,
    /// The Worktree the Pinned Directory is in. `None` for a Scratch Workspace and outside a
    /// repository.
    pub worktree: Option<WorktreeSummary>,
    pub group: Option<GroupSummary>,
    /// What of the Pinned Directory is gone, `None` while it is there.
    pub missing: Option<MissingDirectory>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct WorktreeSummary {
    /// The Main Worktree of its repository, as the Machine's path.
    pub root: String,
    /// The Worktree's own root, as the Machine's path.
    pub path: String,
    /// The branch it has checked out, or the short commit of a detached `HEAD`.
    pub name: String,
    /// It is the Main Worktree, which Remove Worktree cannot remove.
    pub main: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GroupSummary {
    /// The Workspace Group, as hexadecimal. One Group can hold Workspaces of several Machines.
    pub id: String,
    pub name: String,
    /// When the name was set, in milliseconds since the Unix epoch. Of the names a Group's
    /// members carry, the newest is the Group's.
    pub named_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum MissingDirectory {
    /// Git no longer has the Worktree the Pinned Directory was in.
    Worktree,
    /// The Pinned Directory is gone, and nothing says its Worktree went with it.
    Directory,
}

/// What a listed Workspace's `seen` holds: the name version Rename expects, and the Panes and
/// Terminal Sessions Kill Workspace ends.
pub(crate) struct Seen {
    pub(crate) version: u64,
    pub(crate) confirmation: Option<CloseConfirmation>,
}

impl Seen {
    fn write(&self) -> String {
        serde_json::json!({ "version": self.version, "confirmation": self.confirmation })
            .to_string()
    }

    pub(crate) fn read(text: &str) -> Option<Self> {
        let value: serde_json::Value = serde_json::from_str(text).ok()?;
        Some(Self {
            version: value.get("version")?.as_u64()?,
            confirmation: serde_json::from_value(value.get("confirmation")?.clone()).ok()?,
        })
    }
}

/// The Workspaces of `inventory`, in the order the Machine keeps them. `client` is this device's
/// identity on the Machine.
pub(crate) fn summaries(inventory: &Inventory, client: Option<Id>) -> Vec<WorkspaceSummary> {
    let home = home(inventory);
    let repositories = inventory.repositories.as_ref();
    inventory
        .workspaces
        .iter()
        .map(|workspace| {
            let directory = directory(workspace);
            let confirmation = inventory.close_confirmation(CloseTarget::KillWorkspace {
                workspace: workspace.id,
            });
            let seen = Seen {
                version: workspace.name_version,
                confirmation,
            };
            WorkspaceSummary {
                id: hex(&workspace.id),
                name: workspace.name.clone(),
                directory: directory.map(|path| shown(path, home)).unwrap_or_default(),
                branch: directory.and_then(|path| branch(inventory, path)),
                terminal_sessions: sessions(seen.confirmation.as_ref()),
                seen: seen.write(),
                tabs: tabs(inventory, workspace, client),
                worktree: repositories.and_then(|listed| worktree(listed, workspace)),
                group: workspace.group.as_ref().map(|group| GroupSummary {
                    id: hex(&group.id),
                    name: group.name.clone(),
                    named_at: group.named_at,
                }),
                missing: repositories.and_then(|listed| missing(listed, workspace)),
            }
        })
        .collect()
}

/// The Worktree `workspace` is pinned in, as Git lists it. A bare Worktree has no checkout to name.
fn worktree(repositories: &Repositories, workspace: &Workspace) -> Option<WorktreeSummary> {
    let pinned = repositories.pinned_worktree(workspace)?;
    let name = match &pinned.worktree.head {
        WorktreeHead::Branch(name) | WorktreeHead::Detached(name) => name.clone(),
        WorktreeHead::Bare => return None,
    };
    Some(WorktreeSummary {
        root: pinned.main_root.display().to_string(),
        path: pinned.worktree.root.display().to_string(),
        name,
        main: pinned.main,
    })
}

/// As SpaceTerm Desktop reads a Pinned Directory that is gone: its Worktree is missing when the
/// pin's read failed and a current listing of the repository from elsewhere names that Worktree
/// missing or no longer names it, or when the pin was that Worktree's root and the Machine found it
/// gone. A failed read alone says nothing, as Git can fail in a directory that still exists.
fn missing(repositories: &Repositories, workspace: &Workspace) -> Option<MissingDirectory> {
    let pin = workspace.pinned_directory.as_deref()?;
    let facts = repositories.facts(pin)?;
    let current = facts
        .worktrees
        .as_ref()
        .and_then(|read| read.worktrees.get(read.current?).map(|tree| (read, tree)));
    if facts.failure.is_some()
        && let Some((read, tree)) = current
        && repositories
            .directory_worktrees(pin)
            .filter(|listing| !std::ptr::eq(*listing, read))
            .is_some_and(|listing| {
                listing
                    .worktrees
                    .iter()
                    .find(|listed| listed.root == tree.root)
                    .is_none_or(|listed| listed.missing)
            })
    {
        return Some(MissingDirectory::Worktree);
    }
    (facts.failure == Some(RepositoryReadError::DirectoryMissing)).then(|| {
        if current.is_some_and(|(_, tree)| tree.root == pin) {
            MissingDirectory::Worktree
        } else {
            MissingDirectory::Directory
        }
    })
}

/// The Machine's home directory, as its shells report it. The Inventory names it nowhere else.
fn home(inventory: &Inventory) -> Option<&str> {
    inventory
        .workspaces
        .iter()
        .flat_map(|workspace| &workspace.tabs)
        .flat_map(|tab| &tab.panes)
        .find_map(|pane| pane.presentation.as_ref()?.home.as_deref())
}

/// As SpaceTerm Desktop places a Workspace: its Pinned Directory, else its Root Pane's.
fn directory(workspace: &Workspace) -> Option<&Path> {
    if let Some(pinned) = &workspace.pinned_directory {
        return Some(pinned);
    }
    let tab = workspace
        .tabs
        .iter()
        .find(|tab| tab.id == workspace.root_tab)?;
    let pane = tab.panes.iter().find(|pane| pane.id == tab.root_pane)?;
    Some(pane.repository_directory())
}

fn branch(inventory: &Inventory, directory: &Path) -> Option<String> {
    let facts = inventory.repositories.as_ref()?.facts(directory)?;
    match &facts.repository.as_ref()?.head {
        RepositoryHead::Branch(branch) | RepositoryHead::Unborn(branch) => Some(branch.to_string()),
        RepositoryHead::Detached(_) => None,
    }
}

/// Counted as SpaceTerm Desktop counts them for its Kill Workspace confirmation.
fn sessions(confirmation: Option<&CloseConfirmation>) -> u32 {
    confirmation.map_or(0, |confirmation| {
        let live = confirmation
            .panes
            .iter()
            .filter(|pane| pane.session.is_some());
        u32::try_from(live.count()).unwrap_or(u32::MAX)
    })
}

/// `path`, starting with `~` where it is in `home`.
fn shown(path: &Path, home: Option<&str>) -> String {
    match home.and_then(|home| path.strip_prefix(home).ok()) {
        Some(relative) if relative.as_os_str().is_empty() => "~".to_owned(),
        Some(relative) => format!("~/{}", relative.display()),
        None => path.display().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_client::hierarchy::{CloseInventory, ConfirmedPane, Group, Id, Pane, Side, Tab};
    use spaceterm_protocol::repository::{
        DirectoryFacts, GitToolStatus, WorktreeInventory, WorktreeRecord,
    };
    use std::path::PathBuf;

    fn id(byte: u8) -> Id {
        [byte; 32]
    }

    fn pane(byte: u8, directory: &str) -> Pane {
        Pane {
            id: id(byte),
            source: None,
            side: Side::Right,
            starting_directory: PathBuf::from(directory),
            current_directory: None,
            repository_directory: None,
            presentation: None,
            activity: None,
            confirmed_directory: None,
            creator: None,
        }
    }

    fn workspace(byte: u8, name: &str, panes: Vec<Pane>) -> Workspace {
        Workspace {
            id: id(byte),
            name: name.to_owned(),
            name_version: 0,
            pin_version: 0,
            pinned_directory: None,
            root_tab: id(byte + 100),
            tabs: vec![Tab {
                id: id(byte + 100),
                root_pane: panes[0].id,
                panes,
            }],
            group: None,
            group_version: 0,
            split_from: None,
        }
    }

    /// An Inventory where the Panes named in `live` have a Terminal Session.
    fn inventory(workspaces: Vec<Workspace>, live: &[u8]) -> Inventory {
        let sessions = workspaces
            .iter()
            .flat_map(|workspace| &workspace.tabs)
            .flat_map(|tab| &tab.panes)
            .map(|pane| ConfirmedPane {
                id: pane.id,
                session: live.contains(&pane.id[0]).then_some(id(pane.id[0] + 50)),
            })
            .collect();
        Inventory {
            repositories: None,
            revision: 1,
            workspaces,
            close: Some(CloseInventory {
                boot: id(200),
                sessions,
                controls: Vec::new(),
            }),
        }
    }

    #[test]
    fn a_workspace_shows_where_its_first_shell_is_and_the_sessions_kill_would_end() {
        let api = workspace(1, "api", vec![pane(10, "/srv/api"), pane(11, "/tmp")]);
        let listed = inventory(vec![api], &[10, 11]);
        let summaries = summaries(&listed, None);
        assert_eq!(summaries.len(), 1);
        let WorkspaceSummary {
            id: listed_id,
            name,
            directory,
            branch,
            terminal_sessions,
            ..
        } = summaries[0].clone();
        assert_eq!(
            (listed_id, name, directory, branch, terminal_sessions),
            (
                hex(&id(1)),
                "api".to_owned(),
                "/srv/api".to_owned(),
                None,
                2
            )
        );
    }

    #[test]
    fn a_listed_workspace_carries_what_rename_and_kill_send_back() {
        let mut api = workspace(1, "api", vec![pane(10, "/srv/api")]);
        api.name_version = 7;
        let listed = inventory(vec![api], &[10]);
        let seen = Seen::read(&summaries(&listed, None)[0].seen).unwrap();
        assert_eq!(seen.version, 7);
        assert_eq!(
            seen.confirmation,
            listed.close_confirmation(CloseTarget::KillWorkspace { workspace: id(1) })
        );
    }

    #[test]
    fn a_pinned_directory_comes_before_the_first_shell() {
        let mut logs = workspace(2, "logs", vec![pane(20, "/tmp")]);
        logs.pinned_directory = Some(PathBuf::from("/var/log"));
        let summaries = summaries(&inventory(vec![logs], &[]), None);
        assert_eq!(summaries[0].directory, "/var/log");
        assert_eq!(summaries[0].terminal_sessions, 0);
    }

    #[test]
    fn a_path_in_the_home_directory_starts_with_a_tilde() {
        let home = Some("/Users/someone");
        assert_eq!(shown(Path::new("/Users/someone"), home), "~");
        assert_eq!(
            shown(Path::new("/Users/someone/srv/api"), home),
            "~/srv/api"
        );
        assert_eq!(
            shown(Path::new("/Users/someone-else"), home),
            "/Users/someone-else"
        );
        assert_eq!(shown(Path::new("/var/log"), None), "/var/log");
    }

    const MAIN: &str = "/srv/api";
    const FEATURE: &str = "/srv/worktrees/feature";

    fn tree(root: &str, branch: &str, missing: bool) -> WorktreeRecord {
        WorktreeRecord {
            root: PathBuf::from(root),
            head: WorktreeHead::Branch(branch.to_owned()),
            locked: false,
            missing,
        }
    }

    /// What the Machine read in `directory`: the Worktrees Git lists, the one `directory` is in,
    /// and how the read failed, if it did.
    fn read(
        directory: &str,
        current: usize,
        worktrees: Vec<WorktreeRecord>,
        failure: Option<RepositoryReadError>,
    ) -> DirectoryFacts {
        DirectoryFacts {
            directory: PathBuf::from(directory),
            repository: None,
            worktrees: Some(WorktreeInventory {
                main_root: PathBuf::from(MAIN),
                current: Some(current),
                worktrees,
            }),
            failure,
        }
    }

    /// The Workspace pinned at `pin`, alone in an Inventory whose repository reads are `reads`.
    fn pinned_at(pin: &str, reads: Vec<DirectoryFacts>) -> WorkspaceSummary {
        let mut feature = workspace(3, "feature", vec![pane(30, pin)]);
        feature.pinned_directory = Some(PathBuf::from(pin));
        let mut listed = inventory(vec![feature], &[]);
        listed.repositories = Some(Repositories {
            boot: id(200),
            revision: 1,
            git: GitToolStatus::Unknown,
            directories: reads,
        });
        summaries(&listed, None).remove(0)
    }

    fn both() -> Vec<WorktreeRecord> {
        vec![tree(MAIN, "main", false), tree(FEATURE, "feature", false)]
    }

    #[test]
    fn a_workspace_pinned_in_a_worktree_names_it_and_its_main_worktree() {
        let feature = pinned_at(
            FEATURE,
            vec![read(FEATURE, 1, both(), None), read(MAIN, 0, both(), None)],
        );
        assert_eq!(
            feature.worktree,
            Some(WorktreeSummary {
                root: MAIN.to_owned(),
                path: FEATURE.to_owned(),
                name: "feature".to_owned(),
                main: false,
            })
        );
        assert_eq!(feature.missing, None);
        let main = pinned_at(MAIN, vec![read(MAIN, 0, both(), None)]);
        assert!(main.worktree.is_some_and(|tree| tree.main));
    }

    #[test]
    fn a_workspace_carries_its_group() {
        let mut api = workspace(1, "api", vec![pane(10, "/srv/api")]);
        api.group = Some(Group {
            id: id(9),
            name: "api".to_owned(),
            named_at: 1_700_000_000_000,
        });
        let summary = summaries(&inventory(vec![api], &[]), None).remove(0);
        assert_eq!(
            summary.group,
            Some(GroupSummary {
                id: hex(&id(9)),
                name: "api".to_owned(),
                named_at: 1_700_000_000_000,
            })
        );
        assert_eq!(summary.worktree, None);
    }

    #[test]
    fn a_worktree_git_removed_is_missing_once_another_checkout_stops_listing_it() {
        let failed = Some(RepositoryReadError::Unavailable);
        let removed = pinned_at(
            FEATURE,
            vec![
                read(FEATURE, 1, both(), failed),
                read(MAIN, 0, vec![tree(MAIN, "main", false)], None),
            ],
        );
        assert_eq!(removed.missing, Some(MissingDirectory::Worktree));
        let pruned = pinned_at(
            FEATURE,
            vec![
                read(FEATURE, 1, both(), failed),
                read(
                    MAIN,
                    0,
                    vec![tree(MAIN, "main", false), tree(FEATURE, "feature", true)],
                    None,
                ),
            ],
        );
        assert_eq!(pruned.missing, Some(MissingDirectory::Worktree));
        // A failed read alone says nothing: Git can fail in a directory that is still there.
        let listed = pinned_at(
            FEATURE,
            vec![
                read(FEATURE, 1, both(), failed),
                read(MAIN, 0, both(), None),
            ],
        );
        assert_eq!(listed.missing, None);
    }

    #[test]
    fn a_pin_the_machine_found_gone_is_its_worktree_only_at_the_worktrees_root() {
        let gone = Some(RepositoryReadError::DirectoryMissing);
        let root = pinned_at(FEATURE, vec![read(FEATURE, 1, both(), gone)]);
        assert_eq!(root.missing, Some(MissingDirectory::Worktree));
        let inside = pinned_at(
            "/srv/worktrees/feature/docs",
            vec![read("/srv/worktrees/feature/docs", 1, both(), gone)],
        );
        assert_eq!(inside.missing, Some(MissingDirectory::Directory));
    }
}
