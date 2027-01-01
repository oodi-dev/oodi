//! What control commands, REST, MCP, and the `oodi epic` commands share
//! to create epics and act on them.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{folder, planner, refresh, EpicId, EpicState, EpicView, Epics};
use crate::session::manager::SessionManager;
use crate::tasks::control::{Role, TaskCaller, TaskSummary};
use crate::tasks::{task_ref, Phase, Readiness, Task, TaskAction, TaskId};
use crate::workspaces::{WorkspaceAgent, WorkspaceId, WorkspacePhase};
use crate::AppState;

/// Where an epic stands: open while a task is unfinished, idle once all
/// finished (or before it has any), closed once someone closed it.
#[derive(
    Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, clap::ValueEnum, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum EpicStatus {
    Open,
    Idle,
    Closed,
}

/// Whether a task in an epic is still to finish: a draft, blocked, setting
/// up, running, or ready. Merged counts as finished, though it cleans up.
pub fn unfinished(task: &Task) -> bool {
    !task.phase.finished() && task.phase != Phase::Merged
}

/// Whether a task in an epic started and hasn't finished: blocked, setting
/// up, running, or ready. These keep it from closing; drafts don't.
pub fn in_progress(task: &Task) -> bool {
    unfinished(task) && task.phase != Phase::Draft
}

impl EpicStatus {
    pub fn of(state: EpicState, tasks: &[&Task]) -> Self {
        match state {
            EpicState::Closed => Self::Closed,
            EpicState::Open if tasks.iter().any(|t| unfinished(t)) => Self::Open,
            EpicState::Open => Self::Idle,
        }
    }
}

/// An epic's tasks counted by phase, merged tasks apart from done ones.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Progress {
    pub draft: u32,
    pub blocked: u32,
    /// Waiting for a task slot (`[tasks] max-active`).
    pub queued: u32,
    /// Setting up, running, or ready but not yet mergeable: checks running,
    /// waiting, or failed, conflicts, a draft or closed pull request.
    pub running: u32,
    /// Ready to merge or merging (`Readiness::ready`), or ready without a
    /// pull request.
    pub ready: u32,
    pub merged: u32,
    /// Accepted reports.
    pub accepted: u32,
    /// Done without a merged pull request.
    pub done: u32,
    pub canceled: u32,
}

impl Progress {
    pub fn of(tasks: &[&Task]) -> Self {
        let mut progress = Self::default();
        for task in tasks {
            let count = match (task.phase, super::log::outcome(task)) {
                (Phase::Done, _) if task.accepted => &mut progress.accepted,
                (Phase::Done, _) if task.outcome.is_report() => &mut progress.canceled,
                (_, Some("merged")) => &mut progress.merged,
                (Phase::Done, _) => &mut progress.done,
                (_, Some(_)) => &mut progress.canceled,
                (Phase::Draft, _) => &mut progress.draft,
                (Phase::Blocked, _) => &mut progress.blocked,
                _ if task.queued.is_some() => &mut progress.queued,
                (Phase::Ready, _) if task.readiness().is_some_and(Readiness::ready) => {
                    &mut progress.ready
                }
                _ => &mut progress.running,
            };
            *count += 1;
        }
        progress
    }
}

/// An epic with its docs, where it stands, and its tasks' numbers.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct EpicSummary {
    #[serde(flatten)]
    pub epic: EpicView,
    pub status: EpicStatus,
    pub progress: Progress,
    pub tasks: Vec<TaskId>,
    /// Its planner's workspace, while it has one.
    pub planner_workspace: Option<PlannerWorkspace>,
}

/// An epic with its tasks.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct EpicDetail {
    #[serde(flatten)]
    pub epic: EpicView,
    pub status: EpicStatus,
    pub progress: Progress,
    pub tasks: Vec<TaskSummary>,
    /// Its planner's workspace, while it has one.
    pub planner_workspace: Option<PlannerWorkspace>,
}

/// Where an epic's planner works.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct PlannerWorkspace {
    pub id: WorkspaceId,
    pub phase: WorkspacePhase,
    pub worktree: Option<String>,
    /// Its agent: the planner, once started (`pane_id`).
    pub agent: Option<WorkspaceAgent>,
}

fn planner_workspace(mgr: &SessionManager, id: EpicId) -> Option<PlannerWorkspace> {
    planner::workspace(mgr, id).map(|ws| PlannerWorkspace {
        id: ws.id,
        phase: ws.phase,
        worktree: ws.worktree,
        agent: ws.agent,
    })
}

/// The context prompts quote.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct EpicContext {
    /// As a task's new agent gets it, after the task's description.
    pub text: String,
    /// Estimated tokens of the included docs.
    pub tokens: u64,
    /// The folder's commit it quotes.
    pub commit: String,
    /// `[epics] context-warn-tokens`: more included tokens deserve a warning.
    pub warn_tokens: u64,
}

/// An epic to create.
#[derive(Deserialize, Debug, Default, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
#[serde(deny_unknown_fields)]
pub struct NewEpic {
    /// A short name.
    pub title: String,
    /// The goal, which becomes `index.md`.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<String>", optional))]
    pub body: String,
    /// The primary repository (a directory or a URL), for its planner.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub repo: Option<String>,
    /// Start its planner: an agent in a workspace in `repo` that splits the
    /// goal into tasks and keeps the docs current. Only with this flag can
    /// you give agent, model or effort.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub planner: bool,
    /// Planner CLI, defaulting to `[epics] agent`, then `[chat] default-agent`.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub agent: Option<crate::tasks::AgentCli>,
    /// Planner model, defaulting to the CLI's.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub model: Option<String>,
    /// Planner effort, defaulting to the CLI's.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub effort: Option<String>,
    /// Let the planner start tasks, add reviews, switch providers on usage holds and request conflict resolution in this epic.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub planner_starts: bool,
    /// Make this standalone workspace its planner's, and its repository the
    /// epic's: its agent becomes the planner, keeping its conversation, and
    /// gets the planner's job once idle; without an agent oodi can prompt,
    /// a new planner starts there.
    #[serde(default)]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub from_workspace: Option<WorkspaceId>,
}

/// What can be done to an epic.
#[derive(Serialize, Deserialize, Clone, Debug, schemars::JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum EpicAction {
    /// Close it, refused while a started task is unfinished (blocked,
    /// setting up, running, or ready) unless `cancel_tasks` cancels them,
    /// drafts too, first. Drafts stay drafts otherwise, and can't start
    /// until it's reopened. Its docs stay.
    /// Its planner's workspace is cleaned up, refused while it has
    /// uncommitted changes, unpushed commits, or programs running (but the
    /// planner) unless `force`.
    Close {
        #[serde(default)]
        #[cfg_attr(test, ts(as = "Option<bool>", optional))]
        cancel_tasks: bool,
        #[serde(default)]
        #[cfg_attr(test, ts(as = "Option<bool>", optional))]
        force: bool,
    },
    /// Open a closed epic again.
    Reopen,
    /// Move its folder to the trash; its tasks stay and leave it. Refused
    /// while a task is unfinished.
    Delete,
    /// Kill only the system session, if the check covers everything still affected.
    KillSession {
        checked: super::session::EpicSessionCheck,
    },
    /// Start every draft; dependencies still hold.
    StartAll,
    /// Cancel every unfinished task, drafts too.
    CancelAll,
    /// Quote a doc in full in prompts (the default).
    Include { doc: String },
    /// List a doc by path and first line in prompts, for agents to read
    /// when they need it.
    Reference { doc: String },
    /// Start its planner in a new workspace in `repo`, which becomes its
    /// primary repository (by default the epic's), or a new planner agent
    /// in its workspace if the last one is gone. `planner_starts` sets
    /// whether it may start tasks, add reviews, switch providers on usage holds
    /// and request conflict resolution. Giving agent, model or effort replaces
    /// the saved selection. Omit all three to reuse it.
    StartPlanner {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        repo: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        planner_starts: Option<bool>,
        /// Planner CLI, defaulting to `[epics] agent`, then `[chat] default-agent`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        agent: Option<crate::tasks::AgentCli>,
        /// Planner model, defaulting to the CLI's.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        model: Option<String>,
        /// Planner effort, defaulting to the CLI's.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        effort: Option<String>,
    },
    /// Create a doc, headed by its name, and commit it.
    NewDoc { doc: String },
    /// Undo a commit of its folder with a new commit, after committing
    /// pending edits. Refused for the first commit and when later edits
    /// conflict with it.
    Revert { commit: String },
    /// Have an agent rewrite `doc`, or every included doc without it,
    /// shorter, in a worktree of the folder, for review. One at a time.
    Compact {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        doc: Option<String>,
    },
    /// Merge compaction `number` into the folder as one commit, keeping
    /// edits made meanwhile, if its head is still `head`, the commit
    /// reviewed. Docs both changed take their side in `resolutions`, which
    /// count only while `current`, the folder's commit the conflicts were
    /// shown at (`conflicts_at`), is its head. Refused while its agent
    /// works, while it changed files it wasn't asked to, and from task and
    /// compaction panes.
    Accept {
        #[cfg_attr(test, ts(type = "number"))]
        number: u64,
        head: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        current: Option<String>,
        #[serde(default)]
        #[cfg_attr(
            test,
            ts(as = "Option<BTreeMap<String, super::folder::Resolution>>", optional)
        )]
        resolutions: BTreeMap<String, super::folder::Resolution>,
    },
    /// Delete compaction `number`: its agent, window, worktree, and branch.
    Discard {
        #[cfg_attr(test, ts(type = "number"))]
        number: u64,
    },
    /// Open a doc in the native editor over the epic's docs window, a
    /// window in its session made (in its folder) when missing.
    OpenDoc { doc: String },
}

/// Epic `id` as REST and the CLI list it.
pub fn summary(mgr: &SessionManager, tasks: &[Task], id: EpicId) -> Option<EpicSummary> {
    let epic = mgr.epics.get(id)?;
    let mine: Vec<&Task> = tasks.iter().filter(|t| t.epic == Some(id)).collect();
    Some(EpicSummary {
        status: EpicStatus::of(epic.state, &mine),
        progress: Progress::of(&mine),
        tasks: mine.iter().map(|t| t.id).collect(),
        planner_workspace: planner_workspace(mgr, id),
        epic: mgr.epics.view(epic),
    })
}

pub async fn list(state: &AppState) -> Vec<EpicSummary> {
    let mgr = state.read().await;
    let tasks = mgr.tasks.list();
    mgr.epics
        .list()
        .iter()
        .filter_map(|e| summary(&mgr, &tasks, e.id))
        .collect()
}

pub async fn detail(state: &AppState, id: EpicId) -> Option<EpicDetail> {
    let mgr = state.read().await;
    let tasks = mgr.tasks.list();
    let epic = mgr.epics.get(id)?;
    let mine: Vec<&Task> = tasks.iter().filter(|t| t.epic == Some(id)).collect();
    Some(EpicDetail {
        status: EpicStatus::of(epic.state, &mine),
        progress: Progress::of(&mine),
        tasks: TaskSummary::list(&mgr.tasks, Some(id)),
        planner_workspace: planner_workspace(&mgr, id),
        epic: mgr.epics.view(epic),
    })
}

pub async fn context(state: &AppState, id: EpicId) -> Result<EpicContext, String> {
    let warn_tokens = {
        let mgr = state.read().await;
        if mgr.epics.get(id).is_none() {
            return Err(format!("No epic E{id}"));
        }
        mgr.file_config().epics.context_warn_tokens
    };
    let (text, tokens, commit) = super::context::current(state, id).await?;
    Ok(EpicContext {
        text,
        tokens,
        commit,
        warn_tokens,
    })
}

/// Why an epic wasn't created, or, with `created`, why its planner didn't
/// start once it was.
#[derive(Debug)]
pub struct CreateError {
    pub message: String,
    pub created: Option<EpicId>,
    /// It couldn't be saved, so it wasn't created.
    pub unsaved: bool,
}

impl CreateError {
    fn unsaved(message: String) -> Self {
        Self {
            unsaved: true,
            ..message.into()
        }
    }
}

impl From<String> for CreateError {
    fn from(message: String) -> Self {
        Self {
            message,
            created: None,
            unsaved: false,
        }
    }
}

impl From<&str> for CreateError {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

impl From<CreateError> for String {
    fn from(error: CreateError) -> Self {
        error.message
    }
}

impl std::fmt::Display for CreateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

/// Creates an epic and its folder, with `index.md` from its body, and
/// starts its planner if asked. A planner is refused from the panes of an
/// unfinished task or another epic's planner.
pub async fn create(
    state: &AppState,
    caller: TaskCaller,
    new: NewEpic,
) -> Result<EpicSummary, CreateError> {
    if new.planner || new.from_workspace.is_some() {
        state.read().await.automation.check()?;
        if let Some(role) = crate::tasks::control::role_of(state, caller).await {
            return Err(format!(
                "This pane is {}, which can't start an epic's planner. Suggest it to the user \
instead.",
                describe_role(role)
            )
            .into());
        }
    }
    // A disconnected client mustn't leave it halfway.
    let state = state.clone();
    // As whoever asked, who owns it.
    let actor = crate::team::actor();
    crate::audit::spawn(crate::team::acting(actor, async move {
        create_inner(&state, new).await
    }))
    .await
    .map_err(|error| format!("Creating the epic failed: {error}"))?
}

fn describe_role(role: Role) -> String {
    match role {
        Role::Task(id) => format!("task {}'s", task_ref(id)),
        Role::Planner(id) => format!("epic E{id}'s planner's"),
    }
}

async fn create_inner(state: &AppState, new: NewEpic) -> Result<EpicSummary, CreateError> {
    // One line: it heads index.md.
    let title = new.title.split_whitespace().collect::<Vec<_>>().join(" ");
    let title = title.as_str();
    if title.is_empty() {
        return Err("An epic needs a title".into());
    }
    if title.chars().any(char::is_control) {
        return Err("The title has control characters".into());
    }
    if title.len() > super::MAX_TITLE {
        return Err(format!("The title is longer than {} bytes", super::MAX_TITLE).into());
    }
    if new.body.len() > crate::tasks::MAX_BODY {
        return Err(format!(
            "The description is longer than {} KiB",
            crate::tasks::MAX_BODY / 1024
        )
        .into());
    }
    let mut repo = new
        .repo
        .as_deref()
        .filter(|r| !r.trim().is_empty())
        .map(crate::tasks::check_repo)
        .transpose()?;
    let planner_agent = planner::selection(&*state.read().await, new.agent, new.model, new.effort)?;
    if planner_agent.is_some() && (!new.planner || new.from_workspace.is_some()) {
        return Err(
            "Choose agent, model or effort only for a new planner without from_workspace".into(),
        );
    }
    if let Some(ws) = new.from_workspace {
        if new.repo.is_some() {
            return Err("A planner from a workspace works in its repository: give no repo".into());
        }
        repo = Some(planner::adoptable(&*state.read().await, ws)?);
    } else if new.planner && repo.is_none() {
        return Err("A planner works in the epic's primary repository: give one".into());
    }
    let epics = state.read().await.epics.clone();
    if epics.root().is_none() {
        return Err("oodi keeps no state here, so it has nowhere to keep an epic's docs".into());
    }
    let title = title.to_string();
    // Listed only once its folder has its first commit, so no task joins an
    // epic without docs.
    let id = epics.reserve().map_err(CreateError::unsaved)?;
    let dir = epics.dir(id).ok_or("No folder for the epic")?;
    let created = {
        let _git = epics.git.lock().await;
        folder::create(&dir, &title, &new.body).await
    };
    if let Err(error) = created {
        return Err(format!("Can't create the epic's docs: {error}").into());
    }
    refresh(&epics, id).await;
    let added = {
        // Its creator may have been removed while its folder was made.
        let _mgr = state.read().await;
        crate::team::check_owner(crate::team::actor())
            .map_err(|error| format!("E{id} wasn't created: {error}"))?;
        epics.add(super::Epic {
            planner_agent,
            planner_starts: new.planner_starts,
            ..super::new_epic(id, title, repo)
        })
    };
    if let Err(error) = added {
        // Not while a backup copies it.
        let _git = epics.git.lock().await;
        // Just made, so it holds nothing else.
        if let Err(error) = tokio::fs::remove_dir_all(&dir).await {
            tracing::warn!("cannot remove {}: {error}", dir.display());
        }
        return Err(CreateError::unsaved(error));
    }
    let started = match new.from_workspace {
        Some(ws) => planner::adopt(state, id, ws).await,
        None if new.planner => planner::start(state, id, None, None, None).await.map(drop),
        None => Ok(()),
    };
    if let Err(error) = started {
        return Err(CreateError {
            message: format!("E{id} was created, but its planner didn't start: {error}"),
            created: Some(id),
            unsaved: false,
        });
    }
    let mgr = state.read().await;
    summary(&mgr, &mgr.tasks.list(), id).ok_or_else(|| "The epic was deleted".into())
}

/// Refuses `action` from a task's agents or an epic's planner where they
/// may not: tasks' agents never start, cancel, close, or delete, nor accept
/// or discard a compaction; a planner edits its own epic's docs (and starts
/// compacting them), closes it (without canceling tasks or forcing), and
/// starts its drafts only if the epic lets it. Returns the planner's pane.
async fn check_role(
    state: &AppState,
    caller: TaskCaller,
    id: EpicId,
    action: &EpicAction,
) -> Result<Option<Uuid>, String> {
    // Compacting changes nothing until the user accepts it.
    let docs = matches!(
        action,
        EpicAction::Include { .. }
            | EpicAction::Reference { .. }
            | EpicAction::NewDoc { .. }
            | EpicAction::Revert { .. }
            | EpicAction::Compact { .. }
            | EpicAction::OpenDoc { .. }
    );
    let refuse = |role| {
        Err(format!(
            "This pane is {}, which can't {} epic E{id}. Ask the user to.",
            describe_role(role),
            verb(action)
        ))
    };
    match crate::tasks::control::role_and_pane(state, caller).await {
        Some((Role::Task(_), _)) if docs || matches!(action, EpicAction::Reopen) => Ok(None),
        Some((role @ Role::Task(_), _)) => refuse(role),
        Some((role @ Role::Planner(own), _)) if own != id => refuse(role),
        Some((role @ Role::Planner(_), pane)) => {
            let starts = state
                .read()
                .await
                .epics
                .get(id)
                .is_some_and(|e| e.planner_starts);
            let allowed = match action {
                _ if docs => true,
                // What forcing loses is the user's to accept.
                EpicAction::Close {
                    cancel_tasks,
                    force,
                } => !cancel_tasks && !force,
                EpicAction::StartAll => starts,
                _ => false,
            };
            if allowed {
                Ok(Some(pane))
            } else {
                refuse(role)
            }
        }
        None => Ok(None),
    }
}

fn verb(action: &EpicAction) -> &'static str {
    match action {
        EpicAction::Close {
            cancel_tasks: true, ..
        } => "cancel the tasks of",
        EpicAction::Close { force: true, .. } => "force the cleanup of",
        EpicAction::Close { .. } => "close",
        EpicAction::Reopen => "reopen",
        EpicAction::Delete => "delete",
        EpicAction::KillSession { .. } => "kill the session of",
        EpicAction::StartAll => "start the tasks of",
        EpicAction::CancelAll => "cancel the tasks of",
        EpicAction::Include { .. }
        | EpicAction::Reference { .. }
        | EpicAction::NewDoc { .. }
        | EpicAction::Revert { .. } => "change the docs of",
        EpicAction::StartPlanner { .. } => "start a planner for",
        EpicAction::Compact { .. } => "compact the docs of",
        EpicAction::Accept { .. } => "accept the compaction of",
        EpicAction::Discard { .. } => "discard the compaction of",
        EpicAction::OpenDoc { .. } => "open the docs of",
    }
}

/// Runs an action on an epic; the epic after it, unless deleted.
pub async fn act(
    state: &AppState,
    caller: TaskCaller,
    id: EpicId,
    action: EpicAction,
) -> Result<Option<EpicSummary>, String> {
    // A disconnected client mustn't interrupt it halfway.
    let state = state.clone();
    // As the member who asked, so a docs pane it opens is theirs.
    let actor = crate::team::actor();
    crate::audit::spawn(crate::team::acting(actor, async move {
        act_inner(&state, caller, id, action).await
    }))
    .await
    .map_err(|error| format!("The epic action failed: {error}"))?
}

async fn act_inner(
    state: &AppState,
    caller: TaskCaller,
    id: EpicId,
    action: EpicAction,
) -> Result<Option<EpicSummary>, String> {
    let epics = state.read().await.epics.clone();
    if epics.get(id).is_none() {
        return Err(format!("No epic E{id}"));
    }
    let planner = check_role(state, caller, id, &action).await?;
    // Before effects on its folder or planner's worktree, which stay even if
    // the outcome can't be saved.
    if matches!(
        action,
        EpicAction::Accept { .. }
            | EpicAction::Discard { .. }
            | EpicAction::Close { .. }
            | EpicAction::Delete
            | EpicAction::KillSession { .. }
    ) {
        state.read().await.check_saving()?;
    }
    match action {
        EpicAction::Include { doc } => set_included(&epics, id, &doc, true)?,
        EpicAction::Reference { doc } => set_included(&epics, id, &doc, false)?,
        EpicAction::NewDoc { doc } => {
            let doc = check_doc(&doc)?;
            in_folder(&epics, id, |dir| async move {
                folder::create_doc(&dir, &doc).await
            })
            .await?
        }
        EpicAction::Revert { commit } => {
            in_folder(&epics, id, |dir| async move {
                folder::revert(&dir, &commit).await
            })
            .await?
        }
        EpicAction::Compact { doc } => super::compact::start(state, id, doc).await?,
        EpicAction::Accept {
            number,
            head,
            current,
            resolutions,
        } => {
            refuse_compactor(&epics, id, caller)?;
            let reviewed = super::compact::Reviewed {
                number,
                head,
                current,
                resolutions,
            };
            super::compact::accept(state, id, reviewed).await?
        }
        EpicAction::Discard { number } => {
            refuse_compactor(&epics, id, caller)?;
            super::compact::discard(state, id, number).await?
        }
        EpicAction::Reopen => {
            epics.try_update(id, |epic| {
                if epic.state != EpicState::Closed {
                    return Err(format!("E{id} isn't closed"));
                }
                epic.state = EpicState::Open;
                epic.closed_at = None;
                Ok(())
            })?;
        }
        EpicAction::Close {
            cancel_tasks,
            force,
        } => {
            refuse_unknown(&*state.read().await, id)?;
            let cleanup = crate::workspaces::control::Caller {
                pane: caller.pane,
                pgrp: None,
                peer: caller.peer,
                ending: None,
            };
            // Closed already, it's closed again only to retry its
            // planner's cleanup.
            let closed = epics.get(id).is_some_and(|e| e.state == EpicState::Closed);
            if closed && planner::workspace(&*state.read().await, id).is_none() {
                return Err(format!("E{id} is already closed"));
            }
            if !closed && !cancel_tasks {
                refuse_in_progress(state, id).await?;
            }
            let closing_state = state.clone();
            let closing: crate::workspaces::control::Then = Box::new(move || {
                Box::pin(async move {
                    if closed {
                        return Ok(());
                    }
                    if cancel_tasks {
                        cancel_all(&closing_state, id).await?;
                    }
                    close(&closing_state, id, cancel_tasks).await
                })
            });
            planner::close(state, id, cleanup, force, closing).await?;
            let mut mgr = state.write().await;
            if super::drop_closed_session(&mut mgr, id).await {
                crate::ws::control::broadcast_state(&mgr);
            }
        }
        EpicAction::StartAll => start_all(state, id, planner).await?,
        EpicAction::CancelAll => cancel_all(state, id).await?,
        EpicAction::KillSession { checked } => {
            let mut mgr = state.write().await;
            if !checked.covers(&super::session::inspect(&mgr, id)?) {
                return Err("The session changed. Review it again before killing it.".into());
            }
            mgr.kill_owned_session(crate::session::SessionOwner::Epic { id })
                .await;
            crate::ws::control::broadcast_state(&mgr);
        }
        EpicAction::Delete => {
            delete(state, id).await?;
            return Ok(None);
        }
        EpicAction::StartPlanner {
            repo,
            planner_starts,
            agent,
            model,
            effort,
        } => {
            let spec = planner::selection(&*state.read().await, agent, model, effort)?;
            planner::start(state, id, repo, planner_starts, spec).await?;
        }
        EpicAction::OpenDoc { doc } => open_doc(state, &epics, id, &doc).await?,
    }
    let mgr = state.read().await;
    Ok(summary(&mgr, &mgr.tasks.list(), id))
}

/// Opens `doc` in the native editor over epic `id`'s docs window.
async fn open_doc(state: &AppState, epics: &Epics, id: EpicId, doc: &str) -> Result<(), String> {
    let dir = epics.dir(id).ok_or("No folder for the epic")?;
    let path = existing_doc(&dir, doc).await?;
    let pane = docs_pane(state, id).await?;
    let path = crate::fs_ops::client_path(&path);
    let open = crate::session::EditorViewOp::Open { path, line: None };
    crate::native_editor::view(state, pane, open).await
}

/// Doc `doc` in `dir`, as listed: a relative Markdown path, taken as it is
/// (unlike a new doc's name), to a file inside the folder.
async fn existing_doc(dir: &std::path::Path, doc: &str) -> Result<std::path::PathBuf, String> {
    let relative = std::path::Path::new(doc);
    let plain = !doc.is_empty()
        && relative
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)));
    if !plain {
        return Err(format!("{doc:?} isn't a path in the epic's folder"));
    }
    if !doc.ends_with(".md") {
        return Err(format!("{doc:?} isn't a Markdown doc (.md)"));
    }
    let (dir, path, doc) = (dir.to_path_buf(), dir.join(relative), doc.to_string());
    tokio::task::spawn_blocking(move || {
        let root = dir
            .canonicalize()
            .map_err(|e| format!("Can't read the epic's folder: {e}"))?;
        let file = path
            .canonicalize()
            .map_err(|_| format!("No doc {doc:?} in the epic's folder"))?;
        if !file.starts_with(&root) || !file.is_file() {
            return Err(format!("{doc:?} isn't a doc in the epic's folder"));
        }
        Ok(path)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Epic `id`'s docs pane, made in its folder if missing, whose editor's
/// workspace stays the folder wherever its shell goes.
pub async fn docs_pane(state: &AppState, id: EpicId) -> Result<uuid::Uuid, String> {
    let mut mgr = state.write().await;
    // Not for an epic being deleted, whose session goes with it.
    if mgr.epics.get(id).is_none() || mgr.epics.claimed(id) {
        return Err(format!("No epic E{id}"));
    }
    let dir = mgr.epics.dir(id).ok_or("No folder for the epic")?;
    let pane = mgr
        .ensure_owned_pane(
            crate::session::SessionOwner::Epic { id },
            crate::session::SystemTag::Docs,
            "docs",
            Some(dir.clone()),
        )
        .await?;
    if let Some(pane) = mgr.find_pane_mut(pane) {
        pane.editor.root = Some(crate::fs_ops::client_path(&dir));
    }
    crate::ws::control::broadcast_state(&mgr);
    Ok(pane)
}

/// Refuses the compaction's own agent: the user reviews what it did.
fn refuse_compactor(epics: &Epics, id: EpicId, caller: TaskCaller) -> Result<(), String> {
    let pane = epics.get(id).and_then(|e| e.compaction?.pane);
    if pane.is_some() && caller.pane == pane {
        return Err("The compaction's agent can't accept or discard it: the user does".into());
    }
    Ok(())
}

/// A doc's path in the folder, checked: relative, inside it, and Markdown.
pub fn check_doc(doc: &str) -> Result<String, String> {
    let doc = doc.trim().replace('\\', "/");
    let doc = doc.trim_start_matches("./").to_string();
    let inside = !doc.is_empty()
        && !doc.starts_with('/')
        && doc
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..");
    if !inside {
        return Err(format!("{doc:?} isn't a path in the epic's folder"));
    }
    if !doc.ends_with(".md") {
        return Err(format!("{doc} isn't a Markdown doc (.md)"));
    }
    Ok(doc)
}

/// Runs `change` in epic `id`'s folder once pending edits are committed,
/// all under the folder's Git lock, then recounts its docs. Refused while
/// a Git operation is in progress there.
pub(crate) async fn in_folder<T, F, Fut>(epics: &Epics, id: EpicId, change: F) -> Result<T, String>
where
    F: FnOnce(std::path::PathBuf) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let changed = {
        let _git = epics.git.lock().await;
        let dir = epics
            .dir(id)
            .filter(|dir| dir.join(".git").exists())
            .ok_or_else(|| format!("E{id}'s docs folder isn't a Git repository"))?;
        if let Some(what) = folder::busy(&dir).await? {
            return Err(format!(
                "E{id}'s docs folder is in the middle of {what}: finish or abort it first"
            ));
        }
        super::watch::commit_changes(&dir)
            .await
            .map_err(|error| format!("Can't commit E{id}'s pending edits: {error}"))?;
        change(dir).await
    };
    refresh(epics, id).await;
    changed
}

fn set_included(epics: &Epics, id: EpicId, doc: &str, included: bool) -> Result<(), String> {
    let doc = check_doc(doc)?;
    epics.try_update(id, |epic| {
        if included {
            epic.by_reference.remove(&doc);
        } else {
            epic.by_reference.insert(doc);
        }
        Ok(())
    })
}

/// The epic's tasks `which` picks, for refusals.
fn listed(tasks: &[Task], id: EpicId, which: fn(&Task) -> bool) -> Vec<TaskId> {
    tasks
        .iter()
        .filter(|t| t.epic == Some(id) && which(t))
        .map(|t| t.id)
        .collect()
}

/// Refuses to close or delete epic `id` while tasks or workspaces may be
/// missing: unfinished tasks or its planner could be among them.
fn refuse_unknown(mgr: &SessionManager, id: EpicId) -> Result<(), String> {
    let file = if mgr.tasks.incomplete() {
        crate::tasks::FILE_NAME
    } else if mgr.workspaces.incomplete() {
        crate::workspaces::FILE_NAME
    } else {
        return Ok(());
    };
    Err(format!(
        "{file} is damaged or can't be read, so E{id} may have tasks or a planner that didn't \
         load. Restore a backup, or delete its damaged copy if you don't need it (Health \
         lists it), then restart oodi"
    ))
}

fn refuse_close(tasks: &[Task], id: EpicId) -> Result<(), String> {
    let open = listed(tasks, id, in_progress);
    if open.is_empty() {
        return Ok(());
    }
    Err(format!(
        "E{id} has unfinished tasks ({}): cancel them, or close with --cancel-tasks",
        names(&open)
    ))
}

fn names(ids: &[TaskId]) -> String {
    let names: Vec<String> = ids
        .iter()
        .map(|id| format!("task {}", task_ref(*id)))
        .collect();
    names.join(", ")
}

/// Refuses while epic `id` has started tasks that haven't finished, before
/// slower checks.
async fn refuse_in_progress(state: &AppState, id: EpicId) -> Result<(), String> {
    refuse_close(&state.read().await.tasks.list(), id)
}

/// Closes epic `id`, refused while a started task is unfinished; checked
/// under the tasks' lock, so none joins or starts meanwhile. Drafts stay,
/// unless `canceled`: then any task left unfinished (one that joined after
/// the cancel) refuses it, for the caller to retry.
pub async fn close(state: &AppState, id: EpicId, canceled: bool) -> Result<(), String> {
    let mgr = state.read().await;
    mgr.tasks.with_tasks(|tasks| {
        if canceled {
            let open = listed(tasks, id, unfinished);
            if !open.is_empty() {
                return Err(format!(
                    "E{id} has unfinished tasks ({}) that joined as it closed: close it again",
                    names(&open)
                ));
            }
        }
        refuse_close(tasks, id)?;
        mgr.epics.try_update(id, |epic| {
            if epic.state == EpicState::Closed {
                return Err(format!("E{id} is already closed"));
            }
            epic.state = EpicState::Closed;
            epic.closed_at = Some(crate::tasks::now());
            Ok(())
        })
    })
}

/// Starts every draft in epic `id`, as one start each, checking each is
/// still in it as it starts; for its `planner`, only while it may start
/// tasks.
pub async fn start_all(state: &AppState, id: EpicId, planner: Option<Uuid>) -> Result<(), String> {
    let drafts: Vec<TaskId> = {
        let mgr = state.read().await;
        mgr.automation.check()?;
        if mgr
            .epics
            .get(id)
            .is_some_and(|e| e.state == EpicState::Closed)
        {
            return Err(format!("E{id} is closed: reopen it first"));
        }
        let mut tasks = mgr.tasks.list();
        tasks.sort_by_key(|t| t.id);
        tasks
            .iter()
            .filter(|t| t.epic == Some(id) && t.phase == Phase::Draft)
            .map(|t| t.id)
            .collect()
    };
    let mut errors = Vec::new();
    for task in drafts {
        let start = TaskAction::Start {
            request: None,
            epic: None,
        };
        let within = crate::tasks::Within { epic: id, planner };
        if let Err(error) = crate::tasks::act_within(state, task, start, Some(within)).await {
            errors.push(format!("task {}: {error}", task_ref(task)));
        }
    }
    joined(errors)
}

/// Cancels every unfinished task in epic `id`, as one cancel each; drafts,
/// which never started, are canceled as they are.
pub async fn cancel_all(state: &AppState, id: EpicId) -> Result<(), String> {
    let open: Vec<Task> = {
        let mgr = state.read().await;
        let mut tasks = mgr.tasks.list();
        // Queued ones first, so none starts in a slot another leaves.
        tasks.sort_by_key(|t| (t.queued.is_none(), t.id));
        tasks
            .into_iter()
            .filter(|t| t.epic == Some(id) && unfinished(t))
            .collect()
    };
    let mut errors = Vec::new();
    for task in open {
        let canceled = if task.phase == Phase::Draft {
            state
                .read()
                .await
                .tasks
                .cancel_draft(task.id, &format!("Canceled with epic E{id}"))
        } else {
            let cancel = TaskAction::Cancel {
                keep_workspace: false,
            };
            crate::tasks::act(state, task.id, cancel).await.map(drop)
        };
        if let Err(error) = canceled {
            errors.push(format!("task {}: {error}", task_ref(task.id)));
        }
    }
    joined(errors)
}

fn joined(errors: Vec<String>) -> Result<(), String> {
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

/// Moves epic `id`'s folder to the trash and forgets it; its tasks stay and
/// leave it, and its planners' cleaned-up workspaces go. Refused while a
/// task is unfinished, or its planner's workspace is still there.
pub async fn delete(state: &AppState, id: EpicId) -> Result<(), String> {
    refuse_unknown(&*state.read().await, id)?;
    let refuse = |tasks: &[Task]| {
        let open = listed(tasks, id, unfinished);
        if open.is_empty() {
            Ok(())
        } else {
            Err(format!(
                "E{id} has unfinished tasks ({}): cancel them first",
                names(&open)
            ))
        }
    };
    // Claimed under the lock joins are checked under, so none joins until
    // the epic is gone or the deletion failed.
    let epics = {
        let mgr = state.read().await;
        mgr.tasks.with_tasks(|tasks| -> Result<(), String> {
            refuse(tasks)?;
            mgr.epics.claim(id)?;
            // A planner may have started before the claim.
            if let Some(ws) = planner::workspace(&mgr, id) {
                mgr.epics.release(id);
                return Err(format!(
                    "E{id}'s planner works in W{}: close the epic first, which cleans it up",
                    ws.id
                ));
            }
            Ok(())
        })?;
        mgr.epics.clone()
    };
    // Its compaction's pane may be the server's last, which can't close.
    {
        let mut mgr = state.write().await;
        let before = mgr.sessions.len();
        mgr.outlive_owned_session(crate::session::SessionOwner::Epic { id })
            .await;
        if mgr.sessions.len() != before {
            crate::ws::control::broadcast_state(&mgr);
        }
    }
    if let Err(error) = super::compact::discard_any(state, &epics, id).await {
        epics.release(id);
        return Err(format!("Can't discard E{id}'s compaction: {error}"));
    }
    if let Err(error) = trash_folder(&epics, id).await {
        epics.release(id);
        return Err(error);
    }
    let mgr = state.read().await;
    mgr.tasks.forget_epic(&mgr.epics, id);
    drop(mgr);
    let mut mgr = state.write().await;
    if mgr
        .kill_owned_session(crate::session::SessionOwner::Epic { id })
        .await
    {
        crate::ws::control::broadcast_state(&mgr);
    }
    Ok(())
}

async fn trash_folder(epics: &super::Epics, id: EpicId) -> Result<(), String> {
    let Some(dir) = epics.dir(id).filter(|dir| dir.exists()) else {
        return Ok(());
    };
    let _git = epics.git.lock().await;
    // Tests leave the user's trash alone.
    #[cfg(not(test))]
    let trashed = tokio::task::spawn_blocking(move || trash::delete(&dir))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string());
    #[cfg(test)]
    let trashed = std::fs::remove_dir_all(&dir).map_err(|e| e.to_string());
    trashed.map_err(|e| format!("Can't move the epic's docs to the trash: {e}"))
}

#[cfg(test)]
mod tests {
    use super::Progress;
    use crate::tasks::tests::{manager, ready, spec, task};
    use crate::tasks::{Attention, AttentionReason, ChecksState as C, Phase, PrStatus};

    #[test]
    fn only_accepted_reports_count_as_delivered() {
        let mut report = task(1, Phase::Done);
        report.outcome = crate::tasks::Outcome::REPORT;
        assert_eq!(Progress::of(&[&report]).canceled, 1);
        report.accepted = true;
        assert_eq!(Progress::of(&[&report]).accepted, 1);
    }

    #[tokio::test]
    async fn canceling_all_starts_no_queued_task() {
        let mgr = manager();
        mgr.tasks.set_max_active(1);
        mgr.tasks.open_queue();
        let ids = [0; 3].map(|_| crate::tasks::create(&mgr, spec()).unwrap());
        for id in ids {
            mgr.tasks.update(id, |t| {
                t.epic = Some(1);
                if let Some(queued) = &mut t.queued {
                    queued.since = 1;
                }
            });
        }
        let mut changes = mgr.events().subscribe();
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        super::cancel_all(&state, 1).await.unwrap();
        for id in ids {
            let task = state.read().await.tasks.get(id).unwrap();
            assert_eq!(task.phase, Phase::Canceled);
            assert_eq!(task.queued, None);
            // How long the queued ones waited is kept.
            let waits: Vec<_> = task.waits.iter().map(|w| (w.since, w.until)).collect();
            let waited = (id != ids[0]).then_some((1, task.finished_at));
            assert_eq!(waits, Vec::from_iter(waited));
        }
        // Nor did one have a slot in between.
        let mut sent = 0;
        while let Ok(message) = changes.try_recv() {
            let message: serde_json::Value = serde_json::from_str(&message).unwrap();
            if message["type"] != "tasks" {
                continue;
            }
            for task in message["tasks"].as_array().unwrap() {
                let first = task["id"] == ids[0];
                let slot = task["phase"] == "setup" && task["queued"].is_null();
                assert!(first || !slot, "{task}");
            }
            sent += 1;
        }
        assert!(sent >= ids.len());
    }

    #[test]
    fn progress_counts_only_mergeable_tasks_as_ready() {
        let mut merging = ready(Some(C::Passed));
        merging.merge_requested_at = Some(1);
        let mut no_pr = ready(None);
        no_pr.pr = None;
        let mut conflicts = ready(Some(C::Passed));
        conflicts.pr.as_mut().unwrap().conflicts = true;
        let mut draft = ready(Some(C::Passed));
        draft.pr.as_mut().unwrap().status = PrStatus::Draft;
        let mut accepted = ready(Some(C::Running));
        accepted.merge_requested_at = Some(1);
        let mut failed_merge = ready(Some(C::Passed));
        failed_merge.outcome = crate::tasks::Outcome::AUTO;
        failed_merge.attention = Some(Attention {
            reason: AttentionReason::Error,
            message: None,
            pane_id: None,
            since: 0,
        });
        let mut unreachable = ready(Some(C::Passed));
        unreachable.attention = Some(Attention {
            reason: AttentionReason::ForgeUnreachable,
            message: None,
            pane_id: None,
            since: 0,
        });
        let mut closed = ready(Some(C::Passed));
        closed.pr.as_mut().unwrap().status = PrStatus::Closed;
        let tasks = [
            ready(Some(C::Passed)),
            merging,
            accepted,
            failed_merge,
            unreachable,
            no_pr,
            ready(Some(C::Running)),
            ready(None),
            ready(Some(C::Failed)),
            conflicts,
            draft,
            closed,
            task(1, Phase::Running),
            task(2, Phase::Setup),
            task(3, Phase::Draft),
            task(4, Phase::Blocked),
        ];
        let progress = Progress::of(&tasks.iter().collect::<Vec<_>>());
        assert_eq!(
            progress,
            Progress {
                draft: 1,
                blocked: 1,
                running: 10,
                ready: 4,
                ..Progress::default()
            }
        );
    }
}
