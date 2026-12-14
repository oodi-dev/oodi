//! Reassign just the current usage hold, under the manager's write lock.

use uuid::Uuid;

use super::{borrowed, now, runner, AgentSpec, Interface, LimitPause, StepKind, Task, Workspace};
use crate::session::manager::SessionManager;
use crate::ws::control::broadcast_state;
use crate::AppState;

const STALE: &str = "The step or its usage hold changed. Check the task again.";

/// The task and (for a planner) epic are locked. No pane changes here.
pub(super) fn reassign(
    mgr: &SessionManager,
    task: &mut Task,
    workspace: Option<&Workspace>,
    number: usize,
    hold: Uuid,
    agent: AgentSpec,
) -> Result<Option<LimitPause>, String> {
    let step = task.current_step().ok_or("No step is running")?;
    if task.steps.len() != number
        || step.report.is_some()
        || step.reported_at.is_some()
        || step.ended_at.is_some()
        || task.finished_at.is_some()
        || task.owner != crate::team::actor()
        || task.attention.as_ref().is_some_and(|a| a.reason.holds())
    {
        return Err(STALE.into());
    }
    super::changing_stages(task)?;
    if task.interface == Interface::Tui {
        agent.check_terminal_effort()?;
    }
    let wait = task
        .limit_wait
        .as_ref()
        .filter(|w| w.id == hold)
        .ok_or(STALE)?;
    let live = runner::limit_wait(mgr, task, number - 1).ok_or(STALE)?;
    if !wait.same_hold(&live) || wait.until != live.until || wait.until <= now() {
        return Err(STALE.into());
    }
    if agent.cli == step.agent.cli || agent.cli == wait.agent {
        return Err("Choose a different provider for the held step".into());
    }
    if let Some(pause) = wait.pause {
        let pane = mgr.find_pane(pause.pane).ok_or(STALE)?;
        let launched_here = task.steps.iter().any(|s| {
            s.new_agent
                && s.pane_id == Some(pause.pane)
                && s.chat.as_ref().is_some_and(|c| c.id == pause.chat)
        });
        if task.interface != Interface::Chat
            || wait.agent != step.agent.cli
            || pane.owner != task.owner
            || pane.pty.is_guest()
            || pane.chat.as_ref().map(|c| c.id) != Some(pause.chat)
            || !launched_here
            || borrowed(workspace, pause.pane)
            || task
                .steps
                .iter()
                .any(|s| s.adopted && s.pane_id == Some(pause.pane))
            || step.adopted
            || pane.pty.input_tx.draft()
            || !mgr.chats.can_switch(pause.pane, pause.seq)
        {
            return Err("The paused chat is borrowed, in use or already resuming".into());
        }
    }

    // A reviewer's replacement belongs only to this stage. Self-review and
    // fixes go to the implementer, including future fixes and checks.
    let implementer = task.by_implementer(step);
    match step.kind {
        StepKind::Plan | StepKind::Revise => {
            task.plan.as_mut().ok_or(STALE)?.planner = agent.clone();
            task.planner_pane = None;
        }
        StepKind::PlanReview => {
            task.plan
                .as_mut()
                .and_then(|p| p.review.as_mut())
                .ok_or(STALE)?
                .reviewer = agent.clone();
        }
        StepKind::Review => {
            let stage = step.stage.ok_or(STALE)?;
            *task
                .stages
                .get_mut(stage)
                .and_then(|s| s.reviewer.as_mut())
                .ok_or(STALE)? = agent.clone();
        }
        StepKind::Implement
        | StepKind::SelfReview
        | StepKind::Fix
        | StepKind::FixChecks
        | StepKind::ResolveConflicts => {
            // The replacement implements separately from the earlier planner.
            task.planner_implements = false;
        }
    }
    if implementer {
        task.implementer = agent.clone();
        task.implementer_pane = None;
    }
    let step = &mut task.steps[number - 1];
    if let Some(pause) = live.pause {
        step.retired_pauses.push(pause);
    }
    if step.launched {
        step.restart();
    }
    step.adopted = false;
    step.chat = None;
    step.quoted = None;
    step.agent = agent;
    task.attention = None;
    task.set_limit_wait(None);
    Ok(live.pause)
}

/// Still under the manager write lock, so no prompt, resume or host event
/// can come between checking the pause and canceling it.
pub(super) fn retire(state: &AppState, mgr: &mut SessionManager, pause: LimitPause) {
    let pane = pause.pane;
    let chat = mgr
        .chats
        .dont_resume(pane, pause.seq)
        .expect("checked under write lock");
    if let Some(pane) = mgr.find_pane_mut(pane) {
        pane.chat = Some(chat);
    }
    // A hostless chat or a reused pane is no longer ours to close.
    if super::stop_chat(mgr, pane) {
        let state = state.clone();
        let typed = mgr.find_pane(pane).map(|p| p.pty.input_tx.typed());
        tokio::spawn(async move {
            super::wait_for_chats_to_stop(&state, &[pane]).await;
            let mut mgr = state.write().await;
            let idle = mgr.find_pane(pane).is_some_and(|p| {
                p.chat.is_none()
                    && Some(p.pty.input_tx.typed()) == typed
                    && p.pty.foreground_program().is_none()
            });
            if idle && mgr.kill_pane_by_id(pane).is_ok() {
                broadcast_state(&mgr);
            }
        });
    }
    broadcast_state(mgr);
}

/// tasks.json may have been saved before the pane snapshot. Restore the
/// cancellation before the startup resumer loads any chats.
pub(crate) fn restore_retired_pauses(mgr: &mut SessionManager) {
    for pause in mgr
        .tasks
        .list()
        .into_iter()
        .flat_map(|t| t.steps)
        .flat_map(|s| s.retired_pauses)
    {
        if let Some(chat) = mgr
            .find_pane_mut(pause.pane)
            .and_then(|p| p.chat.as_mut())
            .filter(|c| c.id == pause.chat && c.limit.is_none_or(|limit| limit.seq <= pause.seq))
        {
            chat.limit = Some(crate::chat::store::LimitRecord {
                seq: pause.seq,
                resets_at: None,
                dont_resume: true,
            });
        }
    }
}
