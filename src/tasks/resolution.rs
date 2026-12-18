//! Explicit requests to resolve a pull request's conflicts.

use uuid::Uuid;

use super::{git, runner, AttentionReason, Phase, Placed, PrStatus, Task, TaskPr, Within, MERGING};
use crate::forge::Forge;
use crate::AppState;

pub(super) fn conflicting_pr(task: &Task) -> Result<&TaskPr, &'static str> {
    let pr = task
        .pr
        .as_ref()
        .filter(|_| task.phase == Phase::Ready)
        .ok_or("The task has no pull request waiting")?;
    if !matches!(pr.status, PrStatus::Draft | PrStatus::Open) {
        return Err("The pull request isn't open");
    }
    if !pr.conflicts {
        return Err("The pull request doesn't conflict with its base");
    }
    if task.merge_in_flight {
        return Err(MERGING);
    }
    Ok(pr)
}

const CHANGED: &str = "The task or its conflicts changed. Check the task again.";
const PENDING: &str = "The pull request has a pending merge. Leave it to the user.";

/// Check results may change while the same conflict waits for a decision.
fn same_conflict(pr: &TaskPr, seen: &TaskPr) -> Result<(), String> {
    if pr.forge != seen.forge
        || pr.url != seen.url
        || pr.number != seen.number
        || pr.head != seen.head
        || pr.base != seen.base
        || pr.status != seen.status
        || !pr.conflicts
    {
        return Err(CHANGED.into());
    }
    if pr.auto_merge || seen.auto_merge {
        return Err(PENDING.into());
    }
    Ok(())
}

/// An epic planner can request one step, never change a forge setting.
/// The runner handles any auto-merge it armed before asking for help.
pub(super) async fn request(
    state: &AppState,
    within: Within,
    actor: Option<Uuid>,
    seen: &Placed,
) -> Result<(), String> {
    let id = seen.id;
    let pr = conflicting_pr(seen)?;
    // Finishing a step would mark a draft ready.
    if pr.status == PrStatus::Draft {
        return Err("The pull request is a draft".into());
    }
    let check = |task: &Task| -> Result<(), String> {
        if !matches!(
            task.attention.as_ref().map(|a| a.reason),
            Some(AttentionReason::Conflicts)
        ) {
            return Err("The task isn't waiting for help with conflicts".into());
        }
        if task.merge_requested_at.is_some() || seen.merge_requested_at.is_some() {
            return Err(PENDING.into());
        }
        if task.steps.len() != seen.steps.len()
            || task.attention != seen.attention
            || task.workspace != seen.task.workspace
            || task.outcome != seen.outcome
            || task.merge_armed != seen.merge_armed
        {
            return Err(CHANGED.into());
        }
        same_conflict(conflicting_pr(task)?, pr)
    };
    // Recheck the same authority before each read and at the write.
    let authorize = async || {
        let mgr = state.read().await;
        mgr.tasks.with_tasks(|tasks| {
            let index = within.planner_task(&mgr, tasks, id, actor)?;
            within.with_start_permission(&mgr, actor, || check(&tasks[index]))
        })
    };
    let shell = state.read().await.shell().to_owned();
    let dir = seen.dir()?;
    authorize().await?;
    // Only GitHub can queue a merge separately from auto-merge.
    if pr.forge == Forge::Github {
        match git::pr_queued(&shell, &dir, pr.forge, &pr.url).await? {
            Some(false) => {}
            Some(true) => return Err(PENDING.into()),
            None => return Err(CHANGED.into()),
        }
        authorize().await?;
    }
    // A moved base can leave mergeability unknown for a moment.
    let live = git::pr_view_mergeable(&shell, &dir, pr.forge, &pr.url)
        .await?
        .ok_or("The pull request could not be found")?;
    same_conflict(&live, pr)?;

    let mgr = state.read().await;
    mgr.tasks.try_update_all(|tasks| {
        within.as_planner(&mgr, tasks, id, actor, |task| {
            check(task)?;
            runner::resolve_conflicts(task);
            Ok(())
        })
    })?;
    mgr.tasks.wake();
    Ok(())
}
