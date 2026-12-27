//! An epic's planner: a long-lived agent in a workspace the epic owns
//! (`Owner::Epic`), which splits the epic's goal into tasks, keeps its docs
//! current, and hears when its tasks finish. The workspace is set up as a
//! standalone one is; the epic records the agent and what its planner is yet to
//! hear (`Epic::planner`), which the task runner's passes send it as
//! follow-ups are sent (`tend`).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use uuid::Uuid;

use super::{context, EpicId, EpicState, Heard, Planner};
use crate::saved_state::Unsaved;
use crate::session::manager::SessionManager;
use crate::session::AgentState;
use crate::tasks::{AgentCli, AgentSpec, TaskId};
use crate::workspaces::control::{self as ws_control, Caller};
use crate::workspaces::{
    Owner, Workspace, WorkspaceAgent, WorkspaceId, WorkspaceInterface, WorkspacePhase,
};
use crate::ws::control::broadcast_state;
use crate::AppState;

/// How long nobody may have typed in the planner's pane before it's sent
/// anything.
#[cfg(not(test))]
const QUIET: Duration = Duration::from_secs(10);
#[cfg(test)]
const QUIET: Duration = Duration::ZERO;
/// Messages longer than this go through a file in the epic's `.prompts/`,
/// as a paste or a chat message takes at most 64 KiB.
const MAX_MESSAGE: usize = 48 * 1024;

/// Whether epic `id` may have a planner: it's open.
pub fn wanted(mgr: &SessionManager, id: EpicId) -> bool {
    mgr.epics
        .get(id)
        .is_some_and(|e| e.state == EpicState::Open)
}

/// Epic `id`'s planner's workspace: the one it owns that isn't cleaned up.
pub fn workspace(mgr: &SessionManager, id: EpicId) -> Option<Workspace> {
    mgr.workspaces
        .list()
        .into_iter()
        .filter(|w| !w.cleaned_up() && w.owner == Some(Owner::Epic(id)))
        .max_by_key(|w| w.id)
}

/// How long after oodi starts a planner's agent any program in its pane is
/// taken for it, until the agent reports (seconds).
const LAUNCH_GRACE: u64 = 60;

/// The agent CLI reporting in `pane`, if one oodi knows does.
fn reporting(mgr: &SessionManager, pane: Uuid) -> Option<AgentCli> {
    let status = mgr.agent_status(pane)?;
    <AgentCli as clap::ValueEnum>::from_str(status.agent.as_deref()?, false).ok()
}

/// Whether an agent reports in `pane` as `cli`, or unnamed (hooks from a
/// process oodi couldn't place) while a program runs there.
fn reporting_as(mgr: &SessionManager, pane: Uuid, cli: AgentCli) -> bool {
    match mgr.agent_status(pane) {
        Some(status) if status.agent.is_none() => mgr
            .find_pane(pane)
            .is_some_and(|p| p.pty.foreground_program().is_some()),
        Some(_) => reporting(mgr, pane) == Some(cli),
        None => false,
    }
}

/// The pane `ws`'s planner agent runs in, while it runs there: a live chat,
/// the agent reporting as the CLI oodi started or found (or unnamed), or, just after
/// oodi started it, any program, until it reports. Another program in that
/// pane later is no planner.
pub fn agent_pane(mgr: &SessionManager, ws: &Workspace) -> Option<Uuid> {
    let agent = ws.agent.as_ref()?;
    let pane = agent.pane_id?;
    let found = mgr.find_pane(pane)?;
    let starting = agent
        .launched_at
        .is_some_and(|at| crate::tasks::now().saturating_sub(at) < LAUNCH_GRACE)
        && (found.chat.is_some() || found.pty.foreground_program().is_some())
        && mgr.chats.start_failure(pane).is_none();
    let running = match agent.interface {
        WorkspaceInterface::Chat => mgr.chats.live(pane) || starting,
        WorkspaceInterface::Terminal => reporting_as(mgr, pane, agent.cli) || starting,
        WorkspaceInterface::None => false,
    };
    running.then_some(pane)
}

/// Publishes where epics' planner agents run, for tabs to show, as
/// `agent_pane` decides whether one may start.
pub fn sync_running(mgr: &SessionManager) {
    let running = mgr
        .workspaces
        .list()
        .into_iter()
        .filter(|w| !w.cleaned_up())
        .filter_map(|w| Some((w.owner?.epic()?, agent_pane(mgr, &w)?)))
        .collect();
    mgr.epics.set_planner_panes(running);
}

/// The epic whose planner runs in `pane`, if one does.
pub fn epic_of_agent(mgr: &SessionManager, pane: Uuid) -> Option<EpicId> {
    mgr.workspaces.list().into_iter().find_map(|w| {
        let epic = w.owner?.epic()?;
        (!w.cleaned_up() && w.agent.as_ref()?.pane_id == Some(pane)).then_some(epic)
    })
}

fn default_cli(config: &crate::config::FileConfig) -> AgentCli {
    config
        .epics
        .agent
        .unwrap_or_else(|| config.chat.workspace_agent())
}

/// No options means reuse the saved selection.
pub(super) fn selection(
    mgr: &SessionManager,
    cli: Option<AgentCli>,
    model: Option<String>,
    effort: Option<String>,
) -> Result<Option<AgentSpec>, String> {
    let spec = crate::tasks::check_agent(&AgentSpec {
        cli: cli.unwrap_or_else(|| default_cli(mgr.file_config())),
        model,
        effort,
    })?;
    check_effort(mgr.file_config(), Some(&spec))?;
    Ok((cli.is_some() || spec.model.is_some() || spec.effort.is_some()).then_some(spec))
}

fn check_effort(
    config: &crate::config::FileConfig,
    spec: Option<&AgentSpec>,
) -> Result<(), String> {
    if config.epics.interface(&config.tasks) == WorkspaceInterface::Terminal {
        if let Some(spec) = spec {
            spec.check_terminal_effort()?;
        }
    }
    Ok(())
}

#[test]
fn saved_opencode_effort_requires_a_chat_planner() {
    let mut config = crate::config::FileConfig::default();
    let spec = AgentSpec {
        cli: AgentCli::Opencode,
        model: None,
        effort: Some("high".into()),
    };
    config.epics.interface = Some(WorkspaceInterface::Terminal);
    assert!(check_effort(&config, Some(&spec)).is_err());
    config.epics.interface = Some(WorkspaceInterface::Chat);
    assert!(check_effort(&config, Some(&spec)).is_ok());
}

fn new_agent(config: &crate::config::FileConfig, spec: Option<&AgentSpec>) -> WorkspaceAgent {
    WorkspaceAgent {
        interface: config.epics.interface(&config.tasks),
        cli: spec.map_or_else(|| default_cli(config), |s| s.cli),
        model: spec.and_then(|s| s.model.clone()),
        effort: spec.and_then(|s| s.effort.clone()),
        prompt: None,
        pane_id: None,
        chat_id: None,
        error: None,
        launched_at: None,
    }
}

#[test]
fn planner_defaults_follow_epics_then_chat() {
    let mut config = crate::config::FileConfig::default();
    for cli in AgentCli::ALL {
        config.chat.default_agent = cli;
        assert_eq!(new_agent(&config, None).cli, config.chat.workspace_agent());
    }
    config.chat.default_agent = AgentCli::Codex;
    config.epics.agent = Some(AgentCli::Claude);
    let agent = new_agent(&config, None);
    assert_eq!(
        (agent.cli, agent.model, agent.effort),
        (AgentCli::Claude, None, None)
    );
}

/// Starts epic `id`'s planner: sets up a workspace in its primary
/// repository (`repo`, which becomes it, else the epic's) with a new agent,
/// or, if the epic has a workspace whose agent is gone, starts a new agent
/// there. `starts` sets whether it may start tasks, only once it's started.
/// Returns the workspace.
pub async fn start(
    state: &AppState,
    id: EpicId,
    repo: Option<String>,
    starts: Option<bool>,
    spec: Option<AgentSpec>,
) -> Result<WorkspaceId, String> {
    state.read().await.automation.check()?;
    let owner = owner(state, id).await?;
    crate::team::acting(owner, start_as_owner(state, id, repo, starts, spec)).await
}

/// The member epic `id`'s work runs as (`team::acting`): its owner. An
/// error when the owner is gone, disabled, or suspended, so nothing runs for them as
/// the server.
pub(crate) async fn owner(state: &AppState, id: EpicId) -> Result<Option<Uuid>, String> {
    let owner = state.read().await.epics.get(id).and_then(|e| e.owner);
    crate::team::RunAs::member(owner)
        .await
        .map_err(|error| format!("E{id}'s owner can't run it: {error}"))?;
    Ok(owner)
}

async fn start_as_owner(
    state: &AppState,
    id: EpicId,
    repo: Option<String>,
    starts: Option<bool>,
    spec: Option<AgentSpec>,
) -> Result<WorkspaceId, String> {
    let repo = repo
        .filter(|r| !r.trim().is_empty())
        .map(|r| crate::tasks::check_repo(&r))
        .transpose()?;
    let (epic, existing) = {
        let mgr = state.read().await;
        let epic = mgr.epics.get(id).ok_or_else(|| format!("No epic E{id}"))?;
        check_effort(
            mgr.file_config(),
            spec.as_ref().or(epic.planner_agent.as_ref()),
        )?;
        let existing = workspace(&mgr, id);
        (epic, existing)
    };
    if epic.state == EpicState::Closed {
        return Err(format!("E{id} is closed: reopen it first"));
    }
    if let Some(ws) = existing {
        if repo.is_some() {
            return Err(format!(
                "E{id}'s planner works in W{} already; close the epic to move it",
                ws.id
            ));
        }
        return restart(state, id, ws, starts, spec).await;
    }
    let repo = repo
        .or(epic.repo.clone())
        .ok_or_else(|| format!("E{id} has no primary repository for its planner: give one"))?;
    let (workspaces, ws_id) = {
        let mgr = state.read().await;
        let agent = new_agent(
            mgr.file_config(),
            spec.as_ref().or(epic.planner_agent.as_ref()),
        );
        let title = crate::tasks::trimmed(
            &format!("E{id} planner: {}", epic.title),
            crate::tasks::MAX_TITLE,
        );
        let ws_id = together(&mgr, id, |e, places| {
            check_vacant(places, id)?;
            e.repo = Some(repo.clone());
            choose(e, starts, spec);
            // Its first prompt has its job and the context as of then.
            brief(e, true);
            Ok(places.insert(|ws| Workspace {
                agent: Some(agent),
                ..Workspace::new(ws, title, repo, Some(Owner::Epic(id)))
            }))
        })?;
        (mgr.workspaces.clone(), ws_id)
    };
    ws_control::spawn_setup(state, &workspaces, ws_id);
    Ok(ws_id)
}

/// Changes epic `id` and the workspaces as a user asked, as one: both are
/// saved before either is broadcast, or neither changes.
fn together<R>(
    mgr: &SessionManager,
    id: EpicId,
    f: impl FnOnce(&mut super::Epic, &mut crate::workspaces::Saved) -> Result<R, String>,
) -> Result<R, String> {
    let mut epics = mgr.epics.stage_planner(id)?;
    let epic = epics.records().get_mut(id)?;
    if epic.state != EpicState::Open {
        return Err(format!("E{id} isn't open"));
    }
    let mut places = mgr.workspaces.stage();
    let result = f(epic, places.records())?;
    epics.save_with_places(&mut places)?;
    mgr.workspaces.finish(places);
    mgr.epics.finish(epics);
    Ok(result)
}

/// Check under both locks so adoption and starting a planner can't race.
fn check_vacant(places: &crate::workspaces::Saved, id: EpicId) -> Result<(), String> {
    if let Some(ws) = places
        .workspaces
        .iter()
        .find(|w| !w.cleaned_up() && w.owner == Some(Owner::Epic(id)))
    {
        return Err(format!("E{id}'s planner works in W{} already", ws.id));
    }
    Ok(())
}

fn planners(
    places: &mut crate::workspaces::Saved,
    ws: WorkspaceId,
) -> Result<&mut Workspace, String> {
    places
        .get_mut(ws)
        .ok_or_else(|| format!("No workspace W{ws}"))
}

/// What a user chose for an epic's planner.
struct Choices {
    starts: bool,
    agent: Option<AgentSpec>,
}

/// Sets what `starts` and `spec` choose for `epic`'s planner, if anything;
/// returns what was chosen before.
fn choose(epic: &mut super::Epic, starts: Option<bool>, spec: Option<AgentSpec>) -> Choices {
    let before = Choices {
        starts: epic.planner_starts,
        agent: epic.planner_agent.clone(),
    };
    epic.planner_starts = starts.unwrap_or(before.starts);
    if spec.is_some() {
        epic.planner_agent = spec;
    }
    before
}

/// Records that `epic` has a planner, `briefed` or yet to be, keeping what
/// it's yet to hear.
fn brief(epic: &mut super::Epic, briefed: bool) {
    epic.planner.get_or_insert_with(Planner::default).briefed = briefed;
}

/// Starts a new planner agent in the epic's workspace `ws`, unless one
/// runs. Nothing changes if it's refused or fails to start.
async fn restart(
    state: &AppState,
    id: EpicId,
    ws: Workspace,
    starts: Option<bool>,
    spec: Option<AgentSpec>,
) -> Result<WorkspaceId, String> {
    if ws.phase == WorkspacePhase::Setup {
        return Err(format!("E{id}'s planner is being set up in W{}", ws.id));
    }
    let workspaces = state.read().await.workspaces.clone();
    let busy = workspaces
        .claim(ws.id)
        .ok_or_else(|| format!("W{} is busy", ws.id))?;
    let (ws, agent) = {
        let mgr = state.read().await;
        let ws = workspaces
            .get(ws.id)
            .filter(|w| w.owner == Some(Owner::Epic(id)) && !w.cleaned_up())
            .ok_or_else(|| format!("W{} is no longer E{id}'s planner's", ws.id))?;
        if agent_pane(&mgr, &ws).is_some() {
            return Err(format!("E{id}'s planner runs in W{} already", ws.id));
        }
        let epic = mgr.epics.get(id).ok_or_else(|| format!("No epic E{id}"))?;
        let agent = new_agent(
            mgr.file_config(),
            spec.as_ref().or(epic.planner_agent.as_ref()),
        );
        // Before a pane opens for it.
        mgr.check_saving()?;
        (ws, agent)
    };
    if ws.phase != WorkspacePhase::Active {
        together(&*state.read().await, id, |e, places| {
            let w = planners(places, ws.id)?;
            w.agent = Some(agent);
            if !ws_control::set_up_again(w) {
                return Err(format!("W{} has nothing to retry", ws.id));
            }
            // The agent's prompt, once set up, says it.
            choose(e, starts, spec);
            brief(e, true);
            Ok(())
        })?;
        ws_control::spawn_claimed(state, ws.id, busy);
        return Ok(ws.id);
    }
    let target = target_pane(state, &ws).await?;
    let chosen = spec.is_some();
    let set = together(&*state.read().await, id, |e, places| {
        let before = planners(places, ws.id)?.agent.replace(agent);
        Ok((choose(e, starts, spec), before))
    });
    let (before, agent) = match set {
        Ok(before) => before,
        Err(error) => {
            target.close(state).await;
            return Err(error);
        }
    };
    let launched =
        ws_control::launch_agent_in(state, ws.id, Some(target.pane), Unsaved::Undo).await;
    let failed = workspaces.get(ws.id).and_then(|w| w.agent?.error);
    let mgr = state.read().await;
    if launched.is_err() || failed.is_some() {
        mgr.epics.update(id, |e| {
            e.planner_starts = before.starts;
            e.planner_agent = before.agent;
        });
    }
    if let Err(error) = launched {
        workspaces.update(ws.id, |w| w.agent = agent);
        drop(mgr);
        target.close(state).await;
        return Err(error);
    }
    if let Some(error) = failed {
        // A workspace retry must use the saved choice too.
        if let (true, Some(epic)) = (chosen, mgr.epics.get(id)) {
            let mut retry = new_agent(mgr.file_config(), epic.planner_agent.as_ref());
            retry.error = Some(error.clone());
            workspaces.update(ws.id, |w| w.agent = Some(retry));
        }
        return Err(format!("E{id}'s planner didn't start: {error}"));
    }
    // Its prompt has its job and the context; news of tasks waits. It runs,
    // so this is kept even if it can't be saved at once.
    mgr.epics.update(id, |e| brief(e, true));
    Ok(ws.id)
}

/// Where a planner's agent starts.
struct Target {
    pane: Uuid,
    /// Opened for it.
    opened: bool,
}

impl Target {
    /// Closes the pane if it was opened for an agent that isn't to start.
    async fn close(self, state: &AppState) {
        if self.opened {
            let mut mgr = state.write().await;
            let _ = mgr.kill_pane_by_id(self.pane);
            broadcast_state(&mgr);
        }
    }
}

/// Where a new agent starts in `ws`: its shell's pane while only the shell
/// runs there and nothing typed is left unsent, else a new pane beside it,
/// so nothing running or typed is typed into; with no window, a new one.
async fn target_pane(state: &AppState, ws: &Workspace) -> Result<Target, String> {
    let worktree = ws.worktree.clone().map(PathBuf::from);
    let beside = {
        let mgr = state.read().await;
        // Its work acts as the epic's owner: another's shell runs as them.
        let owner = crate::team::actor();
        let idle_shell = |pane: Uuid| {
            mgr.find_pane(pane).is_some_and(|p| {
                p.owner == owner
                    && p.chat.is_none()
                    && p.pty.foreground_program().is_none()
                    && !p.pty.input_tx.draft()
                    && mgr.agent_status(pane).is_none()
            })
        };
        if let Some(shell) = ws.shell_pane.filter(|p| mgr.find_pane(*p).is_some()) {
            if idle_shell(shell) {
                return Ok(Target {
                    pane: shell,
                    opened: false,
                });
            }
            Some(shell)
        } else {
            mgr.sessions
                .iter()
                .flat_map(|s| &s.windows)
                .find(|w| Some(w.id) == ws.window_id)
                .and_then(|w| w.panes.first())
                .map(|p| p.id)
        }
    };
    let Some(beside) = beside else {
        let id = ws.id;
        let wanted = move |mgr: &SessionManager| {
            mgr.workspaces
                .get(id)
                .is_some_and(|w| !w.cleaned_up() && w.owner.is_some())
        };
        return crate::workspaces::reopen_window(state, ws.id, &wanted, Unsaved::Undo)
            .await?
            .map(|pane| Target { pane, opened: true })
            .ok_or_else(|| format!("No window for W{}", ws.id));
    };
    let mut mgr = state.write().await;
    let pane = mgr
        .split_pane_with(
            beside,
            "right",
            worktree,
            false,
            crate::pane_exit::Launch::default(),
        )
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Can't split W{}'s window", ws.id))?;
    broadcast_state(&mgr);
    Ok(Target { pane, opened: true })
}

/// The agent already in standalone workspace `ws` that can be a planner:
/// one oodi knows how to prompt, reporting in the pane it started in or
/// the shell's.
pub(super) fn found_agent(
    mgr: &SessionManager,
    ws: &Workspace,
    owner: Option<Uuid>,
) -> Option<WorkspaceAgent> {
    let started = ws.agent.as_ref().and_then(|a| a.pane_id);
    let mut panes: Vec<Uuid> = started.into_iter().chain(ws.shell_pane).collect();
    panes.dedup();
    panes.into_iter().find_map(|pane| {
        // Only the epic's owner's: a running agent keeps whoever's
        // credentials it started with.
        let found = mgr.find_pane(pane).filter(|p| p.owner == owner)?;
        mgr.agent_status(pane)?;
        // Unnamed, the program in the foreground may name it.
        let cli = reporting(mgr, pane).or_else(|| {
            let program = found.pty.foreground_program()?;
            <AgentCli as clap::ValueEnum>::from_str(&program, false).ok()
        })?;
        if !cli.supports_tasks() {
            return None;
        }
        if let Some(agent) = ws
            .agent
            .clone()
            .filter(|a| a.pane_id == Some(pane) && a.cli == cli)
        {
            return Some(agent);
        }
        let chat = mgr.chats.live(pane)
            || mgr
                .agent_status(pane)
                .is_some_and(|s| s.source.as_deref() == Some("chat"));
        Some(WorkspaceAgent {
            interface: if chat {
                WorkspaceInterface::Chat
            } else {
                WorkspaceInterface::Terminal
            },
            cli,
            model: None,
            effort: None,
            prompt: None,
            pane_id: Some(pane),
            chat_id: None,
            error: None,
            launched_at: None,
        })
    })
}

/// Checks that standalone workspace `id` can become a planner's, returning
/// its repository.
pub fn adoptable(mgr: &SessionManager, id: WorkspaceId) -> Result<String, String> {
    let ws = mgr
        .workspaces
        .get(id)
        .ok_or_else(|| format!("No workspace W{id}"))?;
    if let Some(owner) = ws.owner {
        return Err(format!("W{id} already belongs to {}", owner.describe()));
    }
    match ws.phase {
        WorkspacePhase::Active if ws.missing => Err(format!("W{id}'s worktree is gone")),
        WorkspacePhase::Active => ws
            .repo_root
            .clone()
            .ok_or_else(|| format!("W{id} has no repository")),
        WorkspacePhase::CleanedUp => Err(format!("W{id} was cleaned up")),
        WorkspacePhase::Setup | WorkspacePhase::Error => Err(format!("W{id} isn't set up")),
    }
}

/// Makes standalone workspace `ws_id` epic `id`'s planner's, and its
/// repository the epic's primary one. Its agent, if it has one oodi can
/// prompt, becomes the planner, keeping its conversation, and gets its job
/// once idle; else a new planner agent starts there, beside whatever runs.
pub async fn adopt(state: &AppState, id: EpicId, ws_id: WorkspaceId) -> Result<(), String> {
    state.read().await.automation.check()?;
    let owner = owner(state, id).await?;
    crate::team::acting(owner, adopt_as_owner(state, id, ws_id)).await
}

async fn adopt_as_owner(state: &AppState, id: EpicId, ws_id: WorkspaceId) -> Result<(), String> {
    let workspaces = state.read().await.workspaces.clone();
    let busy = workspaces
        .claim(ws_id)
        .ok_or_else(|| format!("W{ws_id} is busy"))?;
    let found = {
        let mgr = state.read().await;
        if !wanted(&mgr, id) {
            return Err(format!("E{id} isn't open"));
        }
        let repo = adoptable(&mgr, ws_id)?;
        let ws = mgr
            .workspaces
            .get(ws_id)
            .ok_or_else(|| format!("No workspace W{ws_id}"))?;
        // `adopt` acts as the epic's owner.
        let found = found_agent(&mgr, &ws, crate::team::actor());
        let agent = found.clone();
        // A new agent gets its job in its first prompt.
        let spec = found.as_ref().map(|a| AgentSpec {
            cli: a.cli,
            model: a.model.clone(),
            effort: a.effort.clone(),
        });
        together(&mgr, id, |e, places| {
            check_vacant(places, id)?;
            let w = planners(places, ws_id)?;
            if w.owner.is_some() {
                return Err(format!("W{ws_id} already belongs to another"));
            }
            w.owner = Some(Owner::Epic(id));
            // An agent that ended isn't the planner, nor is what runs
            // in its pane now.
            w.agent = agent;
            w.quiet_since = None;
            e.repo = Some(repo);
            choose(e, None, spec);
            brief(e, found.is_none());
            Ok(())
        })?;
        found
    };
    if found.is_none() {
        drop(busy);
        let ws = workspaces
            .get(ws_id)
            .ok_or_else(|| format!("No workspace W{ws_id}"))?;
        restart(state, id, ws, None, None).await?;
    }
    Ok(())
}

/// Closes epic `id` with `closing`, cleaning up its planner's workspace:
/// `closing` runs only once the workspace passed what a cleanup checks
/// (unless `force`) and is claimed, so a refusal changes nothing. The
/// planner's own agent, which closing ends, doesn't count as a program
/// running there. If the cleanup fails after `closing` ran, the epic stays
/// closed with its planner, and closing it again retries.
pub async fn close(
    state: &AppState,
    id: EpicId,
    caller: Caller,
    force: bool,
    closing: ws_control::Then,
) -> Result<(), String> {
    let found = {
        let mgr = state.read().await;
        workspace(&mgr, id).map(|ws| (ws.id, agent_pane(&mgr, &ws)))
    };
    let Some((ws, ending)) = found else {
        closing().await?;
        forget(state, id).await;
        return Ok(());
    };
    let outcome: Arc<Mutex<Option<Result<(), String>>>> = Arc::default();
    let then: ws_control::Then = {
        let outcome = outcome.clone();
        Box::new(move || {
            Box::pin(async move {
                let result = closing().await;
                *outcome.lock().unwrap() = Some(result.clone());
                result
            })
        })
    };
    let caller = Caller { ending, ..caller };
    let owner = Some(Owner::Epic(id));
    let result =
        ws_control::clean_up_owned_then(state, ws, owner, force, false, caller, then).await;
    let closed = outcome.lock().unwrap().take();
    match (result, closed) {
        (Ok(()), _) => {
            forget(state, id).await;
            Ok(())
        }
        (Err(_), Some(Err(error))) => Err(error),
        (Err(error), Some(Ok(()))) => Err(format!(
            "E{id} is closed, but its planner's workspace W{ws} wasn't cleaned up: {}. Close the \
epic again to retry.",
            error.message().replace(" with force", " with --force")
        )),
        (Err(error), None) => Err(format!(
            "E{id} wasn't closed: its planner's {}",
            error.message().replace(" with force", " with --force")
        )),
    }
}

/// Forgets closed epic `id`'s planner, once its workspace is gone.
async fn forget(state: &AppState, id: EpicId) {
    let mgr = state.read().await;
    if workspace(&mgr, id).is_none() {
        mgr.epics.update(id, |e| {
            if e.state == EpicState::Closed {
                e.planner = None;
            }
        });
    }
}

/// Queues news of finished task `task`, logged as `entry`, for epic `id`'s
/// planner, if it has one and `[epics] notify-planner` is on.
pub fn heard_of(mgr: &SessionManager, id: EpicId, task: TaskId, entry: String) {
    if !mgr.file_config().epics.notify_planner {
        return;
    }
    mgr.epics.update(id, |e| {
        if let Some(planner) = &mut e.planner {
            if !planner.unheard.iter().any(|h| h.task == task) {
                planner.unheard.push(Heard { task, entry });
            }
        }
    });
}

/// What a planner is told about its job.
fn job(id: EpicId, title: &str, dir: &str, repo: &str, starts: bool) -> String {
    let starting = if starts {
        format!(
            "E{id} lets you start tasks. Create them without `--draft`, or start a draft with \
`oodi task start N` once its plan is settled. While E{id} is open, you can append a review \
to a started task here with `oodi task add-review N codex`. A task ready to merge goes back \
to review. Check capacity with `oodi agent-limits`. For a step waiting on a usage limit, \
you may switch to another provider with `oodi task switch-provider N codex --step S --hold H`. \
Take S from step.number and H from limit_wait.id in the same `oodi task list --epic E{id}` entry. \
A fresh agent continues in the same worktree. If the hold changed, check again. Leave it \
alone to resume automatically.\n\
- When a task in E{id} has `attention.reason` set to `conflicts`, check its last resolution. \
If the base moved again, you can ask the implementer for one more attempt with \
`oodi task resolve-conflicts N`. Check the result before deciding what to do next. Don't loop. \
Leave pending merges to the user. You can't restart healthy steps, remove reviews or merge tasks."
        )
    } else {
        format!(
            "Create tasks as drafts (`--draft`) for the user to review and start. E{id} \
doesn't let you start tasks, add reviews after launch, switch providers or request conflict resolution."
        )
    };
    format!(
        "You are the planner of oodi epic E{id}: {title}. You split its goal into tasks, keep \
its docs current, and add tasks whenever the work shows they're needed. oodi's agents carry \
out each task in a worktree of its own. By default it delivers a pull request. \
For investigations, use `--report` to deliver a Markdown report. You can't accept it: the user does, or oodi does \
once its work is done if it was created with `--auto-accept`. Use that flag only if the user \
asked for it. \
A dependent task waits for the pull request to be merged or the report accepted.\n\n\
- Write the design and the decisions into the epic's docs in {dir}, not only into this \
conversation: index.md holds the goal and links to the other docs; add docs such as design.md \
or decisions.md and link them from it with relative links. Every agent of every task reads the \
included docs in full, so keep them to what tasks need. oodi commits edits there by itself.\n\
- Create tasks with `oodi task create --epic E{id} --draft --repo DIR TITLE -- DESCRIPTION`, \
with `--after N` for each task one must wait for, where order matters. The primary repository \
is {repo}; a task may be in another (`--repo`). Keep each task small enough for one pull \
request or report, and its description complete: its agents read it with the docs, not this \
conversation.\n\
- {starting}\n\
- You may edit drafts (`oodi task edit N`) and their dependencies (`oodi task deps N \
TASK...`) in this epic, and turn a blocked task, or one queued before its setup, back into a \
draft (`oodi task back-to-draft N`).\n\
- You may delete a draft you created that never started (`oodi task delete N`), for example \
after merging it into another, unless a user has edited it. If other tasks depend on it, change \
their dependencies first. You can't cancel tasks, delete any others, move tasks between epics, \
nor change tasks outside this epic: ask the user.\n\
- When a task finishes, oodi sends you its log entry and the epic's tasks. Then update the \
docs and the plan.\n\
- Once the goal is met and every started task has finished, close the epic with `oodi epic \
close E{id}`. Drafts left then stay parked as drafts until the epic is reopened. That also \
cleans up this workspace, ending this conversation.\n"
    )
}

/// The prompt a planner gets: `lead`, its job, and the epic's context as
/// tasks get it now.
pub async fn prompt(state: &AppState, id: EpicId, lead: &str) -> Result<String, String> {
    let quoted = context::quote_now(state, id).await?;
    let mut view = context::view(state, &quoted).await?;
    view.tasks_heading = "The epic's tasks:";
    view.no_tasks = "The epic has no tasks yet.";
    let others = context::others(state, id, None).await;
    let repo = match workspace(&*state.read().await, id) {
        Some(ws) => ws.repo_root.unwrap_or(ws.repo),
        None => view.epic.repo.clone().unwrap_or_default(),
    };
    let job = job(
        id,
        &view.epic.title,
        &view.dir.display().to_string(),
        &repo,
        view.epic.planner_starts,
    );
    let lead = if lead.is_empty() {
        String::new()
    } else {
        format!("{lead}\n\n")
    };
    Ok(format!(
        "{lead}{job}\nThe epic's shared context is the folder {}: Markdown docs, linked to each \
other with relative links, that people, the epic's agents, and you read and may edit.\n\n{}",
        view.dir.display(),
        view.contents(&others)
    ))
}

/// The epic folder a planner's agent works in beside its worktree.
pub fn add_dirs(mgr: &SessionManager, id: EpicId) -> Vec<String> {
    mgr.epics
        .dir(id)
        .filter(|dir| dir.is_dir())
        .map(|dir| dir.to_string_lossy().into_owned())
        .into_iter()
        .collect()
}

/// What finished since the planner last heard: each task's log entry, as
/// committed, then the epic's tasks.
pub(crate) async fn news(state: &AppState, id: EpicId, unheard: &[Heard]) -> String {
    let mut text = format!("Tasks of epic E{id} finished since you last heard from oodi:\n\n");
    for heard in unheard {
        text.push_str(&super::log::migrate_headings(&heard.entry));
        text.push('\n');
    }
    let others = context::others(state, id, None).await;
    text.push_str("The epic's tasks now:\n\n");
    for line in &others {
        text.push_str(line);
        text.push('\n');
    }
    text.push_str(&format!(
        "\nUpdate the docs with what these tasks decided, and the plan: create the tasks the work \
now needs, edit drafts and delete your own that are no longer needed, or, once the goal is met and every started task has finished, close \
the epic (`oodi epic close E{id}`); drafts left stay parked."
    ));
    text
}

/// `message`, or, if too long to send, a pointer to a file holding it.
async fn fitted(state: &AppState, id: EpicId, message: String) -> Result<String, String> {
    if message.len() <= MAX_MESSAGE {
        return Ok(message);
    }
    let dir = state
        .read()
        .await
        .epics
        .dir(id)
        .ok_or("No state directory for epics' docs")?;
    let prompts = dir.join(super::folder::PROMPTS);
    tokio::fs::create_dir_all(&prompts)
        .await
        .map_err(|e| format!("Can't create {}: {e}", prompts.display()))?;
    let path = prompts.join(format!("planner-{}.md", crate::tasks::now()));
    tokio::fs::write(&path, &message)
        .await
        .map_err(|e| format!("Can't write {}: {e}", path.display()))?;
    Ok(format!(
        "oodi has news for you as epic E{id}'s planner, too long to send here, in {}: read that \
file in full, then follow it.",
        path.display()
    ))
}

/// What the runner keeps between passes to tend planners.
#[derive(Default)]
pub struct Tending {
    /// What was typed in each planner's pane when first seen, and since when.
    typed: HashMap<EpicId, (u64, Instant)>,
}

/// Sends each planner what it's yet to hear (its job, finished tasks) once
/// its agent is idle and nobody has typed in its pane for a while, nor left
/// a draft there, as follow-ups to tasks' agents are sent.
pub async fn tend(state: &AppState, tending: &mut Tending) {
    let due: Vec<(EpicId, Planner)> = state
        .read()
        .await
        .epics
        .list()
        .into_iter()
        .filter(|e| e.state == EpicState::Open)
        .filter_map(|e| {
            let planner = e.planner?;
            (!planner.briefed || !planner.unheard.is_empty()).then_some((e.id, planner))
        })
        .collect();
    tending
        .typed
        .retain(|id, _| due.iter().any(|(due, _)| due == id));
    for (id, planner) in due {
        let tended = match owner(state, id).await {
            Ok(owner) => crate::team::acting(owner, tend_one(state, tending, id, &planner)).await,
            Err(error) => Err(error),
        };
        if let Err(error) = tended {
            tracing::debug!("epic E{id}: can't prompt its planner yet: {error}");
        }
    }
}

/// Whether the agent in `pane` is waiting for a prompt.
fn idle(mgr: &SessionManager, pane: Uuid) -> bool {
    let Some(status) = mgr.agent_status(pane) else {
        return false;
    };
    let idle = matches!(status.state, AgentState::Idle | AgentState::Done);
    if !mgr.chats.live(pane) {
        return idle;
    }
    // A usage limit can coexist with background work.
    (idle || (status.state == AgentState::Waiting && status.background.is_some()))
        && mgr.chats.between_turns(pane)
}

/// How often someone typed in `pane`, to its chat or its terminal.
fn typed(mgr: &SessionManager, pane: Uuid) -> Option<u64> {
    if mgr.chats.live(pane) {
        return Some(mgr.chats.typed(pane));
    }
    Some(mgr.find_pane(pane)?.pty.input_tx.typed())
}

/// Epic `id`'s planner's agent, as what tells it apart from another.
fn identity(mgr: &SessionManager, id: EpicId) -> Option<(Uuid, AgentCli, Option<Uuid>)> {
    let ws = workspace(mgr, id).filter(|w| w.phase == WorkspacePhase::Active)?;
    let pane = agent_pane(mgr, &ws)?;
    let agent = ws.agent?;
    Some((pane, agent.cli, agent.chat_id))
}

async fn tend_one(
    state: &AppState,
    tending: &mut Tending,
    id: EpicId,
    planner: &Planner,
) -> Result<(), String> {
    let (agent, seen) = {
        let mgr = state.read().await;
        let Some(agent) = identity(&mgr, id) else {
            return Ok(());
        };
        let pane = agent.0;
        if !idle(&mgr, pane) || crate::automation::refuse_draft(&mgr, pane).is_some() {
            tending.typed.remove(&id);
            return Ok(());
        }
        let Some(typed) = typed(&mgr, pane) else {
            return Ok(());
        };
        let seen = tending.typed.entry(id).or_insert((typed, Instant::now()));
        if seen.0 != typed {
            *seen = (typed, Instant::now());
        }
        if seen.1.elapsed() < crate::test_timers::delay(QUIET, 2000) {
            return Ok(());
        }
        (agent, typed)
    };
    let pane = agent.0;
    // Its briefing carries no news, which follows once it's idle again.
    let (message, sent) = if planner.briefed {
        let sent: Vec<TaskId> = planner.unheard.iter().map(|h| h.task).collect();
        (news(state, id, &planner.unheard).await, sent)
    } else {
        let lead = "oodi made this workspace the planner's of a new epic, and you its planner. Go \
on from what you know from this conversation.";
        (prompt(state, id, lead).await?, Vec::new())
    };
    let message = fitted(state, id, message).await?;
    // Checked again before the paste and before its Enter: a prompt the user
    // sent meanwhile, or another agent, must not get it.
    let unchanged = move |mgr: &SessionManager| -> Option<&'static str> {
        if !wanted(mgr, id) {
            return Some("the epic was closed");
        }
        if identity(mgr, id) != Some(agent) {
            return Some("the planner's agent changed");
        }
        if !idle(mgr, pane) {
            return Some("the planner is busy");
        }
        if typed(mgr, pane) != Some(seen) {
            return Some("someone typed to the planner");
        }
        crate::automation::refuse_draft(mgr, pane)
    };
    crate::automation::send_prompt_unless(state, pane, &message, &unchanged)
        .await
        .map_err(|e| e.to_string())?;
    tending.typed.remove(&id);
    state.read().await.epics.update(id, |e| {
        if let Some(planner) = &mut e.planner {
            planner.briefed = true;
            planner.unheard.retain(|h| !sent.contains(&h.task));
        }
    });
    Ok(())
}
