//! Epics: groups of tasks toward one outcome, sharing a folder of linked
//! Markdown docs (`<state dir>/epics/<id>/`, a Git repository) that every
//! prompt of their tasks' agents quotes. Saved to `oodi.db`
//! and broadcast to control sockets on every change, with each
//! doc's token count and the folder's head commit, computed from the
//! folder rather than saved.
//!
//! Lock order: the epics' lock is taken after the tasks' (a task joins only
//! an open epic, and an epic closes only without unfinished tasks, each
//! checked under the tasks' lock), and before the workspaces' lock.
//! Git runs off every lock, serialized per server by `git`.

pub mod api;
pub mod cli;
pub mod compact;
pub mod context;
pub mod control;
pub(crate) mod docs;
pub(crate) mod folder;
pub(crate) mod log;
pub mod planner;
mod watch;
pub use watch::spawn;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, watch as tokio_watch};

use crate::saved_state::{unsaved, Saver, Saving, Staged, Store, Stored};
use crate::tasks::now;

pub type EpicId = u64;

pub const FILE_NAME: &str = "epics.json";
/// The folder beside the state file holding each epic's docs.
pub const DIR_NAME: &str = "epics";
/// The longest title.
pub(crate) const MAX_TITLE: usize = 200;

/// Whether an epic is open or closed; idle (open with no unfinished task)
/// is derived (`EpicStatus`).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum EpicState {
    #[default]
    Open,
    /// The user closed it; its docs stay, and no task can join it.
    Closed,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Epic {
    #[cfg_attr(test, ts(type = "number"))]
    pub id: EpicId,
    pub title: String,
    pub state: EpicState,
    /// The primary repository, for its planner's workspace.
    #[serde(default)]
    pub repo: Option<String>,
    /// Let the planner start tasks, add reviews, switch providers on usage holds and request conflict resolution in this epic.
    #[serde(default)]
    pub planner_starts: bool,
    /// The agent to use again, even after closing and reopening.
    #[serde(default)]
    pub planner_agent: Option<crate::tasks::AgentSpec>,
    /// Its planner, while it has one: what it's yet to hear. Its workspace
    /// is the one the epic owns.
    #[serde(default)]
    pub planner: Option<Planner>,
    /// Docs quoted by path and first line rather than in full, by path in
    /// the folder; all others are included. New epics start with `log.md`.
    #[serde(default)]
    pub by_reference: BTreeSet<String>,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub created_at: u64,
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub closed_at: Option<u64>,
    /// A compaction of its docs under way or waiting for review; one at a
    /// time.
    #[serde(default)]
    pub compaction: Option<compact::Compaction>,
    /// Compactions started, which number their branches (`compact-N`).
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number"))]
    pub compactions: u64,
    /// The team member who created it, whom its planner and compactions
    /// run as (team mode); `None` runs as the server.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "string | null"))]
    pub owner: Option<uuid::Uuid>,
}

/// What an epic's planner is yet to hear.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Planner {
    /// It has its job: in its first prompt, or, for an agent that was in
    /// its workspace before, as a follow-up once idle.
    pub briefed: bool,
    /// Log entries of tasks that finished since it last heard, as
    /// committed, which it's yet to get.
    pub unheard: Vec<Heard>,
}

/// A finished task's log entry, as committed to `log.md`.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Heard {
    #[cfg_attr(test, ts(type = "number"))]
    pub task: crate::tasks::TaskId,
    pub entry: String,
}

/// A doc in an epic's folder, as of its last commit.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Doc {
    /// Relative to the folder, with `/` separators.
    pub path: String,
    /// Estimated (see `docs::tokens`).
    #[cfg_attr(test, ts(type = "number"))]
    pub tokens: u64,
    /// Quoted in full in prompts, rather than by reference.
    pub included: bool,
    /// How prompts list it by reference: its first non-empty line, but a
    /// fixed description for `log.md` (see `docs::describe`).
    pub first_line: String,
}

/// What the folder holds as of its head commit; computed, not saved.
#[derive(Clone, Debug, Default, PartialEq)]
struct Computed {
    head: Option<String>,
    /// In link order (see `docs::order`).
    docs: Vec<(String, u64, String)>,
}

/// An epic as control sockets get it.
#[derive(Serialize, Clone, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct EpicView {
    #[serde(flatten)]
    pub epic: Epic,
    /// Its docs' folder.
    pub dir: Option<String>,
    /// The folder's last commit.
    pub head: Option<String>,
    /// In the order prompts quote them.
    pub docs: Vec<Doc>,
    /// Estimated tokens of the included docs, which every prompt quotes.
    #[cfg_attr(test, ts(type = "number"))]
    pub tokens: u64,
    /// The pane its planner's agent runs in, while it runs there
    /// (`planner::agent_pane`).
    pub planner_pane: Option<uuid::Uuid>,
}

/// What `epics.json` holds.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
pub(crate) struct Saved {
    // Required: a file without its records or their count is damaged.
    pub(crate) next_id: EpicId,
    pub(crate) epics: Vec<Epic>,
}

impl Saved {
    pub(super) fn get_mut(&mut self, id: EpicId) -> Result<&mut Epic, String> {
        self.epics
            .iter_mut()
            .find(|e| e.id == id)
            .ok_or_else(|| format!("No epic E{id}"))
    }
}

#[derive(Default)]
pub(crate) struct Inner {
    saved: Saved,
    saver: Saver,
    /// Epics may be missing from `saved` (`Stored::complete`).
    incomplete: bool,
    /// `<state dir>/epics`, where folders go.
    dir: Option<PathBuf>,
    /// Epics being deleted, which no task may join.
    claimed: HashSet<EpicId>,
}

impl Store for Inner {
    fn persist(&mut self) -> Result<(), String> {
        Epics::save(self)
    }
    type Records = Saved;
    const WHAT: &'static str = "epics";

    fn parts(&mut self) -> (&mut Saved, &mut Saver) {
        (&mut self.saved, &mut self.saver)
    }
}

/// Every epic, saved to `oodi.db` on each change and broadcast.
pub struct Epics {
    inner: Mutex<Inner>,
    computed: Mutex<HashMap<EpicId, Computed>>,
    /// Where each epic's planner agent runs, as last synced.
    planners: Mutex<HashMap<EpicId, uuid::Uuid>>,
    events: broadcast::Sender<String>,
    /// Held from taking a snapshot until it's sent, so the newest is last.
    sending: Mutex<()>,
    /// Sent on every change.
    changes: tokio_watch::Sender<()>,
    /// Held while Git runs in a folder, so commits don't race.
    pub(crate) git: tokio::sync::Mutex<()>,
    /// Held while a compaction starts, advances, or ends, so they don't
    /// race; taken before `git`.
    pub(crate) compacting: tokio::sync::Mutex<()>,
}

impl Epics {
    pub fn new(events: broadcast::Sender<String>) -> Self {
        Self {
            inner: Mutex::default(),
            computed: Mutex::default(),
            planners: Mutex::default(),
            events,
            sending: Mutex::default(),
            changes: tokio_watch::Sender::default(),
            git: tokio::sync::Mutex::new(()),
            compacting: tokio::sync::Mutex::new(()),
        }
    }

    /// Takes the epics loaded from `dir`, keeping their folders there.
    pub(crate) fn restore(&self, dir: &Path, stored: Stored<Saved>) {
        let mut inner = self.inner.lock().unwrap();
        inner.saved = stored.value;
        let raised = stored.next_id > inner.saved.next_id;
        inner.saved.next_id = inner.saved.next_id.max(stored.next_id);
        inner.dir = Some(dir.join(DIR_NAME));
        inner.saver = Saver::new(stored.file, raised);
        inner.incomplete = !stored.complete;
        if raised {
            let _ = Self::save(&mut inner);
        }
        drop(inner);
        self.publish();
    }

    /// `restore` from the files beside `path`.
    #[cfg(test)]
    pub(crate) fn load(&self, path: PathBuf) {
        let dir = path.parent().unwrap();
        self.restore(dir, crate::saved_state::load(dir).epics);
    }

    /// Whether epics may be missing as their file was damaged or unreadable,
    /// so an unknown one isn't known to be gone.
    pub fn incomplete(&self) -> bool {
        self.inner.lock().unwrap().incomplete
    }

    /// Keeps folders in `dir` without saving epics, for tests.
    #[cfg(test)]
    pub(crate) fn set_dir(&self, dir: PathBuf) {
        self.inner.lock().unwrap().dir = Some(dir);
    }

    /// Where folders go: `<state dir>/epics`.
    pub fn root(&self) -> Option<PathBuf> {
        self.inner.lock().unwrap().dir.clone()
    }

    /// Epic `id`'s folder.
    pub fn dir(&self, id: EpicId) -> Option<PathBuf> {
        Some(folder_of(&self.root()?, id))
    }

    pub fn list(&self) -> Vec<Epic> {
        self.inner.lock().unwrap().saved.epics.clone()
    }

    pub fn get(&self, id: EpicId) -> Option<Epic> {
        let inner = self.inner.lock().unwrap();
        inner.saved.epics.iter().find(|e| e.id == id).cloned()
    }

    /// Adds the epic `make` returns, given its number.
    #[cfg(test)]
    pub(crate) fn insert(&self, make: impl FnOnce(EpicId) -> Epic) -> EpicId {
        let id = self.reserve().unwrap();
        self.add(make(id)).unwrap();
        id
    }

    /// Takes the next number, saved so it's never given out again, for an
    /// epic `add` publishes once its folder is ready.
    pub(crate) fn reserve(&self) -> Result<EpicId, String> {
        let mut inner = self.inner.lock().unwrap();
        inner.saver.check().map_err(|e| unsaved("epics", &e))?;
        // Past every listed epic and folder, should oodi.db be lost.
        let listed = inner.saved.epics.iter().map(|e| e.id).max().unwrap_or(0);
        let mut id = inner.saved.next_id.max(listed + 1).max(1);
        while inner
            .dir
            .as_ref()
            .is_some_and(|d| folder_of(d, id).exists())
        {
            id += 1;
        }
        let before = std::mem::replace(&mut inner.saved.next_id, id + 1);
        if let Err(error) = Self::save(&mut inner) {
            inner.saved.next_id = before;
            return Err(unsaved("epics", &error));
        }
        Ok(id)
    }

    /// Lists `epic`, which tasks may join from now on, unless it can't be
    /// saved.
    pub(crate) fn add(&self, epic: Epic) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        inner.saved.epics.push(epic);
        if let Err(error) = Self::save(&mut inner) {
            inner.saved.epics.pop();
            return Err(unsaved("epics", &error));
        }
        drop(inner);
        self.publish();
        Ok(())
    }

    /// Claims epic `id` for deletion: tasks can't join it until `release`
    /// or `remove`. Taken under the tasks lock, as joins are checked.
    pub(crate) fn claim(&self, id: EpicId) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        if !inner.saved.epics.iter().any(|e| e.id == id) {
            return Err(format!("No epic E{id}"));
        }
        if !inner.claimed.insert(id) {
            return Err(format!("E{id} is being deleted already"));
        }
        Ok(())
    }

    /// Whether epic `id` is being deleted.
    pub(crate) fn claimed(&self, id: EpicId) -> bool {
        self.inner.lock().unwrap().claimed.contains(&id)
    }

    /// Whether an epic is being deleted, whose folder may go before it does.
    pub(crate) fn deleting(&self) -> bool {
        !self.inner.lock().unwrap().claimed.is_empty()
    }

    pub(crate) fn database(&self) -> Option<std::sync::Arc<Mutex<crate::database::Database>>> {
        self.inner.lock().unwrap().saver.database()
    }

    pub(crate) fn backup(
        &self,
        dir: &Path,
        tasks: &crate::tasks::Saved,
        places: &crate::workspaces::Workspaces,
    ) -> Result<(), String> {
        let inner = self.inner.lock().unwrap();
        inner.saver.check()?;
        places.with_saved(|saved, saver| {
            saver.check()?;
            if let Some(db) = inner.saver.database() {
                db.lock()
                    .unwrap()
                    .backup(dir, tasks, &inner.saved, saved)
                    .map_err(|e| format!("oodi.db: {e}"))?;
            }
            Ok(())
        })
    }

    #[cfg(unix)]
    pub(crate) fn handoff(&self, exec: impl FnOnce() -> String) -> String {
        let mut inner = self.inner.lock().unwrap();
        match inner.saver.database() {
            Some(db) => db.lock().unwrap().handoff(exec).unwrap_or_else(|error| {
                inner.saver.failed(error.clone());
                error
            }),
            None => exec(),
        }
    }

    pub(crate) fn release(&self, id: EpicId) {
        self.inner.lock().unwrap().claimed.remove(&id);
    }

    pub(crate) fn finish_removal(&self, id: EpicId, staged: Staged<'_, Inner>) {
        staged.finish();
        self.release(id);
        self.computed.lock().unwrap().remove(&id);
        self.publish();
    }

    /// Changes an epic as a user asked, then saves and broadcasts if `f`
    /// changed it. Nothing changes if `f` refuses or saving fails.
    pub fn try_update<R>(
        &self,
        id: EpicId,
        f: impl FnOnce(&mut Epic) -> Result<R, String>,
    ) -> Result<R, String> {
        let mut staged = self.stage();
        let result = f(staged.records().get_mut(id)?)?;
        staged.save()?;
        self.finish(staged);
        Ok(result)
    }

    /// Starts a user's change, for one made together with another store's.
    /// `finish` it once both are saved.
    pub(crate) fn stage(&self) -> Staged<'_, Inner> {
        Staged::new(self.inner.lock().unwrap())
    }

    /// A planner must not acquire a workspace after deletion has started.
    fn stage_planner(&self, id: EpicId) -> Result<Staged<'_, Inner>, String> {
        let inner = self.inner.lock().unwrap();
        if inner.claimed.contains(&id) {
            return Err(format!("E{id} is being deleted"));
        }
        Ok(Staged::new(inner))
    }

    /// Keeps and broadcasts a staged change.
    pub(crate) fn finish(&self, staged: Staged<'_, Inner>) {
        if staged.finish() {
            self.publish();
        }
    }

    /// Changes an epic for the server itself, then saves and broadcasts if
    /// `f` changed it. A change that can't be saved stays in memory, to be
    /// saved later.
    pub fn update<R>(&self, id: EpicId, f: impl FnOnce(&mut Epic) -> R) -> Option<R> {
        let mut inner = self.inner.lock().unwrap();
        let epic = inner.saved.epics.iter_mut().find(|e| e.id == id)?;
        let before = epic.clone();
        let result = f(epic);
        if *epic != before {
            inner.saver.changed();
            let Inner { saver, saved, .. } = &mut *inner;
            let _ = saver.retain(None, Some(saved), None);
            drop(inner);
            self.publish();
        }
        Some(result)
    }

    /// The epic whose compaction agent runs in `pane`.
    pub fn compacting_pane(&self, pane: uuid::Uuid) -> Option<EpicId> {
        let inner = self.inner.lock().unwrap();
        inner
            .saved
            .epics
            .iter()
            .find(|e| e.compaction.as_ref().and_then(|c| c.pane) == Some(pane))
            .map(|e| e.id)
    }

    /// Refuses unless epic `id` exists and is open, for a task joining it.
    pub(crate) fn check_joinable(&self, id: EpicId) -> Result<(), String> {
        self.with_open(id, |_| Ok(()))
    }

    /// Keeps the epic open and its permissions fixed through a task change.
    pub(crate) fn with_open<R>(
        &self,
        id: EpicId,
        f: impl FnOnce(&Epic) -> Result<R, String>,
    ) -> Result<R, String> {
        let inner = self.inner.lock().unwrap();
        if inner.claimed.contains(&id) {
            return Err(format!("E{id} is being deleted"));
        }
        match inner.saved.epics.iter().find(|e| e.id == id) {
            None => Err(format!("No epic E{id}")),
            Some(epic) if epic.state == EpicState::Closed => {
                Err(format!("E{id} is closed: reopen it first"))
            }
            Some(epic) => f(epic),
        }
    }

    /// Records what epic `id`'s folder holds as of `head`.
    pub(crate) fn set_computed(
        &self,
        id: EpicId,
        head: Option<String>,
        docs: Vec<(String, u64, String)>,
    ) {
        let computed = Computed { head, docs };
        let mut all = self.computed.lock().unwrap();
        if all.get(&id) == Some(&computed) {
            return;
        }
        all.insert(id, computed);
        drop(all);
        self.publish();
    }

    /// Records where epics' planner agents run, publishing a change.
    pub fn set_planner_panes(&self, running: HashMap<EpicId, uuid::Uuid>) {
        let mut planners = self.planners.lock().unwrap();
        if *planners == running {
            return;
        }
        *planners = running;
        drop(planners);
        self.publish();
    }

    /// Epic `id`'s head commit, as last computed.
    pub fn head(&self, id: EpicId) -> Option<String> {
        self.computed.lock().unwrap().get(&id)?.head.clone()
    }

    pub fn view(&self, epic: Epic) -> EpicView {
        let computed = self.computed.lock().unwrap().get(&epic.id).cloned();
        let computed = computed.unwrap_or_default();
        let docs: Vec<Doc> = computed
            .docs
            .into_iter()
            .map(|(path, tokens, first_line)| Doc {
                included: !epic.by_reference.contains(&path),
                path,
                tokens,
                first_line,
            })
            .collect();
        EpicView {
            dir: self
                .dir(epic.id)
                .map(|dir| dir.to_string_lossy().into_owned()),
            head: computed.head,
            tokens: docs.iter().filter(|d| d.included).map(|d| d.tokens).sum(),
            docs,
            planner_pane: self.planners.lock().unwrap().get(&epic.id).copied(),
            epic,
        }
    }

    pub fn views(&self) -> Vec<EpicView> {
        self.list().into_iter().map(|e| self.view(e)).collect()
    }

    /// `ServerMessage::Epics` with every epic.
    pub fn message(&self) -> String {
        serde_json::to_string(&crate::ws::control::ServerMessage::Epics {
            epics: self.views(),
        })
        .unwrap()
    }

    pub fn changes(&self) -> tokio_watch::Receiver<()> {
        self.changes.subscribe()
    }

    fn publish(&self) {
        self.changes.send_replace(());
        let _sending = self.sending.lock().unwrap();
        let _ = self.events.send(self.message());
    }

    fn save(inner: &mut Inner) -> Result<(), String> {
        inner.saver.commit(None, Some(&inner.saved), None)
    }

    /// Reports unsaved changes even when saving is blocked.
    pub(crate) fn save_pending(&self) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        if !inner.saver.pending() {
            return Ok(());
        }
        Self::save(&mut inner).map_err(|e| format!("oodi couldn't save its epics ({e})"))
    }

    /// Saves them as they are, to see whether that works.
    pub(crate) fn check_saving(&self) -> Result<(), String> {
        Self::save(&mut self.inner.lock().unwrap()).map_err(|e| unsaved("epics", &e))
    }

    pub(crate) fn turn_off_saving(&self, why: &str) {
        self.inner.lock().unwrap().saver = Saver::off(why);
    }

    pub(crate) fn describe_saving(&self, saving: &mut Saving) {
        self.inner.lock().unwrap().saver.describe(saving);
    }
}

/// Takes the epics loaded from `dir`, then drops system sessions whose epic
/// is gone, as when a deletion was cut short. While epics may be missing, no
/// session counts as orphaned.
pub(crate) fn restore_and_prune(
    mgr: &mut crate::session::manager::SessionManager,
    dir: &Path,
    stored: Stored<Saved>,
) {
    mgr.epics.restore(dir, stored);
    if mgr.epics.incomplete() {
        return;
    }
    let epics = mgr.epics.clone();
    mgr.drop_orphaned_sessions(|owner| match owner {
        crate::session::SessionOwner::Epic { id } => epics.get(id).is_some(),
    });
}

/// After restoring both the sessions and any handed-off editor buffers.
pub(crate) async fn drop_closed_sessions(mgr: &mut crate::session::manager::SessionManager) {
    if mgr.epics.incomplete() {
        return;
    }
    let ids: Vec<_> = mgr
        .sessions
        .iter()
        .filter_map(|session| {
            let crate::session::SessionOwner::Epic { id } = session.owner?;
            Some(id)
        })
        .collect();
    for id in ids {
        drop_closed_session(mgr, id).await;
    }
}

async fn drop_closed_session(
    mgr: &mut crate::session::manager::SessionManager,
    id: EpicId,
) -> bool {
    let owner = crate::session::SessionOwner::Epic { id };
    let Some(session) = mgr.sessions.iter().find(|s| s.owner == Some(owner)) else {
        return false;
    };
    // The epic may have reopened while its planner's workspace was cleaned up.
    if mgr
        .epics
        .get(id)
        .is_none_or(|e| e.state != EpicState::Closed)
    {
        return false;
    }
    let mut shells = Vec::new();
    for pane in session.windows.iter().flat_map(|w| &w.panes) {
        let pty = &pane.pty;
        if pane.chat.is_some()
            || mgr.popups.iter().any(|popup| popup.pane_id == pane.id)
            || pty.runs_command()
            // A finished pane handed off on upgrade retains only keep_open.
            || (pty.keep_open() && pty.exited())
            || (pty.child_alive() && pty.foreground_pgrp().is_none())
            || pty.foreground_program().is_some()
        {
            return false;
        }
        if let Some(pid) = pty.shell_pid() {
            shells.push(pid);
        }
    }
    let Some(dir) = mgr.epics.dir(id) else {
        return false;
    };
    if crate::native_editor::unsaved_in(&dir)
        || (!shells.is_empty() && crate::process::have_children(&shells))
    {
        return false;
    }
    mgr.kill_owned_session(owner).await
}

/// Epic `id`'s folder in `root`.
pub fn folder_of(root: &Path, id: EpicId) -> PathBuf {
    root.join(id.to_string())
}

/// Recounts epic `id`'s docs from its folder's head commit, off the lock.
pub async fn refresh(epics: &Epics, id: EpicId) {
    let Some(dir) = epics.dir(id) else { return };
    // Stored under the lock too, so an older count never replaces a newer.
    let _git = epics.git.lock().await;
    let head = folder::head(&dir).await;
    let docs = match &head {
        Some(head) => folder::docs_at(&dir, head).await.unwrap_or_else(|error| {
            tracing::warn!("epic E{id}: {error}");
            Default::default()
        }),
        None => Default::default(),
    };
    let summary = docs::order(&docs)
        .into_iter()
        .map(|path| {
            let text = &docs[&path];
            let line = docs::describe(&path, text);
            (path, docs::tokens(text), line)
        })
        .collect();
    epics.set_computed(id, head, summary);
}

/// Parses `E3` or `3`.
pub fn parse_id(text: &str) -> Result<EpicId, String> {
    let trimmed = text.trim();
    trimmed
        .strip_prefix(['E', 'e'])
        .unwrap_or(trimmed)
        .parse()
        .map_err(|_| format!("not an epic number: {text:?}"))
}

/// A new epic.
pub(crate) fn new_epic(id: EpicId, title: String, repo: Option<String>) -> Epic {
    Epic {
        id,
        title,
        state: EpicState::Open,
        repo,
        planner_starts: false,
        planner_agent: None,
        planner: None,
        by_reference: BTreeSet::from([folder::LOG.to_string()]),
        created_at: now(),
        closed_at: None,
        compaction: None,
        compactions: 0,
        owner: crate::team::actor(),
    }
}

#[cfg(test)]
mod compact_tests;
#[cfg(test)]
mod flow_tests;
#[cfg(test)]
mod planner_tests;

/// A temporary directory, removed when dropped. Declare it before what holds
/// its files open, or Windows keeps it.
#[cfg(test)]
pub(crate) struct Scratch(PathBuf);

#[cfg(test)]
impl Scratch {
    pub(crate) fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("oodi-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(crate::pane_git::real_path(&dir))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

#[cfg(test)]
impl std::ops::Deref for Scratch {
    type Target = Path;

    fn deref(&self) -> &Path {
        &self.0
    }
}

#[cfg(test)]
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_parse_with_or_without_their_letter() {
        assert_eq!(parse_id("E3"), Ok(3));
        assert_eq!(parse_id("e12"), Ok(12));
        assert_eq!(parse_id("7"), Ok(7));
        assert!(parse_id("W3").is_err());
        assert!(parse_id("").is_err());
    }

    #[test]
    fn numbers_from_one_and_saves_changes() {
        let dir = Scratch::new();
        let (events, _) = broadcast::channel(16);
        let epics = Epics::new(events.clone());
        let path = dir.path().join(FILE_NAME);
        epics.load(path.clone());
        assert_eq!(epics.root(), Some(dir.path().join(DIR_NAME)));
        let id = epics.insert(|id| new_epic(id, "One".into(), None));
        assert_eq!(id, 1);
        epics.update(id, |e| {
            e.by_reference.insert("spec.md".into());
            e.planner_agent = Some(crate::tasks::AgentSpec {
                cli: crate::tasks::AgentCli::Codex,
                model: Some("custom".into()),
                effort: Some("high".into()),
            });
        });
        let again = Epics::new(events);
        again.load(path);
        assert_eq!(again.list(), epics.list());
        assert_eq!(again.insert(|id| new_epic(id, "Two".into(), None)), 2);
    }

    /// Tabs keep the last message they get.
    #[test]
    fn changes_at_once_are_sent_in_order() {
        let (events, mut sent) = broadcast::channel(1024);
        let epics = Epics::new(events);
        let id = epics.insert(|id| new_epic(id, "0".into(), None));
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    for _ in 0..100 {
                        epics.update(id, |e| {
                            e.title = (e.title.parse::<u32>().unwrap() + 1).to_string()
                        });
                    }
                });
            }
        });
        let mut last = 0;
        while let Ok(message) = sent.try_recv() {
            let message: serde_json::Value = serde_json::from_str(&message).unwrap();
            let title = message["epics"][0]["title"].as_str().unwrap();
            let count: u32 = title.parse().unwrap();
            assert!(count >= last, "{count} after {last}");
            last = count;
        }
        assert_eq!(last, 400);
    }

    /// Startup drops a system session whose epic is gone, but not when the
    /// epics couldn't be read.
    #[tokio::test]
    async fn orphans_are_dropped_only_from_a_registry_that_loaded() {
        use crate::session::SessionOwner;
        let dir = Scratch::new();
        let path = dir.path().join(FILE_NAME);
        let owner = SessionOwner::Epic { id: 4 };
        let mut mgr = crate::tasks::tests::manager();
        mgr.create_session(None).await;
        mgr.open_owned_window(owner, "w".into(), None)
            .await
            .unwrap();
        let session = mgr.owned_session(owner).unwrap();
        mgr.create_window(session).await;

        let restart = |mgr: &mut _| {
            restore_and_prune(mgr, dir.path(), crate::saved_state::load(dir.path()).epics)
        };
        std::fs::write(&path, "{ not json").unwrap();
        restart(&mut mgr);
        assert_eq!(mgr.owned_session(owner), Some(session));
        // Nor at later starts, until the user removes the file set aside.
        restart(&mut mgr);
        assert_eq!(mgr.owned_session(owner), Some(session));
        assert_eq!(
            mgr.sessions
                .iter()
                .find(|s| s.id == session)
                .unwrap()
                .windows
                .len(),
            2
        );
        // Unreadable, not missing: a directory.
        for kept in crate::saved_state::load(dir.path()).report.kept {
            std::fs::remove_file(kept).unwrap();
        }
        mgr.epics.turn_off_saving("test");
        std::fs::remove_file(dir.path().join(crate::database::NAME)).unwrap();
        std::fs::create_dir(&path).unwrap();
        restart(&mut mgr);
        assert_eq!(mgr.owned_session(owner), Some(session));

        // Read, without the epic: it goes.
        std::fs::remove_dir(&path).unwrap();
        restart(&mut mgr);
        assert_eq!(mgr.owned_session(owner), None);
        assert_eq!(mgr.sessions.len(), 1);
    }
}
