//! Drives tasks from their saved state: each pass does the next thing a task
//! needs, so every action is safe to repeat and an upgrade or restart picks
//! up where it left off. Passes run on a tick, whenever an agent's state
//! changes, and when a task changes.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use tokio::sync::broadcast;
use uuid::Uuid;

use super::control::TaskCaller;
use super::queue::Recovery;
use super::{
    git, now, now_millis, prompts, task_ref, AcceptMode, AgentCli, Attention, AttentionReason,
    ChecksRound, ChecksState, ChecksStatus, Interface, LimitWait, ModelWindow, NotifiedTurn,
    Outcome, Phase, Placed, PrStatus, Pushed, Questions, Readiness, ReportKind, Step, StepKind,
    Task, TaskId, TaskPr,
};
use crate::saved_state::Unsaved;
use crate::session::manager::SessionManager;
use crate::session::{AgentState, NotificationLevel, PaneAlert};
use crate::workspaces::{
    self,
    control::{CleanupReason, RunningProgram, WorkspaceError},
    Cleanup,
};
use crate::worktree::Running;
use crate::ws::control::{broadcast_state, ServerMessage};
use crate::AppState;

const TICK: Duration = Duration::from_secs(5);
/// How often a ready task's pull request is checked.
const PR_POLL: Duration = Duration::from_secs(30);
/// How long an agent may take to show up after its pane starts it.
const START_GRACE: Duration = Duration::from_secs(90);
/// An agent idle this long without having been seen working is waiting.
const SETTLE_GRACE: Duration = Duration::from_secs(20);
/// Seconds an agent may keep working on its last message after reporting.
const WIND_DOWN: u64 = 60;
/// Seconds the forge may take to report a pushed commit as the pull request's head.
const HEAD_GRACE: u64 = 120;
/// Seconds before passed checks count: more may start after a push, or once
/// the pull request isn't a draft.
const SETTLE: u64 = 60;
/// Seconds a merge request may take to show in the forge's merge queue.
const QUEUE_GRACE: u64 = 20;
/// Failed polls in a row before the user hears of it.
const POLL_FAILURES: u32 = 5;
/// Seconds checks may take to start on a new commit.
const CHECKS_GRACE: u64 = 300;
/// Conflict resolutions in a row before the user hears of it.
const RESOLUTIONS: usize = 3;

fn timer_speed() -> u32 {
    if crate::test_timers::fast_tasks() {
        15
    } else {
        1
    }
}

// Persisted timestamps have whole-second precision. Keep every grace period positive.
fn scaled_secs(delay: u64) -> u64 {
    delay.div_ceil(u64::from(timer_speed()))
}

/// `SETTLE`, whose scaled 4 seconds browser tests would wait out on every push.
fn settle() -> u64 {
    if crate::test_timers::fast() {
        1
    } else {
        scaled_secs(SETTLE)
    }
}

async fn flush(state: &AppState) {
    let state = state.clone();
    let _ = tokio::task::spawn_blocking(move || state.blocking_read().tasks.flush()).await;
}

pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        let (wake, mut statuses, mut changes) = {
            let mgr = state.read().await;
            (
                mgr.tasks.waker(),
                mgr.statuses().subscribe(),
                mgr.tasks.changes(),
            )
        };
        let mut tick = tokio::time::interval(TICK / timer_speed());
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let automation = state.read().await.automation.clone();
        if automation.blocked() {
            return;
        }
        if automation.paused() {
            // Now, so the user sees them before resuming, and again then,
            // when some may be back.
            check_places(&state).await;
            loop {
                tokio::select! {
                    () = automation.resumed() => break,
                    _ = tick.tick() => flush(&state).await,
                }
            }
            check_places(&state).await;
        }
        resume_interrupted(&state).await;
        state.read().await.tasks.open_queue();
        let mut runner = Runner::default();
        let mut observer = Runner::default();
        let agents = std::sync::Mutex::new(Agents::default());
        loop {
            let mut ticked = tokio::select! {
                _ = tick.tick() => true,
                _ = wake.notified() => false,
                event = statuses.recv() => {
                    if let Err(broadcast::error::RecvError::Closed) = event {
                        return;
                    }
                    false
                }
                // Changes settle blocked tasks at once; a full pass follows
                // only if any moved.
                changed = changes.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    if !state.read().await.tasks.settle_dependencies() {
                        continue;
                    }
                    false
                }
            };
            let mut pending = false;
            // Both futures can queue for the manager lock. Keep polling
            // both and let an in-progress observation finish its reminder.
            let done = tokio::sync::Notify::new();
            let advance = async {
                runner.serial_pass(&state, &agents).await;
                done.notify_one();
            };
            let observe = async {
                loop {
                    observer.check_agents(&state, &agents).await;
                    tokio::select! {
                        biased;
                        () = done.notified() => break,
                        _ = tick.tick() => ticked = true,
                        _ = wake.notified() => {},
                        event = statuses.recv() => {
                            if matches!(event, Err(broadcast::error::RecvError::Closed)) {
                                break;
                            }
                        }
                    }
                    pending = true;
                }
            };
            tokio::join!(observe, advance);
            if pending {
                wake.notify_one();
            }
            // Usage arrives with every export, so it goes out on the tick.
            if ticked {
                flush(&state).await;
            }
        }
    });
}

/// Whether Git has a repository or worktree at `dir`, without running it.
pub(crate) fn has_git(dir: &Path) -> bool {
    let git = dir.join(".git");
    match std::fs::read_to_string(&git) {
        // A worktree's names its part of the repository.
        Ok(text) => text
            .trim()
            .strip_prefix("gitdir: ")
            .is_some_and(|at| dir.join(at).is_dir()),
        Err(_) => git.is_dir() || (dir.join("HEAD").is_file() && dir.join("objects").is_dir()),
    }
}

/// Why `task` can't go on: the repository it's in, or the worktree its next
/// step needs, is gone, and setting either up again would redo work. After a
/// restore, also a worktree that was only left to merge or clean up, as it
/// may have held work that wasn't pushed.
fn missing_place(task: &Placed, restored: bool) -> Need {
    let root = task.repo_root()?;
    if !has_git(Path::new(root)) {
        let message = format!(
            "Its repository {root} is gone. Clone or restore it there, then retry, or cancel \
the task."
        );
        return Some((AttentionReason::Missing, Some(message), None));
    }
    let needed = match task.phase {
        Phase::Running => true,
        Phase::Ready => restored && !task.cleaned_up(),
        _ => false,
    };
    let worktree = task.worktree().filter(|_| needed)?;
    if has_git(Path::new(worktree)) {
        return None;
    }
    let branch = task.branch().unwrap_or("BRANCH");
    let merge = match task.phase {
        Phase::Ready if !task.outcome.is_report() => ", merge the pull request yourself",
        _ => "",
    };
    let message = format!(
        "Its worktree {worktree} is gone, with any work that wasn't pushed. Restore it, or run \
`git worktree prune` and `git worktree add {worktree} {branch}` in {root} once that branch is \
there, then retry{merge}, or cancel the task."
    );
    Some((AttentionReason::Missing, Some(message), None))
}

/// Whether oodi may prompt the agent in `pane` by itself: not if its task is
/// held for the user, or its repository or worktree is gone.
pub(crate) fn may_prompt(mgr: &SessionManager, pane: Uuid) -> bool {
    let ws = crate::workspaces::control::of_pane(mgr, pane);
    let task = mgr.tasks.list_placed().into_iter().find(|task| {
        !task.phase.finished()
            && (task.agent_panes().contains(&pane)
                || ws
                    .as_ref()
                    .is_some_and(|ws| task.task.workspace == Some(ws.id)))
    });
    if let Some(task) = task {
        let held = task.attention.as_ref().is_some_and(|a| a.reason.holds());
        if held
            || mgr.tasks.check_workspace(&task).is_err()
            || (has_place(&task) && missing_place(&task, false).is_some())
        {
            return false;
        }
    }
    ws.and_then(|ws| ws.worktree)
        .is_none_or(|worktree| has_git(Path::new(&worktree)))
}

/// Whether a task in its phase works in its repository.
fn has_place(task: &Task) -> bool {
    matches!(
        task.phase,
        Phase::Setup | Phase::Running | Phase::Ready | Phase::Merged
    )
}

/// Before a retry clears why `task` is held: an error if its repository or
/// worktree is gone, which then holds it. Not only for a ready task's next
/// step: without its worktree it would merge.
pub(super) async fn check_place(state: &AppState, task: &Placed) -> Result<(), String> {
    if !has_place(task) || state.read().await.tasks.check_workspace(task).is_err() {
        return Ok(());
    }
    let Some(missing) = missing_place(task, true) else {
        return Ok(());
    };
    let message = missing.1.clone().unwrap_or_default();
    attend(state, task, Some(missing)).await;
    Err(message)
}

/// After a restore, marks tasks whose repository or worktree isn't on this
/// machine, and clears the mark where it's back. One held for another reason
/// stays so: its retry checks (`check_place`).
async fn check_places(state: &AppState) {
    let tasks = state.read().await.tasks.list_placed();
    for task in tasks {
        let reason = task.attention.as_ref().map(|a| a.reason);
        let marked = reason == Some(AttentionReason::Missing);
        let held = !marked && reason.is_some_and(AttentionReason::holds);
        let loaded = state.read().await.tasks.check_workspace(&task).is_ok();
        if !has_place(&task) || held || !loaded {
            continue;
        }
        let missing = missing_place(&task, true);
        if missing.is_some() || marked {
            attend(state, &task, missing).await;
        }
    }
}

/// At startup, restarts steps whose agent didn't survive: after a restart,
/// panes come back with a fresh shell, or none until a tab attaches. After
/// `oodi upgrade` agents still run, and their steps go on.
pub(super) async fn resume_interrupted(state: &AppState) {
    let mut mgr = state.write().await;
    let (tasks, stopped) = (mgr.tasks.list_placed(), mgr.tasks.take_stopped_at());
    let mut killed = false;
    for task in tasks {
        let Some(step) = task.current_step() else {
            continue;
        };
        let Some(pane) = step
            .pane_id
            .filter(|_| step.launched && step.report.is_none())
        else {
            continue;
        };
        // It may be its workspace's own; the runner holds the task.
        if mgr.tasks.check_workspace(&task).is_err() {
            continue;
        }
        // A closed pane is the runner's to report.
        match mgr.find_pane(pane) {
            Some(found) if found.pty.foreground_program().is_none() => {}
            _ => continue,
        }
        // Its chat resumes once its usage limit resets (`chat::resume`).
        if paused_on_limit(&mgr, pane) {
            continue;
        }
        // Only the fresh shell goes, never its workspace's own.
        if !task.borrowed(pane) {
            let _ = mgr.kill_pane_by_id(pane);
        }
        killed = true;
        tracing::info!(task = %task_ref(task.id), "restarting a step whose agent was stopped");
        mgr.tasks.update(task.id, |task| {
            if task.implementer_pane == Some(pane) {
                task.implementer_pane = None;
            }
            if task.planner_pane == Some(pane) {
                task.planner_pane = None;
            }
            if let Some(step) = task.current_step_mut() {
                // The agent stopped with the server, if it stopped cleanly.
                step.restart_from(stopped);
            }
        });
    }
    if killed {
        broadcast_state(&mgr);
    }
}

/// Whether the pane's saved chat ended its last turn on a usage limit, at
/// startup, before `chat::resume` loads it.
fn paused_on_limit(mgr: &SessionManager, pane: Uuid) -> bool {
    if !mgr.chats.resumes_after_limit() {
        return false;
    }
    let (Some(chat), Some(dir)) = (
        mgr.find_pane(pane).and_then(|pane| pane.chat.as_ref()),
        mgr.chats.dir(),
    ) else {
        return false;
    };
    crate::chat::store::ended_on_limit(&crate::chat::store::chat_file(&dir, chat.id))
}

/// Until when (Unix seconds) agents of `cli` wait for its usage limit to
/// reset, if it is used up: a chat of it is paused on one, or its plan
/// limits last read at 100% (as `owner`, the task's). Launches wait as long
/// as a paused chat would.
fn limit_held(mgr: &SessionManager, cli: AgentCli, owner: Option<Uuid>, now: u64) -> Option<u64> {
    if !mgr.chats.resumes_after_limit() {
        return None;
    }
    let plan = crate::agent_limits::last_exhausted(cli, crate::team::RunAs::key_for(owner))
        .map(|at| at + crate::chat::store::resume_delay());
    mgr.chats
        .exhausted(cli, now, |pane| {
            mgr.find_pane(pane)
                .is_some_and(|p| p.owner == owner && !p.pty.is_guest())
        })
        .max(plan)
}

/// Reads the plan limits `limit_held` goes by if they're old, with no page
/// open that would. Whether a launch should wait for them.
async fn reads_limits(
    state: &AppState,
    cli: AgentCli,
    owner: Option<Uuid>,
) -> Result<bool, String> {
    let wake = {
        let mgr = state.read().await;
        if !mgr.chats.resumes_after_limit() {
            return Ok(false);
        }
        mgr.tasks.waker()
    };
    let run_as = crate::team::RunAs::member(owner).await?;
    Ok(crate::agent_limits::read_before_launch(
        state,
        cli,
        run_as,
        move || wake.notify_one(),
    ))
}

/// What the step waits for that isn't the user: its agent paused on a
/// usage limit, or, before it launches (a new agent or a follow-up), its
/// agent's pause or its CLI's usage limit.
pub(super) fn limit_wait(mgr: &SessionManager, task: &Task, index: usize) -> Option<LimitWait> {
    let step = &task.steps[index];
    if step.report.is_some() || !mgr.chats.resumes_after_limit() {
        return None;
    }
    if let Some(pane) = task.step_pane(step) {
        if let (Some(pause), Some(chat)) = (mgr.chats.pause_of(pane), mgr.chats.info(pane)) {
            return Some(LimitWait {
                id: Uuid::nil(),
                pause: Some(super::LimitPause {
                    pane,
                    chat: chat.id,
                    seq: pause.seq,
                }),
                agent: chat.agent,
                step: step.launched.then_some(index),
                since: 0,
                until: pause.resumes_at,
            });
        }
    }
    if step.launched {
        return None;
    }
    let until = limit_held(mgr, step.agent.cli, task.owner, now())?;
    Some(LimitWait {
        id: Uuid::nil(),
        pause: None,
        agent: step.agent.cli,
        step: None,
        since: 0,
        until,
    })
}

fn typed(mgr: &SessionManager, pane: Uuid, interface: Interface) -> Option<u64> {
    let found = mgr.find_pane(pane)?;
    Some(match interface {
        Interface::Chat => mgr.chats.typed(pane),
        Interface::Tui => found.pty.input_tx.typed(),
    })
}

/// Whether the pane's agent can take a follow-up: a chat's only while its
/// host runs.
fn agent_alive(mgr: &SessionManager, task: &Task, pane: Uuid) -> bool {
    match task.interface {
        Interface::Chat => mgr
            .agent_status(pane)
            .is_some_and(|status| status.source.as_deref() == Some("chat")),
        Interface::Tui => mgr.find_pane(pane).is_some() && mgr.agent_status(pane).is_some(),
    }
}

/// What a pass saw of a step's agent; not saved, so a restart starts over.
struct Watch {
    since: Instant,
    seen_agent: bool,
    seen_working: bool,
    settled_since: Option<Instant>,
    /// What was typed in the pane once this server launched the step.
    typed: Option<u64>,
    /// Why a reminder couldn't be submitted, until the agent works again.
    unsent: Option<String>,
    blocked: bool,
}

impl Watch {
    fn new() -> Self {
        Self {
            since: Instant::now(),
            seen_agent: false,
            seen_working: false,
            settled_since: None,
            typed: None,
            unsent: None,
            blocked: false,
        }
    }
}

fn current_turn(mgr: &SessionManager, interface: Interface, pane: Uuid) -> Option<NotifiedTurn> {
    match interface {
        Interface::Chat => Some(NotifiedTurn::Chat(mgr.chats.state(pane)?.last_turn?.seq)),
        Interface::Tui => Some(NotifiedTurn::Terminal(mgr.terminal_turn(pane)?.0)),
    }
}

async fn notify_waiting(state: &AppState, id: TaskId, index: usize, pane: Uuid) {
    let mut mgr = state.write().await;
    if !mgr.tasks.handles_agent_alerts(pane) {
        return;
    }
    let Some(status) = mgr.agent_status(pane) else {
        return;
    };
    let Some(work) = status
        .background
        .filter(|_| status.state == AgentState::Waiting)
    else {
        return;
    };
    // Claim this turn on the live step. It may have reported or been
    // replaced since the pass began.
    let notify = mgr.tasks.update(id, |task| {
        if task.steps.len() != index + 1 || task.limit_wait.is_some() {
            return None;
        }
        let interface = task.interface;
        let step = task.current_step_mut()?;
        if step.pane_id != Some(pane) || !step.launched || step.dismissed || step.report.is_some() {
            return None;
        }
        let (turn, reply) = match interface {
            Interface::Chat if status.source.as_deref() == Some("chat") => {
                let seen = match step.notified_turn {
                    Some(NotifiedTurn::Chat(seq)) => Some(seq),
                    _ => None,
                };
                let (seq, body) = mgr.chats.waiting_turn(pane, seen)?;
                (NotifiedTurn::Chat(seq), body)
            }
            Interface::Chat => return None,
            Interface::Tui => {
                let (turn, body) = mgr.terminal_turn(pane)?;
                if matches!(step.notified_turn, Some(NotifiedTurn::Terminal(seen)) if seen.matches(turn)) {
                    return None;
                }
                (NotifiedTurn::Terminal(turn), body)
            }
        };
        step.notified_turn = Some(turn);
        Some((task.title.clone(), reply))
    });
    let Some((title, reply)) = notify.flatten() else {
        return;
    };
    let name = crate::session::agent::notification_name(status.agent.as_deref());
    let alert = PaneAlert {
        neutral: true,
        level: NotificationLevel::Attention,
        title: Some(format!(
            "Task {}: {name} is waiting on {work} — {title}",
            task_ref(id)
        )),
        body: reply.or(status.message).filter(|m| !m.trim().is_empty()),
    };
    crate::server::alert_pane(&mut mgr, pane, "TaskWaiting".into(), alert, Some(id), false);
}

#[derive(Default)]
struct Runner {
    watches: HashMap<(TaskId, usize), Watch>,
    polled: HashMap<TaskId, Poll>,
    planners: crate::epics::planner::Tending,
}

/// The last poll of the pull request of a task that's ready, or queued since.
struct Poll {
    at: Instant,
    /// The merge request it knew of.
    merge_requested_at: Option<u64>,
    head: Option<String>,
    /// Unix seconds when that head was first seen.
    head_since: u64,
    approvals: crate::forge::github::ApprovalWaits,
    /// Failed polls in a row.
    failures: u32,
    /// The task was held since, so a retry polls at once.
    held: bool,
}

type Need = Option<(AttentionReason, Option<String>, Option<Uuid>)>;

/// A failed write blocks only tasks sharing that log. A dependency that
/// finished after logging ran still needs a chance to write its entry.
fn waits_for_log(
    task: &Task,
    unlogged: &HashMap<TaskId, crate::epics::EpicId>,
    failed: &HashSet<TaskId>,
) -> bool {
    let Some(epic) = task.epic else {
        return false;
    };
    task.dependencies.iter().any(|d| {
        unlogged
            .get(&d.task)
            .is_some_and(|&source| source == epic || !failed.contains(&d.task))
    })
}

/// The serial pass and observer may each be advancing one task.
#[derive(Default)]
struct Agents {
    launched: HashMap<(TaskId, usize), Watch>,
    busy: HashSet<TaskId>,
}

fn same_poll(live: &Task, seen: &Task) -> bool {
    live.phase == Phase::Ready
        && live.owner == seen.owner
        && live.pr == seen.pr
        && live.merge_requested_at == seen.merge_requested_at
        && live.merge_in_flight == seen.merge_in_flight
        && live.merge_armed == seen.merge_armed
        && live.outcome == seen.outcome
        && live.steps.len() == seen.steps.len()
        && live.steps.last().and_then(|s| s.head.as_ref())
            == seen.steps.last().and_then(|s| s.head.as_ref())
}

/// Whether the runner follows its pull request.
fn polls(task: &Task) -> bool {
    task.phase == Phase::Ready || task.queued.is_some()
}

impl Poll {
    fn new() -> Self {
        Self {
            at: Instant::now(),
            merge_requested_at: None,
            head: None,
            head_since: now(),
            approvals: Default::default(),
            failures: 0,
            held: false,
        }
    }

    /// A stale response leaves the poll due on the next pass.
    async fn current(&mut self, state: &AppState, seen: &Task) -> bool {
        self.held = !state
            .read()
            .await
            .tasks
            .get(seen.id)
            .is_some_and(|live| same_poll(&live, seen));
        !self.held
    }
}

/// What a step whose agent can't start needs of the user.
fn cant_start(
    failure: &crate::chat::transcript::StartFailure,
    pane: Uuid,
) -> (AttentionReason, Option<String>, Option<Uuid>) {
    let message = format!("The agent couldn't start. {}", failure.message);
    (AttentionReason::AgentError, Some(message), Some(pane))
}

fn watching(task: &Task) -> bool {
    task.current_step()
        .is_some_and(|step| step.launched && step.report.is_none())
        && !task.attention.as_ref().is_some_and(|a| a.reason.holds())
}

impl Runner {
    fn take_launches(&mut self, agents: &std::sync::Mutex<Agents>) {
        self.watches.extend(agents.lock().unwrap().launched.drain());
    }

    async fn check_agents(&mut self, state: &AppState, agents: &std::sync::Mutex<Agents>) {
        self.take_launches(agents);
        let tasks = state.read().await.tasks.list_placed();
        self.watches.retain(|(id, index), _| {
            tasks
                .iter()
                .any(|t| t.id == *id && t.phase == Phase::Running && t.steps.len() == index + 1)
        });
        for task in tasks {
            if !watching(&task) {
                continue;
            }
            {
                let mut agents = agents.lock().unwrap();
                // A launch since the snapshot may have replaced this attempt.
                if agents
                    .launched
                    .contains_key(&(task.id, task.steps.len() - 1))
                    || !agents.busy.insert(task.id)
                {
                    continue;
                }
            }
            self.run_task(state, &task).await;
            agents.lock().unwrap().busy.remove(&task.id);
        }
    }

    #[cfg(test)]
    async fn pass(&mut self, state: &AppState) {
        let agents = Default::default();
        self.check_agents(state, &agents).await;
        self.serial_pass(state, &agents).await;
        self.take_launches(&agents);
    }

    async fn serial_pass(&mut self, state: &AppState, agents: &std::sync::Mutex<Agents>) {
        state.read().await.tasks.settle_dependencies();
        // Before any step launches, so a dependent's prompt has the entry.
        let failed = crate::epics::log::log_finished(state).await;
        // Planners hear of finished tasks once their entries are logged.
        crate::epics::planner::tend(state, &mut self.planners).await;
        // A planner's launch grace ends, or its program exits, without a broadcast.
        crate::epics::planner::sync_running(&*state.read().await);
        let tasks = state.read().await.tasks.list_placed();
        // From the list steps launch from: a task finished since the logging
        // above is unlogged here too.
        let unlogged = tasks
            .iter()
            .filter(|t| crate::epics::log::unlogged(t))
            .filter_map(|t| Some((t.id, t.epic?)))
            .collect();
        self.polled
            .retain(|id, _| tasks.iter().any(|t| t.id == *id && polls(t)));
        for task in tasks {
            if matches!(task.phase, Phase::Draft | Phase::Blocked) {
                continue;
            }
            // A merge the runner saw, before cleanup ends the task.
            announce(state, task.id, Announcing::Merged).await;
            if waits_for_log(&task, &unlogged, &failed) {
                continue;
            }
            if task.phase.finished() || task.attention.as_ref().is_some_and(|a| a.reason.holds()) {
                if let Some(poll) = self.polled.get_mut(&task.id) {
                    poll.held = true;
                }
                continue;
            }
            if watching(&task) {
                continue;
            }
            if !agents.lock().unwrap().busy.insert(task.id) {
                state.read().await.tasks.wake();
                continue;
            }
            self.run_task(state, &task).await;
            let mut agents = agents.lock().unwrap();
            agents.busy.remove(&task.id);
            agents.launched.extend(self.watches.drain());
        }
    }

    async fn run_task(&mut self, state: &AppState, task: &Placed) {
        // As its owner: its panes, commits, and pull requests are theirs.
        // An owner who is gone, disabled, or suspended stops it: nothing runs for
        // them as the server.
        // A removal may have handed it over since the list was taken:
        // then it runs next pass, as its new owner.
        if !owned_by(state, task.id, task.owner).await {
            return;
        }
        // A running agent has its place, or will say so.
        let alive = match task.current_step().and_then(|step| step.pane_id) {
            Some(pane) => agent_alive(&*state.read().await, task, pane),
            None => false,
        };
        if !alive {
            if let Some(missing) = missing_place(task, false) {
                attend(state, task, Some(missing)).await;
                return;
            }
        }
        let advanced = match crate::team::RunAs::member(task.owner).await {
            Ok(_) => {
                let loaded = state.read().await.tasks.check_workspace(task);
                match loaded {
                    Ok(()) => crate::team::acting(task.owner, self.advance(state, task)).await,
                    Err(error) => Err(error),
                }
            }
            Err(error) => Err(format!("Its owner can't run it: {error}")),
        };
        // Nor is an old owner's failure the new one's.
        if advanced.is_err() && !owned_by(state, task.id, task.owner).await {
            return;
        }
        if let Err(error) = advanced {
            tracing::warn!("task {}: {error}", task_ref(task.id));
            attend(
                state,
                task,
                Some((AttentionReason::Error, Some(error), None)),
            )
            .await;
        }
    }

    async fn advance(&mut self, state: &AppState, task: &Placed) -> Result<(), String> {
        match task.phase {
            // It waits for a slot.
            Phase::Setup if task.queued.is_some() => Ok(()),
            Phase::Setup => setup(state, task).await,
            Phase::Running if task.queued.is_some() => self.queued(state, task).await,
            Phase::Running => self.step(state, task).await,
            Phase::Ready => self.ready(state, task).await,
            Phase::Merged => {
                if let (Some(root), Some(branch), Some(head)) = (
                    task.repo_root(),
                    task.branch(),
                    task.pr.as_ref().and_then(|pr| pr.head.as_deref()),
                ) {
                    if !git::holds_branch(Path::new(root), branch, head).await {
                        return Err(format!(
                            "Merged without the newest commits on {branch}, so oodi keeps it. \
Retry once they're elsewhere, or choose Clean up, which keeps the branch."
                        ));
                    }
                }
                // Not forced: edits made in the worktree meanwhile wait for the user.
                let cleaned = clean_up(state, task, false, false, Running::default()).await;
                cleaned.map_err(|WorkspaceError { error, .. }| {
                    format!(
                        "Merged, but oodi can't remove the worktree: {error}. Retry once that's \
resolved, or choose Clean up to discard the worktree's changes and stop programs running in it."
                    )
                })?;
                Ok(())
            }
            Phase::Draft | Phase::Blocked | Phase::Done | Phase::Canceled => Ok(()),
        }
    }

    async fn step(&mut self, state: &AppState, task: &Placed) -> Result<(), String> {
        let index = task
            .steps
            .len()
            .checked_sub(1)
            .ok_or("The task has no steps")?;
        let step = &task.steps[index];
        if !step.launched
            && matches!(step.kind, StepKind::Review | StepKind::SelfReview)
            && !redraft(state, task, index).await?
        {
            return Ok(());
        }
        let reading = !step.launched
            && step.report.is_none()
            && reads_limits(state, step.agent.cli, task.owner).await?;
        // A usage limit: waited out, not the user's to answer.
        // Claim the launch by clearing the hold under the same lock as a switch.
        let waits = {
            let mgr = state.read().await;
            mgr.tasks
                .update(task.id, |t| {
                    let current = t.current_step()?;
                    if t.steps.len() != index + 1
                        || t.owner != task.owner
                        || current.agent != step.agent
                        || current.launched != step.launched
                        || t.step_pane(current) != task.step_pane(step)
                        || current.report.is_some() != step.report.is_some()
                    {
                        return None;
                    }
                    let limit = limit_wait(&mgr, t, index);
                    t.set_limit_wait(limit);
                    Some(t.limit_wait.is_some())
                })
                .flatten()
        };
        let Some(waits) = waits else { return Ok(()) };
        if waits {
            // Its next stop counts afresh, with time to start again.
            if let Some(watch) = self.watches.get_mut(&(task.id, index)) {
                watch.since = Instant::now();
                watch.settled_since = None;
            }
            // An agent that can't start may need the user before the limit
            // resets. Kept while it's tried again, until it starts.
            let need = {
                let mgr = state.read().await;
                task.step_pane(step).and_then(|pane| {
                    let failure = mgr.chats.state(pane)?.start_failure?;
                    Some(cant_start(&failure, pane))
                })
            };
            attend(state, task, need).await;
            return Ok(());
        }
        // The read wakes the runner, which then knows whether to hold it.
        if reading {
            return Ok(());
        }
        // Unless the user marked it done meanwhile.
        if !step.launched && step.report.is_none() {
            self.watches.insert((task.id, index), Watch::new());
            let launched = launch(state, task, index).await;
            // After launching, which types.
            let mgr = state.read().await;
            let pane = mgr.tasks.get(task.id).and_then(|t| t.steps[index].pane_id);
            if let Some(watch) = self.watches.get_mut(&(task.id, index)) {
                watch.typed = pane.and_then(|pane| typed(&mgr, pane, task.interface));
            }
            return launched;
        }
        if step.report.is_some() {
            let working = match step.pane_id {
                Some(pane) => state
                    .read()
                    .await
                    .agent_status(pane)
                    .is_some_and(|s| s.state == AgentState::Working),
                None => false,
            };
            // Let the agent end its turn before its pane closes.
            if working && now() < step.reported_at.unwrap_or(0) + scaled_secs(WIND_DOWN) {
                return Ok(());
            }
            self.watches.remove(&(task.id, index));
            return finish(state, task, index).await;
        }
        let stopped = match step.pane_id {
            Some(pane) => state.read().await.chats.stopped_on_limit(pane),
            None => false,
        };
        if stopped && !step.dismissed {
            let message = "The agent stopped at its usage limit and won't go on by itself, as \
Don't resume was chosen. Prompt it once the limit resets.";
            let need = (
                AttentionReason::AgentError,
                Some(message.into()),
                step.pane_id,
            );
            attend(state, task, Some(need)).await;
            return Ok(());
        }
        let mut need = self.observe(state, task, index).await;
        let asks = matches!(need, Some((AttentionReason::Question, ..)));
        if asks && !step.reminded && task.questions(step) == Questions::Decide {
            need = self.remind(state, task, index, need).await;
        }
        attend(state, task, need).await;
        Ok(())
    }

    /// Reminds an agent that stopped without reporting, though told to decide
    /// itself, to do so: once, after a while, as the user may have stopped it,
    /// and only if no one typed since the step launched, as that could be a
    /// draft the reminder would submit. Returns what's needed of the user.
    async fn remind(&mut self, state: &AppState, task: &Placed, index: usize, need: Need) -> Need {
        let step = &task.steps[index];
        let (Some(watch), Some(pane)) = (self.watches.get_mut(&(task.id, index)), step.pane_id)
        else {
            return need;
        };
        // Unknown after a server restart.
        let Some(before) = watch.typed else {
            return need;
        };
        let typed =
            |mgr: &SessionManager| typed(mgr, pane, task.interface).is_none_or(|now| now != before);
        if typed(&*state.read().await) {
            return need;
        }
        if watch
            .settled_since
            .is_none_or(|since| since.elapsed() < SETTLE_GRACE / timer_speed())
        {
            return None;
        }
        let id = task.id;
        let current = |task: &Task| {
            task.phase == Phase::Running
                && task.steps.len() == index + 1
                && task.steps[index].pane_id == Some(pane)
                && task.steps[index].report.is_none()
        };
        let refuse = |mgr: &SessionManager| {
            if !mgr.tasks.get(id).is_some_and(|task| current(&task)) {
                Some("the step has ended")
            } else if typed(mgr) {
                Some("someone is typing in the pane")
            } else {
                None
            }
        };
        let prompt = prompts::nudge(task, step);
        let sent = crate::automation::send_prompt_unless(state, pane, &prompt, &refuse).await;
        let mgr = state.read().await;
        let Err(error) = sent else {
            // Its next turn counts, not the one it ended.
            watch.seen_working = false;
            watch.settled_since = None;
            mgr.tasks.update(id, |task| {
                if current(task) {
                    task.steps[index].reminded = true;
                }
            });
            return None;
        };
        if !mgr.tasks.get(id).is_some_and(|t| current(&t)) {
            return None;
        }
        let error = error.to_string();
        if !error.contains("pasted but not submitted") {
            // Tried again, unless the next pass sees why.
            tracing::debug!("task {}: can't remind its agent: {error}", task_ref(id));
            return need;
        }
        tracing::warn!("task {}: can't remind its agent: {error}", task_ref(id));
        let message = format!(
            "The agent stopped without reporting, and oodi couldn't remind it: {error}. Clear \
its input with Ctrl+U in the pane, or submit it."
        );
        watch.unsent = Some(message.clone());
        Some((AttentionReason::Question, Some(message), Some(pane)))
    }

    /// Whether the step's agent waits for the user, and why.
    async fn observe(&mut self, state: &AppState, task: &Task, index: usize) -> Need {
        let pane = task.steps[index].pane_id?;
        let (exists, status, failure, unstarted) = {
            let mgr = state.read().await;
            let chat = task.interface == Interface::Chat;
            let unstarted = mgr.chats.start_failure(pane).filter(|_| chat);
            let status = mgr
                .agent_status(pane)
                .filter(|status| !chat || status.source.as_deref() == Some("chat"));
            let failure = mgr.agent_failure(pane).or_else(|| {
                if chat && status.is_none() {
                    let turn = mgr.chats.state(pane)?.last_turn?;
                    use crate::chat::event::TurnEnd;
                    if matches!(turn.reason, TurnEnd::Error | TurnEnd::Limit) {
                        return turn.message.or_else(|| Some("The turn failed".into()));
                    }
                }
                None
            });
            (mgr.find_pane(pane).is_some(), status, failure, unstarted)
        };
        let watch = self
            .watches
            .entry((task.id, index))
            .or_insert_with(Watch::new);
        if !exists {
            return Some((
                AttentionReason::PaneClosed,
                Some("The step's pane was closed. Restart the step to start a new agent.".into()),
                None,
            ));
        }
        if let Some(failure) = unstarted.filter(|_| !task.steps[index].dismissed) {
            return Some(cant_start(&failure, pane));
        }
        let Some(status) = status else {
            if let Some(failure) = failure.filter(|_| !task.steps[index].dismissed) {
                return Some((AttentionReason::AgentError, Some(failure), Some(pane)));
            }
            if watch.seen_agent || watch.since.elapsed() > START_GRACE / timer_speed() {
                let message = if watch.seen_agent {
                    "The agent exited without reporting."
                } else {
                    "The agent isn't running."
                };
                return Some((
                    AttentionReason::AgentExited,
                    Some(message.into()),
                    Some(pane),
                ));
            }
            return None;
        };
        watch.seen_agent = true;
        let blocked = status.state == AgentState::Blocked;
        if watch.blocked && !blocked {
            // The dialog took what was typed.
            if let Some(pane) = state.read().await.find_pane(pane) {
                pane.pty.input_tx.clear_draft();
            }
        }
        watch.blocked = blocked;
        let message = status.message.filter(|m| !m.trim().is_empty());
        match status.state {
            AgentState::Working | AgentState::Waiting => {
                watch.seen_working |= status.state == AgentState::Working;
                watch.settled_since = None;
                watch.unsent = None;
                if status.state == AgentState::Working {
                    // Its next stop asks again. Checked on the task itself, as
                    // the user may have dismissed it since `task` was read.
                    state.read().await.tasks.update(task.id, |task| {
                        if let Some(step) = task.steps.get_mut(index) {
                            step.dismissed = false;
                        }
                    });
                } else if status.background.is_some() {
                    notify_waiting(state, task.id, index, pane).await;
                }
                None
            }
            AgentState::Blocked => Some((
                AttentionReason::Blocked,
                message.or_else(|| Some("The agent is waiting for you.".into())),
                Some(pane),
            )),
            AgentState::Idle | AgentState::Done => {
                let since = *watch.settled_since.get_or_insert_with(Instant::now);
                if task.steps[index].dismissed {
                    return None;
                }
                let settled = watch.seen_working || since.elapsed() > SETTLE_GRACE / timer_speed();
                if let Some(failure) = failure.filter(|_| settled) {
                    // Not reminded: the next turn would likely fail too.
                    let stop = if failure.ends_with(['.', '!', '?', '…']) {
                        ""
                    } else {
                        "."
                    };
                    let mut text = format!("The agent stopped on an error: {failure}{stop}");
                    if let Some(message) = message {
                        let detail = message.strip_prefix("Error: ").unwrap_or(&message);
                        if !detail.eq_ignore_ascii_case(&failure) {
                            text.push(' ');
                            text.push_str(&message);
                        }
                    }
                    return Some((AttentionReason::AgentError, Some(text), Some(pane)));
                }
                settled.then(|| {
                    (
                        AttentionReason::Question,
                        watch.unsent.clone().or(message).or_else(|| {
                            Some(
                                "The agent stopped without reporting; it may be asking something."
                                    .into(),
                            )
                        }),
                        Some(pane),
                    )
                })
            }
            AgentState::Unknown => None,
        }
    }

    /// A task whose next step waits for a slot. A pull request a review was
    /// added to is drafted at once, so it can't merge first. One sent back
    /// for its checks or conflicts is followed meanwhile: it's ready again
    /// once those are gone.
    async fn queued(&mut self, state: &AppState, task: &Placed) -> Result<(), String> {
        let index = task
            .steps
            .len()
            .checked_sub(1)
            .ok_or("The task has no steps")?;
        let step = &task.steps[index];
        // Marked done: finishing it starts no agent.
        if step.report.is_some() {
            return self.step(state, task).await;
        }
        let reviews = matches!(step.kind, StepKind::Review | StepKind::SelfReview);
        if reviews && !redraft(state, task, index).await? {
            return Ok(());
        }
        let Some(pr) = task.pr.as_ref().filter(|_| task.recovers()) else {
            return Ok(());
        };
        let known = self.polled.contains_key(&task.id);
        let poll = self.polled.entry(task.id).or_insert_with(Poll::new);
        if known && poll.at.elapsed() < PR_POLL / timer_speed() && !poll.held {
            return Ok(());
        }
        poll.at = Instant::now();
        poll.held = false;
        let shell = state.read().await.shell().to_owned();
        let viewed = git::pr_view_conflicts(&shell, &task.dir()?, pr.forge, &pr.url).await;
        let (seen, conflicts_known) = match viewed {
            Ok(Some(viewed)) => viewed,
            // Asked again, and by the step once it starts.
            Ok(None) => return Ok(()),
            Err(error) => {
                tracing::warn!("task {}: {error}", task_ref(task.id));
                return Ok(());
            }
        };
        let gone = match step.kind {
            StepKind::FixChecks => {
                seen.checks != Some(ChecksStatus::Failure) && seen.failed.is_empty()
            }
            StepKind::ResolveConflicts => conflicts_known && !seen.conflicts,
            _ => false,
        };
        let status = seen.status;
        let moved = state.read().await.tasks.update(task.id, |t| {
            let same = t.queued.is_some()
                && t.phase == Phase::Running
                && t.owner == task.owner
                && t.steps.len() == index + 1
                && t.steps[index].report.is_none()
                // Drafted just now for a review.
                && (reviews || t.pr == task.pr);
            if !same {
                return false;
            }
            match status {
                PrStatus::Merged => {
                    t.steps.pop();
                    t.phase = Phase::Merged;
                    t.attention = None;
                    t.merge_armed = false;
                }
                PrStatus::Draft | PrStatus::Open if gone => {
                    t.steps.pop();
                    t.phase = Phase::Ready;
                    t.attention = None;
                    // With a stage added meanwhile, if any.
                    review_again(t);
                }
                _ => {}
            }
            t.pr = Some(seen);
            t.phase != Phase::Running || t.steps[index].kind != task.steps[index].kind
        });
        if moved == Some(true) {
            poll.held = true;
            state.read().await.tasks.wake();
        } else if status == PrStatus::Closed {
            let message = "The pull request was closed without being merged. Reopen it and retry, \
or cancel the task.";
            let need = (AttentionReason::PrClosed, Some(message.into()), None);
            attend(state, task, Some(need)).await;
        }
        Ok(())
    }

    async fn ready(&mut self, state: &AppState, task: &Placed) -> Result<(), String> {
        if task.outcome.is_report() {
            if task.outcome == Outcome::AUTO_REPORT {
                return accept_automatically(state, task).await;
            }
            announce(state, task.id, Announcing::Report).await;
            return Ok(());
        }
        let Some(pr) = &task.pr else {
            // Nothing to wait for; the user cleans up.
            return Ok(());
        };
        // A merge requested since the last poll is looked at right away.
        let requested = task.merge_requested_at;
        let last = self.polled.get(&task.id);
        if last.is_some_and(|last| {
            last.at.elapsed() < PR_POLL / timer_speed()
                && !last.held
                && (requested.is_none() || requested == last.merge_requested_at)
        }) {
            return Ok(());
        }
        let poll = self.polled.entry(task.id).or_insert_with(Poll::new);
        poll.at = Instant::now();
        poll.merge_requested_at = requested;
        poll.held = false;
        let shell = state.read().await.shell().to_owned();
        let dir = task.dir()?;
        // By URL, which names its repository.
        let result = git::pr_view(&shell, &dir, pr.forge, &pr.url).await;
        if !poll.current(state, task).await {
            return Ok(());
        }
        if !matches!(result, Ok(Some(_))) {
            poll.failures += 1;
        }
        let current = match result {
            Ok(current) => current,
            Err(error) => {
                // Such as waking without a network: polled again, and cleared then.
                tracing::warn!("task {}: {error}", task_ref(task.id));
                if poll.failures >= POLL_FAILURES {
                    unreachable(state, task, error).await;
                }
                return Ok(());
            }
        };
        let Some(mut current) = current else {
            // Deleted, moved, or hidden from the CLI's login; or a hiccup,
            // so counted as a failed poll.
            tracing::warn!("task {}: no pull request at {}", task_ref(task.id), pr.url);
            if poll.failures >= POLL_FAILURES {
                let error = format!(
                    "{} has no pull request at {}: it may have been deleted or moved, or the \
forge CLI's login can't see it. oodi keeps checking.",
                    pr.forge.name(),
                    pr.url
                );
                unreachable(state, task, error).await;
            }
            return Ok(());
        };
        let seen_since = if current.head == poll.head {
            poll.head_since
        } else {
            now()
        };
        let fix_limit = state.read().await.tasks_config().fix_checks;
        let mut judged = judge_checks(task, &current, seen_since, fix_limit, now());
        let mut blocked = None;
        let mut runs_error = None;
        if judged == Checks::Passed
            && task.outcome == Outcome::AUTO
            && requested.is_none()
            && current.forge == crate::forge::Forge::Github
            && current.status == PrStatus::Open
            && !current.conflicts
        {
            use crate::forge::github::Workflows;
            let runs =
                git::workflow_runs(&shell, &dir, &current, task.branch(), &mut poll.approvals)
                    .await;
            if runs != Ok(Workflows::Complete) {
                current.checks = Some(ChecksStatus::Pending);
                judged = Checks::Pending;
                match runs {
                    Ok(Workflows::Blocked(message)) => {
                        blocked = Some((AttentionReason::ChecksBlocked, Some(message), None))
                    }
                    Err(error) => runs_error = Some(error),
                    _ => {}
                }
            }
        }
        let stale =
            judged == Checks::Stale && matches!(current.status, PrStatus::Draft | PrStatus::Open);
        let applied = state.read().await.tasks.update(task.id, |live| {
            if !same_poll(live, task) {
                return false;
            }
            let at = now();
            record_checks(live, &current, &judged, at);
            if !stale {
                live.pr = Some(current.clone());
            }
            if current.status == PrStatus::Merged {
                live.end_checks();
                live.phase = Phase::Merged;
                // Keep the request for the merge queue timeline.
                live.merge_duration = live
                    .merge_requested_at
                    .map(|start| at.saturating_sub(start));
                live.attention = None;
            }
            true
        });
        if applied != Some(true) {
            poll.held = true;
            return Ok(());
        }
        if let Some(error) = runs_error {
            poll.failures += 1;
            tracing::warn!("task {}: {error}", task_ref(task.id));
            if poll.failures >= POLL_FAILURES {
                unreachable(state, task, error).await;
            }
            return Ok(());
        }
        poll.failures = 0;
        poll.head = current.head.clone();
        poll.head_since = seen_since;
        if stale {
            attend(state, task, None).await;
            return Ok(());
        }
        let open = matches!(current.status, PrStatus::Draft | PrStatus::Open);
        let seen = Placed {
            task: Task {
                pr: Some(current.clone()),
                ..task.task.clone()
            },
            workspace: task.workspace.clone(),
        };
        if open && (current.conflicts || matches!(judged, Checks::Fix | Checks::Failed(_))) {
            if let Err(error) = disarm(state, &seen).await {
                if poll.current(state, &seen).await {
                    unreachable(state, &seen, error).await;
                }
                return Ok(());
            }
            // Checks may not run on a pull request that conflicts.
            if current.conflicts {
                conflicted(state, &seen).await;
                return Ok(());
            }
        }
        let waited = requested.is_some_and(|at| now() >= at + scaled_secs(QUEUE_GRACE));
        let dropped = if open
            && waited
            && !current.auto_merge
            && matches!(judged, Checks::Pending | Checks::Passed | Checks::Unwaited)
        {
            let queued = git::pr_queued(&shell, &dir, pr.forge, &pr.url).await;
            if !poll.current(state, &seen).await {
                return Ok(());
            }
            matches!(queued, Ok(Some(false)))
        } else {
            false
        };
        if dropped {
            // Not one oodi took back meanwhile, or is taking back.
            let owned = state.read().await.tasks.update(task.id, |task| {
                let owned = same_poll(task, &seen) && !task.merge_in_flight;
                if owned {
                    // Neither queued nor set to merge automatically.
                    task.merge_requested_at = None;
                    task.merge_armed = false;
                }
                owned
            });
            if owned != Some(true) {
                return Ok(());
            }
            return Err(format!(
                "{} dropped the merge oodi asked for, such as after its merge queue's \
checks failed. Retry, or merge again, once that's resolved.",
                pr.forge.name()
            ));
        }
        match current.status {
            PrStatus::Merged => {
                state.read().await.tasks.wake();
            }
            PrStatus::Closed => {
                let message = "The pull request was closed without being merged.";
                attend(
                    state,
                    task,
                    Some((AttentionReason::PrClosed, Some(message.into()), None)),
                )
                .await;
            }
            PrStatus::Draft | PrStatus::Open => match judged {
                Checks::Stale | Checks::Pending => attend(state, task, blocked).await,
                Checks::Passed => {
                    attend(state, task, None).await;
                    // Once asked, the forge merges when it can; nothing to repeat.
                    let auto = task.outcome == Outcome::AUTO && task.merge_requested_at.is_none();
                    if auto && current.status == PrStatus::Open {
                        // Not if the user acted meanwhile.
                        merge(state, task.id, Some(task.outcome)).await?;
                    }
                }
                Checks::Unwaited => {
                    // The forge waits for checks that won't pass by themselves.
                    // Its auto-merge stays on, as a rerun may pass.
                    let stuck = task.merge_requested_at.is_some()
                        && current.auto_merge
                        && current.checks == Some(ChecksStatus::Failure);
                    let need = stuck.then(|| {
                        let message = format!(
                            "{} holds the merge oodi asked for, and checks failed{}. oodi doesn't \
have them fixed, as this task doesn't wait for checks. Rerun them, have the implementer fix them, \
or switch to merging once checks pass.",
                            pr.forge.name(),
                            failed_names(&current),
                        );
                        (AttentionReason::ChecksFailed, Some(message), None)
                    });
                    attend(state, task, need).await;
                    if task.merge_requested_at.is_none() && current.status == PrStatus::Open {
                        if !shows_pushed(task, &current) {
                            return Err(format!(
                                "{} doesn't show the commit oodi pushed as the newest on the {}, \
so oodi doesn't merge it without waiting for checks. Merge it yourself, or switch to merging once \
checks pass and retry.",
                                pr.forge.name(),
                                pr.forge.change()
                            ));
                        }
                        merge(state, task.id, Some(task.outcome))
                            .await
                            .map_err(|error| refused(&current, &error))?;
                    }
                }
                Checks::Fix => {
                    let mgr = state.read().await;
                    // Not if the user stopped waiting for them meanwhile.
                    mgr.tasks.update(task.id, |task| {
                        if task.outcome.waits_for_checks() {
                            fix_checks(task);
                        }
                    });
                    mgr.tasks.wake();
                }
                Checks::Failed(message) => {
                    // A queue drops a pull request whose checks fail.
                    state.read().await.tasks.update(task.id, |task| {
                        task.merge_requested_at = None;
                    });
                    attend(
                        state,
                        task,
                        Some((AttentionReason::ChecksFailed, Some(message), None)),
                    )
                    .await;
                }
            },
        }
        // Only once a poll confirmed the head, not from state saved before a restart.
        announce(state, task.id, Announcing::Ready).await;
        Ok(())
    }
}

/// What a ready task's pull request checks call for.
#[derive(Debug, PartialEq)]
enum Checks {
    /// The forge hasn't caught up with the last push.
    Stale,
    Pending,
    Passed,
    /// The task merges without them, whatever they say.
    Unwaited,
    /// The implementer tries to fix them.
    Fix,
    /// The user decides, for this reason.
    Failed(String),
}

/// Records where the round of checks since the last step stands, starting
/// one when the task has just become ready.
fn record_checks(task: &mut Task, pr: &TaskPr, judged: &Checks, at: u64) {
    if task.phase != Phase::Ready {
        return;
    }
    let open = matches!(pr.status, PrStatus::Draft | PrStatus::Open);
    let stale = open && *judged == Checks::Stale;
    let head = if stale {
        task.steps.iter().rev().find_map(|step| step.head.clone())
    } else {
        pr.head.clone()
    };
    let after = task.steps.len();
    let new_head = task
        .current_round()
        .and_then(|round| round.head.as_ref())
        .zip(head.as_ref())
        .is_some_and(|(last, current)| last != current);
    if new_head {
        task.end_checks();
    }
    if new_head || task.current_round().is_none() {
        task.check_rounds.push(ChecksRound {
            after,
            head: None,
            started_at: at,
            ended_at: None,
            state: ChecksState::Waiting,
            done: 0,
            total: 0,
            failed: Vec::new(),
        });
    }
    let Some(round) = task.check_rounds.last_mut() else {
        return;
    };
    let state = if open && !pr.conflicts {
        match judged {
            Checks::Stale => ChecksState::Waiting,
            Checks::Pending if pr.checks.is_none() => ChecksState::Waiting,
            Checks::Pending => ChecksState::Running,
            Checks::Passed => ChecksState::Passed,
            Checks::Unwaited => match pr.checks {
                None => ChecksState::Waiting,
                Some(ChecksStatus::Pending) => ChecksState::Running,
                Some(ChecksStatus::Success) => ChecksState::Passed,
                Some(ChecksStatus::Failure) => ChecksState::Failed,
            },
            Checks::Fix | Checks::Failed(_) => ChecksState::Failed,
        }
    } else {
        // A conflict or an ended PR can stop checks. Record any actual result.
        match pr.checks.filter(|_| !stale) {
            Some(ChecksStatus::Success) => ChecksState::Passed,
            Some(ChecksStatus::Failure) => ChecksState::Failed,
            // Unless they may not have started yet.
            None if pr.status == PrStatus::Merged && *judged != Checks::Unwaited => {
                ChecksState::Passed
            }
            _ => ChecksState::Stopped,
        }
    };
    round.head = head;
    if stale {
        // What GitHub reports is for an older commit.
        round.done = 0;
        round.total = 0;
        round.failed.clear();
    } else {
        round.done = pr.checks_done;
        round.total = pr.checks_total;
        round.failed = pr.failed.clone();
    }
    let ends = matches!(
        state,
        ChecksState::Passed | ChecksState::Failed | ChecksState::Stopped
    );
    round.ended_at = match round.ended_at {
        Some(ended) if ends && round.state == state => Some(ended),
        _ if ends => Some(at),
        _ => None,
    };
    round.state = state;
}

/// `head_since` is when the pull request's head was first seen, as someone
/// else may have pushed it.
fn judge_checks(task: &Task, pr: &TaskPr, head_since: u64, fix_limit: u32, now: u64) -> Checks {
    let pushed = task.steps.iter().rev().find(|s| s.head.is_some());
    let pushed_at = pushed.and_then(|s| s.ended_at).unwrap_or(0);
    let pushed = pushed.and_then(|s| s.head.as_deref());
    let catching_up = pr.head.is_some() && pushed.is_some() && pr.head.as_deref() != pushed;
    if catching_up && now < pushed_at + scaled_secs(HEAD_GRACE) {
        return Checks::Stale;
    }
    if !task.outcome.waits_for_checks() {
        return Checks::Unwaited;
    }
    match pr.checks {
        Some(ChecksStatus::Pending) => Checks::Pending,
        // Checks may not have started on a new commit yet.
        None if now < pushed_at.max(head_since) + scaled_secs(CHECKS_GRACE) => Checks::Pending,
        // More checks may yet start.
        Some(ChecksStatus::Success) if now < pushed_at.max(head_since) + settle() => {
            Checks::Pending
        }
        None | Some(ChecksStatus::Success) => Checks::Passed,
        Some(ChecksStatus::Failure) => {
            let steps = &task.steps;
            if let [.., before, last] = steps.as_slice() {
                if last.kind == StepKind::FixChecks
                    && last.head.is_some()
                    && last.head == before.head
                {
                    let summary = last.report.as_ref().map(|r| r.summary.trim()).unwrap_or("");
                    return Checks::Failed(if summary.is_empty() {
                        "Checks failed, and the implementer changed nothing.".into()
                    } else {
                        format!("Checks failed, and the implementer changed nothing: {summary}")
                    });
                }
            }
            let fixes = steps
                .iter()
                .filter(|s| s.kind == StepKind::FixChecks)
                .count();
            if fixes >= fix_limit as usize {
                return Checks::Failed(match fixes {
                    0 => "Checks failed on the pull request.".into(),
                    1 => "Checks failed again after the implementer's fix.".into(),
                    n => format!("Checks failed again after {n} fixes by the implementer."),
                });
            }
            Checks::Fix
        }
    }
}

/// Whether the forge shows the last commit oodi pushed as the pull request's
/// head, so nothing unseen or outdated is merged without checks.
fn shows_pushed(task: &Task, pr: &TaskPr) -> bool {
    let pushed = task.steps.iter().rev().find_map(|s| s.head.as_ref());
    pr.head.is_some() && (pushed.is_none() || pr.head.as_ref() == pushed)
}

/// The failed checks' names, to follow "checks failed".
fn failed_names(pr: &TaskPr) -> String {
    const MAX: usize = 5;
    let mut names: Vec<_> = pr.failed.iter().take(MAX).map(|c| c.name.clone()).collect();
    if pr.failed.len() > MAX {
        names.push(format!("and {} more", pr.failed.len() - MAX));
    }
    match names.is_empty() {
        true => String::new(),
        false => format!(" ({})", names.join(", ")),
    }
}

/// What to tell the user when a merge that didn't wait for checks failed. The
/// error may be the forge's refusal, or one like a timeout.
fn refused(pr: &TaskPr, error: &str) -> String {
    let checks = match pr.checks {
        Some(ChecksStatus::Pending) => " Checks are still running.".into(),
        Some(ChecksStatus::Failure) => format!(" Checks failed{}.", failed_names(pr)),
        _ => String::new(),
    };
    format!(
        "{}.{checks} oodi doesn't try again by itself, and doesn't bypass {}'s rules. If one holds \
the merge, such as a required check or review, retry once it's met, or switch to merging once \
checks pass and retry.",
        error.trim_end_matches('.'),
        pr.forge.name()
    )
}

async fn unreachable(state: &AppState, task: &Task, error: String) {
    let need = (AttentionReason::ForgeUnreachable, Some(error), None);
    attend(state, task, Some(need)).await;
}

/// Turns off the auto-merge a merge oodi asked for left on.
pub async fn disarm(state: &AppState, task: &Placed) -> Result<(), String> {
    let Some(pr) = task
        .pr
        .as_ref()
        .filter(|pr| task.merge_asked() && pr.auto_merge)
    else {
        return Ok(());
    };
    disable_auto(state, task, pr).await?;
    let applied = state.read().await.tasks.update(task.id, |live| {
        if !same_poll(live, task) {
            return false;
        }
        live.merge_armed = false;
        live.merge_requested_at = None;
        if let Some(pr) = live.pr.as_mut() {
            pr.auto_merge = false;
        }
        true
    });
    if applied != Some(true) {
        return Err("The task changed while turning off auto-merge".into());
    }
    Ok(())
}

/// Whether the implementer should resolve the pull request's conflicts
/// again, or why the user should.
fn judge_conflicts(task: &Placed) -> Result<(), String> {
    let base = super::prompts::pr_base(task).unwrap_or("its base");
    if let [.., before, last] = task.steps.as_slice() {
        if last.kind == StepKind::ResolveConflicts
            && last.head.is_some()
            && last.head == before.head
        {
            let summary = last.report.as_ref().map(|r| r.summary.trim()).unwrap_or("");
            let mut message = format!(
                "The pull request conflicts with {base}, and the implementer changed nothing"
            );
            if !summary.is_empty() {
                message.push_str(&format!(": {summary}"));
            }
            message.push('.');
            return Err(message);
        }
    }
    let rounds = task
        .steps
        .iter()
        .rev()
        .take_while(|s| s.kind == StepKind::ResolveConflicts)
        .count();
    if rounds >= RESOLUTIONS {
        return Err(format!(
            "The pull request still conflicts with {base} after {rounds} resolutions by the \
implementer."
        ));
    }
    Ok(())
}

/// Sends a ready task whose pull request conflicts back to its implementer,
/// or to the user once that didn't help.
async fn conflicted(state: &AppState, seen: &Placed) {
    match judge_conflicts(seen) {
        Ok(()) => {
            let mgr = state.read().await;
            mgr.tasks.update(seen.id, resolve_conflicts);
            mgr.tasks.wake();
        }
        Err(message) => {
            state.read().await.tasks.update(seen.id, |task| {
                task.merge_requested_at = None;
            });
            let need = (AttentionReason::Conflicts, Some(message), None);
            attend(state, seen, Some(need)).await;
        }
    }
}

/// Sends a ready task back to its implementer to merge its base, resolving conflicts.
pub fn resolve_conflicts(task: &mut Task) {
    if task.phase != Phase::Ready || task.merge_in_flight {
        return;
    }
    task.end_checks();
    let step = Step::new(StepKind::ResolveConflicts, None, task.implementer.clone());
    task.steps.push(step);
    task.phase = Phase::Running;
    task.enqueue(Some(Recovery::Conflicts));
    task.merge_requested_at = None;
    task.attention = None;
}

/// Sends a ready task back to review a stage added to it.
pub fn review_again(task: &mut Task) {
    if task.phase != Phase::Ready || task.merge_in_flight {
        return;
    }
    let Some(step) = review_step(task, task.stages_started()) else {
        return;
    };
    task.end_checks();
    task.steps.push(step);
    task.phase = Phase::Running;
    task.enqueue(Some(Recovery::Review));
    task.await_review();
    task.merge_requested_at = None;
    task.attention = None;
}

/// Before a review added once the pull request was ready: turns off the
/// merge oodi requested and drafts the pull request again if oodi marked it
/// ready. Returns whether the review can proceed.
async fn redraft(state: &AppState, task: &Placed, index: usize) -> Result<bool, String> {
    let marked_ready = task.marked_ready == Some(true);
    let Some(pr) = task
        .pr
        .as_ref()
        .filter(|_| marked_ready || task.merge_asked())
    else {
        return Ok(true);
    };
    let shell = state.read().await.shell().to_owned();
    let dir = task.dir()?;
    // The last poll may predate an auto-merge.
    let mut seen = git::pr_view(&shell, &dir, pr.forge, &pr.url)
        .await?
        .ok_or("The pull request could not be found")?;
    let current = |t: &Task| t.phase == Phase::Running && t.steps.len() == index + 1;
    if matches!(seen.status, PrStatus::Merged | PrStatus::Closed) {
        let merged = seen.status == PrStatus::Merged;
        let mgr = state.read().await;
        mgr.tasks.update(task.id, |t| {
            if current(t) {
                t.pr = Some(seen);
                if merged {
                    t.phase = Phase::Merged;
                    t.attention = None;
                    t.merge_armed = false;
                }
            }
        });
        mgr.tasks.wake();
        drop(mgr);
        if !merged {
            let message = "The pull request was closed without being merged. Reopen it and retry.";
            attend(
                state,
                task,
                Some((AttentionReason::PrClosed, Some(message.into()), None)),
            )
            .await;
        }
        return Ok(false);
    }
    if task.merge_asked() {
        withdraw(state, task, &mut seen).await?;
    }
    if marked_ready && seen.status == PrStatus::Open {
        git::pr_draft(&shell, &dir, seen.forge, &seen.url).await?;
        seen.status = PrStatus::Draft;
    }
    let mgr = state.read().await;
    let prepared = mgr.tasks.update(task.id, |t| {
        if current(t) {
            t.pr = Some(seen);
            t.marked_ready = Some(false);
            t.merge_armed = false;
            return t.steps[index].report.is_some() == task.steps[index].report.is_some();
        }
        false
    });
    Ok(prepared == Some(true))
}

async fn disable_auto(state: &AppState, task: &Placed, pr: &TaskPr) -> Result<(), String> {
    let shell = state.read().await.shell().to_owned();
    git::pr_disable_auto(&shell, &task.dir()?, pr.forge, &pr.url).await
}

/// Stops the forge merging `seen`, as oodi asked it to: turns off its
/// auto-merge, else takes it out of the merge queue. Callers record it.
async fn withdraw(state: &AppState, task: &Placed, seen: &mut TaskPr) -> Result<(), String> {
    if seen.auto_merge {
        disable_auto(state, task, seen).await?;
        seen.auto_merge = false;
    } else {
        let shell = state.read().await.shell().to_owned();
        git::pr_dequeue(&shell, &task.dir()?, seen.forge, &seen.url).await?;
    }
    Ok(())
}

pub const ALREADY_MERGED: &str = "The pull request has already merged";

/// Takes back a merge oodi asked for, which the forge may still carry out,
/// for a task to be merged by hand. The caller holds its merge claim and
/// records the result.
pub async fn withdraw_merge(state: &AppState, task: &Placed) -> Result<(), String> {
    let Some(pr) = task.pr.as_ref() else {
        return Ok(());
    };
    let shell = state.read().await.shell().to_owned();
    // The last poll may predate an auto-merge.
    let mut seen = git::pr_view(&shell, &task.dir()?, pr.forge, &pr.url)
        .await?
        .ok_or("The pull request could not be found")?;
    match seen.status {
        // The poll records it.
        PrStatus::Merged => Err(ALREADY_MERGED.into()),
        // Nothing merges a closed one.
        PrStatus::Closed => Ok(()),
        PrStatus::Draft | PrStatus::Open => withdraw(state, task, &mut seen).await,
    }
}

/// Sends a ready task back to its implementer to fix failed checks.
pub fn fix_checks(task: &mut Task) {
    if task.phase != Phase::Ready || task.merge_in_flight {
        return;
    }
    task.end_checks();
    if let Some(round) = task.check_rounds.last_mut() {
        if round.after == task.steps.len() && !round.failed.is_empty() {
            round.state = ChecksState::Failed;
        }
    }
    let step = Step::new(StepKind::FixChecks, None, task.implementer.clone());
    task.steps.push(step);
    task.phase = Phase::Running;
    task.enqueue(Some(Recovery::FailedChecks));
    task.merge_requested_at = None;
    task.attention = None;
}

/// Whether task `id` still belongs to `owner`.
async fn owned_by(state: &AppState, id: TaskId, owner: Option<Uuid>) -> bool {
    state
        .read()
        .await
        .tasks
        .get(id)
        .is_some_and(|task| task.owner == owner)
}

/// Sets what the task waits on, notifying when that's new. Does nothing once
/// the task left the phase it was `seen` in, as when the user canceled it.
async fn attend(state: &AppState, seen: &Task, need: Need) {
    let id = seen.id;
    // Returns what to notify of, or None without the manager when a new
    // attention needs the write lock, so the pane is marked under the same
    // lock and a cancel can't come between.
    let record = |task: &mut Task, notifying: Option<&SessionManager>| -> Option<Option<_>> {
        // Or changed hands, as when its owner was removed.
        if task.phase != seen.phase
            || task.steps.len() != seen.steps.len()
            || task.owner != seen.owner
            || (watching(seen)
                && (!watching(task)
                    || task.current_step()?.pane_id != seen.current_step()?.pane_id
                    || task.current_step()?.attempts.len() != seen.current_step()?.attempts.len()))
        {
            return Some(None);
        }
        // Dismissed since `seen`.
        let dismissed = |reason: AttentionReason| {
            reason.dismissible()
                && task.phase == Phase::Running
                && task.steps.last().is_some_and(|step| step.dismissed)
        };
        let need = need.clone().filter(|(reason, ..)| !dismissed(*reason));
        match (need, task.attention.as_mut()) {
            (None, _) => task.attention = None,
            (Some((reason, message, pane_id)), Some(current)) if current.reason == reason => {
                current.message = message;
                current.pane_id = pane_id;
            }
            (Some((reason, message, pane_id)), _) => {
                let mgr = notifying?;
                // Acknowledging Done can reveal background work on the same turn.
                if let (AttentionReason::Question | AttentionReason::AgentError, Some(pane)) =
                    (reason, pane_id)
                {
                    let interface = task.interface;
                    if let Some(step) = task.current_step_mut().filter(|s| s.pane_id == Some(pane))
                    {
                        step.notified_turn = current_turn(mgr, interface, pane);
                    }
                }
                task.attention = Some(Attention {
                    reason,
                    message: message.clone(),
                    pane_id,
                    since: now(),
                });
                let title = attention_title(task);
                return Some(Some((title, reason, message, pane_id)));
            }
        }
        Some(None)
    };
    // Most passes notify of nothing, so they don't hold up readers.
    let recorded = state
        .read()
        .await
        .tasks
        .update(id, |task| record(task, None));
    if recorded != Some(None) {
        return;
    }
    let mut mgr = state.write().await;
    let notify = mgr
        .tasks
        .update(id, |task| record(task, Some(&mgr)))
        .flatten()
        .flatten();
    let Some((title, reason, body, pane_id)) = notify else {
        return;
    };
    let level = match reason {
        AttentionReason::AgentError => NotificationLevel::Error,
        _ => NotificationLevel::Attention,
    };
    // A blocked agent's message can be the command awaiting permission.
    let literal_body = reason == AttentionReason::Blocked;
    let title = format!("Task {} needs you: {title}", task_ref(id));
    // Marked like an agent's alert, so no toast shows while its pane is in
    // view; a click shows the task.
    if let Some(pane_id) = pane_id {
        let alert = PaneAlert {
            neutral: false,
            level,
            title: Some(title.clone()),
            body: body.clone(),
        };
        if crate::server::alert_pane(
            &mut mgr,
            pane_id,
            "TaskAttention".into(),
            alert,
            Some(id),
            literal_body,
        ) {
            return;
        }
    }
    let msg = ServerMessage::Notification {
        neutral: false,
        literal_body,
        level,
        title,
        body,
        os_client: mgr.alert_client(),
        task_id: Some(id),
    };
    let _ = mgr.events().send(serde_json::to_string(&msg).unwrap());
}

/// Tells the user, once, that a task waits for them to merge it (per pull
/// request head) or that its pull request merged.
async fn announce(state: &AppState, id: TaskId, what: Announcing) {
    let due = |task: &Task| match (what, task.phase) {
        (Announcing::Report, Phase::Ready)
            if task.outcome != Outcome::AUTO_REPORT && task.report_text().is_some() =>
        {
            let key = format!("report-{}", task.steps.len());
            (!task.ready_notified.contains(&key)).then_some(Some(key))
        }
        (Announcing::Ready, Phase::Ready) => {
            let head = task.pr.as_ref().and_then(|pr| pr.head.clone())?;
            // Mergeable means no merge the forge accepted, as the poll just
            // saw: `merge_armed` alone outlives a queue that dropped the pull
            // request for conflicts or failed checks, which waits on the user.
            let waits = task.outcome == Outcome::default()
                && task.readiness() == Some(Readiness::Mergeable)
                && !task.ready_notified.contains(&head);
            waits.then_some(Some(head))
        }
        (Announcing::Merged, Phase::Merged) if !task.merged_notified => Some(None),
        _ => None,
    };
    let mgr = state.read().await;
    let announced = mgr.tasks.update(id, |task| {
        match due(task)? {
            Some(head) => task.ready_notified.push(head),
            None => task.merged_notified = true,
        }
        Some(task.title.clone())
    });
    if let Some(title) = announced.flatten() {
        notify(&mgr, id, &title, what);
    }
}

fn notify(mgr: &SessionManager, id: TaskId, title: &str, what: Announcing) {
    let (level, title) = match what {
        Announcing::Report => (
            NotificationLevel::Attention,
            format!("Task {} report is ready to accept: {title}", task_ref(id)),
        ),
        Announcing::Ready => (
            NotificationLevel::Attention,
            format!("Task {} is ready to merge: {title}", task_ref(id)),
        ),
        Announcing::Accepted => (
            NotificationLevel::Success,
            format!("Task {} report was accepted: {title}", task_ref(id)),
        ),
        Announcing::Merged => (
            NotificationLevel::Success,
            format!("Task {} merged: {title}", task_ref(id)),
        ),
    };
    let msg = ServerMessage::Notification {
        neutral: matches!(what, Announcing::Ready | Announcing::Report),
        literal_body: false,
        level,
        title,
        body: None,
        os_client: mgr.alert_client(),
        task_id: Some(id),
    };
    let _ = mgr.events().send(serde_json::to_string(&msg).unwrap());
}

#[derive(Clone, Copy)]
enum Announcing {
    /// Ready for the user to accept.
    Report,
    /// oodi accepted the report, which happens once.
    Accepted,
    /// Ready for the user to merge, at a head not announced before.
    Ready,
    Merged,
}

/// Has the task's workspace set up, then queues its first step.
async fn setup(state: &AppState, task: &Placed) -> Result<(), String> {
    let id = task.id;
    let workspace = state.read().await.tasks.own_workspace(id)?;
    let wanted = move |mgr: &SessionManager| {
        mgr.tasks
            .get(id)
            .is_some_and(|task| task.phase == Phase::Setup)
    };
    // A task that waited for others needs their merged work.
    let fetched = !task.dependencies.is_empty();
    let branch = format!("task-{id}");
    let start = workspaces::Start::New(&branch);
    workspaces::setup(state, workspace, start, fetched, &wanted).await?;
    let mgr = state.read().await;
    let active = mgr
        .workspaces
        .get(workspace)
        .is_some_and(|w| w.phase == workspaces::WorkspacePhase::Active);
    if active {
        mgr.tasks.update(id, |t| {
            if t.phase == Phase::Setup {
                t.phase = Phase::Running;
                t.steps = vec![t.first_step()];
            }
        });
    }
    mgr.tasks.wake();
    Ok(())
}

/// Starts the step's agent: a follow-up goes to the implementer (or planner)
/// still running, anything else to a new pane, whose shell runs `oodi task
/// run-agent`.
async fn launch(state: &AppState, task: &Placed, index: usize) -> Result<(), String> {
    let step = &task.steps[index];
    let worktree = PathBuf::from(task.worktree().ok_or("The task has no worktree")?);
    // What it quotes from its epic, kept for a restart.
    let quoted = crate::epics::context::quote_for(state, task, step).await?;
    if task.follows_up(step) {
        if let Some(pane) = task.follow_up_pane(step) {
            let alive = {
                let mgr = state.read().await;
                if mgr.shutting_down {
                    return Ok(());
                }
                agent_alive(&mgr, task, pane)
            };
            let replaced =
                alive && replace_unrooted(state, task, step, pane, quoted.as_ref()).await;
            if replaced && step.adopted {
                // A new agent takes it; the borrowed one's chat stays its workspace's.
                let mgr = state.read().await;
                if mgr.shutting_down {
                    return Ok(());
                }
                mgr.tasks.update(task.id, |t| {
                    if let Some(step) = t.steps.get_mut(index) {
                        step.adopted = false;
                        step.chat = None;
                    }
                });
            }
            let alive = alive && !replaced;
            let role = if step.kind.by_planner() {
                "planner"
            } else if task.outcome.is_report() {
                "researcher"
            } else {
                "implementer"
            };
            if alive {
                let started = now_millis();
                let epic =
                    crate::epics::context::follow_up(state, task, step, quoted.as_ref()).await?;
                // The previous turn can still be shown after the prompt is queued.
                let previous = current_turn(&*state.read().await, task.interface, pane);
                let sent = crate::automation::send_prompt_then(
                    state,
                    pane,
                    &prompts::follow_up(task, step, &epic),
                    &|mgr| {
                        if mgr.shutting_down {
                            return Some("the server is shutting down");
                        }
                        // Canceled meanwhile: a borrowed agent stays, idle.
                        let current = mgr.tasks.get(task.id).is_some_and(|t| {
                            t.phase == Phase::Running && t.steps.len() == index + 1
                        });
                        if !current {
                            return Some("the step has ended");
                        }
                        // Such as a reminder that wasn't submitted.
                        crate::automation::refuse_draft(mgr, pane)
                    },
                    |mgr| {
                        if mgr.shutting_down {
                            return;
                        }
                        let launch = LaunchInfo {
                            previous,
                            ..Default::default()
                        };
                        mark_launched(mgr, task.id, index, pane, launch, started, quoted);
                        if let Some(chat) = mgr.chats.info(pane) {
                            mgr.tasks.record_chat(pane, &chat);
                        }
                    },
                )
                .await;
                let Err(error) = sent else { return Ok(()) };
                if state.read().await.shutting_down {
                    return Ok(());
                }
                // Never start a second implementer beside one with a pending prompt.
                if error.to_string().contains("pasted but not submitted") {
                    return Err(format!(
                        "The {role}'s prompt: {error}. Clear its input with Ctrl+U and retry, \
or press Enter there and mark the step done once it is."
                    ));
                }
                let message = format!(
                    "Can't prompt the {role} yet: {error}. oodi tries again; close its \
pane to start a new {role}."
                );
                let need = (AttentionReason::Blocked, Some(message), Some(pane));
                attend(state, task, Some(need)).await;
                return Ok(());
            }
        }
    }
    // The planner and implementer go beside the shell, reviewers under them.
    let (target, direction) = match (step.kind, task.planner_pane, task.implementer_pane) {
        (StepKind::PlanReview, Some(pane), _) | (StepKind::Review, _, Some(pane)) => {
            (Some(pane), "down")
        }
        _ => (task.shell_pane(), "right"),
    };
    let target = {
        let mgr = state.read().await;
        target
            .filter(|pane| mgr.find_pane(*pane).is_some())
            .or_else(|| {
                let window = task.window_id()?;
                mgr.sessions
                    .iter()
                    .flat_map(|s| &s.windows)
                    .find(|w| w.id == window)
                    .and_then(|w| w.panes.first())
                    .map(|p| p.id)
            })
    };
    let target = match target {
        Some(target) => target,
        None => {
            let id = task.id;
            let workspace = task.workspace.as_ref().ok_or("The task has no worktree")?;
            let running = move |mgr: &SessionManager| {
                mgr.tasks
                    .get(id)
                    .is_some_and(|task| task.phase == Phase::Running)
            };
            match workspaces::reopen_window(state, workspace.id, &running, Unsaved::Keep).await? {
                Some(target) => target,
                None => return Ok(()),
            }
        }
    };
    let (pane_id, command) = {
        let mut mgr = state.write().await;
        // Made as the owner, while it still is: a removal that handed the
        // task over meanwhile leaves the launch to the next pass.
        if mgr.shutting_down
            || mgr.tasks.get(task.id).map(|t| t.owner) != Some(crate::team::actor())
        {
            return Ok(());
        }
        let pane_id = mgr
            .split_pane_with(
                target,
                direction,
                Some(worktree),
                false,
                crate::pane_exit::Launch::default(),
            )
            .await
            .map_err(|e| e.to_string())?
            .ok_or("Can't split the task's window")?;
        broadcast_state(&mgr);
        // The saved launch and its pane must be in the same snapshot.
        let launch = LaunchInfo {
            previous: None,
            implementer: task.by_implementer(step),
            planner: step.kind.by_planner(),
        };
        if !mark_launched(&mgr, task.id, index, pane_id, launch, now_millis(), quoted) {
            // Canceled while the pane was made, so nothing else would close it.
            let _ = mgr.kill_pane_by_id(pane_id);
            broadcast_state(&mgr);
            return Ok(());
        }
        let pane = mgr.find_pane(pane_id).ok_or("The new pane is gone")?;
        // Leading space: kept out of shell history.
        (pane_id, format!(" {} task run-agent", pane.pty.shell_bin()))
    };
    // Typed into the shell, so the agent gets the user's environment.
    crate::automation::send_keys(
        state,
        pane_id,
        &command,
        &["Enter"],
        Some((
            crate::config::DEFAULT_PTY_COLS,
            crate::config::DEFAULT_PTY_ROWS,
        )),
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Whether a follow-up quoting `quoted` needs a new agent, as the one in
/// `pane` was started without access to that epic's folder: it joined or
/// moved since, or the agent is one the task borrowed. The old agent's pane
/// closes, unless it was borrowed, which stays, idle.
async fn replace_unrooted(
    state: &AppState,
    task: &Task,
    step: &Step,
    pane: Uuid,
    quoted: Option<&crate::epics::context::Quoted>,
) -> bool {
    let Some(quoted) = quoted else {
        return false;
    };
    if crate::epics::context::agent_epic(task, pane) == Some(quoted.epic) {
        return false;
    }
    let borrowed = step.adopted
        || task
            .steps
            .iter()
            .any(|s| s.pane_id == Some(pane) && s.adopted);
    if !borrowed {
        let mut mgr = state.write().await;
        if mgr.shutting_down {
            return false;
        }
        super::close_agent_pane(state, &mut mgr, pane);
        broadcast_state(&mgr);
    }
    true
}

/// The reused turn or the roles a new pane takes.
#[derive(Default, Clone, Copy)]
struct LaunchInfo {
    previous: Option<NotifiedTurn>,
    implementer: bool,
    planner: bool,
}

/// Records the step's pane, unless the task moved on meanwhile.
fn mark_launched(
    mgr: &SessionManager,
    id: TaskId,
    index: usize,
    pane: Uuid,
    launch: LaunchInfo,
    started: u64,
    quoted: Option<crate::epics::context::Quoted>,
) -> bool {
    let marked = mgr.tasks.update(id, |task| {
        if task.phase != Phase::Running || task.steps.len() != index + 1 {
            return false;
        }
        if launch.implementer {
            task.implementer_pane = Some(pane);
        }
        if launch.planner {
            task.planner_pane = Some(pane);
        }
        let step = &mut task.steps[index];
        step.pane_id = Some(pane);
        step.launched = true;
        step.notified_turn = launch.previous;
        step.quoted = quoted;
        step.started_at = started / 1000;
        step.model_window = Some(ModelWindow {
            since: started,
            until: None,
        });
        true
    });
    marked == Some(true)
}

fn attention_title(task: &Task) -> String {
    let Some(step) = task
        .steps
        .last()
        .filter(|_| task.outcome.is_report() && task.phase == Phase::Running)
    else {
        return task.title.clone();
    };
    let stage = step.stage.unwrap_or(0) + 1;
    let label = match step.kind {
        StepKind::Plan => "Plan".into(),
        StepKind::PlanReview => "Review plan".into(),
        StepKind::Revise => "Revise plan".into(),
        StepKind::Implement => "Research".into(),
        StepKind::Review | StepKind::SelfReview => format!("Review {stage}"),
        StepKind::Fix => format!("Revise {stage}"),
        StepKind::FixChecks | StepKind::ResolveConflicts => return task.title.clone(),
    };
    format!("{} · {label}", task.title)
}

fn step_label(step: &Step) -> String {
    let stage = step.stage.map(|s| s + 1).unwrap_or(1);
    match step.kind {
        StepKind::Plan => "plan".into(),
        StepKind::PlanReview => "plan review".into(),
        StepKind::Revise => "plan revision".into(),
        StepKind::Implement => "implementation".into(),
        StepKind::Review | StepKind::SelfReview => format!("review {stage}"),
        StepKind::Fix => format!("fixes from review {stage}"),
        StepKind::FixChecks => "fixes for failed checks".into(),
        StepKind::ResolveConflicts => "conflict resolution".into(),
    }
}

/// The review of `stage`, if the task has it.
fn review_step(task: &Task, stage: usize) -> Option<Step> {
    task.stages.get(stage).map(|s| match &s.reviewer {
        Some(reviewer) => Step::new(StepKind::Review, Some(stage), reviewer.clone()),
        None => Step::new(StepKind::SelfReview, Some(stage), task.implementer.clone()),
    })
}

/// The step after `finished`, or `None` when the task is ready.
fn next_step(task: &Task, finished: &Step) -> Option<Step> {
    // The first stage that hasn't started, as stages may be added or removed.
    let pending = task
        .stages_started()
        .max(finished.stage.map_or(0, |s| s + 1));
    let review = || review_step(task, pending);
    let implement = || Step::new(StepKind::Implement, None, task.implementer.clone());
    let stage = finished.stage.unwrap_or(0);
    match finished.kind {
        StepKind::Plan => Some(match task.plan.as_ref().and_then(|p| p.review.as_ref()) {
            Some(review) => Step::new(StepKind::PlanReview, None, review.reviewer.clone()),
            None => implement(),
        }),
        StepKind::PlanReview => Some(match &task.plan {
            Some(plan) if task.reports_findings(finished) && has_findings(finished) => {
                Step::new(StepKind::Revise, None, plan.planner.clone())
            }
            _ => implement(),
        }),
        StepKind::Revise => Some(implement()),
        StepKind::Review if task.reports_findings(finished) && has_findings(finished) => Some(
            Step::new(StepKind::Fix, Some(stage), task.implementer.clone()),
        ),
        // Back to waiting for the checks after those, unless a stage was added.
        StepKind::Implement
        | StepKind::Review
        | StepKind::SelfReview
        | StepKind::Fix
        | StepKind::FixChecks
        | StepKind::ResolveConflicts => review(),
    }
}

fn has_findings(step: &Step) -> bool {
    step.report
        .as_ref()
        .is_some_and(|r| r.kind == ReportKind::Findings)
}

/// `origin`'s repository on a forge's own site or a host the config names.
async fn forge_repo(state: &AppState, worktree: &Path) -> Option<crate::forge::Repo> {
    let hosts = state.read().await.forge_hosts();
    git::forge_repo(worktree, &hosts).await
}

/// Whether the reported step `index` is still the task's current one.
fn finishing(task: &Task, index: usize) -> bool {
    task.phase == Phase::Running
        && task.steps.len() == index + 1
        && task.steps[index].report.is_some()
}

/// The task's worktree and the branch it's on, which must be the task's:
/// another, such as the base, isn't the task's to commit to or push. Before
/// its pull request, which tracks the name, the agent may rename it, which
/// the workspace and window then follow.
async fn on_branch(state: &AppState, task: &Placed) -> Result<(PathBuf, String), String> {
    let worktree = PathBuf::from(task.worktree().ok_or("The task has no worktree")?);
    git::not_rebasing(&worktree).await?;
    let branch = git::branch(&worktree).await?;
    // A workspace's branch is its task's, as promotion keeps one it checked out.
    let owned = match &task.workspace {
        Some(ws) => {
            ws.branch.as_deref() == Some(branch.as_str())
                || workspaces::owns_branch(&worktree, ws, &branch, task.pr.is_none()).await
        }
        None => false,
    };
    if !owned {
        let own = task.branch().unwrap_or("its branch");
        return Err(format!(
            "The worktree is on {branch}, not the task's branch {own}, so nothing was committed \
or pushed. Switch it back to {own}, then retry."
        ));
    }
    if task.branch() != Some(branch.as_str()) {
        let mut mgr = state.write().await;
        if let Some(ws) = &task.workspace {
            mgr.workspaces
                .update(ws.id, |w| w.branch = Some(branch.clone()));
        }
        if let Some(window) = task.window_id() {
            mgr.rename_window_by_id(window, branch.clone());
            broadcast_state(&mgr);
        }
    }
    Ok((worktree, branch))
}

/// Commits and pushes what the step left, opens the draft pull request after
/// the implementation, closes a reviewer's pane, and moves on.
async fn finish(state: &AppState, task: &Placed, index: usize) -> Result<(), String> {
    let step = &task.steps[index];
    if step.kind.plans() {
        return finish_plan(state, task, index).await;
    }
    if task.outcome.is_report() {
        return advance_step(state, task, index, next_step(task, step), None, None).await;
    }
    let (worktree, branch) = on_branch(state, task).await?;
    let message = format!("Task {}: {}", task_ref(task.id), step_label(step));
    git::commit_leftovers(&worktree, &message).await?;
    let head = git::head(&worktree).await?;
    let current = || async {
        let mgr = state.read().await;
        mgr.tasks
            .get(task.id)
            .is_some_and(|task| finishing(&task, index))
    };
    let shell = state.read().await.shell().to_owned();
    let mut pr = task.pr.clone();
    if git::has_origin(&worktree).await {
        if !current().await {
            return Ok(());
        }
        // The user may have merged or closed it meanwhile; pushing would
        // bring back its branch.
        if let Some(known) = &pr {
            if let Some(seen) = git::pr_view(&shell, &worktree, known.forge, &known.url).await? {
                pr = Some(seen);
            }
        }
        match pr.as_ref().map(|pr| pr.status) {
            Some(PrStatus::Merged) => {
                return advance_step(state, task, index, None, pr, Some(head)).await;
            }
            Some(PrStatus::Closed) => {
                let message = "The pull request was closed without being merged. Reopen it and \
retry, or cancel the task.";
                let need = (AttentionReason::PrClosed, Some(message.into()), None);
                attend(state, task, Some(need)).await;
                return Ok(());
            }
            _ => {}
        }
        // Not the pull request's head, which may be someone else's push.
        let lease = task.pushed.as_ref().filter(|p| p.branch == branch);
        let lease = lease.map(|p| p.commit.as_str());
        let dialect = crate::shell::Dialect::of(&shell);
        git::push(&worktree, &branch, &head, lease, dialect).await?;
        let pushed = Pushed {
            branch: branch.clone(),
            commit: head.clone(),
        };
        state
            .read()
            .await
            .tasks
            .update(task.id, |t| t.pushed = Some(pushed));
        let repo = match pr {
            None => forge_repo(state, &worktree).await,
            Some(_) => None,
        };
        if let Some(repo) = repo {
            if !current().await {
                return Ok(());
            }
            let summary = task
                .steps
                .iter()
                .find(|s| s.kind == StepKind::Implement)
                .and_then(|s| s.report.as_ref())
                .map(|r| r.summary.as_str())
                .unwrap_or("");
            // No `#`, which forges would link to another issue or pull request.
            let body = format!("{summary}\n\n---\noodi task {}", task_ref(task.id));
            let base = task.base().ok_or("The task has no base branch")?;
            pr = Some(
                git::pr_create(&shell, &worktree, &repo, &branch, base, &task.title, &body).await?,
            );
            // Kept even if the task was canceled meanwhile.
            let mgr = state.read().await;
            mgr.tasks.update(task.id, |t| t.pr = pr.clone());
        }
    }
    let next = next_step(task, step);
    if next.is_none() {
        if let Some(open) = pr.as_mut().filter(|pr| pr.status == PrStatus::Draft) {
            let mgr = state.read().await;
            let preparing = mgr.tasks.update(task.id, |t| {
                if !finishing(t, index) || t.stages != task.stages {
                    return false;
                }
                // Saved before the remote change so a restart can undo it.
                t.marked_ready = Some(true);
                true
            });
            if preparing != Some(true) {
                mgr.tasks.wake();
                return Ok(());
            }
            drop(mgr);
            git::pr_ready(&shell, &worktree, open.forge, &open.url).await?;
            open.status = PrStatus::Open;
        }
    }
    advance_step(state, task, index, next, pr, Some(head)).await
}

async fn advance_step(
    state: &AppState,
    task: &Placed,
    index: usize,
    next: Option<Step>,
    pr: Option<TaskPr>,
    head: Option<String>,
) -> Result<(), String> {
    let step = &task.steps[index];
    let previous = task.steps[..index]
        .iter()
        .rev()
        .find_map(|step| step.head.as_deref())
        .or_else(|| task.base_commit());
    let (changes_from, changes_base) = match (previous, &head, task.worktree()) {
        (Some(from), Some(to), Some(dir)) => {
            crate::file_git::step_changes(
                dir.into(),
                from.into(),
                to.clone(),
                pr.as_ref()
                    .and_then(|current| current.base.as_deref())
                    .or_else(|| super::prompts::pr_base(task))
                    .map(str::to_owned),
            )
            .await
        }
        _ => (None, None),
    };
    let merged = pr.as_ref().is_some_and(|pr| pr.status == PrStatus::Merged);
    // The lock keeps a cancel or restart from coming between.
    let mut mgr = state.write().await;
    let moved_on = mgr.tasks.update(task.id, |t| {
        if !finishing(t, index) {
            return false;
        }
        // Stages changed meanwhile: the next pass finishes with them.
        if !merged && t.stages != task.stages {
            return false;
        }
        t.pr = pr;
        t.attention = None;
        let step = &mut t.steps[index];
        step.ended_at = Some(now());
        step.head = head;
        step.changes_from = changes_from;
        step.changes_base = changes_base;
        match next {
            Some(next) => {
                // Still in line, now for a review added meanwhile.
                if t.recovers() {
                    t.await_review();
                }
                t.steps.push(next);
            }
            None if merged => t.phase = Phase::Merged,
            None => t.phase = Phase::Ready,
        }
        true
    });
    if moved_on != Some(true) {
        mgr.tasks.wake();
        return Ok(());
    }
    // A reviewer is done; the implementer stays for fixes.
    if let Some(pane) = step.pane_id {
        if step.kind == StepKind::Review
            && Some(pane) != task.implementer_pane
            && !task.borrowed(pane)
            && mgr.find_pane(pane).is_some()
        {
            super::close_agent_pane(state, &mut mgr, pane);
            broadcast_state(&mgr);
        }
    }
    mgr.tasks.wake();
    Ok(())
}

/// Moves on from a planning step, which leaves nothing to commit, but for
/// the first of a promoted task, which commits its workspace's changes. A
/// plan reviewer's pane closes, as does the planner's once the
/// implementation is next, unless it implements or is its workspace's own.
async fn finish_plan(state: &AppState, task: &Placed, index: usize) -> Result<(), String> {
    let step = &task.steps[index];
    let next = next_step(task, step).ok_or("Planning has no next step")?;
    if task.promoted && index == 0 {
        let (worktree, _) = on_branch(state, task).await?;
        let ws = task.workspace.as_ref().map_or(0, |ws| ws.id);
        git::commit_leftovers(
            &worktree,
            &format!("Task {}: work from W{ws}", task_ref(task.id)),
        )
        .await?;
    }
    let mut close = Vec::new();
    if step.kind == StepKind::PlanReview {
        close.extend(step.pane_id);
    }
    if next.kind == StepKind::Implement && !task.planner_implements {
        close.extend(task.planner_pane);
    }
    close.retain(|pane| Some(*pane) != task.implementer_pane && !task.borrowed(*pane));
    let mut mgr = state.write().await;
    let moved_on = mgr.tasks.update(task.id, |t| {
        if !finishing(t, index) {
            return false;
        }
        t.attention = None;
        t.steps[index].ended_at = Some(now());
        t.steps.push(next);
        true
    });
    if moved_on != Some(true) {
        return Ok(());
    }
    let mut closed = false;
    for pane in close {
        if mgr.find_pane(pane).is_some() {
            super::close_agent_pane(state, &mut mgr, pane);
            closed = true;
        }
    }
    if closed {
        broadcast_state(&mgr);
    }
    mgr.tasks.wake();
    Ok(())
}

/// Asks the forge to merge the task's pull request at the commit last checked.
/// The task is merged once a poll sees it: the forge may only queue it.
/// Returns whether the task was ready to merge. `auto` is the outcome the
/// runner merges for, which the task must still have.
pub async fn merge(state: &AppState, id: TaskId, auto: Option<Outcome>) -> Result<bool, String> {
    let Some(dir) = state
        .read()
        .await
        .tasks
        .placed(id)
        .and_then(|task| task.dir().ok())
    else {
        return Ok(false);
    };
    // Claimed against the current task, so a cancel can't slip in.
    let claimed = state.read().await.tasks.update(id, |task| {
        if task.phase != Phase::Ready || task.merge_in_flight {
            return None;
        }
        if auto.is_some_and(|auto| task.outcome != auto || task.merge_requested_at.is_some()) {
            return None;
        }
        let pr = task
            .pr
            .clone()
            .filter(|pr| matches!(pr.status, PrStatus::Draft | PrStatus::Open))?;
        task.merge_in_flight = true;
        Some((pr, dir, task.outcome.waits_for_checks()))
    });
    let Some((pr, dir, waited)) = claimed.flatten() else {
        return Ok(false);
    };
    let (shell, method) = {
        let mgr = state.read().await;
        (mgr.shell().to_owned(), mgr.tasks_config().merge_method)
    };
    let conflicting = async || {
        git::pr_view_mergeable(&shell, &dir, pr.forge, &pr.url)
            .await
            .ok()
            .flatten()
            .filter(|seen| seen.conflicts)
    };
    // Right after a push, forges refuse until they know whether it conflicts.
    let early = if waited { None } else { conflicting().await };
    let (result, conflicts) = if early.is_some() {
        (
            Err("The pull request conflicts with its base".into()),
            early,
        )
    } else {
        let head = pr.head.as_deref();
        let result = git::pr_merge(&shell, &dir, pr.forge, &pr.url, method, head, waited).await;
        // The forge may find conflicts, as with a base that moved on, only when asked to merge.
        let conflicts = match &result {
            Ok(()) => None,
            Err(_) => conflicting().await,
        };
        (result, conflicts)
    };
    let mgr = state.read().await;
    mgr.tasks.update(id, |task| {
        task.merge_in_flight = false;
        if result.is_ok() {
            task.merge_requested_at = Some(now());
            task.merge_armed = true;
            task.attention = None;
        }
        if let Some(seen) = conflicts.clone().filter(|_| task.phase == Phase::Ready) {
            task.pr = Some(seen);
        }
    });
    let task = mgr.tasks.placed(id);
    mgr.tasks.wake();
    drop(mgr);
    if let (Some(_), Some(task)) = (conflicts, task) {
        if task.phase == Phase::Ready {
            conflicted(state, &task).await;
            return Ok(true);
        }
    }
    result.map(|()| true)
}

/// Stops the task's agents, then cleans up its workspace: removes its
/// worktree and window (with its changes only if `force`, and programs
/// running there as `running` says), its branch unless `keep_branch`, and its
/// session if it was made for it and is left with nothing else.
pub async fn clean_up(
    state: &AppState,
    task: &Placed,
    keep_branch: bool,
    force: bool,
    running: Running<'_>,
) -> Result<(), WorkspaceError> {
    let cleaned = cleanup(state, task, keep_branch, force, None, running).await;
    cleaned.map_err(Into::into)
}

pub(super) async fn accept(
    state: &AppState,
    task: &Placed,
    force: bool,
    caller: TaskCaller,
) -> Result<(), WorkspaceError> {
    accept_as(state, task, force, caller, AcceptMode::Manual)
        .await
        .map_err(Into::into)
}

/// Accepts a report the task's user lets oodi accept, unless one of its
/// agents has a pending request. Never forces: a refusal is an error, which
/// holds the task until the user acts.
async fn accept_automatically(state: &AppState, task: &Placed) -> Result<(), String> {
    {
        let mgr = state.read().await;
        // Its save failure is shown; accepted once saving works again.
        if !task.accepts_itself() || awaits_answer(&mgr, task) || mgr.check_saving().is_err() {
            return Ok(());
        }
    }
    match accept_as(state, task, false, TaskCaller::default(), AcceptMode::Auto).await {
        Ok(()) => {
            let mgr = state.read().await;
            notify(&mgr, task.id, &task.title, Announcing::Accepted);
            // Its epic and dependents hear of it.
            mgr.tasks.wake();
            Ok(())
        }
        Err(NotCleaned::Later(why)) => {
            tracing::debug!("task {}: not accepted yet: {why}", task_ref(task.id));
            Ok(())
        }
        Err(NotCleaned::Refused(refusal)) => Err(refusal.into_message()),
    }
}

/// Whether an agent of the task has a request the user hasn't answered.
fn awaits_answer(mgr: &SessionManager, task: &Task) -> bool {
    task.agent_panes()
        .into_iter()
        .any(|pane| mgr.agent_awaits_answer(pane))
}

/// Why a workspace wasn't cleaned up.
enum NotCleaned {
    /// It's busy, or the task moved on: nothing for the user to resolve.
    Later(String),
    Refused(WorkspaceError),
}

impl From<WorkspaceError> for NotCleaned {
    fn from(error: WorkspaceError) -> Self {
        Self::Refused(error)
    }
}

impl From<String> for NotCleaned {
    fn from(error: String) -> Self {
        Self::Refused(error.into())
    }
}

impl From<&str> for NotCleaned {
    fn from(error: &str) -> Self {
        Self::Refused(error.into())
    }
}

impl From<NotCleaned> for WorkspaceError {
    fn from(error: NotCleaned) -> Self {
        match error {
            NotCleaned::Later(why) => why.into(),
            NotCleaned::Refused(refusal) => refusal,
        }
    }
}

async fn accept_as(
    state: &AppState,
    task: &Placed,
    force: bool,
    caller: TaskCaller,
    mode: AcceptMode,
) -> Result<(), NotCleaned> {
    if task.readiness() != Some(Readiness::Report) || task.workspace.is_none() {
        return Err("Only a ready report task can be accepted".into());
    }
    if task.report_text().is_none() {
        return Err(format!("No report was submitted. Add a review stage with `oodi task add-review {} self` to write one, or cancel the task.", task_ref(task.id)).into());
    }
    let running = match force {
        true => Running::Stop,
        false => Running::Refuse(caller),
    };
    cleanup(state, task, false, force, Some(mode), running).await
}

async fn cleanup(
    state: &AppState,
    task: &Placed,
    keep_branch: bool,
    force: bool,
    accept: Option<AcceptMode>,
    running: Running<'_>,
) -> Result<(), NotCleaned> {
    let accept_report = accept.is_some();
    let caller = match running {
        Running::Refuse(caller) => caller,
        _ => TaskCaller::default(),
    };
    // As release and promotion take it. Then still the task's: a release
    // may have come first.
    let workspaces = state.read().await.workspaces.clone();
    let _claim = match &task.workspace {
        Some(ws) => {
            let claim = workspaces
                .claim(ws.id)
                .ok_or_else(|| NotCleaned::Later(format!("W{} is busy", ws.id)))?;
            let owner = workspaces.get(ws.id).and_then(|w| w.owner);
            if owner != Some(workspaces::Owner::Task(task.id)) {
                return Err(NotCleaned::Later(format!(
                    "W{} no longer belongs to the task",
                    ws.id
                )));
            }
            Some(claim)
        }
        None => None,
    };
    if task.outcome.is_report() && task.phase == Phase::Ready {
        let current = state.read().await.tasks.get(task.id);
        // Its settings can't change once it's claimed.
        if !current.is_some_and(|t| {
            t.readiness() == Some(Readiness::Report)
                && t.steps.len() == task.steps.len()
                && (accept != Some(AcceptMode::Auto) || t.accepts_itself())
        }) {
            return Err(NotCleaned::Later("The report task moved on".into()));
        }
    }
    let mut pending = None;
    if accept_report {
        if let (Some(ws), Some(dir)) = (&task.workspace, task.worktree().map(Path::new)) {
            pending = crate::worktree::pending_removal(&workspaces, ws.id, dir)
                .await
                .map_err(|e| e.to_string())?;
        }
        // A lock blocks even forced removal. Check before closing agents.
        if let Some(dir) = task
            .worktree()
            .map(Path::new)
            .filter(|dir| pending.is_none() && dir.exists())
        {
            if let Err(error) = crate::worktree::check_removable(dir, force).await {
                let forceable = !force && crate::worktree::check_removable(dir, true).await.is_ok();
                let mut refusal =
                    WorkspaceError::from(format!("Cannot accept the report because {error}"));
                if forceable {
                    // Prefer the specific losses to Git's general refusal.
                    check_report_cleanup(state, task, caller, pending.as_deref()).await?;
                    refusal.error.push_str(&format!(". To discard the worktree and its contents, run `oodi task accept {} --force`", task_ref(task.id)));
                    refusal.reasons.push(CleanupReason::Removal {
                        error: error.to_string(),
                    });
                }
                return Err(refusal.into());
            }
        }
        if !force {
            check_report_cleanup(state, task, caller, pending.as_deref()).await?;
        }
    }
    check_confirmed(&*state.read().await, task, running)?;
    let stopping = {
        let mgr = state.read().await;
        // Asked during the checks.
        if accept == Some(AcceptMode::Auto) && awaits_answer(&mgr, task) {
            return Err(NotCleaned::Later("An agent has a pending request".into()));
        }
        task.agent_panes()
            .into_iter()
            .filter(|pane| super::stop_chat(&mgr, *pane))
            .collect::<Vec<_>>()
    };
    super::wait_for_chats_to_stop(state, &stopping).await;
    {
        // Removing the worktree refuses while a pane runs a program.
        let mut mgr = state.write().await;
        for pane in task.agent_panes() {
            if mgr.find_pane(pane).is_some() {
                let _ = mgr.kill_pane_by_id(pane);
            }
        }
        broadcast_state(&mgr);
    }
    let Some(workspace) = &task.workspace else {
        return state
            .read()
            .await
            .tasks
            .cleaned_up_unplaced(task.id)
            .map_err(Into::into);
    };
    let merged = task.phase != Phase::Canceled
        && (task.phase == Phase::Merged
            || task
                .pr
                .as_ref()
                .is_some_and(|pr| pr.status == PrStatus::Merged));
    let merged_head = task
        .pr
        .as_ref()
        .filter(|_| merged)
        .and_then(|pr| pr.head.as_deref());
    if accept_report && !force {
        check_report_cleanup(state, task, caller, pending.as_deref()).await?;
    }
    let how = Cleanup {
        accept_report,
        keep_branch: if merged {
            merged_head.is_none()
        } else {
            keep_branch
        },
        force,
        renamable: task.pr.is_none(),
        merged_head,
        running,
    };
    if let Err(error) = workspaces::clean_up(state, workspace.id, how).await {
        // With the new list, if that's what refused it.
        check_confirmed(&*state.read().await, task, running)?;
        return Err(error.into());
    }
    Ok(())
}

/// Refuses with the current list if programs run that the user, who
/// confirmed others, wasn't shown.
fn check_confirmed(
    mgr: &SessionManager,
    task: &Placed,
    running: Running<'_>,
) -> Result<(), WorkspaceError> {
    if !matches!(running, Running::Confirmed(_)) {
        return Ok(());
    }
    let programs = programs(mgr, task, TaskCaller::default());
    if !running.refuses(&programs) {
        return Ok(());
    }
    Err(WorkspaceError {
        error: format!(
            "The programs running in the worktree changed since you confirmed ({})",
            RunningProgram::list(&programs)
        ),
        reasons: vec![CleanupReason::Programs { programs }],
    })
}

/// The programs a confirmed cleanup stops with the worktree, besides the
/// task's own agents and `caller`.
pub(super) fn programs(
    mgr: &SessionManager,
    task: &Placed,
    caller: TaskCaller,
) -> Vec<RunningProgram> {
    let Some(ws) = &task.workspace else {
        return Vec::new();
    };
    let Some(dir) = ws.worktree.as_deref().map(Path::new) else {
        return Vec::new();
    };
    // Another workspace's worktree stays, with what runs there.
    if !dir.exists() || workspaces::holder(&mgr.workspaces.list(), ws.id, dir).is_some() {
        return Vec::new();
    }
    let agents = task.agent_panes();
    mgr.panes_under(&[dir])
        .into_iter()
        .filter(|pane| !agents.contains(pane))
        .filter_map(|pane| crate::worktree::blocking_program(mgr, pane, caller))
        .collect()
}

async fn check_report_cleanup(
    state: &AppState,
    task: &Placed,
    caller: TaskCaller,
    pending: Option<&crate::worktree::Target>,
) -> Result<(), WorkspaceError> {
    use workspaces::control::{describe_reasons, git_holds_with_examples};

    let ws = task.workspace.as_ref().ok_or("Missing report workspace")?;
    let mut reasons = git_holds_with_examples(ws, false, true, pending).await;
    let programs = programs(&*state.read().await, task, caller);
    if !programs.is_empty() {
        reasons.push(CleanupReason::Programs { programs });
    }
    if !reasons.is_empty() {
        let error = format!(
            "Cannot accept the report because {}. Save the work and stop any programs first, or run `oodi task accept {} --force` to discard the work and stop programs in the worktree.",
            describe_reasons(&reasons), task_ref(task.id)
        );
        return Err(WorkspaceError { error, reasons });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::*;
    use super::*;

    fn agent(cli: AgentCli) -> AgentSpec {
        AgentSpec {
            cli,
            model: None,
            effort: None,
        }
    }

    #[test]
    fn attention_names_only_report_steps() {
        let mut task = task_of(&[]);
        task.phase = Phase::Running;
        for (kind, label) in [
            (StepKind::PlanReview, "Review plan"),
            (StepKind::Implement, "Research"),
            (StepKind::Review, "Review 2"),
            (StepKind::SelfReview, "Review 2"),
            (StepKind::Fix, "Revise 2"),
        ] {
            task.steps
                .push(Step::new(kind, Some(1), task.implementer.clone()));
            task.outcome = Outcome::REPORT;
            assert_eq!(attention_title(&task), format!("t · {label}"));
            task.outcome = Outcome::default();
            assert_eq!(attention_title(&task), "t");
        }
    }

    fn task_of(fixers: &[Fixer]) -> Task {
        Task {
            queued: None,
            id: 1,
            title: "t".into(),
            body: String::new(),
            repo: "/r".into(),
            requested_base: None,
            plan: None,
            implementer: agent(AgentCli::Claude),
            planner_implements: false,
            stages: fixers
                .iter()
                .map(|&fixer| ReviewStage {
                    reviewer: Some(agent(AgentCli::Codex)),
                    fixer,
                })
                .collect(),
            accepted: false,
            outcome: Outcome::default(),
            planner_questions: Questions::Ask,
            implementer_questions: Questions::Ask,
            reviewer_questions: Questions::Ask,
            interface: Interface::Tui,
            permissions: Permissions::Auto,
            created_at: 0,
            finished_at: None,
            blocked: None,
            phase: Phase::Running,
            steps: Vec::new(),
            workspace: None,
            planner_pane: None,
            implementer_pane: None,
            pr: None,
            pushed: None,
            merge_requested_at: None,
            merge_duration: None,
            merge_armed: false,
            marked_ready: Some(false),
            merge_in_flight: false,
            attention: None,
            waits: Vec::new(),
            limit_wait: None,
            usage: None,
            check_rounds: Vec::new(),
            request: None,
            dependencies: Vec::new(),
            cancel_reason: None,
            released_workspace: None,
            promoted: false,
            epic: None,
            epic_logged: None,
            planner_draft: None,
            owner: None,
            ready_notified: Vec::new(),
            merged_notified: false,
        }
    }

    fn reported(mut step: Step, kind: ReportKind) -> Step {
        step.report = Some(Report {
            kind,
            summary: "s".into(),
            findings: (kind == ReportKind::Findings).then(|| "f".into()),
            by_user: false,
        });
        step
    }

    #[test]
    fn steps_follow_the_stages_and_their_fixers() {
        let task = task_of(&[Fixer::Implementer, Fixer::Reviewer]);
        let implement = Step::new(StepKind::Implement, None, task.implementer.clone());
        let review = next_step(&task, &implement).unwrap();
        assert_eq!((review.kind, review.stage), (StepKind::Review, Some(0)));
        assert_eq!(review.agent.cli, AgentCli::Codex);

        // Findings go to the implementer; none skip the fix.
        let fix = next_step(&task, &reported(review.clone(), ReportKind::Findings)).unwrap();
        assert_eq!((fix.kind, fix.stage), (StepKind::Fix, Some(0)));
        assert_eq!(fix.agent.cli, AgentCli::Claude);
        let second = next_step(&task, &reported(review, ReportKind::Done)).unwrap();
        assert_eq!((second.kind, second.stage), (StepKind::Review, Some(1)));
        assert_eq!(next_step(&task, &fix).unwrap().stage, Some(1));

        // A reviewer that fixes its own findings ends its stage.
        assert!(next_step(&task, &reported(second, ReportKind::Done)).is_none());
        assert!(next_step(&task_of(&[]), &implement).is_none());

        // The implementer's own review has no fix step.
        let mut task = task_of(&[Fixer::Implementer, Fixer::Implementer]);
        task.stages[0].reviewer = None;
        let own = next_step(&task, &implement).unwrap();
        assert_eq!((own.kind, own.stage), (StepKind::SelfReview, Some(0)));
        assert_eq!(own.agent, task.implementer);
        assert!(own.kind.follows_up() && own.kind.by_implementer());
        let second = next_step(&task, &reported(own, ReportKind::Done)).unwrap();
        assert_eq!((second.kind, second.stage), (StepKind::Review, Some(1)));
    }

    #[test]
    fn added_stages_run_after_the_others_and_removed_ones_are_skipped() {
        let mut task = task_of(&[Fixer::Implementer]);
        let implement = reported(
            Step::new(StepKind::Implement, None, task.implementer.clone()),
            ReportKind::Done,
        );
        let review = reported(next_step(&task, &implement).unwrap(), ReportKind::Findings);
        let fix = next_step(&task, &review).unwrap();
        task.steps = vec![implement, review, fix.clone()];
        assert!(next_step(&task, &fix).is_none());

        // Added while the fix runs: it comes next.
        task.stages.push(ReviewStage {
            reviewer: Some(agent(AgentCli::Agy)),
            fixer: Fixer::Reviewer,
        });
        task.stages.push(ReviewStage {
            reviewer: None,
            fixer: Fixer::Implementer,
        });
        let added = next_step(&task, &fix).unwrap();
        assert_eq!((added.kind, added.stage), (StepKind::Review, Some(1)));
        assert_eq!(added.agent.cli, AgentCli::Agy);
        // Removed before it started: the one after it comes instead.
        task.stages.remove(1);
        let own = next_step(&task, &fix).unwrap();
        assert_eq!((own.kind, own.stage), (StepKind::SelfReview, Some(1)));

        // After fixing checks, a stage added meanwhile; else back to waiting.
        task.steps.push(reported(own, ReportKind::Done));
        let checks = Step::new(StepKind::FixChecks, None, task.implementer.clone());
        task.steps.push(checks.clone());
        assert!(next_step(&task, &checks).is_none());
        task.stages.push(ReviewStage {
            reviewer: Some(agent(AgentCli::Codex)),
            fixer: Fixer::Reviewer,
        });
        assert_eq!(next_step(&task, &checks).unwrap().stage, Some(2));
    }

    #[test]
    fn ready_tasks_go_back_to_review_an_added_stage() {
        let mut task = ready_task();
        task.merge_requested_at = Some(1);
        review_again(&mut task);
        assert_eq!(task.phase, Phase::Ready, "no stage to review");
        task.stages.push(ReviewStage {
            reviewer: Some(agent(AgentCli::Codex)),
            fixer: Fixer::Reviewer,
        });
        task.merge_in_flight = true;
        review_again(&mut task);
        assert_eq!(task.phase, Phase::Ready, "not while merging");
        task.merge_in_flight = false;
        // Checks running on the pull request stop there.
        task.check_rounds.push(ChecksRound {
            after: task.steps.len(),
            head: Some("a".into()),
            started_at: 1000,
            ended_at: None,
            state: ChecksState::Running,
            done: 0,
            total: 1,
            failed: Vec::new(),
        });
        review_again(&mut task);
        assert_eq!(task.phase, Phase::Running);
        assert_eq!(task.merge_requested_at, None);
        assert_eq!(task.check_rounds[0].state, ChecksState::Stopped);
        assert!(task.check_rounds[0].ended_at.is_some());
        let step = task.current_step().unwrap();
        assert_eq!((step.kind, step.stage), (StepKind::Review, Some(0)));
    }

    #[tokio::test]
    async fn step_changes_follow_a_retargeted_pull_request() {
        let (parent, state, id) = repository().await;
        let root = parent.join("worktree");
        let base = git::head(&root).await.unwrap();
        state
            .read()
            .await
            .tasks
            .set_workspace(id, |ws| ws.base_commit = Some(base.clone()));
        std::fs::write(root.join("upstream"), "release").unwrap();
        git::commit_leftovers(&root, "release").await.unwrap();
        git::git(&root, &["branch", "release"]).await.unwrap();
        let head = git::head(&root).await.unwrap();
        let mut seen = pr(&head, None);
        seen.base = Some("release".into());
        advance_step(
            &state,
            &get(&state, id).await,
            0,
            None,
            Some(seen),
            Some(head),
        )
        .await
        .unwrap();
        assert_eq!(get(&state, id).await.steps[0].changes_from, None);
    }

    #[tokio::test]
    async fn merged_while_finishing_keeps_the_step_range() {
        let (parent, state, id) = repository().await;
        let root = parent.join("worktree");
        let base = git::head(&root).await.unwrap();
        state
            .read()
            .await
            .tasks
            .set_workspace(id, |ws| ws.base_commit = Some(base.clone()));
        std::fs::write(root.join("fix"), "late fix").unwrap();
        git::commit_leftovers(&root, "fix").await.unwrap();
        let head = git::head(&root).await.unwrap();
        let mut merged = pr(&base, None);
        merged.status = PrStatus::Merged;
        advance_step(
            &state,
            &get(&state, id).await,
            0,
            None,
            Some(merged),
            Some(head.clone()),
        )
        .await
        .unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.phase, Phase::Merged);
        assert_eq!(task.steps[0].head, Some(head));
        assert_eq!(task.steps[0].changes_from, Some(base));
    }

    #[tokio::test]
    async fn finishing_waits_for_stages_changed_meanwhile() {
        let (_parent, state, id) = repository().await;
        let seen = get(&state, id).await;
        state.read().await.tasks.update(id, |t| t.stages.clear());
        finish(&state, &seen, 0).await.unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.steps.len(), 1);
        assert_eq!(task.steps[0].ended_at, None);
        finish(&state, &task, 0).await.unwrap();
        assert_eq!(get(&state, id).await.phase, Phase::Ready);
    }

    /// Bob's task handed to Ada during a pass: what was under way as Bob
    /// neither marks her task nor opens a pane of his.
    #[tokio::test]
    async fn a_pass_drops_what_its_old_owner_left() {
        let (_parent, state, id) = repository().await;
        let (ada, bob) = (Some(Uuid::new_v4()), Some(Uuid::new_v4()));
        state.read().await.tasks.update(id, |t| t.owner = bob);
        let seen = get(&state, id).await;
        state.read().await.tasks.update(id, |t| t.owner = ada);
        let error = (AttentionReason::Error, Some("as Bob".into()), None);
        attend(&state, &seen, Some(error)).await;
        assert_eq!(get(&state, id).await.attention, None);
        assert!(!owned_by(&state, id, bob).await && owned_by(&state, id, ada).await);
        let panes = |mgr: &SessionManager| {
            mgr.sessions
                .iter()
                .flat_map(|s| &s.windows)
                .map(|w| w.panes.len())
                .sum::<usize>()
        };
        let before = panes(&*state.read().await);
        crate::team::acting(bob, launch(&state, &seen, 0))
            .await
            .unwrap();
        assert_eq!(panes(&*state.read().await), before);
    }

    #[test]
    fn plans_are_reviewed_revised_and_implemented() {
        let mut task = task_of(&[Fixer::Reviewer]);
        task.plan = Some(PlanStage {
            planner: agent(AgentCli::Agy),
            review: Some(PlanReview {
                reviewer: agent(AgentCli::Codex),
                reviser: Reviser::Planner,
            }),
        });
        let plan = task.first_step();
        assert_eq!((plan.kind, plan.agent.cli), (StepKind::Plan, AgentCli::Agy));
        let review = next_step(&task, &reported(plan.clone(), ReportKind::Done)).unwrap();
        assert_eq!(
            (review.kind, review.agent.cli),
            (StepKind::PlanReview, AgentCli::Codex)
        );
        // Findings go back to the planner; none go on to the implementation.
        let revise = next_step(&task, &reported(review.clone(), ReportKind::Findings)).unwrap();
        assert_eq!(
            (revise.kind, revise.agent.cli),
            (StepKind::Revise, AgentCli::Agy)
        );
        assert!(revise.kind.follows_up() && !revise.kind.by_implementer());
        let implement = next_step(&task, &reported(revise, ReportKind::Done)).unwrap();
        assert_eq!(
            (implement.kind, implement.agent.cli),
            (StepKind::Implement, AgentCli::Claude)
        );
        let implement = next_step(&task, &reported(review, ReportKind::Done)).unwrap();
        assert_eq!(implement.kind, StepKind::Implement);
        assert_eq!(next_step(&task, &implement).unwrap().kind, StepKind::Review);

        // Without a review, the plan goes straight to the implementer.
        task.plan.as_mut().unwrap().review = None;
        let implement = next_step(&task, &reported(plan, ReportKind::Done)).unwrap();
        assert_eq!(implement.kind, StepKind::Implement);
    }

    #[test]
    fn another_epics_dependency_finished_after_logging_waits_one_pass() {
        let mut task = task_of(&[]);
        task.epic = Some(1);
        task.dependencies.push(Dependency {
            task: 42,
            on_cancel: OnCancel::Unblock,
        });
        let unlogged = HashMap::from([(42, 2)]);
        assert!(waits_for_log(&task, &unlogged, &HashSet::new()));
        assert!(!waits_for_log(&task, &HashMap::new(), &HashSet::new()));
    }

    #[tokio::test]
    async fn dependents_wait_until_the_log_entry_is_committed() {
        let scratch = crate::epics::Scratch::new();
        let mgr = super::super::tests::manager();
        mgr.epics.set_dir(scratch.path().to_path_buf());
        let state: AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let new = async || {
            let spec = crate::epics::control::NewEpic {
                title: "Ship it".into(),
                body: String::new(),
                ..Default::default()
            };
            crate::epics::control::create(&state, Default::default(), spec)
                .await
                .unwrap()
                .epic
                .epic
                .id
        };
        let epic = new().await;
        let other = new().await;
        let (upstream, dependent, cross, outside) = {
            let mgr = state.read().await;
            let spec = super::super::tests::spec;
            let new = || create(&mgr, spec()).unwrap();
            (new(), new(), new(), new())
        };
        state.read().await.tasks.update(upstream, |t| {
            t.epic = Some(epic);
            t.phase = Phase::Canceled;
            t.finished_at = Some(0);
        });
        // Held, so a pass that gets past the log's wait only marks its poll.
        let held = |t: &mut Task, epic| {
            t.epic = epic;
            t.phase = Phase::Ready;
            t.dependencies = vec![Dependency {
                task: upstream,
                on_cancel: OnCancel::Unblock,
            }];
            t.attention = Some(Attention {
                reason: AttentionReason::Error,
                message: None,
                pane_id: None,
                since: 0,
            });
        };
        {
            let mgr = state.read().await;
            mgr.tasks.update(dependent, |t| held(t, Some(epic)));
            mgr.tasks.update(cross, |t| held(t, Some(other)));
            mgr.tasks.update(outside, |t| held(t, None));
        }
        let poll = || Poll {
            at: Instant::now(),
            merge_requested_at: None,
            head: None,
            head_since: 0,
            approvals: Default::default(),
            failures: 0,
            held: false,
        };
        let dir = state.read().await.epics.dir(epic).unwrap();
        let log = || std::fs::read_to_string(dir.join(crate::epics::folder::LOG)).unwrap();
        let logged = async || state.read().await.tasks.get(upstream).unwrap().epic_logged;
        // Its folder isn't a repository: nothing is marked logged.
        std::fs::rename(dir.join(".git"), dir.join("git-away")).unwrap();
        let mut runner = Runner::default();
        runner.polled.insert(dependent, poll());
        runner.polled.insert(cross, poll());
        runner.polled.insert(outside, poll());
        runner.pass(&state).await;
        assert_eq!(logged().await, None);
        assert_eq!(log(), "");
        assert!(!runner.polled[&dependent].held, "the dependent went on");
        assert!(runner.polled[&cross].held);
        assert!(runner.polled[&outside].held);
        // Once it is again, the entry is committed, and the dependent goes on.
        std::fs::rename(dir.join("git-away"), dir.join(".git")).unwrap();
        runner.pass(&state).await;
        assert_eq!(logged().await, Some(epic));
        assert!(
            log().contains(&format!("{} ", task_ref(upstream))),
            "{}",
            log()
        );
        assert!(runner.polled[&dependent].held);
        assert!(runner.polled[&cross].held);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_implementer_started_outside_the_epic_is_replaced_for_its_fix() {
        let (_parent, state, id) = repository().await;
        let scratch = crate::epics::Scratch::new();
        state
            .read()
            .await
            .epics
            .set_dir(scratch.path().to_path_buf());
        let split = async || {
            let mut mgr = state.write().await;
            let shell = get_sync(&mgr, id).shell_pane().unwrap();
            mgr.split_pane_with(
                shell,
                "right",
                None,
                false,
                crate::pane_exit::Launch::default(),
            )
            .await
            .unwrap()
            .unwrap()
        };
        let (implementer, borrowed) = (split().await, split().await);
        state.read().await.tasks.update(id, |t| {
            let step = &mut t.steps[0];
            step.pane_id = Some(implementer);
            step.launched = true;
            step.new_agent = true;
            t.implementer_pane = Some(implementer);
        });
        set_state(&state, implementer, AgentState::Idle).await;
        // The task joins an epic before its first fix.
        let new = crate::epics::control::NewEpic {
            title: "Ship it".into(),
            body: "Goal.".into(),
            ..Default::default()
        };
        let epic = crate::epics::control::create(&state, Default::default(), new)
            .await
            .unwrap()
            .epic
            .epic
            .id;
        {
            let mgr = state.read().await;
            mgr.tasks.set_epic(id, Some(epic), &mgr.epics).unwrap();
        }
        let fix = Step::new(StepKind::Fix, Some(0), agent(AgentCli::Claude));
        let task = get(&state, id).await;
        let quoted = crate::epics::context::quote_for(&state, &task, &fix)
            .await
            .unwrap();
        assert_eq!(quoted.as_ref().map(|q| q.epic), Some(epic));
        // Its agent lacks the epic's folder, so a new one takes the fix.
        assert!(replace_unrooted(&state, &task, &fix, implementer, quoted.as_ref()).await);
        assert!(state.read().await.find_pane(implementer).is_none());

        // One started with the folder takes it.
        state.read().await.tasks.update(id, |t| {
            let step = &mut t.steps[0];
            step.pane_id = Some(borrowed);
            step.quoted = quoted.clone();
        });
        let task = get(&state, id).await;
        assert!(!replace_unrooted(&state, &task, &fix, borrowed, quoted.as_ref()).await);
        // Outside an epic, any agent takes it.
        assert!(!replace_unrooted(&state, &task, &fix, borrowed, None).await);
        // A borrowed agent is left as it is.
        let mut adopted = fix.clone();
        adopted.adopted = true;
        state
            .read()
            .await
            .tasks
            .update(id, |t| t.steps[0].quoted = None);
        let task = get(&state, id).await;
        assert!(replace_unrooted(&state, &task, &adopted, borrowed, quoted.as_ref()).await);
        assert!(state.read().await.find_pane(borrowed).is_some());
    }

    #[tokio::test]
    async fn planning_commits_nothing_and_closes_its_panes() {
        let (parent, state, id) = repository().await;
        let worktree = parent.join("worktree");
        let (reviewer, planner) = {
            let mut mgr = state.write().await;
            let shell = get_sync(&mgr, id).shell_pane().unwrap();
            let mut split = async || {
                mgr.split_pane_with(
                    shell,
                    "right",
                    None,
                    false,
                    crate::pane_exit::Launch::default(),
                )
                .await
                .unwrap()
                .unwrap()
            };
            (split().await, split().await)
        };
        state.read().await.tasks.update(id, |t| {
            t.plan = Some(PlanStage {
                planner: agent(AgentCli::Claude),
                review: Some(PlanReview {
                    reviewer: agent(AgentCli::Codex),
                    reviser: Reviser::Reviewer,
                }),
            });
            t.planner_pane = Some(planner);
            let mut plan = reported(t.first_step(), ReportKind::Done);
            plan.pane_id = Some(planner);
            plan.ended_at = Some(1);
            let mut review = reported(
                Step::new(StepKind::PlanReview, None, agent(AgentCli::Codex)),
                ReportKind::Done,
            );
            review.pane_id = Some(reviewer);
            t.steps = vec![plan, review];
        });
        std::fs::write(worktree.join("notes.txt"), "x").unwrap();
        let before = git::head(&worktree).await.unwrap();
        finish(&state, &get(&state, id).await, 1).await.unwrap();
        assert_eq!(git::head(&worktree).await.unwrap(), before);
        let task = get(&state, id).await;
        assert!(task.steps[1].ended_at.is_some() && task.steps[1].head.is_none());
        assert_eq!(task.steps[2].kind, StepKind::Implement);
        let mgr = state.read().await;
        assert!(mgr.find_pane(reviewer).is_none() && mgr.find_pane(planner).is_none());
        drop(mgr);

        // A planner that implements keeps its pane.
        let (_parent2, state, id) = repository().await;
        let planner = get(&state, id).await.shell_pane();
        state.read().await.tasks.update(id, |t| {
            t.plan = Some(PlanStage {
                planner: agent(AgentCli::Claude),
                review: None,
            });
            t.planner_implements = true;
            t.planner_pane = planner;
            t.implementer_pane = planner;
            t.steps = vec![reported(t.first_step(), ReportKind::Done)];
        });
        finish(&state, &get(&state, id).await, 0).await.unwrap();
        let task = get(&state, id).await;
        assert!(task.follows_up(&task.steps[1]));
        assert!(state.read().await.find_pane(planner.unwrap()).is_some());
    }

    fn get_sync(mgr: &SessionManager, id: TaskId) -> Placed {
        mgr.tasks.placed(id).unwrap()
    }

    /// A task whose reviewer stopped without reporting, in a pane that takes
    /// pastes, and a runner that launched it and waited long enough.
    #[cfg(unix)]
    async fn stalled() -> (Runner, AppState, Placed, Uuid) {
        let mut mgr = crate::tasks::tests::manager();
        let session = mgr.create_session(None).await;
        let pane = mgr.snapshot_by_id(session).unwrap().windows[0].panes[0].id;
        let pty = &mut mgr.find_pane_mut(pane).unwrap().pty;
        pty.ensure_spawned(80, 24).unwrap();
        pty.input_tx
            .send(b"stty -icanon; printf '\\033[?2004h'; cat\r".to_vec())
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !crate::pty::screen::capture(&pty.journal(), 0).bracketed_paste {
            assert!(Instant::now() < deadline, "the pane never took pastes");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let id = crate::tasks::create(&mgr, crate::tasks::tests::spec()).unwrap();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            task.interface = Interface::Tui;
            task.reviewer_questions = Questions::Decide;
            let mut step = Step::new(StepKind::Review, Some(0), agent(AgentCli::Claude));
            step.pane_id = Some(pane);
            step.launched = true;
            task.steps.push(step);
        });
        let task = mgr.tasks.placed(id).unwrap();
        let mut runner = Runner::default();
        let mut watch = Watch::new();
        watch.settled_since = Instant::now().checked_sub(SETTLE_GRACE);
        watch.typed = typed(&mgr, pane, Interface::Tui);
        runner.watches.insert((id, 0), watch);
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        set_state(&state, pane, AgentState::Idle).await;
        (runner, state, task, pane)
    }

    async fn set_state(state: &AppState, pane: Uuid, agent_state: AgentState) {
        let status = crate::session::AgentStatus {
            state: agent_state,
            agent: Some("claude".into()),
            ..Default::default()
        };
        state.write().await.set_agent_status(pane, status);
    }

    #[cfg(unix)]
    async fn screen(state: &AppState, pane: Uuid) -> String {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let journal = state.read().await.find_pane(pane).unwrap().pty.journal();
        crate::pty::screen::capture(&journal, 500).text
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reminds_agents_only_without_a_draft() {
        let need = || Some((AttentionReason::Question, None, None));
        let (mut runner, state, task, pane) = stalled().await;
        assert!(runner.remind(&state, &task, 0, need()).await.is_none());
        assert!(get(&state, task.id).await.steps[0].reminded);
        assert!(screen(&state, pane).await.contains("is waiting for you"));

        // What's typed may be a draft, which the reminder would submit.
        let (mut runner, state, task, pane) = stalled().await;
        crate::automation::send_keys(&state, pane, "draft", &[] as &[&str], None)
            .await
            .unwrap();
        assert!(runner.remind(&state, &task, 0, need()).await.is_some());
        assert!(!get(&state, task.id).await.steps[0].reminded);

        // Typed once the reminder is pasted: not submitted, and the user is told.
        let (mut runner, state, task, pane) = stalled().await;
        let typing = {
            let state = state.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(150)).await;
                crate::automation::send_keys(&state, pane, "draft", &[] as &[&str], None).await
            })
        };
        runner.step(&state, &task).await.unwrap();
        typing.await.unwrap().unwrap();
        // Still so on later passes, until the agent works again.
        for _ in 0..2 {
            let seen = get(&state, task.id).await;
            let message = seen.task.attention.unwrap().message.unwrap();
            assert!(message.contains("pasted but not submitted"), "{message}");
            runner.step(&state, &task).await.unwrap();
        }
        set_state(&state, pane, AgentState::Working).await;
        runner.step(&state, &task).await.unwrap();
        assert!(get(&state, task.id).await.attention.is_none());

        // Not pasted, as a dialog came up: the reminder isn't used up.
        let (mut runner, state, task, pane) = stalled().await;
        set_state(&state, pane, AgentState::Blocked).await;
        assert!(runner.remind(&state, &task, 0, need()).await.is_some());
        assert!(!get(&state, task.id).await.steps[0].reminded);
        set_state(&state, pane, AgentState::Idle).await;
        assert!(runner.remind(&state, &task, 0, need()).await.is_none());
        assert!(get(&state, task.id).await.steps[0].reminded);

        // After a restart, oodi can't tell.
        let (mut runner, state, task, _) = stalled().await;
        runner.watches.get_mut(&(task.id, 0)).unwrap().typed = None;
        assert!(runner.remind(&state, &task, 0, need()).await.is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn dismissed_until_the_agent_works_again() {
        let dismiss = crate::tasks::TaskAction::Dismiss;
        let (mut runner, state, task, pane) = stalled().await;
        state.read().await.tasks.update(task.id, |t| {
            t.reviewer_questions = Questions::Ask;
        });
        let task = get(&state, task.id).await;
        // Nothing to dismiss yet.
        assert!(crate::tasks::act(&state, task.id, dismiss.clone())
            .await
            .is_err());
        runner.step(&state, &task).await.unwrap();
        let seen = get(&state, task.id).await;
        assert_eq!(
            seen.task.attention.unwrap().reason,
            AttentionReason::Question
        );
        crate::tasks::act(&state, task.id, dismiss.clone())
            .await
            .unwrap();
        let seen = get(&state, task.id).await;
        assert!(seen.attention.is_none() && seen.steps[0].dismissed);
        // The wait it opened is closed.
        assert!(seen.steps[0].waits.iter().all(|w| w.until.is_some()));
        // A pass that saw it before the dismissal doesn't bring it back.
        attend(
            &state,
            &task,
            Some((AttentionReason::Question, None, Some(pane))),
        )
        .await;
        assert!(get(&state, task.id).await.attention.is_none());
        // Nor do later passes.
        for _ in 0..2 {
            runner
                .step(&state, &get(&state, task.id).await)
                .await
                .unwrap();
            assert!(get(&state, task.id).await.attention.is_none());
        }
        // Dismissed after a pass read the task, as the agent works again:
        // still cleared.
        set_state(&state, pane, AgentState::Working).await;
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        set_state(&state, pane, AgentState::Idle).await;
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        let stale = get(&state, task.id).await;
        assert!(stale.attention.is_some() && !stale.steps[0].dismissed);
        crate::tasks::act(&state, task.id, dismiss.clone())
            .await
            .unwrap();
        set_state(&state, pane, AgentState::Working).await;
        runner.step(&state, &stale).await.unwrap();
        assert!(!get(&state, task.id).await.steps[0].dismissed);

        // Another turn without a report asks again.
        set_state(&state, pane, AgentState::Working).await;
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        assert!(!get(&state, task.id).await.steps[0].dismissed);
        set_state(&state, pane, AgentState::Idle).await;
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        let seen = get(&state, task.id).await;
        assert_eq!(
            seen.task.attention.unwrap().reason,
            AttentionReason::Question
        );
    }

    /// `stalled`, with its agent in a chat whose host commands come out of
    /// the receiver.
    #[cfg(unix)]
    async fn stalled_chat() -> (
        Runner,
        AppState,
        Placed,
        Uuid,
        tokio::sync::mpsc::UnboundedReceiver<crate::chat::event::ServerToHost>,
        u64,
    ) {
        let (runner, state, task, pane) = stalled().await;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = {
            let mut mgr = state.write().await;
            mgr.tasks.update(task.id, |task| {
                task.interface = Interface::Chat;
                task.steps[0].new_agent = true;
            });
            let chat = crate::chat::store::PaneChat {
                id: Uuid::new_v4(),
                agent: AgentCli::Claude,
                session_id: None,
                limit: None,
            };
            mgr.tasks.record_chat(pane, &chat);
            mgr.find_pane_mut(pane).unwrap().chat = Some(chat.clone());
            mgr.chats.attach(pane, chat, true, tx).1
        };
        let task = get(&state, task.id).await;
        (runner, state, task, pane, rx, conn)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn waiting_terminal_notifies_once_per_stop_despite_redraws() {
        use crate::pty::program_status::{State, Summary};
        use crate::session::agent::AgentProcess;
        use futures_util::FutureExt;
        let (mut runner, state, task, pane) = stalled().await;
        let detect = |mgr: &mut SessionManager| {
            mgr.reset_agent(pane);
            mgr.update_detected_agents(
                &[(
                    pane,
                    AgentProcess {
                        pid: 10,
                        start_time: 5,
                    },
                    "claude".into(),
                )],
                |_| true,
            );
            mgr.observe_program(
                pane,
                &Summary {
                    state: State::Working,
                    app: Some("claude".into()),
                    kind: None,
                    text: None,
                },
            );
        };
        let mut mgr = state.write().await;
        detect(&mut mgr);
        let mut events = mgr.events().subscribe();
        drop(mgr);
        let now = Instant::now();
        // The first fresh Stop after an upgrade can also lack a start hook.
        for (turn, reply) in [
            (1, "Which port?"),
            (2, "Keep it running?"),
            (3, "Ready to deploy?"),
        ] {
            let at = now + Duration::from_secs(10 * turn);
            let wake = state.read().await.tasks.waker();
            let _ = wake.notified().now_or_never();
            let mut statuses = state.read().await.statuses().subscribe();
            let hook = serde_json::from_value(serde_json::json!({
                "hook_event_name": "Stop", "session_id": "s", "prompt_id": turn.to_string(),
                "agent": "claude", "last_assistant_message": reply
            }))
            .unwrap();
            let response = crate::server::api_pane_notify(
                axum::extract::State(state.clone()),
                axum::extract::Path(pane),
                Default::default(),
                axum::Json(hook),
            )
            .await;
            assert_eq!(response.status(), 204);
            if turn > 1 {
                assert!(
                    statuses.try_recv().is_ok() || wake.notified().now_or_never().is_some(),
                    "the waiting Stop didn't wake the runner"
                );
            }
            for offset in 0..7 {
                let mut mgr = state.write().await;
                mgr.scan_test_screen(
                    pane,
                    &crate::pty::screen::ScreenSnapshot {
                        text: if matches!(offset, 3 | 4) {
                            "Background tasks\n Local server".into()
                        } else {
                            format!(
                                "──────────\n❯\n──────────\n  ⏵⏵ auto mode on · {} shell",
                                offset + 1
                            )
                        },
                        revision: 100 * turn + offset,
                        ..Default::default()
                    },
                    at + Duration::from_secs(offset),
                );
                drop(mgr);
                runner.step(&state, &task).await.unwrap();
            }
            let mut mgr = state.write().await;
            assert_eq!(mgr.agent_status(pane).unwrap().state, AgentState::Waiting);
            assert_eq!(mgr.terminal_turn(pane).unwrap().1.as_deref(), Some(reply));
            if turn == 2 {
                // An upgrade reloads the step and redetects the terminal.
                mgr.tasks.update(task.id, |t| {
                    t.steps =
                        serde_json::from_slice(&serde_json::to_vec(&t.steps).unwrap()).unwrap();
                });
                detect(&mut mgr);
                for offset in 7..9 {
                    mgr.scan_test_screen(
                        pane,
                        &crate::pty::screen::ScreenSnapshot {
                            text: "──────────\n❯\n──────────\n  ⏵⏵ auto mode on · 1 shell".into(),
                            revision: 200 + offset,
                            ..Default::default()
                        },
                        at + Duration::from_secs(offset),
                    );
                }
                assert_eq!(mgr.agent_status(pane).unwrap().state, AgentState::Waiting);
            }
            drop(mgr);
            Runner::default().step(&state, &task).await.unwrap();
            let alerts: Vec<_> = std::iter::from_fn(|| events.try_recv().ok())
                .map(|event| serde_json::from_str::<serde_json::Value>(&event).unwrap())
                .filter(|e| e["type"] == "pane_notification")
                .collect();
            assert_eq!(alerts.len(), 1, "{alerts:?}");
            let alert = &alerts[0];
            assert_eq!(alert["task_id"], task.id);
            assert_eq!(alert["neutral"], true);
            assert_eq!(alert["body"], reply);
            let title = alert["title"].as_str().unwrap();
            assert!(
                title.contains("Claude is waiting on") && title.contains("Fix it"),
                "{title}"
            );
            let seen = get(&state, task.id).await;
            assert_eq!(seen.phase, Phase::Running);
            assert!(seen.attention.is_none() && !seen.steps[0].reminded);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn acknowledging_a_question_does_not_announce_waiting() {
        let (mut runner, state, task, pane) = stalled().await;
        set_state(&state, pane, AgentState::Done).await;
        let mut mgr = state.write().await;
        mgr.tasks
            .update(task.id, |t| t.reviewer_questions = Questions::Ask);
        mgr.update_detected_agents(
            &[(
                pane,
                crate::session::agent::AgentProcess {
                    pid: 10,
                    start_time: 5,
                },
                "claude".into(),
            )],
            |_| true,
        );
        mgr.scan_test_screen(
            pane,
            &crate::pty::screen::ScreenSnapshot {
                text: "──────────\n❯\n──────────\n  ⏵⏵ auto mode on · 1 shell".into(),
                revision: 100,
                ..Default::default()
            },
            Instant::now(),
        );
        drop(mgr);
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        assert_eq!(
            get(&state, task.id)
                .await
                .attention
                .as_ref()
                .unwrap()
                .reason,
            AttentionReason::Question
        );
        let mut mgr = state.write().await;
        assert!(mgr.acknowledge_pane(pane));
        assert_eq!(mgr.agent_status(pane).unwrap().state, AgentState::Waiting);
        drop(mgr);
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        assert!(state.read().await.find_pane(pane).unwrap().unread.is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn chat_submission_holds_off_the_host_until_recorded() {
        let (_, state, _, pane, mut commands, _) = stalled_chat().await;
        crate::automation::send_prompt_then(&state, pane, "Review it", &|_| None, |_| {
            // The command is queued, but tell_step cannot read the old step.
            assert!(commands.try_recv().is_ok());
            assert!(state.try_read().is_err());
        })
        .await
        .unwrap();
        assert!(commands.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn waiting_follow_up_skips_the_reported_turn_and_keeps_failures() {
        use crate::chat::event::{BackgroundKind, BackgroundTask, ChatEvent, SeqEvent, TurnEnd};
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        let turn = async |seq: u64, reason, message: Option<&str>| {
            let events = [
                ChatEvent::TurnStarted,
                ChatEvent::AssistantMessage {
                    id: seq.to_string(),
                    text: "Implemented it all.".into(),
                },
                ChatEvent::Background {
                    tasks: vec![BackgroundTask {
                        id: "server".into(),
                        kind: BackgroundKind::Shell,
                        description: String::new(),
                    }],
                },
                ChatEvent::TurnEnded {
                    reason,
                    usage: None,
                    message: message.map(str::to_owned),
                    resets_at: None,
                },
            ]
            .into_iter()
            .enumerate()
            .map(|(i, event)| SeqEvent {
                seq: seq + i as u64,
                at: 0,
                event,
            })
            .collect();
            show_chat(&state, pane, conn, events).await;
        };
        turn(1u64, TurnEnd::Done, None).await;
        let mgr = state.read().await;
        mgr.tasks
            .set_workspace(task.id, |w| w.worktree = Some("/".into()));
        mgr.tasks.update(task.id, |t| {
            t.implementer_pane = Some(pane);
            t.steps[0].kind = StepKind::Implement;
            t.steps[0] = reported(t.steps[0].clone(), ReportKind::Done);
            t.steps.push(Step::new(
                StepKind::SelfReview,
                Some(0),
                agent(AgentCli::Claude),
            ));
        });
        let mut events = mgr.events().subscribe();
        drop(mgr);
        let mut next = || {
            std::iter::from_fn(|| events.try_recv().ok())
                .map(|event| serde_json::from_str::<serde_json::Value>(&event).unwrap())
                .find(|e| e["type"] == "pane_notification")
        };
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        let launched = get(&state, task.id).await;
        assert!(launched.steps[1].launched);
        runner.step(&state, &launched).await.unwrap();
        assert!(next().is_none());
        for (seq, reason) in [(5, TurnEnd::Interrupted), (9, TurnEnd::Superseded)] {
            turn(seq, reason, None).await;
            runner.step(&state, &launched).await.unwrap();
            assert!(next().is_none());
        }
        for (seq, reason) in [(13, TurnEnd::Error), (17, TurnEnd::Limit)] {
            turn(seq, reason, Some("API error 500")).await;
            runner.step(&state, &launched).await.unwrap();
            let alert = next().unwrap();
            assert_eq!(alert["body"], "API error 500\n\nImplemented it all.");
            assert_eq!(alert["neutral"], true);
            assert!(get(&state, task.id).await.attention.is_none());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn waiting_chat_notifies_per_turn_then_needs_attention_when_idle() {
        use crate::chat::event::{BackgroundKind, BackgroundTask, ChatEvent, SeqEvent, TurnEnd};
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        let mut events = state.read().await.events().subscribe();
        let mut next = || {
            std::iter::from_fn(|| events.try_recv().ok())
                .map(|event| serde_json::from_str::<serde_json::Value>(&event).unwrap())
                .find(|e| e["type"] == "pane_notification")
        };
        let apply = async |seq, event| {
            show_chat(&state, pane, conn, vec![SeqEvent { seq, at: 0, event }]).await;
        };
        let done = ChatEvent::TurnEnded {
            reason: TurnEnd::Done,
            usage: None,
            message: None,
            resets_at: None,
        };
        apply(1, ChatEvent::TurnStarted).await;
        runner.step(&state, &task).await.unwrap();
        apply(
            2,
            ChatEvent::AssistantMessage {
                id: "a".into(),
                text: "Which port?".into(),
            },
        )
        .await;
        apply(
            3,
            ChatEvent::Background {
                tasks: vec![BackgroundTask {
                    id: "b".into(),
                    kind: BackgroundKind::Shell,
                    description: String::new(),
                }],
            },
        )
        .await;
        apply(4, done.clone()).await;
        // A stale pass must check the live step.
        for case in 0..3 {
            state.read().await.tasks.update(task.id, |t| {
                t.steps.clone_from(&task.steps);
                match case {
                    0 => t.steps[0].dismissed = true,
                    1 => t.steps[0] = reported(t.steps[0].clone(), ReportKind::Done),
                    _ => t.steps.push(Step::new(
                        StepKind::Review,
                        Some(1),
                        agent(AgentCli::Claude),
                    )),
                }
            });
            runner.observe(&state, &task, 0).await;
            assert!(next().is_none());
        }
        state
            .read()
            .await
            .tasks
            .update(task.id, |t| t.steps.clone_from(&task.steps));
        for _ in 0..2 {
            runner.step(&state, &task).await.unwrap();
        }
        let alert = next().unwrap();
        assert_eq!(alert["body"], "Which port?");
        assert_eq!(alert["neutral"], true);
        assert!(alert["title"]
            .as_str()
            .unwrap()
            .contains("Claude is waiting on 1 shell"));
        assert!(next().is_none());
        Runner::default().step(&state, &task).await.unwrap();
        assert!(next().is_none());
        apply(5, ChatEvent::TurnStarted).await;
        apply(6, done.clone()).await;
        runner.step(&state, &task).await.unwrap();
        assert!(next().unwrap()["body"].is_null());
        let seen = get(&state, task.id).await;
        assert!(seen.attention.is_none() && !seen.steps[0].reminded);
        hit_the_limit(&state, pane, conn, 7, now() + 3600).await;
        runner.step(&state, &task).await.unwrap();
        assert!(get(&state, task.id).await.limit_wait.is_some());
        assert!(next().is_none());
        apply(9, ChatEvent::TurnStarted).await;
        apply(10, ChatEvent::Background { tasks: vec![] }).await;
        apply(11, done).await;
        state
            .read()
            .await
            .tasks
            .update(task.id, |t| t.reviewer_questions = Questions::Ask);
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        assert_eq!(next().unwrap()["neutral"], false);
        assert_eq!(
            get(&state, task.id)
                .await
                .attention
                .as_ref()
                .unwrap()
                .reason,
            AttentionReason::Question
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_open_chat_question_needs_attention_until_answered() {
        use crate::chat::event::{ChatEvent, Question, SeqEvent};
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        let at = |seq, event| SeqEvent { seq, at: 0, event };
        let question = ChatEvent::Question {
            request_id: "ask".into(),
            questions: vec![Question {
                id: "0".into(),
                header: None,
                question: "Which color?".into(),
                options: vec![],
                multi_select: false,
            }],
        };
        let apply = async |events| {
            let mut mgr = state.write().await;
            let changes = mgr.chats.host_events(pane, conn, events).unwrap();
            mgr.set_host_status(pane, changes.shown.unwrap().status(AgentCli::Claude), None);
        };
        apply(vec![at(1, ChatEvent::TurnStarted), at(2, question)]).await;
        let (reason, message, _) = runner.observe(&state, &task, 0).await.unwrap();
        assert_eq!(reason, AttentionReason::Blocked);
        assert_eq!(message.as_deref(), Some("Which color?"));

        apply(vec![at(
            3,
            ChatEvent::RequestDone {
                request_id: "ask".into(),
                outcome: Some("answered".into()),
            },
        )])
        .await;
        assert!(runner.observe(&state, &task, 0).await.is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn chat_steps_are_reminded_with_prompts() {
        use crate::chat::event::{ChatEvent, HostCommand, SeqEvent, ServerToHost};
        let need = || Some((AttentionReason::Question, None, None));
        let (mut runner, state, task, _, mut commands, _) = stalled_chat().await;
        assert!(runner.remind(&state, &task, 0, need()).await.is_none());
        assert!(get(&state, task.id).await.steps[0].reminded);
        match commands.try_recv() {
            Ok(ServerToHost::Command {
                command: HostCommand::Prompt { text, .. },
                automated: true,
            }) => assert!(text.contains("is waiting for you"), "{text}"),
            _ => panic!("no prompt"),
        }

        // Someone wrote to it in the chat: not reminded.
        let (mut runner, state, task, pane, mut commands, conn) = stalled_chat().await;
        let message = ChatEvent::UserMessage {
            text: "a draft of mine".into(),
            images: 0,
            queued: false,
            now: false,
            automated: false,
        };
        let event = SeqEvent {
            seq: 1,
            at: 0,
            event: message,
        };
        state
            .read()
            .await
            .chats
            .host_events(pane, conn, vec![event]);
        assert!(runner.remind(&state, &task, 0, need()).await.is_some());
        assert!(commands.try_recv().is_err());

        // What's typed in its terminal is no draft of the chat's.
        let (_, state, _, pane, _, conn) = stalled_chat().await;
        crate::automation::send_keys(&state, pane, "draft", &[] as &[&str], None)
            .await
            .unwrap();
        assert!(crate::automation::refuse_draft(&*state.read().await, pane).is_none());
        state.read().await.chats.detach(pane, conn);
        assert!(crate::automation::refuse_draft(&*state.read().await, pane).is_some());

        // Its host ended: the agent exited.
        let (mut runner, state, task, pane, _, conn) = stalled_chat().await;
        state.write().await.set_host_status(
            pane,
            crate::session::AgentStatus {
                state: AgentState::Working,
                source: Some("chat".into()),
                ..Default::default()
            },
            None,
        );
        runner.observe(&state, &task, 0).await;
        state.read().await.chats.detach(pane, conn);
        assert!(runner.observe(&state, &task, 0).await.is_none());
        state.write().await.end_host(pane);
        let (reason, ..) = runner.observe(&state, &task, 0).await.unwrap();
        assert_eq!(reason, AttentionReason::AgentExited);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn steps_marked_done_get_no_reminder() {
        let need = || Some((AttentionReason::Question, None, None));
        let (mut runner, state, task, pane) = stalled().await;
        let done = || crate::tasks::TaskAction::MarkDone { summary: None };
        crate::tasks::act(&state, task.id, done()).await.unwrap();
        assert!(runner.remind(&state, &task, 0, need()).await.is_none());
        assert!(!screen(&state, pane).await.contains("is waiting for you"));

        // Marked as it's pasted: waits for the Enter, rather than leave it in the input.
        let (mut runner, state, task, pane) = stalled().await;
        let marking = {
            let (state, id) = (state.clone(), task.id);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(150)).await;
                let done = crate::tasks::TaskAction::MarkDone { summary: None };
                crate::tasks::act(&state, id, done).await
            })
        };
        assert!(runner.remind(&state, &task, 0, need()).await.is_none());
        marking.await.unwrap().unwrap();
        let mgr = state.read().await;
        assert_eq!(
            typed(&mgr, pane, Interface::Tui),
            runner.watches[&(task.id, 0)].typed,
            "left in the input"
        );
        let late = crate::tasks::report(&mgr, pane, ReportKind::Done, "Late", None, Some(1));
        assert!(late.is_err());
        assert!(
            mgr.tasks.get(task.id).unwrap().steps[0]
                .report
                .as_ref()
                .unwrap()
                .by_user
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn errored_stops_need_the_user_without_a_reminder() {
        use crate::session::agent::{AgentEvent, AgentReport};
        let (mut runner, state, task, pane) = stalled().await;
        assert_eq!(task.questions(&task.steps[0]), Questions::Decide);
        let report = |event, failure: Option<&str>| AgentReport {
            event,
            session_id: Some("s".into()),
            turn_id: None,
            tool: None,
            process: None,
            ancestors: Vec::new(),
            agent: Some("claude".into()),
            source: Some("hook".into()),
            stop_message: None,
            message: Some("API Error: 529 overloaded".into()),
            failure: failure.map(str::to_owned),
        };
        {
            let mut mgr = state.write().await;
            let now = Instant::now();
            mgr.apply_agent_report(pane, report(AgentEvent::TurnStart, None), now);
            let failed = report(AgentEvent::TurnFinished, Some("overloaded"));
            mgr.apply_agent_report(pane, failed, now);
        }
        let mut events = state.read().await.events().subscribe();
        runner.step(&state, &task).await.unwrap();
        let seen = get(&state, task.id).await;
        let attention = seen.task.attention.clone().unwrap();
        assert_eq!(attention.reason, AttentionReason::AgentError);
        assert_eq!(attention.pane_id, Some(pane));
        let message = attention.message.unwrap();
        assert!(message.contains("overloaded"), "{message}");
        assert!(message.contains("529"), "{message}");
        assert!(!seen.steps[0].reminded);
        assert!(!screen(&state, pane).await.contains("is waiting for you"));
        let notification = std::iter::from_fn(|| events.try_recv().ok())
            .map(|event| serde_json::from_str::<serde_json::Value>(&event).unwrap())
            .find(|event| !matches!(event["type"].as_str(), Some("tasks" | "state")))
            .unwrap();
        assert_eq!(notification["type"], "pane_notification");
        assert_eq!(notification["pane_id"], pane.to_string());
        assert_eq!(notification["level"], "error");
        assert_eq!(
            notification["title"],
            format!("Task {} needs you: Fix it", task_ref(task.id))
        );

        // Working again: the error is past.
        state.write().await.apply_agent_report(
            pane,
            report(AgentEvent::TurnStart, None),
            Instant::now(),
        );
        assert_eq!(state.read().await.agent_failure(pane), None);
        runner.step(&state, &task).await.unwrap();
        assert!(get(&state, task.id).await.attention.is_none());

        // A message quoting the failure isn't repeated.
        {
            let mut mgr = state.write().await;
            let failed = AgentReport {
                message: Some("Error: tests failed.".into()),
                ..report(AgentEvent::TurnFinished, Some("tests failed."))
            };
            mgr.apply_agent_report(pane, failed, Instant::now());
        }
        runner.step(&state, &task).await.unwrap();
        let attention = get(&state, task.id).await.task.attention.unwrap();
        assert_eq!(
            attention.message.as_deref(),
            Some("The agent stopped on an error: tests failed.")
        );

        // Dismissed, the error doesn't come back while the agent stays stopped.
        let dismiss = crate::tasks::TaskAction::Dismiss;
        crate::tasks::act(&state, task.id, dismiss).await.unwrap();
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        assert!(get(&state, task.id).await.attention.is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_chat_whose_agent_cant_start_asks_for_attention_with_the_reason() {
        use crate::chat::event::{ChatEvent, SeqEvent};
        let (mut runner, state, task, pane, _rx, conn) = stalled_chat().await;
        let failed = SeqEvent {
            seq: 1,
            at: now_millis(),
            event: ChatEvent::StartFailed {
                message: "Claude Code 2.1.200 is too old.".into(),
                unsent: Some("Fix it".into()),
                model: None,
                effort: None,
            },
        };
        show_chat(&state, pane, conn, vec![failed]).await;
        let says_why = async |runner: &mut Runner| {
            runner
                .step(&state, &get(&state, task.id).await)
                .await
                .unwrap();
            let attention = get(&state, task.id).await.task.attention.unwrap();
            assert_eq!(attention.reason, AttentionReason::AgentError);
            assert_eq!(attention.pane_id, Some(pane));
            assert_eq!(
                attention.message.as_deref(),
                Some("The agent couldn't start. Claude Code 2.1.200 is too old.")
            );
        };
        // At once, and the same after its host is gone.
        says_why(&mut runner).await;
        {
            let mut mgr = state.write().await;
            assert!(mgr.chats.detach(pane, conn));
            mgr.end_host(pane);
        }
        says_why(&mut runner).await;
        says_why(&mut Runner::default()).await;

        // Tried again, its agent runs the step.
        let conn = {
            let mgr = state.read().await;
            let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
            let chat = mgr.chats.info(pane).unwrap();
            mgr.chats.attach(pane, chat, true, tx).1
        };
        let started = SeqEvent {
            seq: 2,
            at: now_millis(),
            event: ChatEvent::TurnStarted,
        };
        show_chat(&state, pane, conn, vec![started]).await;
        let task = get(&state, task.id).await;
        runner.step(&state, &task).await.unwrap();
        assert!(get(&state, task.id).await.attention.is_none());
    }

    /// Feeds the chat in `pane` a turn that hit a usage limit resetting at
    /// `resets_at`, after `seq - 1` events, and shows its status as the
    /// chat's host would.
    #[cfg(unix)]
    async fn hit_the_limit(state: &AppState, pane: Uuid, conn: u64, seq: u64, resets_at: u64) {
        use crate::chat::event::{ChatEvent, SeqEvent, TurnEnd};
        let events = vec![
            SeqEvent {
                seq,
                at: 0,
                event: ChatEvent::TurnStarted,
            },
            SeqEvent {
                seq: seq + 1,
                at: now_millis(),
                event: ChatEvent::TurnEnded {
                    reason: TurnEnd::UsageLimit,
                    usage: None,
                    message: Some("You've hit your 5-hour limit".into()),
                    resets_at: Some(resets_at),
                },
            },
        ];
        show_chat(state, pane, conn, events).await;
    }

    #[cfg(unix)]
    async fn show_chat(
        state: &AppState,
        pane: Uuid,
        conn: u64,
        events: Vec<crate::chat::event::SeqEvent>,
    ) {
        let mut mgr = state.write().await;
        mgr.chats.host_events(pane, conn, events);
        let (agent, shown) = mgr.chats.shown(pane).unwrap();
        mgr.set_host_status(pane, shown.status(agent), shown.failure);
    }

    #[cfg(unix)]
    fn open_limit_waits(waits: &[crate::tasks::Wait]) -> usize {
        waits
            .iter()
            .filter(|w| w.reason == AttentionReason::UsageLimit && w.until.is_none())
            .count()
    }

    #[cfg(unix)]
    fn switch(task: &Task) -> TaskAction {
        TaskAction::SwitchProvider {
            step: task.steps.len(),
            hold: task.limit_wait.as_ref().unwrap().id,
            agent: agent(AgentCli::Codex),
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn switching_a_held_launch_rechecks_the_limit_and_detaches_the_old_role() {
        let (mut runner, state, task, pane, mut commands, conn) = stalled_chat().await;
        let id = task.id;
        let old = Uuid::new_v4();
        state.read().await.tasks.update(id, |t| {
            t.interface = Interface::Tui;
            t.implementer_pane = Some(old);
            t.steps = vec![
                reported(t.first_step(), ReportKind::Done),
                Step::new(StepKind::SelfReview, Some(0), t.implementer.clone()),
            ];
            t.stages[0].reviewer = None;
        });
        hit_the_limit(&state, pane, conn, 1, now() + 3600).await;
        runner.step(&state, &get(&state, id).await).await.unwrap();
        let held = get(&state, id).await;
        assert!(held.limit_wait.as_ref().unwrap().pause.is_none());
        let hold = held.limit_wait.as_ref().unwrap().id;
        let mut invalid = agent(AgentCli::Opencode);
        invalid.effort = Some("high".into());
        for (step, hold, agent) in [
            (1, hold, agent(AgentCli::Codex)),
            (2, Uuid::new_v4(), agent(AgentCli::Codex)),
            (2, hold, agent(AgentCli::Claude)),
            (2, hold, invalid),
            (
                2,
                hold,
                AgentSpec {
                    model: Some("--resume".into()),
                    ..agent(AgentCli::Codex)
                },
            ),
        ] {
            assert!(
                act(&state, id, TaskAction::SwitchProvider { step, hold, agent })
                    .await
                    .is_err()
            );
            assert_eq!(get(&state, id).await.task, held.task);
        }
        // The source of a launch hold can disappear between runner passes.
        state.read().await.chats.dont_resume(pane, 2).unwrap();
        assert!(act(&state, id, switch(&held)).await.is_err());
        runner.step(&state, &held).await.unwrap_err(); // no worktree
        hit_the_limit(&state, pane, conn, 3, now() + 3600).await;
        runner.step(&state, &get(&state, id).await).await.unwrap();
        let again = get(&state, id).await;
        assert!(act(&state, id, switch(&held)).await.is_err());
        act(&state, id, switch(&again)).await.unwrap();
        // A pass holding the old snapshot can't put back the hold or launch.
        runner.step(&state, &again).await.unwrap();
        let changed = get(&state, id).await;
        assert_eq!(changed.steps[0], held.steps[0]);
        assert_eq!(changed.steps[1].agent, agent(AgentCli::Codex));
        assert!(changed.steps[1].attempts.is_empty());
        assert_eq!(changed.implementer, changed.steps[1].agent);
        assert_eq!(changed.implementer_pane, None);
        assert_eq!(changed.stages, held.stages);
        assert_eq!(changed.interface, Interface::Tui);
        assert_eq!(changed.waits.len(), 2);
        assert_eq!(open_limit_waits(&changed.waits), 0);
        assert!(changed.limit_wait.is_none());
        assert!(commands.try_recv().is_err());
        assert!(state.read().await.chats.paused(pane));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn switching_a_paused_reviewer_preserves_stage_order_and_retires_its_turn() {
        use crate::chat::event::{HostCommand, ServerToHost};
        let (mut runner, state, task, pane, mut commands, conn) = stalled_chat().await;
        let id = task.id;
        state.read().await.tasks.update(id, |t| {
            t.implementer_pane = Some(Uuid::new_v4());
            t.steps
                .insert(0, reported(t.first_step(), ReportKind::Done));
            t.stages.push(t.stages[0].clone());
        });
        hit_the_limit(&state, pane, conn, 1, now() + 3600).await;
        runner.step(&state, &get(&state, id).await).await.unwrap();
        let held = get(&state, id).await;
        let until = held.limit_wait.as_ref().unwrap().until;
        let due = state.read().await.chats.review(until, false).due[0];
        let action = switch(&held);
        let (a, b) = tokio::join!(act(&state, id, action.clone()), act(&state, id, action));
        assert_ne!(a.is_ok(), b.is_ok(), "{a:?}, {b:?}");
        let changed = get(&state, id).await;
        let step = &changed.steps[1];
        assert_eq!(step.kind, StepKind::Review);
        assert_eq!(step.stage, Some(0));
        assert_eq!(changed.steps[0], held.steps[0]);
        assert_eq!(changed.stages[1], held.stages[1]);
        assert_eq!(changed.stages[0].reviewer.as_ref(), Some(&step.agent));
        assert_eq!(changed.implementer_pane, held.implementer_pane);
        assert_eq!(changed.implementer, held.implementer);
        let findings = reported(step.clone(), ReportKind::Findings);
        let fix = next_step(&changed, &findings).unwrap();
        assert_eq!(fix.kind, StepKind::Fix);
        assert_eq!(fix.agent, held.implementer);
        assert_eq!(step.attempts[0].pane_id, Some(pane));
        assert_eq!(step.attempts[0].agent.as_ref(), Some(&held.steps[1].agent));
        assert!(step.restarted && !step.launched && step.chat.is_none() && step.pane_id.is_none());
        assert_eq!(open_limit_waits(&step.waits), 0);
        assert_eq!(step.waits.len(), 1);
        assert!(matches!(
            commands.try_recv(),
            Ok(ServerToHost::Command {
                command: HostCommand::Stop,
                ..
            })
        ));
        let mgr = state.read().await;
        assert!(mgr.chats.stopped_on_limit(pane));
        assert!(!mgr.chats.deliver(&due, until).unwrap());
        assert!(mgr.chats.resume_now(pane, due.seq, until).is_err());
        assert!(report(&mgr, pane, ReportKind::Done, "late", None, Some(2)).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn switching_a_held_revision_replaces_the_planner_that_implements() {
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        let id = task.id;
        state.read().await.tasks.update(id, |t| {
            t.planner_implements = true;
            t.implementer_pane = Some(pane);
            t.planner_pane = Some(pane);
            t.plan = Some(PlanStage {
                planner: agent(AgentCli::Claude),
                review: Some(PlanReview {
                    reviewer: agent(AgentCli::Grok),
                    reviser: Reviser::Planner,
                }),
            });
            let mut plan = reported(t.steps.pop().unwrap(), ReportKind::Done);
            plan.kind = StepKind::Plan;
            plan.stage = None;
            t.steps = vec![
                plan,
                reported(
                    Step::new(StepKind::PlanReview, None, agent(AgentCli::Grok)),
                    ReportKind::Findings,
                ),
                Step::new(StepKind::Revise, None, agent(AgentCli::Claude)),
            ];
        });
        hit_the_limit(&state, pane, conn, 1, now() + 3600).await;
        runner.step(&state, &get(&state, id).await).await.unwrap();
        let held = get(&state, id).await;
        assert_eq!(held.limit_wait.as_ref().unwrap().step, None);
        act(&state, id, switch(&held)).await.unwrap();
        let changed = get(&state, id).await;
        assert_eq!(changed.steps[..2], held.steps[..2]);
        assert_eq!(changed.planner_pane, None);
        assert_eq!(changed.implementer_pane, None);
        assert_eq!(
            changed.plan.as_ref().unwrap().planner,
            agent(AgentCli::Codex)
        );
        assert_eq!(
            next_step(&changed, &changed.steps[2]).unwrap().agent,
            agent(AgentCli::Codex)
        );
        assert!(changed.planner_implements);
        assert!(state.read().await.chats.stopped_on_limit(pane));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn switching_loses_to_a_resume_or_report_and_leaves_borrowed_chats_alone() {
        for case in [
            "automatic",
            "manual",
            "hostless",
            "prompt",
            "draft",
            "borrowed",
            "reported",
            "finished",
            "new turn",
        ] {
            let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
            hit_the_limit(&state, pane, conn, 1, now() + 3600).await;
            runner.step(&state, &task).await.unwrap();
            let held = get(&state, task.id).await;
            let until = held.limit_wait.as_ref().unwrap().until;
            let mgr = state.read().await;
            match case {
                "automatic" => {
                    let due = mgr.chats.review(until, false).due[0];
                    assert!(mgr.chats.deliver(&due, until).unwrap());
                }
                "manual" => {
                    mgr.chats.resume_now(pane, 2, now()).unwrap();
                }
                "hostless" => {
                    mgr.chats.detach(pane, conn);
                    let due = mgr.chats.review(until, false).due[0];
                    assert!(mgr.chats.begin_launch(&due, until));
                }
                "prompt" => mgr
                    .chats
                    .send(
                        pane,
                        crate::chat::event::HostCommand::prompt("continue"),
                        false,
                    )
                    .unwrap(),
                "borrowed" => {
                    mgr.tasks
                        .set_workspace(task.id, |ws| ws.shell_pane = Some(pane));
                }
                "draft" => mgr
                    .find_pane(pane)
                    .unwrap()
                    .pty
                    .input_tx
                    .note_typed(b"draft"),
                "reported" => {
                    report(&mgr, pane, ReportKind::Done, "done", None, Some(1)).unwrap();
                }
                "finished" => {
                    mgr.tasks.update(task.id, |t| t.phase = Phase::Canceled);
                }
                _ => {}
            }
            drop(mgr);
            if case == "new turn" {
                hit_the_limit(
                    &state,
                    pane,
                    conn,
                    3,
                    until - crate::chat::store::resume_delay(),
                )
                .await;
            }
            let before = get(&state, task.id).await;
            assert!(act(&state, task.id, switch(&held)).await.is_err(), "{case}");
            assert_eq!(get(&state, task.id).await.task, before.task, "{case}");
            if case != "prompt" {
                assert!(state.read().await.chats.paused(pane), "{case}");
            }
        }
    }

    /// A chat's time comes without the task's runner, so it asks too.
    #[cfg(unix)]
    #[tokio::test]
    async fn chats_of_held_or_misplaced_tasks_resume_only_when_asked() {
        use crate::chat::event::{ChatEvent, HostCommand, SeqEvent, ServerToHost, TurnEnd};
        let (_runner, state, task, pane, mut commands, conn) = stalled_chat().await;
        let (parent, _, _) = repository().await;
        let (repo, worktree) = (parent.join("repo"), parent.join("worktree"));
        state.read().await.tasks.set_workspace(task.id, |ws| {
            ws.repo_root = Some(repo.to_str().unwrap().into());
            ws.worktree = Some(worktree.to_str().unwrap().into());
        });
        // Reset long ago, but after the turn.
        let limited = async |seq| {
            let turn = [
                ChatEvent::TurnStarted,
                ChatEvent::TurnEnded {
                    reason: TurnEnd::UsageLimit,
                    usage: None,
                    message: None,
                    resets_at: Some(2000),
                },
            ];
            let events = (seq..).zip(turn);
            let events = events.map(|(seq, event)| SeqEvent {
                seq,
                at: 1_000_000,
                event,
            });
            show_chat(&state, pane, conn, events.collect()).await;
        };
        limited(1).await;
        while commands.try_recv().is_ok() {}
        let mut prompted = async || {
            crate::chat::resume::pass(&state).await;
            std::iter::from_fn(|| commands.try_recv().ok()).any(|message| {
                matches!(
                    message,
                    ServerToHost::Command {
                        command: HostCommand::Prompt { .. },
                        ..
                    }
                )
            })
        };
        // The worktree is there, but what it's a worktree of isn't.
        std::fs::rename(&repo, parent.join("away")).unwrap();
        assert!(worktree.join(".git").is_file());
        assert!(!prompted().await);
        std::fs::rename(parent.join("away"), &repo).unwrap();
        let hold = async |reason: Option<AttentionReason>| {
            state.read().await.tasks.update(task.id, |task| {
                task.attention = reason.map(|reason| Attention {
                    reason,
                    message: None,
                    pane_id: None,
                    since: 0,
                });
            });
        };
        hold(Some(AttentionReason::Missing)).await;
        assert!(!prompted().await);
        hold(None).await;
        assert!(prompted().await);
        // The user's own resume goes ahead.
        limited(3).await;
        hold(Some(AttentionReason::Missing)).await;
        assert!(!prompted().await);
        let resumed = state.read().await.chats.resume_now(pane, 4, now());
        assert!(resumed.unwrap().is_none());
        assert!(prompted().await);
    }

    /// As its attention suggests, also if the repository never comes back.
    #[tokio::test]
    async fn a_task_without_its_repository_can_be_canceled_and_deleted() {
        let (parent, state, id) = repository().await;
        std::fs::rename(parent.join("repo"), parent.join("away")).unwrap();
        check_places(&state).await;
        let reason = get(&state, id).await.attention.as_ref().map(|a| a.reason);
        assert_eq!(reason, Some(AttentionReason::Missing));
        for action in [
            TaskAction::Cancel {
                keep_workspace: false,
            },
            TaskAction::CleanUp {
                keep_branch: false,
                programs: None,
            },
            TaskAction::Delete,
        ] {
            let what = format!("{action:?}");
            act(&state, id, action).await.expect(&what);
        }
        // What may have held work stays.
        assert!(parent.join("worktree").is_dir());
    }

    /// What held a task before a restore still does once its place is back.
    #[tokio::test]
    async fn a_missing_place_replaces_no_other_hold() {
        let (parent, state, id) = repository().await;
        let (repo, worktree) = (parent.join("repo"), parent.join("worktree"));
        let away = parent.join("away");
        for held in [AttentionReason::Error, AttentionReason::PrClosed] {
            state.read().await.tasks.update(id, |task| {
                task.phase = Phase::Ready;
                task.attention = Some(Attention {
                    reason: held,
                    message: Some("why".into()),
                    pane_id: None,
                    since: 0,
                });
            });
            let before = get(&state, id).await.attention.clone();
            std::fs::rename(&repo, &away).unwrap();
            check_places(&state).await;
            assert_eq!(get(&state, id).await.attention, before);
            std::fs::rename(&away, &repo).unwrap();
            check_places(&state).await;
            assert_eq!(get(&state, id).await.attention, before);

            // Nor does its retry skip the worktree, without which it'd merge.
            std::fs::rename(&worktree, &away).unwrap();
            for _ in 0..2 {
                let error = act(&state, id, TaskAction::Retry).await.unwrap_err();
                assert!(error.contains("worktree"), "{error}");
                let attention = get(&state, id).await.attention.clone().unwrap();
                assert_eq!(attention.reason, AttentionReason::Missing);
            }
            std::fs::rename(&away, &worktree).unwrap();
            act(&state, id, TaskAction::Retry).await.unwrap();
            assert_eq!(get(&state, id).await.attention, None);
        }
        // One that only its place held goes on by itself once it's back.
        std::fs::rename(&worktree, &away).unwrap();
        check_places(&state).await;
        let reason = get(&state, id).await.attention.as_ref().map(|a| a.reason);
        assert_eq!(reason, Some(AttentionReason::Missing));
        std::fs::rename(&away, &worktree).unwrap();
        check_places(&state).await;
        assert_eq!(get(&state, id).await.attention, None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn steps_wait_out_usage_limits_without_the_user() {
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        let resets_at = now() + 3600;
        hit_the_limit(&state, pane, conn, 1, resets_at).await;
        let mut events = state.read().await.events().subscribe();
        runner.step(&state, &task).await.unwrap();
        let seen = get(&state, task.id).await;
        assert!(seen.attention.is_none(), "{:?}", seen.attention);
        let wait = seen.limit_wait.clone().unwrap();
        assert_eq!(wait.agent, AgentCli::Claude);
        assert_eq!(wait.step, Some(0));
        assert_eq!(wait.until, resets_at + crate::chat::store::resume_delay());
        assert_eq!(open_limit_waits(&seen.steps[0].waits), 1);
        assert!(seen.waits.is_empty());
        assert!(!seen.steps[0].reminded);
        let notified = std::iter::from_fn(|| events.try_recv().ok())
            .map(|event| serde_json::from_str::<serde_json::Value>(&event).unwrap())
            .any(|event| !matches!(event["type"].as_str(), Some("tasks" | "state")));
        assert!(!notified, "a paused step notified");
        // Again: the same wait.
        runner.step(&state, &seen).await.unwrap();
        assert_eq!(get(&state, task.id).await.steps[0].waits.len(), 1);

        // The resume starts a turn: the wait ends.
        let started = crate::chat::event::SeqEvent {
            seq: 3,
            at: 0,
            event: crate::chat::event::ChatEvent::TurnStarted,
        };
        show_chat(&state, pane, conn, vec![started]).await;
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        let seen = get(&state, task.id).await;
        assert!(seen.limit_wait.is_none() && seen.attention.is_none());
        assert_eq!(seen.steps[0].waits.len(), 1);
        assert_eq!(open_limit_waits(&seen.steps[0].waits), 0);

        // An agent too old to resume needs the user, though the pause stays.
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        hit_the_limit(&state, pane, conn, 1, resets_at).await;
        let failed = crate::chat::event::SeqEvent {
            seq: 3,
            at: 0,
            event: crate::chat::event::ChatEvent::StartFailed {
                message: "Too old.".into(),
                unsent: None,
                model: None,
                effort: None,
            },
        };
        show_chat(&state, pane, conn, vec![failed]).await;
        state.read().await.chats.detach(pane, conn);
        runner.step(&state, &task).await.unwrap();
        let seen = get(&state, task.id).await;
        let asks = |task: &Placed| {
            let attention = task.attention.as_ref().unwrap();
            assert_eq!(attention.reason, AttentionReason::AgentError);
            let message = attention.message.as_deref();
            assert_eq!(message, Some("The agent couldn't start. Too old."));
            assert!(task.limit_wait.is_some());
        };
        asks(&seen);
        // Still, while it's tried again, until it starts.
        let conn = {
            let mgr = state.read().await;
            let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
            let chat = mgr.chats.info(pane).unwrap();
            mgr.chats.attach(pane, chat, true, tx).1
        };
        runner.step(&state, &seen).await.unwrap();
        asks(&get(&state, task.id).await);
        let started = crate::chat::event::SeqEvent {
            seq: 4,
            at: 0,
            event: crate::chat::event::ChatEvent::TurnStarted,
        };
        show_chat(&state, pane, conn, vec![started]).await;
        let seen = get(&state, task.id).await;
        runner.step(&state, &seen).await.unwrap();
        let seen = get(&state, task.id).await;
        assert!(seen.limit_wait.is_none() && seen.attention.is_none());

        // With resuming off, the limit is the agent error it was.
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        state.read().await.chats.set_resume_after_limit(false);
        hit_the_limit(&state, pane, conn, 1, now() + 3600).await;
        runner.step(&state, &task).await.unwrap();
        let seen = get(&state, task.id).await;
        assert!(seen.limit_wait.is_none());
        assert_eq!(
            seen.attention.as_ref().map(|a| a.reason),
            Some(AttentionReason::AgentError)
        );

        // Don't resume: the user's again.
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        hit_the_limit(&state, pane, conn, 1, now() + 3600).await;
        runner.step(&state, &task).await.unwrap();
        state.read().await.chats.dont_resume(pane, 2).unwrap();
        runner
            .step(&state, &get(&state, task.id).await)
            .await
            .unwrap();
        let seen = get(&state, task.id).await;
        assert!(seen.limit_wait.is_none());
        assert_eq!(
            seen.attention.as_ref().map(|a| a.reason),
            Some(AttentionReason::AgentError)
        );
        assert_eq!(open_limit_waits(&seen.steps[0].waits), 0);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn launches_wait_for_a_usage_limit_to_reset() {
        let (mut runner, state, task, pane, _commands, conn) = stalled_chat().await;
        let next = |cli: AgentCli, kind: StepKind| {
            let id = task.id;
            let state = state.clone();
            async move {
                state.read().await.tasks.update(id, |t| {
                    let mut step = Step::new(kind, None, agent(cli));
                    step.stage = (kind == StepKind::Fix).then_some(0);
                    t.steps = vec![step];
                });
                get(&state, id).await
            }
        };

        // A chat of the CLI paused on its limit holds new agents of it.
        let resets_at = now() + 3600;
        hit_the_limit(&state, pane, conn, 1, resets_at).await;
        let until = resets_at + crate::chat::store::resume_delay();
        let held = next(AgentCli::Claude, StepKind::Implement).await;
        runner.step(&state, &held).await.unwrap();
        let seen = get(&state, task.id).await;
        assert!(!seen.steps[0].launched && seen.attention.is_none());
        let wait = seen.limit_wait.clone().unwrap();
        assert_eq!(
            (wait.agent, wait.step, wait.until),
            (AgentCli::Claude, None, until)
        );
        assert_eq!(open_limit_waits(&seen.waits), 1);
        let mut other_owner = held.task.clone();
        other_owner.owner = Some(Uuid::new_v4());
        assert!(limit_wait(&*state.read().await, &other_owner, 0).is_none());
        // Not another CLI's.
        let other = next(AgentCli::Codex, StepKind::Implement).await;
        assert!(limit_wait(&*state.read().await, &other, 0).is_none());

        // A follow-up to the paused agent waits for its resume, whatever
        // the step's CLI.
        state
            .read()
            .await
            .tasks
            .update(task.id, |t| t.implementer_pane = Some(pane));
        let fix = next(AgentCli::Codex, StepKind::Fix).await;
        assert!(fix.follows_up(&fix.steps[0]));
        let wait = limit_wait(&*state.read().await, &fix, 0).unwrap();
        assert_eq!(
            (wait.agent, wait.step, wait.until),
            (AgentCli::Claude, None, until)
        );

        // Plan limits read at 100% hold launches until their reset.
        let plan_reset = now() + 600;
        for cli in [AgentCli::Grok, AgentCli::Copilot] {
            let limits = crate::agent_limits::AgentLimits {
                cli,
                agent: cli.program().into(),
                plan: None,
                updated_at: 0.0,
                limits: vec![crate::agent_limits::AgentLimit {
                    r#type: crate::agent_limits::LimitType::Other,
                    label: "Session".into(),
                    percent: 100.0,
                    allows_overage: false,
                    resets_at: Some(plan_reset as f64),
                    severity: crate::agent_limits::LimitSeverity::Critical,
                }],
                refreshing: false,
            };
            crate::agent_limits::set_last_read(cli, Some(limits.clone()));
            let task = next(cli, StepKind::Implement).await;
            let wait = limit_wait(&*state.read().await, &task, 0).unwrap();
            assert_eq!(
                (wait.agent, wait.until),
                (cli, plan_reset + crate::chat::store::resume_delay())
            );
            // An owner without a home shares the server's logins, and so its limits.
            let mut owned = task.task.clone();
            owned.owner = Some(Uuid::new_v4());
            let shared = limit_wait(&*state.read().await, &owned, 0);
            assert_eq!(shared.map(|wait| wait.until), Some(wait.until));
            // Not once it reset.
            let mut reset = limits;
            reset.limits[0].resets_at = Some((now() - 1) as f64);
            crate::agent_limits::set_last_read(cli, Some(reset));
            assert!(limit_wait(&*state.read().await, &task, 0).is_none());
            crate::agent_limits::set_last_read(cli, None);
        }
        // The pause ends: the held launch goes ahead, its wait closed.
        let held = next(AgentCli::Claude, StepKind::Implement).await;
        runner.step(&state, &held).await.unwrap();
        assert!(get(&state, task.id).await.limit_wait.is_some());
        let started = crate::chat::event::SeqEvent {
            seq: 3,
            at: 0,
            event: crate::chat::event::ChatEvent::TurnStarted,
        };
        show_chat(&state, pane, conn, vec![started]).await;
        assert!(limit_wait(&*state.read().await, &held, 0).is_none());
        // It launches (and fails here, without a worktree).
        let _ = runner.step(&state, &get(&state, task.id).await).await;
        let seen = get(&state, task.id).await;
        assert!(seen.limit_wait.is_none());
        assert_eq!(open_limit_waits(&seen.waits), 0);
        assert!(seen.waits.iter().all(|w| w.until.is_some()));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn attention_notifies_about_its_pane() {
        let (_, state, task, pane) = stalled().await;
        let mut events = state.read().await.events().subscribe();
        let mut next = || {
            std::iter::from_fn(|| events.try_recv().ok())
                .map(|event| serde_json::from_str::<serde_json::Value>(&event).unwrap())
                .find(|event| !matches!(event["type"].as_str(), Some("tasks" | "state")))
                .unwrap()
        };
        let asks = (
            AttentionReason::Question,
            Some("Which one?".into()),
            Some(pane),
        );
        attend(&state, &task, Some(asks)).await;
        let event = next();
        assert_eq!(event["type"], "pane_notification");
        assert_eq!(event["pane_id"], pane.to_string());
        assert_eq!(event["level"], "attention");
        assert_eq!(event["body"], "Which one?");
        assert_eq!(event["literal_body"], false);
        // A click shows the task.
        assert_eq!(event["task_id"], task.id);
        assert!(event["title"]
            .as_str()
            .unwrap()
            .contains("needs you: Fix it"));
        // Marked unread, as an agent's own alert would be.
        let unread = state.read().await.find_pane(pane).unwrap().unread.clone();
        assert_eq!(unread.unwrap().body.as_deref(), Some("Which one?"));

        let command = "echo `pwd`";
        let blocked = (AttentionReason::Blocked, Some(command.into()), Some(pane));
        attend(&state, &task, Some(blocked)).await;
        let event = next();
        assert_eq!(event["event"], "TaskAttention");
        assert_eq!(event["body"], command);
        assert_eq!(event["literal_body"], true);

        let checks = (
            AttentionReason::ChecksFailed,
            Some("CI failed".into()),
            None,
        );
        attend(&state, &task, Some(checks)).await;
        let event = next();
        assert_eq!(event["type"], "notification");
        assert_eq!(event["level"], "attention");
        assert_eq!(event["body"], "CI failed");
        assert_eq!(event["task_id"], task.id);
    }

    /// Notifications the runner sent since the last call.
    fn notifications(events: &mut broadcast::Receiver<String>) -> Vec<serde_json::Value> {
        std::iter::from_fn(|| events.try_recv().ok())
            .map(|event| serde_json::from_str::<serde_json::Value>(&event).unwrap())
            .filter(|event| event["type"] == "notification")
            .collect()
    }

    #[tokio::test]
    async fn ready_to_merge_notifies_once_per_head() {
        let dir = crate::epics::Scratch::new();
        let mgr = crate::tasks::tests::loaded_from(&dir);
        let id = crate::tasks::create(&mgr, crate::tasks::tests::spec()).unwrap();
        let ready = crate::tasks::tests::ready(Some(ChecksState::Passed));
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Ready;
            task.outcome = Outcome::default();
            task.steps = ready.steps.clone();
            task.pr = ready.pr.clone();
            task.check_rounds = ready.check_rounds.clone();
        });
        let title = mgr.tasks.get(id).unwrap().title;
        let mut events = mgr.events().subscribe();
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let ready = Announcing::Ready;
        let at = |head: &'static str| {
            move |task: &mut Task| {
                task.pr.as_mut().unwrap().head = Some(head.into());
                task.check_rounds[0].head = Some(head.into());
            }
        };

        // Only from a poll: the pass's announcement before cleanup is for merges.
        announce(&state, id, Announcing::Merged).await;
        assert!(notifications(&mut events).is_empty());
        announce(&state, id, ready).await;
        let sent = notifications(&mut events);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["level"], "attention");
        assert_eq!(sent[0]["neutral"], true);
        assert_eq!(sent[0]["task_id"], id);
        assert_eq!(
            sent[0]["title"],
            format!("Task {} is ready to merge: {title}", task_ref(id))
        );
        announce(&state, id, ready).await;
        assert!(notifications(&mut events).is_empty());

        // Checks run again on a new head: once they pass, it notifies again.
        {
            let tasks = &state.read().await.tasks;
            tasks.update(id, |task| {
                task.pr.as_mut().unwrap().head = Some("def".into());
            });
        }
        announce(&state, id, ready).await;
        assert!(notifications(&mut events).is_empty());
        state.read().await.tasks.update(id, at("def"));
        announce(&state, id, ready).await;
        assert_eq!(notifications(&mut events).len(), 1);

        // Back at a head it announced, also after a restart: saved in oodi.db.
        let again = crate::tasks::tests::loaded_from(&dir);
        again.tasks.update(id, at("abc"));
        let mut events = again.events().subscribe();
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(again));
        announce(&state, id, ready).await;
        state.read().await.tasks.update(id, at("def"));
        announce(&state, id, ready).await;
        assert!(notifications(&mut events).is_empty());
        assert_eq!(get(&state, id).await.ready_notified, ["abc", "def"]);

        // Auto merge, or a merge the forge accepted, doesn't wait on the user.
        let at_ghi = |f: fn(&mut Task)| {
            let state = state.clone();
            async move {
                state.read().await.tasks.update(id, at("ghi"));
                state.read().await.tasks.update(id, f);
            }
        };
        at_ghi(|task| task.outcome = Outcome::AUTO).await;
        announce(&state, id, ready).await;
        at_ghi(|task| {
            task.outcome = Outcome::default();
            task.merge_requested_at = Some(now());
        })
        .await;
        announce(&state, id, ready).await;
        at_ghi(|task| {
            task.merge_requested_at = None;
            task.pr.as_mut().unwrap().auto_merge = true;
        })
        .await;
        announce(&state, id, ready).await;
        assert!(notifications(&mut events).is_empty());
        // A queue that dropped it, such as for conflicts, leaves only
        // `merge_armed`: the user merges again.
        at_ghi(|task| {
            task.merge_armed = true;
            task.pr.as_mut().unwrap().auto_merge = false;
        })
        .await;
        announce(&state, id, ready).await;
        assert_eq!(notifications(&mut events).len(), 1);
    }

    #[tokio::test]
    async fn merged_notifies_once() {
        let mgr = crate::tasks::tests::manager();
        let id = crate::tasks::create(&mgr, crate::tasks::tests::spec()).unwrap();
        let ready = crate::tasks::tests::ready(Some(ChecksState::Passed));
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Merged;
            task.outcome = Outcome::AUTO;
            task.pr = ready.pr.clone();
            task.pr.as_mut().unwrap().status = PrStatus::Merged;
        });
        let title = mgr.tasks.get(id).unwrap().title;
        let mut events = mgr.events().subscribe();
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));

        announce(&state, id, Announcing::Merged).await;
        let sent = notifications(&mut events);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["level"], "success");
        assert_eq!(sent[0]["task_id"], id);
        assert_eq!(
            sent[0]["title"],
            format!("Task {} merged: {title}", task_ref(id))
        );
        assert!(get(&state, id).await.merged_notified);
        announce(&state, id, Announcing::Merged).await;
        assert!(notifications(&mut events).is_empty());
        // Nor once cleaned up.
        state
            .read()
            .await
            .tasks
            .update(id, |task| task.phase = Phase::Done);
        announce(&state, id, Announcing::Merged).await;
        assert!(notifications(&mut events).is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancel_before_attention_marks_no_pane() {
        let (_, state, task, pane) = stalled().await;
        let mgr = state.read().await;
        let mut events = mgr.events().subscribe();
        let need = Some((AttentionReason::Blocked, None, Some(pane)));
        let mut notifying = std::pin::pin!(attend(&state, &task, need));
        assert!(futures_util::poll!(&mut notifying).is_pending());
        mgr.tasks.update(task.id, |t| {
            t.phase = Phase::Canceled;
            t.attention = None;
        });
        drop(mgr);
        notifying.await;

        assert!(state.read().await.find_pane(pane).unwrap().unread.is_none());
        while let Ok(event) = events.try_recv() {
            let event: serde_json::Value = serde_json::from_str(&event).unwrap();
            assert_eq!(event["type"], "tasks");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_relaunched_step_ignores_the_previous_agents_attention() {
        let (_, state, task, pane) = stalled().await;
        let mgr = state.read().await;
        let need = Some((AttentionReason::Blocked, None, Some(pane)));
        let mut notifying = std::pin::pin!(attend(&state, &task, need));
        assert!(futures_util::poll!(&mut notifying).is_pending());
        mgr.tasks
            .update(task.id, |t| t.steps[0].pane_id = Some(Uuid::new_v4()));
        drop(mgr);
        notifying.await;
        assert!(get(&state, task.id).await.attention.is_none());
        assert!(state.read().await.find_pane(pane).unwrap().unread.is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn shutdown_and_first_step_launch_save_matching_panes() {
        for launched in [true, false] {
            let dir = crate::epics::Scratch::new();
            let path = dir.join("state.json");
            let load = || crate::tasks::tests::capturing_launches(&dir);
            let mut mgr = load();
            let session = mgr.create_session(None).await;
            let window = &mgr.sessions[0].windows[0];
            let id = create(&mgr, crate::tasks::tests::spec()).unwrap();
            mgr.tasks.set_workspace(id, |w| {
                w.session_id = Some(session);
                w.window_id = Some(window.id);
                w.shell_pane = Some(window.panes[0].id);
                w.worktree = Some(dir.display().to_string());
            });
            mgr.tasks.update(id, |t| {
                t.phase = Phase::Running;
                t.steps = vec![t.first_step()];
            });
            let task = get_sync(&mgr, id);
            let state = Arc::new(tokio::sync::RwLock::new(mgr));
            if launched {
                launch(&state, &task, 0).await.unwrap();
            }
            crate::save_on_shutdown(&state, &path, &tokio::sync::Mutex::new(())).await;
            if !launched {
                launch(&state, &task, 0).await.unwrap();
            }

            let mut mgr = load();
            mgr.restore_from_snapshots(crate::persistence::load(&path).unwrap());
            let saved = get_sync(&mgr, id);
            let step = &saved.steps[0];
            assert_eq!(step.launched, launched);
            assert_eq!(step.pane_id.is_some(), launched);
            assert_eq!(saved.implementer_pane, step.pane_id);
            let count = 1 + usize::from(launched);
            assert_eq!(mgr.sessions[0].windows[0].panes.len(), count);
            assert_eq!(state.read().await.sessions[0].windows[0].panes.len(), count);
            if let Some(pane) = step.pane_id {
                assert!(mgr.find_pane(pane).is_some());
            }

            let restarted = Arc::new(tokio::sync::RwLock::new(mgr));
            resume_interrupted(&restarted).await;
            let task = get(&restarted, id).await;
            assert!(!task.steps[0].launched);
            assert_eq!(task.steps[0].attempts.len(), usize::from(launched));
            Runner::default().step(&restarted, &task).await.unwrap();
            let mgr = restarted.read().await;
            let task = get_sync(&mgr, id);
            assert!(task.attention.is_none());
            assert!(task.steps[0].launched);
            assert!(mgr.find_pane(task.steps[0].pane_id.unwrap()).is_some());
            assert_eq!(mgr.sessions[0].windows[0].panes.len(), 2);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn shutdown_while_a_follow_up_waits_to_submit() {
        let dir = crate::epics::Scratch::new();
        let (_, state, task, pane, commands, _) = stalled_chat().await;
        let mut mgr = state.write().await;
        mgr.set_host_status(
            pane,
            crate::session::AgentStatus {
                state: AgentState::Idle,
                source: Some("chat".into()),
                ..Default::default()
            },
            None,
        );
        mgr.tasks
            .set_workspace(task.id, |w| w.worktree = Some(dir.display().to_string()));
        mgr.tasks.update(task.id, |task| {
            task.implementer_pane = Some(pane);
            let step = &mut task.steps[0];
            step.kind = StepKind::SelfReview;
            step.pane_id = None;
            step.launched = false;
        });
        let task = get_sync(&mgr, task.id);
        let prompt = mgr.find_pane(pane).unwrap().prompt.clone();
        drop(mgr);
        let held = prompt.submit.lock().await;
        let mut launching = std::pin::pin!(launch(&state, &task, 0));
        assert!(futures_util::poll!(&mut launching).is_pending());
        crate::save_on_shutdown(
            &state,
            &dir.join("state.json"),
            &tokio::sync::Mutex::new(()),
        )
        .await;
        drop(held);
        launching.await.unwrap();
        let after = get(&state, task.id).await;
        assert!(commands.is_empty());
        assert!(!after.steps[0].launched);
        assert!(after.attention.is_none());
        assert_eq!(after.implementer_pane, Some(pane));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn follow_ups_wait_for_drafts() {
        let (mut runner, state, task, pane) = stalled().await;
        state
            .read()
            .await
            .tasks
            .set_workspace(task.id, |w| w.worktree = Some("/".into()));
        state.read().await.tasks.update(task.id, |task| {
            task.implementer_pane = Some(pane);
            let step = &mut task.steps[0];
            step.kind = StepKind::SelfReview;
            step.pane_id = None;
            step.launched = false;
        });
        let task = get(&state, task.id).await;
        let type_keys = async |text: &str, keys: &[&str]| {
            crate::automation::send_keys(&state, pane, text, keys, None)
                .await
                .unwrap();
        };
        type_keys("draft", &[]).await;
        runner.step(&state, &task).await.unwrap();
        let seen = get(&state, task.id).await;
        let attention = seen.task.attention.clone().unwrap();
        assert_eq!(attention.reason, AttentionReason::Blocked);
        assert!(attention.message.unwrap().contains("unsent draft"));
        assert!(!seen.steps[0].launched);
        assert!(!screen(&state, pane).await.contains("review the work"));
        // The user's own reminder would submit it, too.
        state
            .read()
            .await
            .tasks
            .update(task.id, |task| task.steps[0].pane_id = Some(pane));
        let nudge = crate::tasks::TaskAction::Nudge;
        assert!(crate::tasks::act(&state, task.id, nudge).await.is_err());

        type_keys("", &["C-u"]).await;
        runner.step(&state, &task).await.unwrap();
        assert!(get(&state, task.id).await.steps[0].launched);
        assert!(screen(&state, pane).await.contains("review the work"));

        // A dialog takes what's typed while it's up.
        set_state(&state, pane, AgentState::Blocked).await;
        let task = get(&state, task.id).await;
        runner.step(&state, &task).await.unwrap();
        type_keys("1", &[]).await;
        let draft = async || {
            let mgr = state.read().await;
            mgr.find_pane(pane).unwrap().pty.input_tx.draft()
        };
        assert!(draft().await);
        set_state(&state, pane, AgentState::Working).await;
        runner.step(&state, &task).await.unwrap();
        assert!(!draft().await);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn restarting_a_chat_follow_up_stops_the_old_chat() {
        use crate::chat::event::{HostCommand, ServerToHost};
        let (_, state, task, pane, mut commands, _) = stalled_chat().await;
        // The follow-up never reached the implementer.
        state.read().await.tasks.update(task.id, |task| {
            task.implementer_pane = Some(pane);
            task.steps[0].kind = StepKind::SelfReview;
            task.steps[0].pane_id = None;
            task.steps[0].launched = false;
        });
        crate::tasks::act(&state, task.id, crate::tasks::TaskAction::RestartStep)
            .await
            .unwrap();
        assert!(matches!(
            commands.try_recv(),
            Ok(ServerToHost::Command {
                command: HostCommand::Stop,
                ..
            })
        ));
        assert_eq!(get(&state, task.id).await.implementer_pane, None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn restarts_wait_for_a_reminder_being_submitted() {
        let (mut runner, state, task, pane) = stalled().await;
        state.read().await.tasks.update(task.id, |task| {
            task.implementer_questions = Questions::Decide;
            task.implementer_pane = Some(pane);
            task.steps[0].kind = StepKind::SelfReview;
        });
        let task = get(&state, task.id).await;
        let restarting = {
            let (state, id) = (state.clone(), task.id);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(150)).await;
                crate::tasks::act(&state, id, crate::tasks::TaskAction::RestartStep).await
            })
        };
        let need = Some((AttentionReason::Question, None, None));
        assert!(runner.remind(&state, &task, 0, need).await.is_none());
        restarting.await.unwrap().unwrap();
        let mgr = state.read().await;
        assert_eq!(
            typed(&mgr, pane, Interface::Tui),
            runner.watches[&(task.id, 0)].typed,
            "left in the input"
        );
        let step = &mgr.tasks.get(task.id).unwrap().steps[0];
        assert!(step.restarted && !step.launched && !step.reminded);
    }

    /// A repository on `main` with a worktree on `task-1`, whose task has
    /// reported its implementation. The window's shell is elsewhere.
    async fn repository() -> (crate::epics::Scratch, AppState, TaskId) {
        let parent = crate::epics::Scratch::new();
        let (repo, worktree) = (parent.join("repo"), parent.join("worktree"));
        std::fs::create_dir(&repo).unwrap();
        let path = worktree.to_str().unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.name", "t"],
            &["config", "user.email", "t@t"],
            &["commit", "-q", "--allow-empty", "-m", "a"],
            &["worktree", "add", "-q", "-b", "task-1", path],
            // Free for the worktree to check out.
            &["checkout", "-q", "--detach"],
        ] {
            git::git(&repo, args).await.unwrap();
        }
        let mut mgr = super::super::tests::manager();
        mgr.create_session(Some("other".into())).await;
        let session = mgr.create_session(Some("repo".into())).await;
        let window = &mgr
            .sessions
            .iter()
            .find(|s| s.id == session)
            .unwrap()
            .windows[0];
        let (window_id, shell) = (window.id, window.panes[0].id);
        let id = create(&mgr, super::super::tests::spec()).unwrap();
        mgr.tasks.set_workspace(id, |w| {
            w.repo_root = Some(repo.to_str().unwrap().into());
            w.worktree = Some(path.into());
            w.base = Some("main".into());
            w.branch = Some("task-1".into());
            w.session_id = Some(session);
            w.window_id = Some(window_id);
            w.shell_pane = Some(shell);
        });
        mgr.tasks.update(id, |t| {
            t.phase = Phase::Running;
            t.requested_base = Some("main".into());
            t.steps = vec![reported(
                Step::new(StepKind::Implement, None, t.implementer.clone()),
                ReportKind::Done,
            )];
        });
        (
            parent,
            std::sync::Arc::new(tokio::sync::RwLock::new(mgr)),
            id,
        )
    }

    async fn get(state: &AppState, id: TaskId) -> Placed {
        state.read().await.tasks.placed(id).unwrap()
    }

    /// A task without a workspace, as runner functions take it.
    fn unplaced(task: Task) -> Placed {
        Placed {
            task,
            workspace: None,
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_handoff_during_disarm_does_not_launch_a_conflict_step() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.touch("automerge");
        gh.touch("conflict");
        gh.touch("hold-disable");
        let (state, id) = crate::tasks::tests::asked_to_merge(&gh);
        let task = get(&state, id).await;
        let poll = tokio::spawn({
            let state = state.clone();
            async move { Runner::default().ready(&state, &task).await }
        });
        gh.held("disable").await;
        state
            .read()
            .await
            .tasks
            .update(id, |t| t.owner = Some(Uuid::new_v4()));
        let before = get(&state, id).await;
        gh.remove("hold-disable");
        poll.await.unwrap().unwrap();
        let live = get(&state, id).await;
        assert_eq!(live.phase, Phase::Ready);
        assert_eq!(live.task, before.task);
    }

    /// With `max_active` 1 and its slot taken, tasks whose pull request is
    /// ready, whose work was pushed as `a` long ago.
    #[cfg(unix)]
    async fn slots_taken<const N: usize>(
        gh: &crate::tasks::tests::FakeGh,
    ) -> (AppState, TaskId, [TaskId; N]) {
        let (state, first) = crate::tasks::tests::asked_to_merge(gh);
        let mgr = state.read().await;
        let pr = mgr.tasks.get(first).unwrap().pr;
        std::fs::create_dir(gh.dir.join(".git")).unwrap();
        // Skipped by the runner, but keeps its slot.
        mgr.tasks.update(first, |t| {
            t.phase = Phase::Running;
            t.attention = Some(Attention {
                reason: AttentionReason::Error,
                message: None,
                pane_id: None,
                since: 1,
            });
        });
        mgr.tasks.set_max_active(1);
        mgr.tasks.open_queue();
        let ids = [0; N].map(|_| {
            let id = create(&mgr, super::super::tests::spec()).unwrap();
            mgr.tasks.update(id, |t| {
                let ready = ready_task();
                t.phase = Phase::Ready;
                t.outcome = Outcome::AUTO;
                t.stages.clear();
                t.steps = ready.steps;
                t.pr = pr.clone();
            });
            mgr.tasks.set_workspace(id, |w| {
                w.repo_root = Some(gh.dir.to_string_lossy().into_owned());
            });
            id
        });
        drop(mgr);
        (state, first, ids)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn recoveries_line_up_for_a_slot() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.check("");
        let (state, first, ids) = slots_taken::<3>(&gh).await;
        let start = {
            let mgr = state.read().await;
            create(&mgr, super::super::tests::spec()).unwrap()
        };
        let mut runner = Runner::default();
        // More than the limit wait on checks, taking no slot.
        runner.pass(&state).await;
        for id in ids {
            assert_eq!(get(&state, id).await.phase, Phase::Ready);
        }
        gh.check("FAILURE");
        for poll in runner.polled.values_mut() {
            poll.held = true;
        }
        runner.pass(&state).await;
        runner.pass(&state).await;
        {
            let mgr = state.read().await;
            let (_, queue) = mgr.tasks.list_queued();
            // Though the start waits longer.
            let places = [ids[0], ids[1], ids[2], start].map(|id| queue.position(id));
            assert_eq!(places, [Some(1), Some(2), Some(3), Some(4)]);
        }
        for id in ids {
            let task = get(&state, id).await;
            let step = task.current_step().unwrap();
            assert_eq!(step.kind, StepKind::FixChecks);
            assert!(!step.launched && step.pane_id.is_none());
            assert_eq!(task.queued.unwrap().recovery, Some(Recovery::FailedChecks));
            // Nothing for the user to do.
            assert_eq!(task.attention, None);
        }
        assert!(get(&state, start).await.workspace.is_none());
        let mgr = state.read().await;
        mgr.tasks.update(first, |t| t.phase = Phase::Done);
        assert_eq!(mgr.tasks.get(ids[0]).unwrap().queued, None);
        assert!(mgr.tasks.get(ids[1]).unwrap().queued.is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_queued_recovery_ends_with_its_reason() {
        let gh = crate::tasks::tests::FakeGh::new();
        let (state, _, [fix, resolve]) = slots_taken::<2>(&gh).await;
        let mut runner = Runner::default();
        let queue = async || {
            let mgr = state.read().await;
            mgr.tasks.update(fix, fix_checks);
            mgr.tasks.update(resolve, resolve_conflicts);
        };
        let mut poll = async || {
            for poll in runner.polled.values_mut() {
                poll.held = true;
            }
            for id in [fix, resolve] {
                let task = get(&state, id).await;
                if task.queued.is_some() {
                    runner.queued(&state, &task).await.unwrap();
                }
            }
            [get(&state, fix).await, get(&state, resolve).await]
        };
        gh.check("FAILURE");
        gh.touch("conflict");
        queue().await;
        for task in poll().await {
            assert_eq!((task.phase, task.steps.len()), (Phase::Running, 2));
        }
        // Rerun, and the base moved: neither is known to pass or merge yet.
        gh.check("");
        gh.remove("conflict");
        gh.touch("unknown");
        let [checks, conflicts] = poll().await;
        assert_eq!((checks.phase, checks.queued), (Phase::Ready, None));
        assert_eq!(checks.steps.len(), 1);
        assert_eq!(conflicts.phase, Phase::Running);
        gh.remove("unknown");
        let [_, conflicts] = poll().await;
        assert_eq!((conflicts.phase, conflicts.queued), (Phase::Ready, None));
        assert!(!runner_launched(&conflicts));

        // Closed, it's the user's, and lets others pass.
        gh.check("FAILURE");
        gh.touch("conflict");
        queue().await;
        gh.write("state", "CLOSED");
        for task in poll().await {
            assert_eq!(task.phase, Phase::Running);
            let reason = task.attention.as_ref().unwrap().reason;
            assert_eq!(reason, AttentionReason::PrClosed);
        }
        gh.write("state", "MERGED");
        for task in poll().await {
            assert_eq!((task.phase, task.steps.len()), (Phase::Merged, 1));
            assert_eq!((task.queued, &task.attention), (None, &None));
        }
    }

    #[tokio::test]
    async fn queued_tasks_wait_for_paused_automation() {
        let dir = crate::epics::Scratch::new();
        let mut mgr = super::super::tests::loaded_from(dir.path());
        mgr.tasks.set_max_active(1);
        let [first, second] = [0; 2].map(|_| create(&mgr, super::super::tests::spec()).unwrap());
        let file = dir.path().join("state.json");
        crate::pause::write(&file, &Default::default()).unwrap();
        mgr.set_automation(crate::pause::Automation::load(&file));
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        spawn(state.clone());
        let mut changes = state.read().await.tasks.changes();
        // Nor does a raised limit start one.
        tokio::time::sleep(Duration::from_millis(50)).await;
        state.read().await.tasks.set_max_active(2);
        for id in [first, second] {
            assert!(get(&state, id).await.queued.is_some());
        }
        state.read().await.tasks.set_max_active(1);
        crate::pause::resume(&state, None, None).await.unwrap();
        let admitted = async {
            while get(&state, first).await.queued.is_some() {
                changes.changed().await.unwrap();
            }
        };
        tokio::time::timeout(Duration::from_secs(10), admitted)
            .await
            .unwrap();
        assert!(get(&state, second).await.queued.is_some());
    }

    fn runner_launched(task: &Task) -> bool {
        task.steps.iter().any(|step| step.pane_id.is_some())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_queued_review_drafts_its_pull_request() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.touch("automerge");
        let (state, _, [id]) = slots_taken::<1>(&gh).await;
        let stage = || ReviewStage {
            reviewer: Some(agent(AgentCli::Codex)),
            fixer: Fixer::Reviewer,
        };
        state.read().await.tasks.update(id, |t| {
            t.marked_ready = Some(true);
            t.merge_armed = true;
        });
        let stages = vec![stage()];
        act(&state, id, TaskAction::AddStages { stages })
            .await
            .unwrap();
        let mut runner = Runner::default();
        runner.pass(&state).await;
        let task = get(&state, id).await;
        assert_eq!(task.queued.unwrap().recovery, Some(Recovery::Review));
        assert_eq!(task.steps.last().unwrap().kind, StepKind::Review);
        assert_eq!(task.attention, None);
        assert!(!runner_launched(&task) && !task.merge_asked());
        assert!(gh.has("draft") && !gh.has("automerge"));
        assert_eq!(task.pr.as_ref().unwrap().status, PrStatus::Draft);

        // One added while a fix waits is what's left once checks pass.
        state.read().await.tasks.update(id, |t| {
            t.steps.pop();
            t.phase = Phase::Ready;
            t.stages.clear();
            fix_checks(t);
        });
        let stages = vec![stage()];
        act(&state, id, TaskAction::AddStages { stages })
            .await
            .unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.steps.last().unwrap().kind, StepKind::FixChecks);
        gh.check("SUCCESS");
        Runner::default().queued(&state, &task).await.unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.steps.last().unwrap().kind, StepKind::Review);
        assert_eq!(task.queued.unwrap().recovery, Some(Recovery::Review));
    }

    #[tokio::test]
    async fn a_queued_step_marked_done_finishes_without_a_slot() {
        let (_parent, state, id) = repository().await;
        {
            let mgr = state.read().await;
            let other = create(&mgr, super::super::tests::spec()).unwrap();
            mgr.tasks.update(other, |t| {
                t.phase = Phase::Running;
                t.attention = Some(Attention {
                    reason: AttentionReason::Error,
                    message: None,
                    pane_id: None,
                    since: 1,
                });
            });
            mgr.tasks.update(id, |t| {
                t.stages.clear();
                t.steps[0].ended_at = Some(1);
                t.phase = Phase::Ready;
            });
            mgr.tasks.set_max_active(1);
            mgr.tasks.open_queue();
            mgr.tasks.update(id, resolve_conflicts);
        }
        let refused = act(&state, id, TaskAction::RestartStep).await.unwrap_err();
        assert!(refused.contains("task slot"), "{refused}");
        assert!(get(&state, id).await.queued.is_some());
        act(&state, id, TaskAction::MarkDone { summary: None })
            .await
            .unwrap();
        Runner::default().pass(&state).await;
        let task = get(&state, id).await;
        assert_eq!((task.phase, task.queued), (Phase::Ready, None));
        assert!(!runner_launched(&task));

        // With a review added meanwhile, it stays in line for that.
        state.read().await.tasks.update(id, |t| {
            t.pr = Some(pr("a", None));
            t.marked_ready = None;
            fix_checks(t);
            t.stages.push(ReviewStage {
                reviewer: Some(agent(AgentCli::Codex)),
                fixer: Fixer::Reviewer,
            });
        });
        let since = get(&state, id).await.queued.unwrap().since;
        act(&state, id, TaskAction::MarkDone { summary: None })
            .await
            .unwrap();
        let mut runner = Runner::default();
        let task = get(&state, id).await;
        runner.queued(&state, &task).await.unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.steps.last().unwrap().kind, StepKind::Review);
        let queued = super::super::queue::Queued {
            since,
            recovery: Some(Recovery::Review),
        };
        assert_eq!(task.queued, Some(queued));
        assert_eq!(task.marked_ready, Some(true));
        assert!(!runner_launched(&task));
    }

    /// A ready task that merges without waiting for checks, whose work was
    /// just pushed as `a`.
    #[cfg(unix)]
    async fn unchecked(gh: &crate::tasks::tests::FakeGh) -> (AppState, TaskId) {
        let (state, id) = crate::tasks::tests::asked_to_merge(gh);
        state.read().await.tasks.update(id, |task| {
            task.outcome = Outcome::PullRequest {
                merge: MergeMode::AutoUnchecked,
            };
            task.merge_requested_at = None;
            task.merge_armed = false;
            let mut step = Step::new(StepKind::Implement, None, agent(AgentCli::Claude));
            step.head = Some("a".into());
            step.ended_at = Some(now());
            task.steps = vec![step];
        });
        (state, id)
    }

    /// A poll by a new runner, so it's always due.
    #[cfg(unix)]
    async fn poll(state: &AppState, id: TaskId) -> Result<(), String> {
        let task = get(state, id).await;
        Runner::default().ready(state, &task).await
    }

    #[cfg(unix)]
    async fn settled(gh: &crate::tasks::tests::FakeGh, age: u64) -> (AppState, TaskId, Runner) {
        let (state, id) = unchecked(gh).await;
        let since = now() - age;
        state.read().await.tasks.update(id, |task| {
            task.outcome = Outcome::AUTO;
            task.steps[0].ended_at = Some(since);
        });
        let mut runner = Runner::default();
        runner.polled.insert(
            id,
            Poll {
                at: Instant::now(),
                head: Some("a".into()),
                head_since: since,
                merge_requested_at: None,
                approvals: Default::default(),
                failures: 0,
                held: true,
            },
        );
        (state, id, runner)
    }

    #[cfg(unix)]
    fn ci(status: &str, age: u64) -> String {
        let created = time::OffsetDateTime::from_unix_timestamp((now() - age) as i64).unwrap();
        serde_json::json!({"total_count":1,"workflow_runs":[{
            "id":1,"workflow_id":1,"name":"CI","event":"pull_request",
            "head_sha":"a","pull_requests":[{"number":7}],"status":status,
            "created_at": created.format(&time::format_description::well_known::Rfc3339).unwrap()
        }]})
        .to_string()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn queued_ci_outlasts_docs_checks() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.write(
            "checks",
            r#"{"name":"Docs","conclusion":"SUCCESS"},{"name":"Publish","conclusion":"SKIPPED"}"#,
        );
        gh.write("runs", &ci("queued", 52));
        let (state, id, mut runner) = settled(&gh, 68).await;
        runner.ready(&state, &get(&state, id).await).await.unwrap();
        let task = get(&state, id).await;
        assert!(gh.log().contains("repos/o/r/actions/runs?head_sha=a"));
        assert!(!gh.log().contains("pr merge"));
        assert_eq!(
            task.pr.as_ref().unwrap().checks,
            Some(ChecksStatus::Pending)
        );
        let round = task.current_round().unwrap();
        assert_eq!(round.state, ChecksState::Running);
        assert_eq!((round.done, round.total), (2, 2));
        assert_eq!(round.ended_at, None);
        gh.write("runs", &ci("completed", 90));
        runner.polled.get_mut(&id).unwrap().held = true;
        runner.ready(&state, &task).await.unwrap();
        assert!(gh.log().contains("pr merge"));
        assert_eq!(
            get(&state, id).await.current_round().unwrap().state,
            ChecksState::Passed
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn only_query_runs_for_an_automatic_pass() {
        for (outcome, age, check) in [
            (Outcome::AUTO, 0, "SUCCESS"),
            (Outcome::AUTO, 68, ""),
            (
                Outcome::PullRequest {
                    merge: MergeMode::Manual,
                },
                68,
                "SUCCESS",
            ),
        ] {
            let gh = crate::tasks::tests::FakeGh::new();
            gh.check(check);
            let (state, id, mut runner) = settled(&gh, age).await;
            state
                .read()
                .await
                .tasks
                .update(id, |task| task.outcome = outcome);
            runner.ready(&state, &get(&state, id).await).await.unwrap();
            assert!(!gh.log().contains("actions/runs"));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn workflows_without_checks_outlast_grace() {
        for (status, age, reason) in [
            ("queued", 400, None),
            ("in_progress", 3600, None),
            ("waiting", 400, Some("approval")),
            ("action_required", 400, Some("approval")),
            ("queued", 1800, Some("30 minutes")),
        ] {
            let gh = crate::tasks::tests::FakeGh::new();
            gh.write("runs", &ci(status, age));
            let (state, id, mut runner) = settled(&gh, CHECKS_GRACE + 1).await;
            runner.ready(&state, &get(&state, id).await).await.unwrap();
            let task = get(&state, id).await;
            assert!(!gh.log().contains("pr merge"));
            assert_eq!(task.current_round().unwrap().state, ChecksState::Running);
            if let Some(reason) = reason {
                let attention = task.attention.as_ref().unwrap();
                assert_eq!(attention.reason, AttentionReason::ChecksBlocked);
                assert!(attention.message.as_ref().unwrap().contains(reason));
            } else {
                assert!(task.attention.is_none());
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn approved_workflow_clears_attention_and_merges() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.check("SUCCESS");
        let (state, id, mut runner) = settled(&gh, 3600).await;
        gh.write("runs", &ci("waiting", 3600));
        runner.ready(&state, &get(&state, id).await).await.unwrap();
        let task = get(&state, id).await;
        assert_eq!(
            task.attention.as_ref().unwrap().reason,
            AttentionReason::ChecksBlocked
        );
        assert!(!gh.log().contains("pr merge"));
        gh.write("runs", &ci("completed", 3600));
        runner.polled.get_mut(&id).unwrap().held = true;
        runner.ready(&state, &task).await.unwrap();
        let task = get(&state, id).await;
        assert!(task.attention.is_none());
        assert_eq!(task.current_round().unwrap().state, ChecksState::Passed);
        assert!(gh.log().contains("pr merge"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn retry_workflow_errors_except_missing_access() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.check("SUCCESS");
        let (state, id, mut runner) = settled(&gh, 68).await;
        let errors = [
            ("HTTP 503", ""),
            ("API rate limit exceeded (HTTP 403)", ""),
            (
                "gh: HTTP 403",
                r#"{"message":"You have exceeded a secondary rate limit."}"#,
            ),
            ("gh: HTTP 404", r#"{"total_count":2,"workflow_runs":[]}"#),
        ];
        for (error, body) in errors {
            gh.write("runs-error", error);
            gh.write("runs", body);
            runner.polled.get_mut(&id).unwrap().held = true;
            runner.ready(&state, &get(&state, id).await).await.unwrap();
            assert_eq!(
                get(&state, id).await.current_round().unwrap().state,
                ChecksState::Running
            );
            assert!(!gh.log().contains("pr merge"));
        }
        assert_eq!(runner.polled[&id].failures as usize, errors.len());
        gh.remove("runs");
        gh.write(
            "runs-error",
            "Resource not accessible by integration (HTTP 403)",
        );
        runner.polled.get_mut(&id).unwrap().held = true;
        runner.ready(&state, &get(&state, id).await).await.unwrap();
        assert!(gh.log().contains("pr merge"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn unchecked_tasks_merge_whatever_checks_say() {
        for check in [None, Some(""), Some("FAILURE"), Some("SUCCESS")] {
            let gh = crate::tasks::tests::FakeGh::new();
            gh.touch("merges");
            if let Some(check) = check {
                gh.check(check);
            }
            let (state, id) = unchecked(&gh).await;
            poll(&state, id).await.unwrap();
            let task = get(&state, id).await;
            assert!(task.merge_requested_at.is_some(), "{check:?}");
            assert_eq!(task.attention, None);
            assert_eq!(task.steps.len(), 1, "no fix");
            assert!(gh.log().contains("--match-head-commit a"));
            assert!(!gh.log().contains("--admin"));
            assert!(!gh.log().contains("actions/runs"));
            poll(&state, id).await.unwrap();
            assert_eq!(get(&state, id).await.phase, Phase::Merged);
            assert_eq!(gh.log().matches("pr merge").count(), 1);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn other_modes_still_wait_for_checks() {
        for merge in [MergeMode::Manual, MergeMode::Auto] {
            let gh = crate::tasks::tests::FakeGh::new();
            gh.check("");
            let (state, id) = unchecked(&gh).await;
            let set = |merge| act(&state, id, TaskAction::SetMerge { merge });
            set(merge).await.unwrap();
            poll(&state, id).await.unwrap();
            assert_eq!(get(&state, id).await.merge_requested_at, None);
            // Switched while checks run, the next poll merges.
            set(MergeMode::AutoUnchecked).await.unwrap();
            poll(&state, id).await.unwrap();
            assert!(get(&state, id).await.merge_requested_at.is_some());
            // Taken back again, it waits for the user.
            set(MergeMode::Manual).await.unwrap();
            assert!(!gh.has("automerge"));
            poll(&state, id).await.unwrap();
            assert_eq!(get(&state, id).await.merge_requested_at, None);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn switching_to_unchecked_after_failed_checks() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.check("FAILURE");
        let (state, id) = unchecked(&gh).await;
        let set = |merge| act(&state, id, TaskAction::SetMerge { merge });
        set(MergeMode::Auto).await.unwrap();
        poll(&state, id).await.unwrap();
        // A fix already running goes on.
        set(MergeMode::AutoUnchecked).await.unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.phase, Phase::Running);
        assert_eq!(task.steps[1].kind, StepKind::FixChecks);
        // The fix changed nothing, which waits for the user.
        set(MergeMode::Auto).await.unwrap();
        state.read().await.tasks.update(id, |task| {
            task.steps[1].head = Some("a".into());
            task.steps[1].ended_at = Some(now());
            task.phase = Phase::Ready;
        });
        poll(&state, id).await.unwrap();
        let reason = |task: &Placed| task.attention.as_ref().map(|a| a.reason);
        let failed = Some(AttentionReason::ChecksFailed);
        assert_eq!(reason(&get(&state, id).await), failed);
        // Until the task no longer waits for checks.
        set(MergeMode::AutoUnchecked).await.unwrap();
        poll(&state, id).await.unwrap();
        let task = get(&state, id).await;
        assert_eq!(reason(&task), None);
        assert!(task.merge_requested_at.is_some());
        assert_eq!(task.steps.len(), 2);
    }

    #[test]
    fn failed_check_names_are_capped() {
        let mut pr = pr("a", Some(ChecksStatus::Failure));
        assert_eq!(failed_names(&pr), "");
        pr.failed = (1..=7)
            .map(|n| super::super::FailedCheck {
                name: format!("c{n}"),
                url: None,
            })
            .collect();
        assert_eq!(failed_names(&pr), " (c1, c2, c3, c4, c5, and 2 more)");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn unchecked_merges_need_the_pushed_head() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.write("head", "old");
        let (state, id) = unchecked(&gh).await;
        poll(&state, id).await.unwrap();
        assert_eq!(get(&state, id).await.attention, None, "catching up");
        // Not caught up in time, or someone else's push.
        state.read().await.tasks.update(id, |task| {
            task.steps[0].ended_at = Some(now() - HEAD_GRACE - 1);
        });
        let refused = poll(&state, id).await.unwrap_err();
        assert!(refused.contains("commit oodi pushed"), "{refused}");
        assert!(!gh.log().contains("pr merge"));
        gh.write("head", "a");
        poll(&state, id).await.unwrap();
        assert!(get(&state, id).await.merge_requested_at.is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn unchecked_tasks_resolve_conflicts_first() {
        // Known when polled, or only once the forge refuses the merge.
        for late in [false, true] {
            let gh = crate::tasks::tests::FakeGh::new();
            gh.check("FAILURE");
            let (state, id) = unchecked(&gh).await;
            gh.touch(if late { "late-conflict" } else { "conflict" });
            poll(&state, id).await.unwrap();
            let task = get(&state, id).await;
            assert_eq!(task.phase, Phase::Running);
            assert_eq!(task.steps[1].kind, StepKind::ResolveConflicts);
            assert_eq!(gh.log().contains("pr merge"), late);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refused_unchecked_merges_wait_for_the_user() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.check("");
        gh.write(
            "refuse",
            "X Pull request o/r#7 is not mergeable: the base branch policy prohibits the merge.",
        );
        let (state, id) = unchecked(&gh).await;
        let refused = poll(&state, id).await.unwrap_err();
        for part in ["base branch policy", "still running", "retry once"] {
            assert!(refused.contains(part), "{refused}");
        }
        // As `Runner::pass` holds it, so it isn't asked again.
        let task = get(&state, id).await;
        attend(
            &state,
            &task,
            Some((AttentionReason::Error, Some(refused), None)),
        )
        .await;
        let task = get(&state, id).await;
        assert_eq!(task.readiness(), Some(Readiness::MergeFailed));
        assert_eq!(task.merge_requested_at, None);
        assert!(!task.merge_in_flight);
        for _ in 0..2 {
            Runner::default().pass(&state).await;
        }
        assert_eq!(gh.log().matches("pr merge").count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn failed_checks_that_hold_an_unchecked_merge_need_the_user() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.check("");
        let (state, id) = unchecked(&gh).await;
        for _ in 0..2 {
            poll(&state, id).await.unwrap();
            assert_eq!(get(&state, id).await.attention, None);
        }
        gh.check("FAILURE");
        poll(&state, id).await.unwrap();
        let task = get(&state, id).await;
        let attention = task.attention.clone().unwrap();
        assert_eq!(attention.reason, AttentionReason::ChecksFailed);
        assert!(attention.message.unwrap().contains("(test)"));
        assert_eq!(task.readiness(), Some(Readiness::ChecksFailed));
        assert_eq!(task.steps.len(), 1, "no fix by itself");
        assert!(gh.has("automerge"), "a rerun may still pass");
        // Rerun, it merges.
        gh.check("");
        poll(&state, id).await.unwrap();
        assert_eq!(get(&state, id).await.attention, None);
        // Or it waits for checks again, which has them fixed.
        gh.check("FAILURE");
        poll(&state, id).await.unwrap();
        let merge = MergeMode::Auto;
        act(&state, id, TaskAction::SetMerge { merge })
            .await
            .unwrap();
        poll(&state, id).await.unwrap();
        assert_eq!(get(&state, id).await.steps[1].kind, StepKind::FixChecks);
        assert!(!gh.has("automerge"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_stale_queue_lookup_cannot_clear_new_attention() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.touch("queued");
        gh.touch("hold-queue");
        let (state, id) = crate::tasks::tests::asked_to_merge(&gh);
        let task = get(&state, id).await;
        let poll = tokio::spawn({
            let state = state.clone();
            async move { Runner::default().ready(&state, &task).await }
        });
        gh.held("queue").await;
        state.read().await.tasks.update(id, |t| {
            t.pr.as_mut().unwrap().head = Some("new".into());
            t.attention = Some(Attention {
                reason: AttentionReason::Error,
                message: None,
                pane_id: None,
                since: now(),
            });
        });
        gh.remove("hold-queue");
        poll.await.unwrap().unwrap();
        assert!(get(&state, id).await.attention.is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn observer_does_not_strand_a_queued_writer() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.touch("hold-view");
        std::fs::write(gh.dir.join("state"), "CLOSED\n").unwrap();
        std::fs::create_dir(gh.dir.join(".git")).unwrap();
        let (state, id) = crate::tasks::tests::asked_to_merge(&gh);
        spawn(state.clone());
        gh.held("view").await;
        let reader = state.read().await;
        gh.remove("hold-view");
        tokio::time::timeout(Duration::from_secs(5), async {
            while state.try_read().is_ok() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the pass never queued for the write lock");
        reader.tasks.wake();
        // Let the observer queue behind the writer.
        tokio::time::sleep(Duration::from_millis(100)).await;
        drop(reader);
        let task = tokio::time::timeout(Duration::from_secs(2), get(&state, id))
            .await
            .expect("runner stranded the manager lock");
        assert_eq!(
            task.attention.as_ref().unwrap().reason,
            AttentionReason::PrClosed
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn observer_inherits_the_launch_watch() {
        let (_, state, task, pane) = stalled().await;
        let mgr = state.read().await;
        mgr.tasks
            .set_workspace(task.id, |w| w.worktree = Some("/".into()));
        mgr.tasks.update(task.id, |task| {
            task.implementer_pane = Some(pane);
            let step = &mut task.steps[0];
            step.kind = StepKind::SelfReview;
            step.pane_id = None;
            step.launched = false;
        });
        drop(mgr);
        let mut runner = Runner::default();
        runner.pass(&state).await;
        assert!(get(&state, task.id).await.steps[0].launched);
        let before = typed(&*state.read().await, pane, Interface::Tui).unwrap();
        assert_eq!(runner.watches[&(task.id, 0)].typed, Some(before));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn changed_tasks_discard_in_flight_polls() {
        for change in 0..4 {
            let gh = crate::tasks::tests::FakeGh::new();
            gh.touch("hold-view");
            let (state, id) = crate::tasks::tests::asked_to_merge(&gh);
            state.read().await.tasks.update(id, |task| {
                task.merge_requested_at = None;
                task.merge_armed = false;
                task.outcome = Outcome::default();
            });
            let task = get(&state, id).await;
            let poll = tokio::spawn({
                let state = state.clone();
                async move {
                    let mut runner = Runner::default();
                    let since = now() - 1000;
                    runner.polled.insert(
                        id,
                        Poll {
                            at: Instant::now(),
                            merge_requested_at: None,
                            head: Some("a".into()),
                            head_since: since,
                            approvals: Default::default(),
                            failures: 2,
                            held: true,
                        },
                    );
                    runner.ready(&state, &task).await.unwrap();
                    let poll = &runner.polled[&id];
                    assert!(poll.held);
                    assert_eq!((poll.head_since, poll.failures), (since, 2));
                    runner
                }
            });
            gh.held("view").await;
            state.read().await.tasks.update(id, |task| match change {
                0 => task.phase = Phase::Canceled,
                1 => task.pr.as_mut().unwrap().head = Some("new".into()),
                2 => task.merge_requested_at = Some(now()),
                _ => task.owner = Some(Uuid::new_v4()),
            });
            let before = get(&state, id).await;
            gh.remove("hold-view");
            let mut runner = poll.await.unwrap();
            assert_eq!(get(&state, id).await.task, before.task);
            if change == 2 {
                runner.ready(&state, &before).await.unwrap();
                let live = get(&state, id).await;
                assert_eq!(live.current_round().unwrap().state, ChecksState::Passed);
                assert_eq!(runner.polled[&id].failures, 0);
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stalled_forge_does_not_delay_agent_alerts() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.touch("hold-view");
        gh.touch("queued");
        let (state, ready) = crate::tasks::tests::asked_to_merge(&gh);
        {
            let mgr = state.read().await;
            mgr.tasks.set_workspace(ready, |w| {
                std::fs::create_dir(Path::new(w.repo_root.as_ref().unwrap()).join(".git")).unwrap();
            });
        }
        spawn(state.clone());
        gh.held("view").await;
        let (id, pane, mut events, wake) = {
            let mut mgr = state.write().await;
            let session = mgr.create_session(None).await;
            let pane = mgr.snapshot_by_id(session).unwrap().windows[0].panes[0].id;
            let id = crate::tasks::create(&mgr, crate::tasks::tests::spec()).unwrap();
            mgr.tasks.update(id, |task| {
                task.phase = Phase::Running;
                task.interface = Interface::Tui;
                let mut step = Step::new(StepKind::Implement, None, agent(AgentCli::Claude));
                step.pane_id = Some(pane);
                step.launched = true;
                task.steps.push(step);
            });
            (id, pane, mgr.events().subscribe(), mgr.tasks.waker())
        };
        set_state(&state, pane, AgentState::Working).await;
        for (status, reason) in [
            (AgentState::Blocked, AttentionReason::Blocked),
            // Exiting is noticed immediately only if the Watch survived.
            (AgentState::Unknown, AttentionReason::AgentExited),
        ] {
            set_state(&state, pane, status).await;
            wake.notify_one();
            let event = tokio::time::timeout(Duration::from_secs(2), async {
                loop {
                    let event: serde_json::Value =
                        serde_json::from_str(&events.recv().await.unwrap()).unwrap();
                    if event["type"] == "pane_notification" {
                        break event;
                    }
                }
            })
            .await
            .expect("agent still unnoticed while gh pr view stalled");
            assert_eq!(event["task_id"], id);
            assert_eq!(event["event"], "TaskAttention");
            assert_eq!(
                get(&state, id).await.attention.as_ref().unwrap().reason,
                reason
            );
        }
        gh.remove("hold-view");
        assert_eq!(gh.log().matches("pr view").count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn merges_taken_back_during_a_poll_are_not_reported_dropped() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.touch("queued");
        let (state, id) = crate::tasks::tests::asked_to_merge(&gh);
        // The poll asks whether the queue still has it as the user switches
        // to merging by hand, which takes it out of the queue.
        gh.touch("hold-queue");
        let task = get(&state, id).await;
        let poll = tokio::spawn({
            let state = state.clone();
            async move { Runner::default().ready(&state, &task).await }
        });
        gh.held("queue").await;
        let manual = crate::tasks::TaskAction::SetMerge {
            merge: MergeMode::Manual,
        };
        crate::tasks::act(&state, id, manual).await.unwrap();
        assert!(!gh.has("queued"));
        gh.remove("hold-queue");
        poll.await.unwrap().unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.attention, None);
        assert_eq!(task.outcome, Outcome::default());
        assert_eq!(task.merge_requested_at, None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn missing_pull_requests_need_the_user_after_repeated_polls() {
        let gh = crate::tasks::tests::FakeGh::new();
        gh.touch("missing");
        let (state, id) = crate::tasks::tests::asked_to_merge(&gh);
        state.read().await.tasks.update(id, |task| {
            task.outcome = Outcome::default();
            task.merge_requested_at = None;
            task.merge_armed = false;
        });
        let mut events = state.read().await.events().subscribe();
        let mut runner = Runner::default();
        let poll = async |runner: &mut Runner| {
            // Due at once, as after PR_POLL.
            if let Some(poll) = runner.polled.get_mut(&id) {
                poll.held = true;
            }
            let task = get(&state, id).await;
            runner.ready(&state, &task).await.unwrap();
            get(&state, id).await
        };
        // A miss or two is a hiccup.
        for _ in 1..POLL_FAILURES {
            assert_eq!(poll(&mut runner).await.attention, None);
        }
        assert!(notifications(&mut events).is_empty());
        let task = poll(&mut runner).await;
        let attention = task.attention.clone().unwrap();
        assert_eq!(attention.reason, AttentionReason::ForgeUnreachable);
        let message = attention.message.unwrap();
        assert!(
            message.contains("no pull request at https://github.com/o/r/pull/7"),
            "{message}"
        );
        assert_eq!(task.readiness(), Some(crate::tasks::Readiness::Unreachable));
        let sent = notifications(&mut events);
        assert_eq!(sent.len(), 1, "{sent:?}");
        assert_eq!(sent[0]["task_id"], id);
        // Once only, while it stays missing.
        assert!(poll(&mut runner).await.attention.is_some());
        assert!(notifications(&mut events).is_empty());
        // Found again: cleared, and the count starts over.
        gh.remove("missing");
        assert_eq!(poll(&mut runner).await.attention, None);
        gh.touch("missing");
        assert_eq!(poll(&mut runner).await.attention, None);
    }

    #[tokio::test]
    async fn skips_drafts() {
        let mgr = crate::tasks::tests::manager();
        let mut spec = crate::tasks::tests::spec();
        // Setup would fail here, asking for attention.
        spec.repo = std::env::temp_dir()
            .join(format!("oodi-missing-{}", Uuid::new_v4()))
            .to_string_lossy()
            .into_owned();
        let request = crate::tasks::TaskRequest::Explicit(spec.clone());
        let draft = crate::tasks::create_draft(&mgr, request).unwrap();
        let task = crate::tasks::create(&mgr, spec).unwrap();
        let sessions = mgr.sessions.len();
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        Runner::default().pass(&state).await;
        let draft = get(&state, draft).await;
        assert_eq!(draft.phase, Phase::Draft);
        assert!(draft.attention.is_none());
        assert!(draft.worktree().is_none() && draft.branch().is_none());
        assert!(get(&state, task).await.attention.is_some());
        assert_eq!(state.read().await.sessions.len(), sessions);
    }

    #[tokio::test]
    async fn task_and_workspace_wait_for_the_same_worktree_registration() {
        let parent = crate::epics::Scratch::new();
        let repo = parent.join("proj");
        let other = parent.join("other");
        for dir in [&repo, &other] {
            std::fs::create_dir(dir).unwrap();
            for args in [
                &["init", "-q", "-b", "main"][..],
                &["config", "user.name", "t"],
                &["config", "user.email", "t@t"],
                &["commit", "-q", "--allow-empty", "-m", "a"],
            ] {
                git::git(dir, args).await.unwrap();
            }
        }
        for name in ["linked", "partial"] {
            git::git(&repo, &["worktree", "add", "-q", "-b", name, name])
                .await
                .unwrap();
        }
        let linked = repo.join("linked/subdir");
        std::fs::create_dir(&linked).unwrap();
        let mgr = crate::tasks::tests::manager();
        let mut spec = crate::tasks::tests::spec();
        spec.repo = linked.display().to_string();
        let id = create(&mgr, spec).unwrap();
        let store = mgr.workspaces.clone();
        let insert = |dir: &Path| {
            store.transact(|saved| {
                saved.insert(|id| Workspace::new(id, "w".into(), dir.display().to_string(), None))
            })
        };
        let ws = insert(&repo);
        let independent = insert(&other);
        let state = Arc::new(tokio::sync::RwLock::new(mgr));
        let task = get(&state, id).await;
        let yes = |_: &SessionManager| true;

        // Model add between creating commondir and writing its contents.
        let lock = store.setup_lock(repo.join(".git"));
        let registration = lock.lock().await;
        let file = repo.join(".git/worktrees/partial/commondir");
        let contents = std::fs::read(&file).unwrap();
        std::fs::write(&file, []).unwrap();
        let standalone = workspaces::setup(&state, ws, workspaces::Start::New("ws-a"), false, &yes);
        let launch = setup(&state, &task);
        tokio::pin!(standalone, launch);
        let during_add = async {
            // Both futures must reach this lock before we finish registration.
            while Arc::strong_count(&lock) < 3 {
                tokio::task::yield_now().await;
            }
            workspaces::setup(
                &state,
                independent,
                workspaces::Start::New("ws-b"),
                false,
                &yes,
            )
            .await
            .unwrap();
            assert_eq!(
                store.get(independent).unwrap().phase,
                WorkspacePhase::Active
            );
            let refs = git::git(
                &repo,
                &[
                    "for-each-ref",
                    "--format=%(refname)",
                    "refs/heads/ws-a",
                    "refs/heads/task-1",
                ],
            )
            .await
            .unwrap();
            assert!(refs.is_empty(), "{refs}");
        };
        tokio::select! {
            result = &mut standalone => panic!("workspace bypassed registration: {result:?}"),
            result = &mut launch => panic!("task bypassed registration: {result:?}"),
            result = tokio::time::timeout(Duration::from_secs(15), during_add) => result.unwrap(),
        }
        std::fs::write(file, contents).unwrap();
        drop(registration);
        tokio::try_join!(standalone, launch).unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.phase, Phase::Running);
        let owned = task.workspace.unwrap();
        assert_eq!(owned.owner, Some(Owner::Task(id)));
        for (workspace, branch) in [(owned, "task-1"), (store.get(ws).unwrap(), "ws-a")] {
            assert_eq!(workspace.phase, WorkspacePhase::Active);
            // As paths, since Git writes slashes on Windows.
            let at = |path: &Option<String>| path.as_ref().map(PathBuf::from);
            assert_eq!(at(&workspace.repo_root).as_ref(), Some(&repo));
            let path = parent.join(format!("proj-{branch}"));
            assert_eq!(at(&workspace.worktree).as_ref(), Some(&path));
            assert_eq!(git::branch(&path).await.unwrap(), branch);
        }
    }

    #[tokio::test]
    async fn blocked_tasks_wait_then_set_up() {
        use crate::tasks::{Dependency, OnCancel, TaskRequest};
        let mgr = crate::tasks::tests::manager();
        let mut spec = crate::tasks::tests::spec();
        // Setup would fail here, asking for attention.
        spec.repo = std::env::temp_dir()
            .join(format!("oodi-missing-{}", Uuid::new_v4()))
            .to_string_lossy()
            .into_owned();
        let request = TaskRequest::Explicit(spec.clone());
        let first = crate::tasks::create_draft(&mgr, request.clone()).unwrap();
        let after = [Dependency {
            task: first,
            on_cancel: OnCancel::Cancel,
        }];
        let blocked = crate::tasks::submit(&mgr, request, &after, false).unwrap();
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let mut runner = Runner::default();
        runner.pass(&state).await;
        let task = get(&state, blocked).await;
        assert_eq!(task.phase, Phase::Blocked);
        assert!(task.attention.is_none());
        state
            .read()
            .await
            .tasks
            .update(first, |t| t.phase = Phase::Merged);
        runner.pass(&state).await;
        let task = get(&state, blocked).await;
        // Unblocked in the same pass, and set up.
        assert_eq!(task.phase, Phase::Setup);
        assert!(task.attention.is_some());
    }

    /// Every task notification sent since the last call.
    fn notified(events: &mut broadcast::Receiver<String>) -> Vec<String> {
        std::iter::from_fn(|| events.try_recv().ok())
            .filter_map(|event| serde_json::from_str::<serde_json::Value>(&event).ok())
            .filter(|event| event["type"] == "notification")
            .map(|event| {
                assert!(event["task_id"].is_u64(), "{event}");
                event["title"].as_str().unwrap().to_owned()
            })
            .collect()
    }

    /// `repository` with a report task oodi accepts, ready but for `finish`.
    async fn accepting() -> (
        crate::epics::Scratch,
        AppState,
        TaskId,
        broadcast::Receiver<String>,
    ) {
        let (parent, state, id) = repository().await;
        let events = {
            let mgr = state.read().await;
            mgr.tasks.update(id, |t| {
                t.outcome = Outcome::AUTO_REPORT;
                t.stages.clear();
            });
            mgr.events().subscribe()
        };
        (parent, state, id, events)
    }

    const ACCEPTED: &str = "Task T1 report was accepted: Fix it";

    #[tokio::test]
    async fn reports_are_accepted_once_every_step_is_done() {
        for reviewed in [false, true] {
            let (parent, state, id, mut events) = accepting().await;
            let dependent = {
                let mgr = state.read().await;
                let dependent = create(&mgr, super::super::tests::spec()).unwrap();
                mgr.tasks.update(dependent, |t| {
                    t.phase = Phase::Blocked;
                    t.dependencies = vec![crate::tasks::Dependency {
                        task: id,
                        on_cancel: crate::tasks::OnCancel::Cancel,
                    }];
                });
                dependent
            };
            if reviewed {
                state.read().await.tasks.update(id, |t| {
                    t.stages = vec![ReviewStage {
                        reviewer: Some(t.implementer.clone()),
                        fixer: Fixer::Reviewer,
                    }];
                });
                finish(&state, &get(&state, id).await, 0).await.unwrap();
                let reviewing = get(&state, id).await;
                assert_eq!(reviewing.phase, Phase::Running);
                assert!(!reviewing.accepts_itself());
                state.read().await.tasks.update(id, |t| {
                    t.steps[1] = reported(t.steps[1].clone(), ReportKind::Done);
                });
            }
            let last = usize::from(reviewed);
            finish(&state, &get(&state, id).await, last).await.unwrap();
            let ready = get(&state, id).await;
            assert_eq!(ready.phase, Phase::Ready);
            // Nothing for someone waiting on it to do yet.
            assert_eq!(control::TaskState::of(&ready), control::TaskState::Running);
            let mut runner = Runner::default();
            runner.pass(&state).await;
            let task = get(&state, id).await;
            assert!(task.accepted && task.cleaned_up());
            assert_eq!(task.phase, Phase::Done);
            assert_eq!(task.report_text(), Some("s"));
            assert!(!parent.join("worktree").exists());
            assert_eq!(notified(&mut events), [ACCEPTED]);
            state.read().await.tasks.settle_dependencies();
            assert_eq!(get(&state, dependent).await.phase, Phase::Setup);
            state
                .read()
                .await
                .tasks
                .update(dependent, |t| t.phase = Phase::Draft);
            runner.pass(&state).await;
            assert!(notified(&mut events).is_empty());
        }
    }

    #[tokio::test]
    async fn automatic_acceptance_waits_for_requests_and_busy_workspaces() {
        let (_parent, state, id, mut events) = accepting().await;
        let pane = {
            let mut mgr = state.write().await;
            let shell = get_sync(&mgr, id).shell_pane().unwrap();
            mgr.split_pane_with(shell, "right", None, false, Default::default())
                .await
                .unwrap()
                .unwrap()
        };
        state
            .read()
            .await
            .tasks
            .update(id, |t| t.implementer_pane = Some(pane));
        finish(&state, &get(&state, id).await, 0).await.unwrap();
        let mut runner = Runner::default();
        let waits = async |runner: &mut Runner| {
            runner.pass(&state).await;
            let task = get(&state, id).await;
            assert_eq!(task.phase, Phase::Ready);
            assert!(task.attention.is_none());
            assert!(state.read().await.find_pane(pane).is_some());
        };
        set_state(&state, pane, AgentState::Blocked).await;
        waits(&mut runner).await;
        set_state(&state, pane, AgentState::Idle).await;
        {
            let mgr = state.read().await;
            let _claim = mgr
                .workspaces
                .claim(get_sync(&mgr, id).workspace.unwrap().id);
            drop(mgr);
            waits(&mut runner).await;
            let manual = TaskAction::SetAccept {
                accept: AcceptMode::Manual,
            };
            assert!(act(&state, id, manual).await.unwrap_err().contains("busy"));
        }
        assert!(notified(&mut events).is_empty());
        runner.pass(&state).await;
        assert!(get(&state, id).await.accepted);
        assert_eq!(notified(&mut events), [ACCEPTED]);
    }

    /// What keeps `worktree`, as `keep` says, or nothing anymore.
    async fn keep_worktree(parent: &Path, what: &str, keep: bool) {
        let (repo, worktree) = (parent.join("repo"), parent.join("worktree"));
        let path = worktree.to_str().unwrap();
        match (what, keep) {
            ("uncommitted", true) => std::fs::write(worktree.join("notes"), "x").unwrap(),
            ("uncommitted", false) => std::fs::remove_file(worktree.join("notes")).unwrap(),
            ("1 commit", _) => {
                let args = match keep {
                    true => &["commit", "-q", "--allow-empty", "-m", "experiment"][..],
                    false => &["reset", "-q", "--hard", "HEAD~1"],
                };
                git::git(&worktree, args).await.unwrap();
            }
            ("locked", _) => {
                let verb = if keep { "lock" } else { "unlock" };
                git::git(&repo, &["worktree", verb, path]).await.unwrap();
            }
            _ => unreachable!(),
        }
    }

    #[tokio::test]
    async fn refused_automatic_acceptance_waits_for_the_user() {
        for (what, review) in [
            ("uncommitted", false),
            ("1 commit", true),
            ("locked", false),
        ] {
            let (parent, state, id, mut events) = accepting().await;
            keep_worktree(&parent, what, true).await;
            finish(&state, &get(&state, id).await, 0).await.unwrap();
            let mut runner = Runner::default();
            runner.pass(&state).await;
            let task = get(&state, id).await;
            assert_eq!(task.phase, Phase::Ready);
            let attention = task.attention.as_ref().unwrap();
            assert_eq!(attention.reason, AttentionReason::Error);
            let message = attention.message.as_deref().unwrap();
            assert!(message.contains(what), "{message}");
            assert_eq!(control::TaskState::of(&task), control::TaskState::Attention);
            // Not tried again by itself, even once it would work.
            keep_worktree(&parent, what, false).await;
            runner.pass(&state).await;
            assert!(!get(&state, id).await.accepted);
            assert_eq!(notified(&mut events), ["Task T1 needs you: Fix it"]);
            if review {
                let stages = vec![ReviewStage {
                    reviewer: None,
                    fixer: Fixer::Reviewer,
                }];
                act(&state, id, TaskAction::AddStages { stages })
                    .await
                    .unwrap();
                act(&state, id, TaskAction::MarkDone { summary: None })
                    .await
                    .unwrap();
                finish(&state, &get(&state, id).await, 1).await.unwrap();
            } else {
                act(&state, id, TaskAction::Retry).await.unwrap();
            }
            runner.pass(&state).await;
            assert!(get(&state, id).await.accepted, "{what}");
            assert_eq!(notified(&mut events), [ACCEPTED]);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn automatic_acceptance_never_stops_programs() {
        let (parent, state, id, mut events) = accepting().await;
        let program = {
            let mut mgr = state.write().await;
            let shell = get_sync(&mgr, id).shell_pane().unwrap();
            let dir = Some(parent.join("worktree"));
            let pane = mgr
                .split_pane_with(shell, "right", dir, false, Default::default())
                .await
                .unwrap()
                .unwrap();
            let pty = &mut mgr.find_pane_mut(pane).unwrap().pty;
            pty.ensure_spawned(80, 24).unwrap();
            pty.input_tx.send(b"exec sleep 30\n".to_vec()).unwrap();
            pane
        };
        let runs = async || {
            let mgr = state.read().await;
            crate::worktree::blocking_program(&mgr, program, TaskCaller::default()).is_some()
        };
        tokio::time::timeout(Duration::from_secs(5), async {
            while !runs().await {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        finish(&state, &get(&state, id).await, 0).await.unwrap();
        Runner::default().pass(&state).await;
        let attention = get(&state, id).await.task.attention.unwrap();
        assert!(attention.message.unwrap().contains("panes run"));
        assert!(runs().await);
        // Taking over leaves a report that's ready to accept.
        let manual = TaskAction::SetAccept {
            accept: AcceptMode::Manual,
        };
        act(&state, id, manual).await.unwrap();
        let task = get(&state, id).await;
        assert!(task.attention.is_none());
        assert_eq!(control::TaskState::of(&task), control::TaskState::Ready);
        Runner::default().pass(&state).await;
        assert_eq!(
            notified(&mut events),
            [
                "Task T1 needs you: Fix it",
                "Task T1 report is ready to accept: Fix it"
            ]
        );
        act(&state, id, TaskAction::Accept { force: true })
            .await
            .unwrap();
        assert!(get(&state, id).await.accepted);
        assert!(notified(&mut events).is_empty());
    }

    #[tokio::test]
    async fn automatic_acceptance_survives_restarts_and_notifies_once() {
        let dir = crate::epics::Scratch::new();
        let repo = dir.join("repo");
        std::fs::create_dir(&repo).unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.name", "t"],
            &["config", "user.email", "t@t"],
            &["commit", "-q", "--allow-empty", "-m", "base"],
        ] {
            git::git(&repo, args).await.unwrap();
        }
        let load = async || {
            let mgr = crate::tasks::tests::loaded_from(dir.path());
            let events = mgr.events().subscribe();
            let state = Arc::new(tokio::sync::RwLock::new(mgr));
            resume_interrupted(&state).await;
            (state, events)
        };
        let (state, _) = load().await;
        let mut spec = crate::tasks::tests::spec();
        spec.repo = repo.display().to_string();
        spec.outcome = Outcome::AUTO_REPORT;
        spec.stages.clear();
        let id = create(&*state.read().await, spec).unwrap();
        setup(&state, &get(&state, id).await).await.unwrap();
        state.read().await.tasks.update(id, |t| {
            t.steps[0] = reported(t.steps[0].clone(), ReportKind::Done);
        });
        let worktree = PathBuf::from(get(&state, id).await.worktree().unwrap());
        std::fs::write(worktree.join("notes"), "x").unwrap();
        finish(&state, &get(&state, id).await, 0).await.unwrap();
        Runner::default().pass(&state).await;
        std::fs::remove_file(worktree.join("notes")).unwrap();

        // The refusal still waits for the user.
        let (state, mut events) = load().await;
        Runner::default().pass(&state).await;
        assert!(get(&state, id).await.attention.is_some());
        assert!(notified(&mut events).is_empty());
        state.read().await.tasks.update(id, |t| t.attention = None);

        // Stopped between the last step and the acceptance.
        let (state, mut events) = load().await;
        Runner::default().pass(&state).await;
        assert!(get(&state, id).await.accepted && !worktree.exists());
        assert_eq!(notified(&mut events), [ACCEPTED]);

        let (state, mut events) = load().await;
        Runner::default().pass(&state).await;
        let task = get(&state, id).await;
        assert!(task.accepted && task.report_text() == Some("s"));
        assert!(notified(&mut events).is_empty());
    }

    #[tokio::test]
    async fn a_skipped_report_is_neither_announced_nor_accepted() {
        let (_parent, state, id) = repository().await;
        state.read().await.tasks.update(id, |t| {
            t.outcome = Outcome::REPORT;
            t.stages.clear();
            t.steps[0].report = None;
        });
        act(&state, id, TaskAction::MarkDone { summary: None })
            .await
            .unwrap();
        finish(&state, &get(&state, id).await, 0).await.unwrap();
        Runner::default().pass(&state).await;
        let ready = get(&state, id).await;
        assert_eq!(ready.phase, Phase::Ready);
        assert!(ready.report_text().is_none() && ready.ready_notified.is_empty());
        state
            .read()
            .await
            .tasks
            .update(id, |t| t.outcome = Outcome::AUTO_REPORT);
        Runner::default().pass(&state).await;
        let ready = get(&state, id).await;
        assert!(ready.phase == Phase::Ready && ready.attention.is_none());
        for force in [false, true] {
            let error = act(&state, id, TaskAction::Accept { force })
                .await
                .unwrap_err();
            assert!(
                error.contains("add-review") && error.contains("cancel"),
                "{error}"
            );
        }
        let task = get(&state, id).await;
        assert!(!task.accepted && !task.cleaned_up());
    }

    async fn interrupt_removal(state: &AppState, id: TaskId) {
        let task = get(state, id).await;
        let ws = task.workspace.as_ref().unwrap();
        crate::worktree::interrupt_removal(
            &state.read().await.workspaces,
            ws.id,
            Path::new(task.worktree().unwrap()),
        );
    }

    #[tokio::test]
    async fn accepts_a_report_after_partial_removal_without_losing_commits() {
        for unique in [false, true] {
            let (parent, state, id) = repository().await;
            let dir = parent.join("worktree");
            state.read().await.tasks.update(id, |task| {
                task.outcome = Outcome::REPORT;
                task.phase = Phase::Ready;
            });
            if unique {
                git::git(&dir, &["commit", "-q", "--allow-empty", "-m", "unique"])
                    .await
                    .unwrap();
            }
            interrupt_removal(&state, id).await;
            if unique {
                let refusal = crate::tasks::act_detailed(
                    &state,
                    id,
                    TaskAction::Accept { force: false },
                    None,
                    TaskCaller::default(),
                )
                .await
                .unwrap_err();
                assert!(
                    matches!(refusal.reasons.as_slice(), [CleanupReason::Commits { .. }]),
                    "{refusal:?}"
                );
                assert!(dir.exists());
            }
            act(&state, id, TaskAction::Accept { force: unique })
                .await
                .unwrap();
            assert!(get(&state, id).await.accepted);
            assert!(!dir.exists());
        }
    }

    #[tokio::test]
    async fn report_acceptance_leaves_agents_in_a_locked_worktree() {
        let (parent, state, id) = repository().await;
        let dir = parent.join("worktree");
        let pane = get(&state, id).await.shell_pane().unwrap();
        state.read().await.tasks.update(id, |task| {
            task.outcome = Outcome::REPORT;
            task.phase = Phase::Ready;
            task.implementer_pane = Some(pane);
        });
        git::git(
            &parent.join("repo"),
            &["worktree", "lock", dir.to_str().unwrap()],
        )
        .await
        .unwrap();
        std::fs::write(dir.join("dirty"), "experiment").unwrap();
        for force in [false, true] {
            let refusal = crate::tasks::act_detailed(
                &state,
                id,
                TaskAction::Accept { force },
                None,
                TaskCaller::default(),
            )
            .await
            .unwrap_err();
            assert!(refusal.error.contains("locked"), "{refusal:?}");
            assert!(refusal.reasons.is_empty());
            assert!(state.read().await.find_pane(pane).is_some());
            assert!(!get(&state, id).await.accepted);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn acceptance_checks_other_programs_before_stopping_agents() {
        let (parent, state, id) = repository().await;
        let dir = parent.join("worktree");
        let (agent, benchmark) = {
            let mut mgr = state.write().await;
            let shell = get_sync(&mgr, id).shell_pane().unwrap();
            let mut launch = async || {
                let pane = mgr
                    .split_pane_with(shell, "right", Some(dir.clone()), false, Default::default())
                    .await
                    .unwrap()
                    .unwrap();
                let pty = &mut mgr.find_pane_mut(pane).unwrap().pty;
                pty.ensure_spawned(80, 24).unwrap();
                pty.input_tx.send(b"exec sleep 30\n".to_vec()).unwrap();
                pane
            };
            (launch().await, launch().await)
        };
        state.read().await.tasks.update(id, |t| {
            t.outcome = Outcome::REPORT;
            t.phase = Phase::Ready;
            t.implementer_pane = Some(agent);
        });
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let mgr = state.read().await;
                if [agent, benchmark].into_iter().all(|id| {
                    crate::worktree::blocking_program(&mgr, id, TaskCaller::default()).is_some()
                }) {
                    break;
                }
                drop(mgr);
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let error = act(&state, id, TaskAction::Accept { force: false })
            .await
            .unwrap_err();
        assert!(
            error.contains("panes run") && error.contains("accept T1 --force"),
            "{error}"
        );
        assert!(crate::worktree::blocking_program(
            &*state.read().await,
            agent,
            TaskCaller::default()
        )
        .is_some());
        assert!(dir.exists());
        act(&state, id, TaskAction::Accept { force: true })
            .await
            .unwrap();
        assert!(get(&state, id).await.accepted);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn reports_survive_restart_and_accept_only_after_safe_cleanup() {
        let dir = crate::epics::Scratch::new();
        let repo = dir.join("repo");
        std::fs::create_dir(&repo).unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.name", "t"],
            &["config", "user.email", "t@t"],
            &["commit", "-q", "--allow-empty", "-m", "base"],
        ] {
            git::git(&repo, args).await.unwrap();
        }
        let load = || {
            Arc::new(tokio::sync::RwLock::new(crate::tasks::tests::loaded_from(
                dir.path(),
            )))
        };
        let state = load();
        let mut spec = crate::tasks::tests::spec();
        spec.repo = repo.display().to_string();
        spec.outcome = Outcome::REPORT;
        spec.stages.clear();
        let id = create(&*state.read().await, spec).unwrap();
        let accept = TaskAction::Accept { force: false };
        assert!(act(&state, id, accept.clone()).await.is_err());
        setup(&state, &get(&state, id).await).await.unwrap();
        let worktree = PathBuf::from(get(&state, id).await.worktree().unwrap());
        let initial = git::head(&worktree).await.unwrap();
        let remote = dir.join("remote.git");
        git::git(&repo, &["init", "--bare", remote.to_str().unwrap()])
            .await
            .unwrap();
        git::git(
            &repo,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        )
        .await
        .unwrap();
        let pane = Uuid::new_v4();
        {
            let mgr = state.read().await;
            mgr.tasks
                .update(id, |task| task.steps[0].pane_id = Some(pane));
            let done =
                |s: &str| super::super::report(&mgr, pane, ReportKind::Done, s, None, Some(1));
            assert!(done(&"é".repeat(MAX_REPORT / 2 + 1))
                .unwrap_err()
                .contains("Shorten"));
            assert_eq!(done("# Results"), Ok(id));
        }
        std::fs::write(worktree.join("experiment"), "data").unwrap();
        finish(&state, &get(&state, id).await, 0).await.unwrap();
        let ready = get(&state, id).await;
        assert_eq!(ready.readiness(), Some(Readiness::Report));
        assert!(ready.pr.is_none() && ready.check_rounds.is_empty());
        Runner::default().ready(&state, &ready).await.unwrap();
        drop(state);
        let state = load();
        resume_interrupted(&state).await;
        Runner::default().pass(&state).await;
        let ready = get(&state, id).await;
        assert_eq!(control::TaskState::of(&ready), control::TaskState::Ready);
        assert_eq!(ready.report_text(), Some("# Results"));
        assert_eq!(ready.ready_notified.len(), 1);
        for action in [
            TaskAction::Merge,
            TaskAction::SetMerge {
                merge: MergeMode::Auto,
            },
            TaskAction::FixChecks,
            TaskAction::ResolveConflicts,
        ] {
            assert!(act(&state, id, action)
                .await
                .unwrap_err()
                .contains("pull request task"));
        }
        act(
            &state,
            id,
            TaskAction::AddStages {
                stages: vec![ReviewStage {
                    reviewer: None,
                    fixer: Fixer::Reviewer,
                }],
            },
        )
        .await
        .unwrap();
        assert_eq!(get(&state, id).await.phase, Phase::Running);
        act(&state, id, TaskAction::MarkDone { summary: None })
            .await
            .unwrap();
        finish(&state, &get(&state, id).await, 1).await.unwrap();
        assert_eq!(get(&state, id).await.report_text(), Some("# Results"));
        assert_eq!(git::head(&worktree).await.unwrap(), initial);
        assert!(act(&state, id, accept.clone())
            .await
            .unwrap_err()
            .contains("uncommitted"));
        git::git(&worktree, &["add", "."]).await.unwrap();
        git::git(&worktree, &["commit", "-qm", "experiment"])
            .await
            .unwrap();
        let error = act(&state, id, accept).await.unwrap_err();
        assert!(
            error.contains("1 commit") && error.contains("accept T1 --force"),
            "{error}"
        );
        assert!(
            error.contains("Commits: ") && error.contains("experiment"),
            "{error}"
        );
        assert!(!error.contains("keep the branch") && !error.contains("Clean it up"));
        assert_eq!(get(&state, id).await.phase, Phase::Ready);
        act(&state, id, TaskAction::Accept { force: true })
            .await
            .unwrap();
        assert!(!worktree.exists());
        assert!(git::git(&repo, &["ls-remote", "origin"])
            .await
            .unwrap()
            .is_empty());
        let saved = get(&load(), id).await;
        assert!(saved.accepted && saved.cleaned_up());
        assert_eq!(saved.phase, Phase::Done);
        assert_eq!(saved.report_text(), Some("# Results"));
    }

    #[tokio::test]
    async fn finishes_only_on_the_tasks_branch() {
        let (parent, state, id) = repository().await;
        let worktree = parent.join("worktree");
        std::fs::write(worktree.join("new.txt"), "x").unwrap();
        // The base, then another branch: nothing is committed there.
        for args in [
            &["switch", "-q", "main"][..],
            &["switch", "-q", "-c", "other"],
        ] {
            git::git(&worktree, args).await.unwrap();
            let before = git::head(&worktree).await.unwrap();
            let error = finish(&state, &get(&state, id).await, 0).await.unwrap_err();
            assert!(error.contains("not the task's branch task-1"), "{error}");
            assert_eq!(git::head(&worktree).await.unwrap(), before);
        }
        // Renamed, as agents are told to.
        git::git(&worktree, &["switch", "-q", "task-1"])
            .await
            .unwrap();
        git::git(&worktree, &["branch", "-m", "1-fix"])
            .await
            .unwrap();
        // Canceled meanwhile: nothing moves on.
        let seen = get(&state, id).await;
        let update = async |f: fn(&mut Task)| {
            state.read().await.tasks.update(id, f);
        };
        update(|t| t.phase = Phase::Canceled).await;
        finish(&state, &seen, 0).await.unwrap();
        assert_eq!(get(&state, id).await.steps[0].ended_at, None);
        update(|t| t.phase = Phase::Running).await;
        finish(&state, &get(&state, id).await, 0).await.unwrap();
        let task = get(&state, id).await;
        assert_eq!(task.branch(), Some("1-fix"));
        assert!(task.steps[0].ended_at.is_some());
        // Not once a pull request tracks the name.
        git::git(&worktree, &["branch", "-m", "1-other"])
            .await
            .unwrap();
        let ws = task.workspace.as_ref().unwrap();
        assert!(workspaces::owns_branch(&worktree, ws, "1-other", true).await);
        assert!(!workspaces::owns_branch(&worktree, ws, "1-other", false).await);
    }

    #[tokio::test]
    async fn pushes_over_its_own_push_only() {
        let dir = crate::epics::Scratch::new();
        let (repo, remote) = (dir.join("repo"), dir.join("remote.git"));
        std::fs::create_dir(&repo).unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.name", "t"],
            &["config", "user.email", "t@t"],
            &["commit", "-q", "--allow-empty", "-m", "base"],
            &["init", "-q", "--bare", remote.to_str().unwrap()],
            &["remote", "add", "origin", remote.to_str().unwrap()],
        ] {
            git::git(&repo, args).await.unwrap();
        }
        let load = || {
            Arc::new(tokio::sync::RwLock::new(crate::tasks::tests::loaded_from(
                dir.path(),
            )))
        };
        let state = load();
        let mut spec = crate::tasks::tests::spec();
        spec.repo = repo.display().to_string();
        spec.stages.clear();
        let id = create(&*state.read().await, spec).unwrap();
        setup(&state, &get(&state, id).await).await.unwrap();
        let worktree = PathBuf::from(get(&state, id).await.worktree().unwrap());
        let branch = git::branch(&worktree).await.unwrap();
        let remote_head = async || {
            git::git(&remote, &["rev-parse", &format!("refs/heads/{branch}")])
                .await
                .unwrap()
        };
        // Finishes the next step, as if reported.
        let step = async |state: &AppState| {
            let index = {
                let mgr = state.read().await;
                mgr.tasks.update(id, |t| {
                    if !t.steps.is_empty() {
                        t.steps
                            .push(Step::new(StepKind::Fix, Some(0), t.implementer.clone()));
                    }
                    t.phase = Phase::Running;
                    let last = t.steps.last_mut().unwrap();
                    *last = reported(last.clone(), ReportKind::Done);
                    t.steps.len() - 1
                })
            };
            finish(state, &get(state, id).await, index.unwrap()).await
        };
        let amend = async || {
            std::fs::write(worktree.join(uuid::Uuid::new_v4().to_string()), "x").unwrap();
            git::git(&worktree, &["add", "-A"]).await.unwrap();
            git::git(&worktree, &["commit", "-q", "--amend", "-m", "rewritten"])
                .await
                .unwrap();
            git::head(&worktree).await.unwrap()
        };
        std::fs::write(worktree.join("a.txt"), "a").unwrap();
        step(&state).await.unwrap();
        let first = git::head(&worktree).await.unwrap();
        assert_eq!(remote_head().await, first);
        let pushed = get(&state, id).await.pushed.clone().unwrap();
        assert_eq!(
            (pushed.branch.as_str(), pushed.commit.as_str()),
            (branch.as_str(), first.as_str())
        );
        // Saved with the task.
        drop(state);
        let state = load();
        assert_eq!(get(&state, id).await.pushed, Some(pushed));
        // Rewritten: the push overwrites oodi's own.
        let rewritten = amend().await;
        step(&state).await.unwrap();
        assert_eq!(remote_head().await, rewritten);
        assert_eq!(
            get(&state, id).await.pushed.clone().unwrap().commit,
            rewritten
        );
        // Someone else pushes, then the agent rewrites: refused.
        let other = dir.join("other");
        git::git(
            &repo,
            &[
                "clone",
                "-q",
                "-b",
                &branch,
                remote.to_str().unwrap(),
                other.to_str().unwrap(),
            ],
        )
        .await
        .unwrap();
        let theirs = [
            "-c",
            "user.name=u",
            "-c",
            "user.email=u@u",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "theirs",
        ];
        git::git(&other, &theirs).await.unwrap();
        git::git(&other, &["push", "-q", "origin", "HEAD"])
            .await
            .unwrap();
        let theirs = git::head(&other).await.unwrap();
        amend().await;
        let error = step(&state).await.unwrap_err();
        assert!(
            error.contains(&format!(
                "The remote's {branch} has commits that oodi didn't push"
            )) && error.contains(&format!(
                "git pull --no-rebase origin 'refs/heads/{branch}'"
            )),
            "{error}"
        );
        assert!(
            !error.contains("hint:") && !error.contains("[rejected]"),
            "{error}"
        );
        assert_eq!(remote_head().await, theirs);
        assert_eq!(
            get(&state, id).await.pushed.clone().unwrap().commit,
            rewritten
        );
        // Merged, as the message says: a fast-forward.
        git::git(
            &worktree,
            &["pull", "-q", "--no-rebase", "--no-edit", "origin", &branch],
        )
        .await
        .unwrap();
        let index = get(&state, id).await.steps.len() - 1;
        finish(&state, &get(&state, id).await, index).await.unwrap();
        let merged = git::head(&worktree).await.unwrap();
        assert_eq!(remote_head().await, merged);
        // Mid-rebase, nothing is committed or pushed.
        amend().await;
        git::git(&worktree, &["rebase", "-q", "--exec", "false", "HEAD~1"])
            .await
            .unwrap_err();
        let error = step(&state).await.unwrap_err();
        assert!(error.contains("middle of a rebase"), "{error}");
        assert_eq!(remote_head().await, merged);
    }

    #[tokio::test]
    async fn cleans_up_renamed_branches_and_missing_worktrees() {
        for missing in [false, true] {
            let (parent, state, id) = repository().await;
            let (repo, worktree) = (parent.join("repo"), parent.join("worktree"));
            git::git(&worktree, &["branch", "-m", "1-fix"])
                .await
                .unwrap();
            if missing {
                std::fs::remove_dir_all(&worktree).unwrap();
            }
            let task = get(&state, id).await;
            clean_up(&state, &task, false, true, Running::Stop)
                .await
                .unwrap();
            let branches = git::git(&repo, &["branch", "--format=%(refname:short)"]).await;
            let branches = branches.unwrap();
            assert!(!branches.contains("1-fix"), "{missing}: {branches}");
            let listed = git::git(&repo, &["worktree", "list"]).await.unwrap();
            assert_eq!(listed.lines().count(), 1, "{listed}");
            let mgr = state.read().await;
            assert!(mgr.find_pane(task.shell_pane().unwrap()).is_none());
            assert!(get_sync(&mgr, id).cleaned_up());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn clean_up_stops_programs_left_in_the_worktree() {
        use super::super::tests::leave_preview;
        let (parent, state, id) = repository().await;
        let worktree = parent.join("worktree");
        let commands = ["TOKEN=hunter2 sleep 30", "sh -c 'sleep 31; true' hunter2"];
        let ws = get(&state, id).await.workspace.unwrap();
        let mut panes = leave_preview(&state, &ws, &commands).await;
        let merged = |t: &mut Task| t.phase = Phase::Merged;
        state.read().await.tasks.update(id, merged);
        Runner::default().pass(&state).await;
        let stuck = get(&state, id).await;
        assert_eq!(stuck.phase, Phase::Merged);
        // Logged, saved, and sent, so without arguments, which may be secrets.
        let error = stuck.attention.as_ref().unwrap().message.clone().unwrap();
        assert!(error.contains("signal-preview: sleep …"), "{error}");
        assert!(error.contains("signal-preview: sh …"), "{error}");
        assert!(!error.contains("hunter2"), "{error}");
        assert!(error.contains("stop programs running in it"), "{error}");
        assert!(worktree.exists());
        let list = async || programs(&*state.read().await, &stuck, TaskCaller::default());
        let shown = list().await;
        let labels: Vec<_> = shown.iter().map(|p| p.program.as_str()).collect();
        assert!(commands.iter().all(|c| labels.contains(c)), "{labels:?}");

        // Another starts while the user reads the list.
        panes.extend(leave_preview(&state, &ws, &["sleep 32"]).await);
        state.read().await.tasks.update(id, |t| {
            t.implementer_pane = Some(ws.shell_pane.unwrap());
        });
        for shown in [Vec::new(), shown] {
            let clean_up = TaskAction::CleanUp {
                keep_branch: true,
                programs: Some(shown),
            };
            let refused =
                crate::tasks::act_detailed(&state, id, clean_up, None, TaskCaller::default())
                    .await
                    .unwrap_err();
            assert!(!refused.error.contains("hunter2"), "{refused:?}");
            let [CleanupReason::Programs { programs }] = refused.reasons.as_slice() else {
                panic!("{refused:?}");
            };
            assert_eq!(programs.len(), 3);
            assert!(worktree.exists());
            let mgr = state.read().await;
            // Before anything stops, the task's agents too.
            assert!(mgr.find_pane(ws.shell_pane.unwrap()).is_some());
            assert!(panes.iter().all(|pane| mgr.find_pane(*pane).is_some()));
        }

        // As a client sends it back.
        let shown = serde_json::to_value(list().await).unwrap();
        let clean_up = serde_json::json!({
            "type": "clean_up", "keep_branch": true, "programs": shown,
        });
        act(&state, id, serde_json::from_value(clean_up).unwrap())
            .await
            .unwrap();
        assert!(!worktree.exists());
        let mgr = state.read().await;
        assert!(panes.iter().all(|pane| mgr.find_pane(*pane).is_none()));
        assert!(get_sync(&mgr, id).cleaned_up());
    }

    /// Without a list, as from the CLI, whatever runs there stops.
    #[cfg(unix)]
    #[tokio::test]
    async fn unconditional_clean_up_stops_every_program() {
        let (parent, state, id) = repository().await;
        let ws = get(&state, id).await.workspace.unwrap();
        super::super::tests::leave_preview(&state, &ws, &["sleep 30"]).await;
        state
            .read()
            .await
            .tasks
            .update(id, |t| t.phase = Phase::Merged);
        let clean_up = TaskAction::CleanUp {
            keep_branch: true,
            programs: None,
        };
        act(&state, id, clean_up).await.unwrap();
        assert!(!parent.join("worktree").exists());
    }

    /// What `only_the_asking_cli_is_not_a_program` runs in a pane.
    #[test]
    fn stands_in_for_the_cli() {
        if std::env::var_os("OODI_TEST_STAND_IN").is_some() {
            std::thread::sleep(Duration::from_secs(30));
        }
    }

    /// The CLI that asks doesn't count, but any other oodi command does.
    #[cfg(unix)]
    #[tokio::test]
    async fn only_the_asking_cli_is_not_a_program() {
        let (parent, state, id) = repository().await;
        let worktree = parent.join("worktree");
        let ws = get(&state, id).await.workspace.unwrap();
        // Named as the CLI is: Linux names a process after the link it was
        // started by, macOS after the file.
        let oodi = parent.join("oodi");
        let exe = std::env::current_exe().unwrap();
        if cfg!(target_os = "macos") {
            std::fs::copy(exe, &oodi).unwrap();
        } else {
            std::os::unix::fs::symlink(exe, &oodi).unwrap();
        }
        let command = format!(
            "exec env OODI_TEST_STAND_IN=1 {} --exact tasks::runner::tests::stands_in_for_the_cli",
            oodi.display()
        );
        let pane = super::super::tests::leave_preview(&state, &ws, &[&command]).await[0];
        tokio::time::timeout(Duration::from_secs(5), async {
            while state
                .read()
                .await
                .find_pane(pane)
                .and_then(|p| p.pty.foreground_program())
                .as_deref()
                != Some("oodi")
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let task = get(&state, id).await;
        let automatic = clean_up(&state, &task, true, false, Running::default()).await;
        let error = automatic.unwrap_err().error;
        assert!(error.contains("signal-preview: "), "{error}");
        assert!(worktree.exists());
        let pgrp = {
            let mgr = state.read().await;
            let found = mgr.find_pane(pane).unwrap();
            assert_eq!(programs(&mgr, &task, TaskCaller::default()).len(), 1);
            found.pty.foreground_pgrp()
        };
        let caller = |pane, pgrp| TaskCaller {
            pane: Some(pane),
            pgrp,
            peer: None,
        };
        // Another pane's, or an earlier command in this one.
        for other in [
            caller(ws.shell_pane.unwrap(), pgrp),
            caller(pane, Some(1)),
            caller(pane, None),
        ] {
            let refused = crate::worktree::remove(&state, pane, other).await;
            assert!(refused.is_err());
        }
        crate::worktree::remove(&state, pane, caller(pane, pgrp))
            .await
            .unwrap();
        assert!(!worktree.exists());
    }

    /// The list and the removal see the same panes, however the worktree and
    /// the panes' directories are spelled.
    #[cfg(unix)]
    #[tokio::test]
    async fn lists_programs_in_worktrees_under_symlinks() {
        let (parent, state, id) = repository().await;
        let physical = crate::pane_git::real_path(&parent.join("worktree"));
        let alias = parent.join("alias");
        std::os::unix::fs::symlink(physical.parent().unwrap(), &alias).unwrap();
        let ws = get(&state, id).await.workspace.unwrap();
        let real = workspaces::Workspace {
            worktree: Some(physical.display().to_string()),
            ..ws
        };
        super::super::tests::leave_preview(&state, &real, &["sleep 30"]).await;
        state.read().await.tasks.set_workspace(id, |w| {
            w.worktree = Some(alias.join("worktree").display().to_string());
        });
        let task = get(&state, id).await;
        let shown = programs(&*state.read().await, &task, TaskCaller::default());
        assert_eq!(shown.len(), 1);
        let refused = clean_up(&state, &task, true, true, Running::Confirmed(&[])).await;
        assert_eq!(refused.unwrap_err().reasons.len(), 1);
        let confirmed = Running::Confirmed(&shown);
        clean_up(&state, &task, true, true, confirmed)
            .await
            .unwrap();
        assert!(!physical.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn clean_up_leaves_programs_in_worktrees_it_keeps() {
        for shared in [false, true] {
            let (parent, state, id) = repository().await;
            let worktree = parent.join("worktree");
            let ws = get(&state, id).await.workspace.unwrap();
            let panes = super::super::tests::leave_preview(&state, &ws, &["sleep 30; true"]).await;
            state.read().await.tasks.update(id, |t| {
                t.phase = Phase::Merged;
            });
            if shared {
                state.read().await.workspaces.transact(|saved| {
                    saved.insert(|other| workspaces::Workspace {
                        id: other,
                        owner: None,
                        ..ws.clone()
                    })
                });
            } else {
                let lock = ["worktree", "lock", worktree.to_str().unwrap()];
                git::git(&parent.join("repo"), &lock).await.unwrap();
            }
            let task = get(&state, id).await;
            let listed = programs(&*state.read().await, &task, TaskCaller::default()).len();
            assert_eq!(listed, usize::from(!shared));
            let cleaned = clean_up(&state, &task, true, true, Running::Stop).await;
            match shared {
                true => cleaned.unwrap(),
                false => assert!(cleaned.unwrap_err().error.contains("locked")),
            }
            assert!(worktree.exists());
            assert!(state.read().await.find_pane(panes[0]).is_some());
        }
    }

    /// Its foreground program is oodi's own host, which doesn't hold a
    /// worktree by itself.
    #[cfg(unix)]
    #[tokio::test]
    async fn automatic_clean_up_keeps_chats_at_work() {
        let (parent, state, id) = repository().await;
        let worktree = parent.join("worktree");
        let ws = get(&state, id).await.workspace.unwrap();
        let panes = super::super::tests::leave_preview(&state, &ws, &["sleep 30; true"]).await;
        let pane = panes[0];
        state.write().await.find_pane_mut(pane).unwrap().chat =
            Some(crate::chat::store::PaneChat {
                id: Uuid::new_v4(),
                agent: AgentCli::Claude,
                session_id: None,
                limit: None,
            });
        set_state(&state, pane, AgentState::Working).await;
        let error = clean_up(
            &state,
            &get(&state, id).await,
            true,
            false,
            Running::default(),
        )
        .await
        .unwrap_err()
        .error;
        assert!(error.contains("signal-preview: claude"), "{error}");
        assert!(worktree.exists());
        set_state(&state, pane, AgentState::Idle).await;
        clean_up(
            &state,
            &get(&state, id).await,
            true,
            false,
            Running::default(),
        )
        .await
        .unwrap();
        assert!(!worktree.exists());
    }

    #[tokio::test]
    async fn clean_up_keeps_branches_that_are_not_the_tasks() {
        let (parent, state, id) = repository().await;
        let (repo, worktree) = (parent.join("repo"), parent.join("worktree"));
        git::git(&worktree, &["switch", "-q", "-c", "other"])
            .await
            .unwrap();
        clean_up(&state, &get(&state, id).await, false, true, Running::Stop)
            .await
            .unwrap();
        let branches = git::git(&repo, &["branch"]).await.unwrap();
        assert!(branches.contains("other"), "{branches}");
        assert!(!branches.contains("task-1"), "{branches}");
    }

    #[tokio::test]
    async fn merged_cleanup_resumes_only_in_the_original_directory() {
        for replaced in [false, true] {
            let (parent, state, id) = repository().await;
            let dir = parent.join("worktree");
            std::fs::write(dir.join("tracked"), "content").unwrap();
            git::git(&dir, &["add", "tracked"]).await.unwrap();
            git::git(&dir, &["commit", "-qm", "change"]).await.unwrap();
            let head = git::head(&dir).await.unwrap();
            state.read().await.tasks.update(id, |task| {
                task.phase = Phase::Merged;
                let mut pull = pr(&head, None);
                pull.status = PrStatus::Merged;
                task.pr = Some(pull);
            });
            interrupt_removal(&state, id).await;
            if replaced {
                std::fs::rename(&dir, parent.join("old")).unwrap();
                std::fs::create_dir(&dir).unwrap();
                std::fs::write(dir.join("new"), "keep").unwrap();
            }
            act(
                &state,
                id,
                TaskAction::CleanUp {
                    keep_branch: true,
                    programs: None,
                },
            )
            .await
            .unwrap();
            assert!(get(&state, id).await.workspace.unwrap().cleaned_up());
            assert!(state
                .read()
                .await
                .workspaces
                .removals
                .lock()
                .unwrap()
                .is_empty());
            assert_eq!(dir.exists(), replaced);
            if replaced {
                assert_eq!(std::fs::read_to_string(dir.join("new")).unwrap(), "keep");
            }
            assert!(
                git::git(&parent.join("repo"), &["branch", "--list", "task-1"])
                    .await
                    .unwrap()
                    .is_empty()
            );
        }
    }

    #[tokio::test]
    async fn canceled_cleanup_respects_branch_choice_even_after_merge() {
        for keep_branch in [false, true] {
            let (parent, state, id) = repository().await;
            let head = git::head(&parent.join("worktree")).await.unwrap();
            state.read().await.tasks.update(id, |task| {
                task.phase = Phase::Canceled;
                let mut pull = pr(&head, None);
                pull.status = PrStatus::Merged;
                task.pr = Some(pull);
            });
            act(
                &state,
                id,
                TaskAction::CleanUp {
                    keep_branch,
                    programs: None,
                },
            )
            .await
            .unwrap();
            let branch = git::git(&parent.join("repo"), &["branch", "--list", "task-1"])
                .await
                .unwrap();
            assert_eq!(!branch.is_empty(), keep_branch);
        }
    }

    #[tokio::test]
    async fn manual_cleanup_deletes_only_work_in_the_merged_pr() {
        for (phase, newer, known) in [
            (Phase::Merged, false, true),
            (Phase::Merged, true, true),
            (Phase::Merged, false, false),
            (Phase::Ready, false, true),
            (Phase::Canceled, false, true),
        ] {
            let (parent, state, id) = repository().await;
            let worktree = parent.join("worktree");
            git::git(
                &worktree,
                &["commit", "-q", "--allow-empty", "-m", "feature"],
            )
            .await
            .unwrap();
            let head = git::head(&worktree).await.unwrap();
            if newer {
                git::git(&worktree, &["commit", "-q", "--allow-empty", "-m", "later"])
                    .await
                    .unwrap();
            }
            state.read().await.tasks.update(id, |task| {
                task.phase = phase;
                let mut pull = pr(&head, None);
                if phase == Phase::Merged {
                    pull.status = PrStatus::Merged;
                }
                if !known {
                    pull.head = None;
                }
                task.pr = Some(pull);
            });
            act(
                &state,
                id,
                TaskAction::CleanUp {
                    keep_branch: true,
                    programs: None,
                },
            )
            .await
            .unwrap();
            assert!(!worktree.exists());
            let branch = git::git(&parent.join("repo"), &["branch", "--list", "task-1"])
                .await
                .unwrap();
            assert_eq!(
                branch.is_empty(),
                phase == Phase::Merged && !newer && known,
                "{phase:?}, newer={newer}, known={known}"
            );
        }
    }

    #[tokio::test]
    async fn merged_cleanup_only_deletes_the_remote_branch_at_the_pr_head() {
        for remote_branch in ["missing", "merged", "newer"] {
            let (parent, state, id) = repository().await;
            let repo = parent.join("repo");
            let remote = parent.join("origin.git");
            let head = git::head(&repo).await.unwrap();
            let origin = remote.to_str().unwrap();
            git::git(&repo, &["clone", "-q", "--bare", ".", origin])
                .await
                .unwrap();
            git::git(&repo, &["remote", "add", "origin", origin])
                .await
                .unwrap();
            git::git(&remote, &["tag", "task-1", &head]).await.unwrap();
            if remote_branch == "missing" {
                git::git(&remote, &["branch", "-D", "task-1"])
                    .await
                    .unwrap();
            } else if remote_branch == "newer" {
                git::git(&repo, &["commit", "-qm", "later", "--allow-empty"])
                    .await
                    .unwrap();
                git::git(
                    &remote,
                    &["fetch", repo.to_str().unwrap(), "HEAD:refs/heads/task-1"],
                )
                .await
                .unwrap();
            }
            state.read().await.tasks.update(id, |task| {
                task.phase = Phase::Merged;
                let mut pull = pr(&head, None);
                pull.status = PrStatus::Merged;
                task.pr = Some(pull);
            });
            act(
                &state,
                id,
                TaskAction::CleanUp {
                    keep_branch: true,
                    programs: None,
                },
            )
            .await
            .unwrap();
            assert_eq!(
                git::git(&remote, &["rev-parse", "refs/tags/task-1"])
                    .await
                    .unwrap(),
                head
            );
            let branch = git::git(&remote, &["branch", "--list", "task-1"])
                .await
                .unwrap();
            assert_eq!(branch.is_empty(), remote_branch != "newer");
        }
    }

    #[tokio::test]
    async fn merged_tasks_keep_branches_with_newer_commits() {
        let (parent, _state, _id) = repository().await;
        let (repo, worktree) = (parent.join("repo"), parent.join("worktree"));
        let merged = git::head(&worktree).await.unwrap();
        assert!(git::holds_branch(&repo, "task-1", &merged).await);
        git::git(&worktree, &["commit", "-q", "--allow-empty", "-m", "b"])
            .await
            .unwrap();
        assert!(!git::holds_branch(&repo, "task-1", &merged).await);
        let newer = git::head(&worktree).await.unwrap();
        git::git(&worktree, &["reset", "-q", "--hard", &merged])
            .await
            .unwrap();
        assert!(git::holds_branch(&repo, "task-1", &newer).await);
        assert!(git::holds_branch(&repo, "gone", &merged).await);
    }

    #[tokio::test]
    async fn reopens_a_closed_window() {
        let (_parent, state, id) = repository().await;
        let seen = get(&state, id).await;
        {
            let mut mgr = state.write().await;
            mgr.kill_pane_by_id(seen.shell_pane().unwrap()).unwrap();
            broadcast_state(&mgr);
        }
        // The workspace forgets the window but stays active.
        let closed = get(&state, id).await;
        assert_eq!((closed.window_id(), closed.shell_pane()), (None, None));
        let phase = closed.workspace.as_ref().unwrap().phase;
        assert_eq!(phase, crate::workspaces::WorkspacePhase::Active);
        let workspace = seen.task.workspace.unwrap();
        let running = move |mgr: &SessionManager| {
            mgr.tasks.get(id).is_some_and(|t| t.phase == Phase::Running)
        };
        let reopen =
            async || workspaces::reopen_window(&state, workspace, &running, Unsaved::Keep).await;
        let pane = reopen().await.unwrap();
        let task = get(&state, id).await;
        assert!(pane.is_some() && task.shell_pane() == pane);
        assert_ne!(task.window_id(), seen.window_id());
        {
            let mgr = state.read().await;
            assert_eq!(workspaces::window_of(&mgr, pane.unwrap()), task.window_id());
        }
        // Canceled meanwhile: none is left open.
        let panes = async || {
            let mgr = state.read().await;
            mgr.sessions
                .iter()
                .flat_map(|s| &s.windows)
                .map(|w| w.panes.len())
                .sum::<usize>()
        };
        let before = panes().await;
        state
            .read()
            .await
            .tasks
            .update(id, |t| t.phase = Phase::Canceled);
        assert_eq!(reopen().await.unwrap(), None);
        assert_eq!(panes().await, before);
    }

    #[tokio::test]
    async fn sandboxed_sessions_are_not_used() {
        let (parent, state, id) = repository().await;
        let repo = parent.join("repo");
        let task = get(&state, id).await;
        let ws = task.workspace.clone().unwrap();
        let task_session = async |ws, repo| {
            workspaces::lifecycle::session(&mut *state.write().await, ws, repo).await
        };
        let named = async |name: &str| {
            let mgr = state.read().await;
            mgr.sessions.iter().find(|s| s.name == name).unwrap().id
        };
        let local = named("repo").await;
        assert_eq!(task_session(&ws, &repo).await, (local, false));
        {
            let mut mgr = state.write().await;
            let session = mgr.sessions.iter_mut().find(|s| s.id == local).unwrap();
            session.runtime = crate::session::Runtime::Multipass {
                mounts: vec![repo.to_string_lossy().into_owned()],
                shell: crate::multipass::GuestShell::Bash,
            };
        }
        let (session, created) = task_session(&ws, &repo).await;
        assert!(session != local && created);
    }

    #[tokio::test]
    async fn canceled_tasks_get_no_attention_or_panes() {
        let (_parent, state, id) = repository().await;
        state.read().await.tasks.update(id, |t| {
            t.steps[0].report = None;
        });
        let seen = get(&state, id).await;
        state
            .read()
            .await
            .tasks
            .update(id, |t| t.phase = Phase::Canceled);
        let mut events = state.read().await.events().subscribe();
        let need = Some((AttentionReason::Error, Some("late".into()), None));
        attend(&state, &seen, need).await;
        assert!(get(&state, id).await.attention.is_none());
        assert!(events.try_recv().is_err());
        let panes = async || {
            let mgr = state.read().await;
            mgr.sessions
                .iter()
                .flat_map(|s| &s.windows)
                .map(|w| w.panes.len())
                .sum::<usize>()
        };
        let before = panes().await;
        launch(&state, &seen, 0).await.unwrap();
        assert_eq!(panes().await, before);
    }

    /// A ready task whose implementation was pushed as `a` at time 1000.
    fn ready_task() -> Task {
        let mut task = task_of(&[]);
        let mut implement = reported(
            Step::new(StepKind::Implement, None, task.implementer.clone()),
            ReportKind::Done,
        );
        implement.head = Some("a".into());
        implement.ended_at = Some(1000);
        task.steps.push(implement);
        task.phase = Phase::Ready;
        task
    }

    fn pr(head: &str, checks: Option<ChecksStatus>) -> TaskPr {
        TaskPr {
            forge: crate::forge::Forge::Github,
            number: 7,
            url: "u".into(),
            status: PrStatus::Open,
            checks,
            failed: Vec::new(),
            head: Some(head.into()),
            auto_merge: false,
            conflicts: false,
            base: None,
            checks_done: 0,
            checks_total: 0,
        }
    }

    /// The task after a check fix that ended on `head`.
    fn fixed(mut task: Task, head: &str, at: u64) -> Task {
        fix_checks(&mut task);
        let step = task.steps.last_mut().unwrap();
        step.head = Some(head.into());
        step.ended_at = Some(at);
        step.report = Some(Report {
            kind: ReportKind::Done,
            summary: "The test is flaky.".into(),
            findings: None,
            by_user: false,
        });
        task.phase = Phase::Ready;
        task
    }

    #[test]
    fn each_ready_run_of_steps_gets_a_round_of_checks() {
        let mut task = ready_task();
        task.pr = Some(pr("a", None));
        let mut running = pr("a", Some(ChecksStatus::Pending));
        running.checks_done = 1;
        running.checks_total = 3;
        record_checks(&mut task, &pr("z", None), &Checks::Stale, 1001);
        let round = task.current_round().unwrap();
        assert_eq!(
            (round.state, round.head.as_deref()),
            (ChecksState::Waiting, Some("a"))
        );
        record_checks(&mut task, &running, &Checks::Pending, 1010);
        let round = task.current_round().unwrap();
        assert_eq!(
            (round.state, round.done, round.total),
            (ChecksState::Running, 1, 3)
        );
        assert_eq!(
            (round.after, round.started_at, round.ended_at),
            (1, 1001, None)
        );
        // Failed: a fix follows the round, and its own starts once it's ready.
        let mut failed = pr("a", Some(ChecksStatus::Failure));
        failed.failed = vec![super::super::FailedCheck {
            name: "CI / test".into(),
            url: None,
        }];
        record_checks(&mut task, &failed, &Checks::Fix, 1020);
        record_checks(&mut task, &failed, &Checks::Fix, 1030);
        assert_eq!(task.current_round().unwrap().ended_at, Some(1020));
        let mut task = fixed(task, "b", 2000);
        assert!(task.current_round().is_none());
        record_checks(
            &mut task,
            &pr("b", Some(ChecksStatus::Success)),
            &Checks::Passed,
            2070,
        );
        assert_eq!(task.check_rounds.len(), 2);
        let [first, second] = &task.check_rounds[..] else {
            unreachable!()
        };
        assert_eq!((first.after, first.state), (1, ChecksState::Failed));
        assert_eq!(first.failed.len(), 1);
        assert_eq!((second.after, second.state), (2, ChecksState::Passed));
        // Someone pushed: a new round runs.
        record_checks(
            &mut task,
            &pr("c", Some(ChecksStatus::Pending)),
            &Checks::Pending,
            2100,
        );
        assert_eq!(task.check_rounds[1].state, ChecksState::Passed);
        assert_eq!(task.check_rounds[2].ended_at, None);
        // A conflict stops them, and the resolution starts another round.
        let mut conflicting = pr("c", Some(ChecksStatus::Pending));
        conflicting.conflicts = true;
        record_checks(&mut task, &conflicting, &Checks::Pending, 2110);
        assert_eq!(task.check_rounds[2].state, ChecksState::Stopped);
        resolve_conflicts(&mut task);
        assert_eq!(task.check_rounds[2].ended_at, Some(2110));
        // Not recorded while the resolution runs.
        record_checks(&mut task, &pr("c", None), &Checks::Pending, 2120);
        assert_eq!(task.check_rounds.len(), 3);
    }

    #[test]
    fn an_ended_pull_request_preserves_an_observed_check_result() {
        let mut task = ready_task();
        let mut result = pr("a", Some(ChecksStatus::Success));
        result.status = PrStatus::Merged;
        record_checks(&mut task, &result, &Checks::Pending, 1010);
        assert_eq!(task.current_round().unwrap().state, ChecksState::Passed);

        let mut task = ready_task();
        result.status = PrStatus::Closed;
        result.checks = Some(ChecksStatus::Pending);
        record_checks(&mut task, &result, &Checks::Pending, 1010);
        assert_eq!(task.current_round().unwrap().state, ChecksState::Stopped);
    }

    #[test]
    fn moving_on_ends_a_round_of_checks() {
        let mut task = ready_task();
        record_checks(
            &mut task,
            &pr("a", Some(ChecksStatus::Pending)),
            &Checks::Pending,
            1010,
        );
        task.end_checks();
        assert_eq!(task.current_round().unwrap().state, ChecksState::Stopped);
        assert!(task.current_round().unwrap().ended_at.is_some());
        // Failed checks the user has fixed before the rest ended.
        let mut task = ready_task();
        let mut failing = pr("a", Some(ChecksStatus::Pending));
        failing.failed = vec![super::super::FailedCheck {
            name: "lint".into(),
            url: None,
        }];
        record_checks(&mut task, &failing, &Checks::Pending, 1010);
        fix_checks(&mut task);
        assert_eq!(task.check_rounds[0].state, ChecksState::Failed);
    }

    #[test]
    fn failed_checks_go_back_to_the_implementer_a_few_times() {
        let failure = Some(ChecksStatus::Failure);
        let task = ready_task();
        assert_eq!(
            judge_checks(&task, &pr("a", failure), 0, 3, 1010),
            Checks::Fix
        );
        assert!(matches!(
            judge_checks(&task, &pr("a", failure), 0, 0, 1010),
            Checks::Failed(m) if m == "Checks failed on the pull request."
        ));

        let mut started = task.clone();
        fix_checks(&mut started);
        assert_eq!(started.phase, Phase::Running);
        let step = started.steps.last().unwrap();
        assert_eq!(
            (step.kind, step.agent.cli),
            (StepKind::FixChecks, AgentCli::Claude)
        );
        assert!(next_step(&started, step).is_none(), "then the checks again");

        // The forge still shows the last head's failure right after a push.
        let once = fixed(task.clone(), "b", 2000);
        assert_eq!(
            judge_checks(&once, &pr("a", failure), 0, 3, 2010),
            Checks::Stale
        );
        assert_eq!(
            judge_checks(&once, &pr("b", failure), 0, 3, 2010),
            Checks::Fix
        );
        // Long after, a head oodi didn't push (the user's) counts.
        assert_eq!(
            judge_checks(&once, &pr("z", failure), 0, 3, 9000),
            Checks::Fix
        );

        // The limit, and a fix that changed nothing, leave it to the user.
        let thrice = fixed(fixed(once.clone(), "c", 3000), "d", 4000);
        assert!(matches!(
            judge_checks(&thrice, &pr("d", failure), 0, 3, 4010),
            Checks::Failed(m) if m.contains("after 3 fixes")
        ));
        let unchanged = fixed(once, "b", 3000);
        assert!(matches!(
            judge_checks(&unchanged, &pr("b", failure), 0, 3, 3010),
            Checks::Failed(m) if m.ends_with("changed nothing: The test is flaky.")
        ));
    }

    #[test]
    fn conflicts_go_back_to_the_implementer_a_few_times() {
        let judge_conflicts = |task: &Task| super::judge_conflicts(&unplaced(task.clone()));
        let mut task = ready_task();
        task.requested_base = Some("main".into());
        assert_eq!(judge_conflicts(&task), Ok(()));
        let mut started = task.clone();
        resolve_conflicts(&mut started);
        assert_eq!(started.phase, Phase::Running);
        let step = started.steps.last().unwrap();
        assert!(step.kind.follows_up());
        assert!(next_step(&started, step).is_none(), "then the checks again");

        let resolved = |mut task: Task, head: &str| {
            resolve_conflicts(&mut task);
            task.steps.last_mut().unwrap().head = Some(head.into());
            task.phase = Phase::Ready;
            task
        };
        let once = resolved(task.clone(), "b");
        assert_eq!(judge_conflicts(&once), Ok(()), "the base may have moved on");
        let unchanged = resolved(task.clone(), "a");
        assert_eq!(
            judge_conflicts(&unchanged),
            Err(
                "The pull request conflicts with main, and the implementer changed nothing.".into()
            )
        );
        let thrice = resolved(resolved(once.clone(), "c"), "d");
        assert!(judge_conflicts(&thrice).is_err_and(|m| m.contains("after 3 resolutions")));
        // Counted in a row: a check fix between starts over.
        let mut between = resolved(once, "c");
        fix_checks(&mut between);
        between.steps.last_mut().unwrap().head = Some("e".into());
        between.phase = Phase::Ready;
        assert_eq!(judge_conflicts(&resolved(between, "f")), Ok(()));
    }

    #[test]
    fn checks_yet_to_start_are_waited_for() {
        // Even on a first push, CI may not have started.
        let none = pr("a", None);
        assert_eq!(
            judge_checks(&ready_task(), &none, 0, 3, 1010),
            Checks::Pending
        );
        let task = fixed(ready_task(), "b", 2000);
        let none = pr("b", None);
        assert_eq!(judge_checks(&task, &none, 0, 3, 2010), Checks::Pending);
        // Not forever: a repository may have no checks.
        assert_eq!(
            judge_checks(&task, &none, 0, 3, 2000 + CHECKS_GRACE),
            Checks::Passed
        );
        let pending = Some(ChecksStatus::Pending);
        assert_eq!(
            judge_checks(&task, &pr("b", pending), 0, 3, 2010),
            Checks::Pending
        );
        let success = Some(ChecksStatus::Success);
        assert_eq!(
            judge_checks(&task, &pr("b", success), 0, 3, 2010),
            Checks::Pending,
            "more may start"
        );
        assert_eq!(
            judge_checks(&task, &pr("b", success), 0, 3, 2000 + SETTLE),
            Checks::Passed
        );
        // Someone else's push, long after oodi's.
        let none = pr("z", None);
        let seen = 9000;
        assert_eq!(
            judge_checks(&task, &none, seen, 3, seen + 10),
            Checks::Pending
        );
        assert_eq!(
            judge_checks(&task, &none, seen, 3, seen + CHECKS_GRACE),
            Checks::Passed
        );
    }

    /// With workspaces.json damaged, what belongs to a task's workspace isn't
    /// known: its own pane stays, and a merged task isn't finished.
    #[tokio::test]
    async fn tasks_whose_workspace_did_not_load_are_held() {
        use super::super::tests::{manager, spec};
        let scratch = crate::epics::Scratch::new();
        let path = scratch.path().join(super::super::FILE_NAME);
        let mut mgr = manager();
        let session = mgr.create_session(None).await;
        mgr.create_session(Some("other".into())).await;
        let found = mgr.sessions.iter().find(|s| s.id == session).unwrap();
        let pane = found.windows[0].panes[0].id;
        let promoted = create(&mgr, spec()).unwrap();
        let merged = create(&mgr, spec()).unwrap();
        mgr.tasks
            .set_workspace(promoted, |w| w.shell_pane = Some(pane));
        mgr.tasks.set_workspace(merged, |_| {});
        mgr.tasks.update(promoted, |task| {
            task.phase = Phase::Running;
            let mut step = Step::new(StepKind::Implement, None, agent(AgentCli::Claude));
            step.pane_id = Some(pane);
            step.launched = true;
            task.steps = vec![step];
        });
        mgr.tasks.update(merged, |task| task.phase = Phase::Merged);
        std::fs::write(
            &path,
            serde_json::to_vec(&mgr.tasks.inner.lock().unwrap().saved).unwrap(),
        )
        .unwrap();
        std::fs::write(scratch.path().join(workspaces::FILE_NAME), "{").unwrap();
        // Also at a later start, with the damage only in the copy.
        for _ in 0..2 {
            mgr.tasks.load(path.clone());
        }
        let state: AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        resume_interrupted(&state).await;
        Runner::default().pass(&state).await;
        for id in [promoted, merged] {
            for action in [
                TaskAction::CleanUp {
                    keep_branch: false,
                    programs: None,
                },
                TaskAction::Cancel {
                    keep_workspace: false,
                },
                TaskAction::Delete,
            ] {
                let refused = act(&state, id, action).await.unwrap_err();
                assert!(refused.contains("didn't load"), "{refused}");
            }
        }
        let mgr = state.read().await;
        assert!(mgr.find_pane(pane).is_some());
        assert!(mgr.tasks.get(promoted).unwrap().steps[0].launched);
        for (id, phase) in [(promoted, Phase::Running), (merged, Phase::Merged)] {
            let task = mgr.tasks.get(id).unwrap();
            assert_eq!(task.phase, phase);
            let message = task.attention.unwrap().message.unwrap();
            assert!(message.contains("didn't load"), "{message}");
        }
    }
}
