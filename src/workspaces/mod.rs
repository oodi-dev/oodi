//! Workspaces: tracked, isolated places to work in a repository, each a
//! linked Git worktree on its own branch with a window for it in the
//! repository's local session. Tasks own one each (`Task::workspace`), set up
//! in their setup phase and cleaned up with them; users create standalone
//! ones (`control.rs`), usually with an agent. Saved to `workspaces.json`
//! beside `tasks.json` and broadcast to control sockets on every change.

pub mod api;
pub mod cli;
pub mod control;
pub mod git;
pub(crate) mod lifecycle;
mod stale;
pub use control::spawn;
pub use lifecycle::{clean_up, owns_branch, reopen_window, setup, window_of, Cleanup, Start};

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::epics::EpicId;
use crate::saved_state::{unsaved, Saver, Saving, Staged, Store, Stored, Unsaved};
use crate::tasks::TaskId;

pub type WorkspaceId = u64;

/// What a workspace belongs to, which decides when it's cleaned up.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Owner {
    /// A task, which works in it and cleans it up when it ends.
    Task(#[cfg_attr(test, ts(type = "number"))] TaskId),
    /// An epic, whose planner works in it, cleaned up when it closes.
    Epic(#[cfg_attr(test, ts(type = "number"))] EpicId),
}

impl Owner {
    pub fn task(self) -> Option<TaskId> {
        match self {
            Self::Task(id) => Some(id),
            Self::Epic(_) => None,
        }
    }

    pub fn epic(self) -> Option<EpicId> {
        match self {
            Self::Epic(id) => Some(id),
            Self::Task(_) => None,
        }
    }

    /// "task 4" or "epic E3", for messages.
    pub fn describe(self) -> String {
        match self {
            Self::Task(id) => format!("task {id}"),
            Self::Epic(id) => format!("epic E{id}'s planner"),
        }
    }
}

// A bare number, as workspaces.json held before epics, is a task.
impl<'de> Deserialize<'de> for Owner {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case")]
        enum Tagged {
            Task(TaskId),
            Epic(EpicId),
        }
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Repr {
            Bare(TaskId),
            Tagged(Tagged),
        }
        Ok(match Repr::deserialize(deserializer)? {
            Repr::Bare(id) | Repr::Tagged(Tagged::Task(id)) => Self::Task(id),
            Repr::Tagged(Tagged::Epic(id)) => Self::Epic(id),
        })
    }
}

pub const FILE_NAME: &str = "workspaces.json";

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum WorkspacePhase {
    /// Resolving the repository and creating the branch, worktree, and window.
    Setup,
    /// Ready to work in.
    Active,
    /// Setup failed; `error` says why. It can be retried or cleaned up.
    Error,
    /// The worktree and window were removed; kept for its history.
    CleanedUp,
}

/// How a workspace's first agent runs.
#[derive(
    Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, clap::ValueEnum, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum WorkspaceInterface {
    /// Headless, shown as a chat over the shell's pane.
    Chat,
    /// The agent's own interface, in the shell's pane.
    Terminal,
    /// No agent: just the shell.
    None,
}

/// The agent a workspace started with, for display and to resume its chat.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct WorkspaceAgent {
    /// Chat or terminal.
    pub interface: WorkspaceInterface,
    pub cli: crate::tasks::AgentCli,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Its first prompt, as given.
    pub prompt: Option<String>,
    /// Where it runs, once launched: the shell's pane.
    pub pane_id: Option<Uuid>,
    /// Its chat, for a chat.
    pub chat_id: Option<Uuid>,
    /// Why it couldn't start.
    pub error: Option<String>,
    /// When oodi last started it in `pane_id` (Unix seconds), so a program
    /// there soon after is taken for it until it reports.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub launched_at: Option<u64>,
}

/// What Git says about a workspace's worktree and branch, from its last check.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct WorkspaceGit {
    /// Files with uncommitted or untracked changes.
    pub changed: u32,
    /// Commits since it started.
    pub ahead: u32,
    /// Commits in neither the base nor any remote branch.
    pub unpushed: u32,
    /// Its branch was merged (see `stale.rs`).
    pub merged: bool,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Workspace {
    #[cfg_attr(test, ts(type = "number"))]
    pub id: WorkspaceId,
    pub title: String,
    /// As submitted: a directory in a repository, or a URL to clone.
    pub repo: String,
    /// The repository's main worktree, once resolved.
    pub repo_root: Option<String>,
    /// The repository's name: its main worktree's, not a linked one's.
    pub repo_name: Option<String>,
    /// The branch it starts from: as asked for (`None` for the remote's
    /// default) until setup resolves it.
    pub base: Option<String>,
    /// The commit it started from, which reviews diff against.
    pub base_commit: Option<String>,
    /// `None` before setup creates it, and for a detached checkout.
    pub branch: Option<String>,
    /// The branch name asked for, which may name an existing branch.
    #[serde(default)]
    pub requested_branch: Option<String>,
    /// A detached checkout of `base`, a ref such as a tag, with no branch.
    #[serde(default)]
    pub detached: bool,
    /// Setup created `branch` (perhaps tracking `origin`'s), so cleanup may
    /// delete it; an existing local branch it checked out is never deleted.
    #[serde(default = "own_branch")]
    pub own_branch: bool,
    pub worktree: Option<String>,
    pub session_id: Option<Uuid>,
    /// The session was created for it, and goes with it if empty.
    pub created_session: bool,
    pub window_id: Option<Uuid>,
    /// The window's first pane, a shell in the worktree.
    pub shell_pane: Option<Uuid>,
    /// The task or epic it belongs to, which decides when it's cleaned up;
    /// `None` for a standalone workspace.
    pub owner: Option<Owner>,
    pub phase: WorkspacePhase,
    /// Why setup failed.
    pub error: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub created_at: u64,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub cleaned_up_at: Option<u64>,
    /// Since when its branch has been merged and its worktree clean, as
    /// last checked; stale after `[workspaces] stale-after-days`.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub quiet_since: Option<u64>,
    /// The agent it started with.
    #[serde(default)]
    pub agent: Option<WorkspaceAgent>,
    /// Its Git state, from the last check; standalone workspaces only.
    #[serde(default)]
    pub git: Option<WorkspaceGit>,
    /// Its worktree's directory is gone, so cleanup only forgets it.
    #[serde(default)]
    pub missing: bool,
    /// The team member who created it, standalone: its setup and agent act
    /// as them, so the panes they make are theirs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "string", optional))]
    pub created_by: Option<Uuid>,
}

fn own_branch() -> bool {
    true
}

impl Workspace {
    /// A workspace about to be set up.
    pub fn new(id: WorkspaceId, title: String, repo: String, owner: Option<Owner>) -> Self {
        Self {
            id,
            title,
            repo,
            repo_root: None,
            repo_name: None,
            base: None,
            base_commit: None,
            branch: None,
            requested_branch: None,
            detached: false,
            own_branch: true,
            worktree: None,
            session_id: None,
            created_session: false,
            window_id: None,
            shell_pane: None,
            owner,
            phase: WorkspacePhase::Setup,
            error: None,
            created_at: crate::tasks::now(),
            cleaned_up_at: None,
            quiet_since: None,
            agent: None,
            git: None,
            missing: false,
            created_by: None,
        }
    }

    /// Stale: standalone and active, its branch merged and its worktree
    /// clean for `days` (0: never).
    pub fn stale(&self, days: f64, now: u64) -> bool {
        self.owner.is_none()
            && self.phase == WorkspacePhase::Active
            && days > 0.0
            && self
                .quiet_since
                .is_some_and(|since| now as f64 >= since as f64 + days * 86_400.0)
    }

    pub fn cleaned_up(&self) -> bool {
        self.phase == WorkspacePhase::CleanedUp
    }

    /// Where Git commands about it run: the worktree while it's there, else
    /// the repository.
    pub fn dir(&self) -> Option<PathBuf> {
        self.worktree
            .as_deref()
            .filter(|w| Path::new(w).is_dir())
            .or(self.repo_root.as_deref())
            .map(PathBuf::from)
    }

    /// Whether a pane in `window`, with `cwd`, is in it: in its window, or
    /// with its shell in its worktree.
    pub fn holds(&self, window: Option<Uuid>, cwd: Option<&str>) -> bool {
        if self.cleaned_up() {
            return false;
        }
        (window.is_some() && self.window_id == window)
            || self
                .worktree
                .as_ref()
                .zip(cwd)
                .is_some_and(|(worktree, cwd)| Path::new(cwd).starts_with(worktree))
    }
}

/// What `workspaces.json` holds.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq, Debug)]
pub struct Saved {
    // Required: a file without its records or their count is damaged.
    pub next_id: WorkspaceId,
    pub workspaces: Vec<Workspace>,
}

impl Saved {
    pub fn get(&self, id: WorkspaceId) -> Option<&Workspace> {
        self.workspaces.iter().find(|w| w.id == id)
    }

    pub fn get_mut(&mut self, id: WorkspaceId) -> Option<&mut Workspace> {
        self.workspaces.iter_mut().find(|w| w.id == id)
    }

    /// Adds the workspace `make` returns, given its number.
    pub fn insert(&mut self, make: impl FnOnce(WorkspaceId) -> Workspace) -> WorkspaceId {
        let id = self.next_id.max(1);
        self.next_id = id + 1;
        self.workspaces.push(make(id));
        id
    }
}

#[derive(Default)]
pub(crate) struct Inner {
    saved: Saved,
    saver: Saver,
    /// Workspaces may be missing from `saved` (`Stored::complete`).
    incomplete: bool,
}

impl Store for Inner {
    type Records = Saved;
    const WHAT: &'static str = "workspaces";

    fn parts(&mut self) -> (&mut Saved, &mut Saver) {
        (&mut self.saved, &mut self.saver)
    }
}

/// Every workspace, saved on each change and broadcast to control sockets.
/// Its lock is taken after the tasks', never before, so a task and the
/// workspace it owns change together.
pub struct Workspaces {
    inner: Mutex<Inner>,
    events: broadcast::Sender<String>,
    /// Standalone workspaces being set up or cleaned up, so a second
    /// request waits its turn rather than racing it.
    busy: Mutex<std::collections::HashSet<WorkspaceId>>,
    /// Setup operations sharing a Git common directory.
    setups: Mutex<std::collections::HashMap<PathBuf, Weak<tokio::sync::Mutex<()>>>>,
    /// Workspaces whose Git state to check soon, and what wakes the checker.
    checks: Mutex<std::collections::HashSet<WorkspaceId>>,
    check_wake: tokio::sync::Notify,
    /// Held while a window is opened for a workspace.
    pub(super) opening: tokio::sync::Mutex<()>,
}

/// Holds a workspace busy until dropped.
pub struct Busy {
    workspaces: std::sync::Arc<Workspaces>,
    id: WorkspaceId,
}

impl Drop for Busy {
    fn drop(&mut self) {
        self.workspaces.busy.lock().unwrap().remove(&self.id);
    }
}

impl Workspaces {
    pub fn new(events: broadcast::Sender<String>) -> Self {
        Self {
            inner: Mutex::default(),
            events,
            busy: Mutex::default(),
            setups: Mutex::default(),
            checks: Mutex::default(),
            check_wake: tokio::sync::Notify::new(),
            opening: tokio::sync::Mutex::new(()),
        }
    }

    pub(crate) fn setup_lock(&self, common: PathBuf) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.setups.lock().unwrap();
        if let Some(lock) = locks.get(&common).and_then(Weak::upgrade) {
            return lock;
        }
        locks.retain(|_, lock| lock.strong_count() > 0);
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        locks.insert(common, Arc::downgrade(&lock));
        lock
    }

    /// Marks workspace `id` busy, unless it already is.
    pub fn claim(self: &std::sync::Arc<Self>, id: WorkspaceId) -> Option<Busy> {
        self.busy.lock().unwrap().insert(id).then(|| Busy {
            workspaces: self.clone(),
            id,
        })
    }

    /// Asks the checker to check workspace `id`'s Git state soon.
    pub fn request_check(&self, id: WorkspaceId) {
        self.checks.lock().unwrap().insert(id);
        self.check_wake.notify_one();
    }

    /// The checks asked for since the last call.
    pub(crate) fn take_checks(&self) -> Vec<WorkspaceId> {
        self.checks.lock().unwrap().drain().collect()
    }

    pub(crate) async fn checks_requested(&self) {
        self.check_wake.notified().await;
    }

    /// Forgets workspace `id` for a user, unless `allowed` refuses.
    pub fn remove(
        &self,
        id: WorkspaceId,
        allowed: impl FnOnce(&Workspace) -> Result<(), String>,
    ) -> Result<(), String> {
        self.try_transact(|saved| {
            let ws = saved.get(id).ok_or_else(|| format!("No workspace W{id}"))?;
            allowed(ws)?;
            saved.workspaces.retain(|w| w.id != id);
            Ok(())
        })
    }

    /// Takes the workspaces `stored`, and saves changes to its file from now
    /// on; `changed` if it differs from the file, for `ensure_saved`.
    pub(crate) fn set_loaded(&self, stored: Stored<Saved>, changed: bool) {
        let mut inner = self.inner.lock().unwrap();
        inner.saved = stored.value;
        inner.saver = Saver::new(stored.file, changed);
        inner.incomplete = !stored.complete;
        drop(inner);
        self.publish();
    }

    /// Whether workspaces may be missing as their file was damaged or
    /// unreadable, so an unknown one isn't known to be gone.
    pub fn incomplete(&self) -> bool {
        self.inner.lock().unwrap().incomplete
    }

    /// What `workspaces.json` would hold now.
    pub(crate) fn backup(&self) -> Result<Vec<u8>, String> {
        let inner = self.inner.lock().unwrap();
        inner.saver.check()?;
        serde_json::to_vec_pretty(&inner.saved).map_err(|e| e.to_string())
    }

    /// Saves what the file lacks, so it holds every workspace, which
    /// tasks.json, naming them, waits for.
    pub(crate) fn ensure_saved(&self) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        if inner.saver.pending() {
            return Self::save(&mut inner);
        }
        Ok(())
    }

    /// Saves what the file lacks, unless saving is off.
    pub(crate) fn save_pending(&self) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        if !inner.saver.can_retry() {
            return Ok(());
        }
        Self::save(&mut inner).map_err(not_saved)
    }

    /// Saves them as they are, to see whether that works.
    pub(crate) fn check_saving(&self) -> Result<(), String> {
        Self::save(&mut self.inner.lock().unwrap()).map_err(|e| unsaved("workspaces", &e))
    }

    pub(crate) fn turn_off_saving(&self, why: &str) {
        self.inner.lock().unwrap().saver = Saver::off(why);
    }

    pub(crate) fn describe_saving(&self, saving: &mut Saving) {
        self.inner.lock().unwrap().saver.describe(saving);
    }

    /// Forgets windows and shell panes that were closed, as the state
    /// `mgr` broadcasts no longer has them; the workspaces stay active.
    pub fn forget_closed(&self, mgr: &crate::session::manager::SessionManager) {
        let windows: std::collections::HashSet<Uuid> = mgr
            .sessions
            .iter()
            .flat_map(|s| &s.windows)
            .map(|w| w.id)
            .collect();
        let panes: std::collections::HashSet<Uuid> = mgr
            .sessions
            .iter()
            .flat_map(|s| &s.windows)
            .flat_map(|w| &w.panes)
            .map(|p| p.id)
            .collect();
        let closed = |w: &Workspace| {
            w.window_id.is_some_and(|id| !windows.contains(&id))
                || w.shell_pane.is_some_and(|id| !panes.contains(&id))
        };
        if !self
            .inner
            .lock()
            .unwrap()
            .saved
            .workspaces
            .iter()
            .any(closed)
        {
            return;
        }
        self.transact(|saved| {
            for w in saved.workspaces.iter_mut() {
                w.window_id = w.window_id.filter(|id| windows.contains(id));
                w.shell_pane = w.shell_pane.filter(|id| panes.contains(id));
            }
        });
    }

    pub fn list(&self) -> Vec<Workspace> {
        self.inner.lock().unwrap().saved.workspaces.clone()
    }

    pub fn get(&self, id: WorkspaceId) -> Option<Workspace> {
        self.inner.lock().unwrap().saved.get(id).cloned()
    }

    /// Gives the workspaces `from` created (of `only`, if given) to `to`,
    /// in one save, or as `on_failure` says. Returns those changed.
    pub fn reassign(
        &self,
        only: Option<&[WorkspaceId]>,
        from: Option<Uuid>,
        to: Option<Uuid>,
        on_failure: Unsaved,
    ) -> Result<Vec<WorkspaceId>, String> {
        let mut inner = self.inner.lock().unwrap();
        let chosen =
            |w: &Workspace| w.created_by == from && only.is_none_or(|ids| ids.contains(&w.id));
        let ids: Vec<_> = inner
            .saved
            .workspaces
            .iter()
            .filter(|w| chosen(w))
            .map(|w| w.id)
            .collect();
        if ids.is_empty() {
            return Ok(ids);
        }
        let set = |inner: &mut Inner, owner| {
            for w in inner
                .saved
                .workspaces
                .iter_mut()
                .filter(|w| ids.contains(&w.id))
            {
                w.created_by = owner;
            }
        };
        set(&mut inner, to);
        if let (Err(error), Unsaved::Undo) = (Self::save(&mut inner), on_failure) {
            set(&mut inner, from);
            return Err(unsaved("workspaces", &error));
        }
        drop(inner);
        self.publish();
        Ok(ids)
    }

    /// Changes a workspace for the server itself, then saves and broadcasts
    /// if `f` changed it (see `transact`).
    pub fn update<R>(&self, id: WorkspaceId, f: impl FnOnce(&mut Workspace) -> R) -> Option<R> {
        self.transact(|saved| saved.get_mut(id).map(f))
    }

    /// Changes a workspace as a user asked (see `try_transact`).
    pub fn try_update<R>(
        &self,
        id: WorkspaceId,
        f: impl FnOnce(&mut Workspace) -> Result<R, String>,
    ) -> Result<R, String> {
        self.try_transact(|saved| {
            f(saved
                .get_mut(id)
                .ok_or_else(|| format!("No workspace W{id}"))?)
        })
    }

    /// Changes any workspaces as a user asked, under one lock, then saves
    /// and broadcasts. Nothing changes if `f` refuses or saving fails.
    pub(crate) fn try_transact<R>(
        &self,
        f: impl FnOnce(&mut Saved) -> Result<R, String>,
    ) -> Result<R, String> {
        let mut staged = self.stage();
        let result = f(staged.records())?;
        staged.save()?;
        self.finish(staged);
        Ok(result)
    }

    /// Starts a user's change, for one made together with another store's.
    /// `finish` it once both are saved.
    pub(crate) fn stage(&self) -> Staged<'_, Inner> {
        Staged::new(self.inner.lock().unwrap())
    }

    /// Keeps and broadcasts a staged change.
    pub(crate) fn finish(&self, staged: Staged<'_, Inner>) {
        if staged.finish() {
            self.publish();
        }
    }

    /// Changes any workspaces for the server itself, under one lock, then
    /// saves and broadcasts if they changed. A change that can't be saved
    /// stays in memory, to be saved later.
    pub(crate) fn transact<R>(&self, f: impl FnOnce(&mut Saved) -> R) -> R {
        let mut inner = self.inner.lock().unwrap();
        let before = inner.saved.clone();
        let result = f(&mut inner.saved);
        if inner.saved != before {
            let _ = Self::save(&mut inner);
            drop(inner);
            self.publish();
        }
        result
    }

    /// `ServerMessage::Workspaces` with every workspace.
    pub fn message(&self) -> String {
        serde_json::to_string(&crate::ws::control::ServerMessage::Workspaces {
            workspaces: self.list(),
        })
        .unwrap()
    }

    fn publish(&self) {
        let _ = self.events.send(self.message());
    }

    fn save(inner: &mut Inner) -> Result<(), String> {
        inner.saver.save(&inner.saved)
    }
}

fn not_saved(error: String) -> String {
    format!("oodi couldn't save its workspaces ({error})")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_from_one_and_saves_changes() {
        let dir = std::env::temp_dir().join(format!("oodi-ws-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        let (events, mut rx) = broadcast::channel(16);
        let workspaces = Workspaces::new(events);
        workspaces.set_loaded(crate::saved_state::load(&dir).workspaces, false);
        let id = workspaces.transact(|saved| {
            saved.insert(|id| Workspace::new(id, "t".into(), "/r".into(), Some(Owner::Task(4))))
        });
        assert_eq!(id, 1);
        workspaces.update(id, |w| w.branch = Some("task-4".into()));
        let saved: Saved = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved.next_id, 2);
        assert_eq!(saved.workspaces[0].branch.as_deref(), Some("task-4"));
        assert_eq!(saved.workspaces[0].owner, Some(Owner::Task(4)));
        let mut last = None;
        while let Ok(message) = rx.try_recv() {
            last = Some(message);
        }
        let message: serde_json::Value = serde_json::from_str(&last.unwrap()).unwrap();
        assert_eq!(message["type"], "workspaces");
        assert_eq!(message["workspaces"][0]["phase"], "setup");
        // No change, no message.
        workspaces.update(id, |w| w.branch = Some("task-4".into()));
        assert!(rx.try_recv().is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn owners_load_bare_task_numbers_and_round_trip() {
        let bare: Option<Owner> = serde_json::from_str("7").unwrap();
        assert_eq!(bare, Some(Owner::Task(7)));
        for owner in [Owner::Task(4), Owner::Epic(3)] {
            let json = serde_json::to_string(&owner).unwrap();
            assert_eq!(serde_json::from_str::<Owner>(&json).unwrap(), owner);
        }
        assert_eq!(
            serde_json::to_string(&Owner::Epic(3)).unwrap(),
            r#"{"epic":3}"#
        );
        let mut ws =
            serde_json::to_value(Workspace::new(1, "t".into(), "/r".into(), None)).unwrap();
        ws["owner"] = serde_json::json!(9);
        let ws: Workspace = serde_json::from_value(ws).unwrap();
        assert_eq!(ws.owner, Some(Owner::Task(9)));
        assert!(serde_json::from_str::<Owner>(r#"{"other":1}"#).is_err());
    }

    #[test]
    fn holds_panes_in_its_window_or_worktree() {
        let mut ws = Workspace::new(1, "t".into(), "/r".into(), None);
        let window = Uuid::new_v4();
        ws.window_id = Some(window);
        ws.worktree = Some("/r-task-1".into());
        assert!(ws.holds(Some(window), None));
        assert!(ws.holds(None, Some("/r-task-1/src")));
        assert!(!ws.holds(Some(Uuid::new_v4()), Some("/r")));
        ws.phase = WorkspacePhase::CleanedUp;
        assert!(!ws.holds(Some(window), None));
    }
}
