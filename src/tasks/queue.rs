//! `[tasks] max-active`: at most this many tasks set up or run their steps
//! at once, across epics. Whatever starts or goes back to work is `queued`
//! until `admit` gives it a slot, under the lock over all tasks. It keeps the
//! slot until its steps are done or it ends, whatever it waits for meanwhile.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::{now, AttentionReason, Phase, Task, TaskId, Wait};

/// The work a ready task goes back to.
#[derive(Serialize, Deserialize, schemars::JsonSchema, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Recovery {
    /// Its pull request's checks failed.
    FailedChecks,
    /// Its pull request conflicts with its base.
    Conflicts,
    /// A review was added to it.
    Review,
}

/// A task waiting for a slot.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Queued {
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub since: u64,
    /// Why a ready task goes back to work, ahead of every start; `None` for
    /// a start.
    pub recovery: Option<Recovery>,
}

/// How many tasks hold a slot, of how many.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Slots {
    /// Tasks setting up or working, more than `limit` after it was lowered.
    pub active: u32,
    /// `[tasks] max-active`.
    pub limit: u32,
}

/// The slots and each queued task's place in line, as clients get them.
#[derive(Default, Debug)]
pub struct Queue {
    /// `None` without a limit.
    pub slots: Option<Slots>,
    positions: HashMap<TaskId, u32>,
}

impl Queue {
    pub fn of<'a>(tasks: impl IntoIterator<Item = &'a Task> + Clone, limit: u32) -> Self {
        if limit == 0 {
            return Self::default();
        }
        let positions = line(tasks.clone()).into_iter().map(|t| t.id).zip(1..);
        Self {
            slots: Some(Slots {
                active: active(tasks),
                limit,
            }),
            positions: positions.collect(),
        }
    }

    /// `id`'s place in line, from 1; `None` unless it waits for a slot, and
    /// while something else holds it.
    pub fn position(&self, id: TaskId) -> Option<u32> {
        self.positions.get(&id).copied()
    }
}

fn works(task: &Task) -> bool {
    matches!(task.phase, Phase::Setup | Phase::Running)
}

/// Tasks holding a slot.
fn active<'a>(tasks: impl IntoIterator<Item = &'a Task>) -> u32 {
    let holds = |task: &&Task| works(task) && task.queued.is_none();
    tasks.into_iter().filter(holds).count() as u32
}

/// Queued tasks in the order they get slots: recovery, then starts, each
/// oldest first, by number at once. One held for the user keeps its age, out
/// of line.
fn line<'a>(tasks: impl IntoIterator<Item = &'a Task>) -> Vec<&'a Task> {
    let mut line: Vec<_> = tasks
        .into_iter()
        .filter(|t| !t.attention.as_ref().is_some_and(|a| a.reason.holds()))
        .filter_map(|t| Some((t.queued?, t)))
        .collect();
    line.sort_by_key(|(queued, t)| (queued.recovery.is_none(), queued.since, t.id));
    line.into_iter().map(|(_, t)| t).collect()
}

/// Whether a dependency's log entry is still to come, which the task's
/// prompts quote: part of waiting for the dependency, so it takes no slot.
fn waits_for_log(task: &Task, tasks: &[Task]) -> bool {
    task.epic.is_some()
        && task
            .direct_dependencies(tasks)
            .any(|d| d.epic == task.epic && crate::epics::log::unlogged(d))
}

/// Gives free slots to the tasks first in line; without a limit (0), to all.
/// Nothing is given while `closed`, as before the runner starts. Returns the
/// tasks it changed as they were, to take it back.
pub(super) fn admit(tasks: &mut [Task], limit: u32, closed: bool) -> Vec<Task> {
    let mut next: Vec<TaskId> = Vec::new();
    for task in tasks.iter_mut() {
        if task.queued.is_none() {
            continue;
        }
        if !works(task) {
            // One that ended keeps how long it waited.
            match task.phase.finished() {
                true => task.leave_line(task.finished_at.unwrap_or_else(now)),
                false => task.queued = None,
            }
        } else if limit == 0 {
            next.push(task.id);
        }
    }
    if limit > 0 && !closed {
        let free = limit.saturating_sub(active(&*tasks)) as usize;
        let line = line(&*tasks).into_iter();
        next.extend(
            line.filter(|t| !waits_for_log(t, tasks))
                .take(free)
                .map(|t| t.id),
        );
    }
    let mut before = Vec::with_capacity(next.len());
    for task in tasks.iter_mut().filter(|t| next.contains(&t.id)) {
        before.push(task.clone());
        task.take_slot();
    }
    before
}

impl Task {
    /// Waits for a slot from now on, which `admit` may give it in the same change.
    pub(super) fn enqueue(&mut self, recovery: Option<Recovery>) {
        self.queued = Some(Queued {
            since: now(),
            recovery,
        });
    }

    /// What it's in line for is a review, which drafts its pull request.
    pub(super) fn await_review(&mut self) {
        if let Some(queued) = &mut self.queued {
            queued.recovery = Some(Recovery::Review);
        }
        if self.pr.is_some() {
            // A ready task saved before we tracked this likely marked its PR ready.
            self.marked_ready.get_or_insert(true);
        }
    }

    /// Started, but nothing was set up for it, so it can still be a draft.
    pub(crate) fn unstarted(&self) -> bool {
        self.phase == Phase::Blocked
            || (self.phase == Phase::Setup && self.queued.is_some() && self.workspace.is_none())
    }

    /// Queued to go back to work.
    pub(crate) fn recovers(&self) -> bool {
        self.queued.is_some_and(|q| q.recovery.is_some())
    }

    fn take_slot(&mut self) {
        self.request = None;
        self.leave_line(now());
    }

    /// Records its wait for a slot, over at `until`, for the timeline.
    fn leave_line(&mut self, until: u64) {
        let Some(queued) = self.queued.take() else {
            return;
        };
        // After what else it waited for meanwhile.
        let step = self.steps.last().map(|s| s.waits.iter());
        let waits = self.waits.iter().chain(step.into_iter().flatten());
        let since = waits.filter_map(|w| w.until).fold(queued.since, u64::max);
        if until <= since {
            return;
        }
        self.waits.push(Wait {
            since,
            until: Some(until),
            reason: AttentionReason::TaskLimit,
        });
        if self.waits.len() > super::MAX_WAITS {
            super::merge_closest(&mut self.waits);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::control::{TaskDetail, TaskState, TaskSummary};
    use super::super::tests::{loaded_from, manager, spec};
    use super::super::{
        act, create, runner, Attention, Dependency, LimitWait, MergeMode, OnCancel, Step, StepKind,
        TaskAction, TaskRequest, Tasks,
    };
    use super::*;
    use crate::session::manager::SessionManager;

    fn limited(limit: u32) -> SessionManager {
        let mgr = manager();
        mgr.tasks.set_max_active(limit);
        mgr.tasks.open_queue();
        mgr
    }

    /// Loaded from `dir` with a limit, before the runner starts.
    fn restarted(dir: &std::path::Path, limit: u32) -> SessionManager {
        let mgr = manager();
        mgr.tasks.set_max_active(limit);
        mgr.tasks.load(dir.join("tasks.json"));
        mgr
    }

    fn state(mgr: SessionManager) -> crate::AppState {
        std::sync::Arc::new(tokio::sync::RwLock::new(mgr))
    }

    fn slots(active: u32, limit: u32) -> Option<Slots> {
        Some(Slots { active, limit })
    }

    /// Ids by place in line.
    fn waiting(tasks: &Tasks) -> Vec<TaskId> {
        let (placed, queue) = tasks.list_queued();
        let mut line: Vec<_> = placed
            .iter()
            .filter_map(|t| Some((queue.position(t.id)?, t.id)))
            .collect();
        line.sort();
        assert!(line.iter().map(|l| l.0).eq(1..=line.len() as u32));
        line.into_iter().map(|l| l.1).collect()
    }

    fn holds_slot(tasks: &Tasks, id: TaskId) -> bool {
        let task = tasks.get(id).unwrap();
        works(&task) && task.queued.is_none()
    }

    /// Ready, as its pull request waits for checks.
    fn make_ready(mgr: &SessionManager) -> TaskId {
        let id = create(mgr, spec()).unwrap();
        mgr.tasks.update(id, |t| t.phase = Phase::Ready);
        id
    }

    fn backdate(tasks: &Tasks, id: TaskId, since: u64) {
        tasks.update(id, |t| t.queued.as_mut().unwrap().since = since);
    }

    #[test]
    fn without_a_limit_nothing_queues() {
        // Nor before the runner starts.
        let mgr = manager();
        let ids: Vec<_> = (0..4).map(|_| create(&mgr, spec()).unwrap()).collect();
        for id in ids {
            let task = mgr.tasks.get(id).unwrap();
            assert_eq!((task.phase, task.queued), (Phase::Setup, None));
            assert_eq!(task.request, None);
            assert!(task.waits.is_empty());
        }
        let (views, slots) = mgr.tasks.views();
        assert_eq!(slots, None);
        assert!(views.iter().all(|v| v.queue_position.is_none()));
    }

    #[test]
    fn recovery_goes_first_then_age_then_number() {
        let mgr = limited(2);
        let held: Vec<_> = (0..2).map(|_| create(&mgr, spec()).unwrap()).collect();
        // More than the limit wait on their checks, without a slot.
        let sum = |mgr: &SessionManager| mgr.tasks.list_queued().1.slots;
        for &id in &held {
            mgr.tasks.update(id, |t| t.phase = Phase::Ready);
        }
        let ready: Vec<_> = (0..4).map(|_| make_ready(&mgr)).collect();
        assert_eq!(sum(&mgr), slots(0, 2));
        for &id in &held {
            mgr.tasks.update(id, |t| t.phase = Phase::Running);
        }
        assert_eq!(sum(&mgr), slots(2, 2));

        let [late, early] = [0, 1].map(|_| create(&mgr, spec()).unwrap());
        backdate(&mgr.tasks, early, 10);
        backdate(&mgr.tasks, late, 20);
        for &id in &ready {
            mgr.tasks.update(id, runner::fix_checks);
            backdate(&mgr.tasks, id, 100);
        }
        mgr.tasks.update(ready[2], |t| {
            t.queued = Some(Queued {
                since: 90,
                recovery: Some(Recovery::Conflicts),
            })
        });
        let order = [ready[2], ready[0], ready[1], ready[3], early, late];
        assert_eq!(waiting(&mgr.tasks), order);
        assert_eq!(sum(&mgr), slots(2, 2));

        // Each freed slot goes to the next in line, in the same change.
        mgr.tasks.update(held[0], |t| t.phase = Phase::Ready);
        assert!(holds_slot(&mgr.tasks, ready[2]));
        assert_eq!(waiting(&mgr.tasks), order[1..]);
        assert_eq!(sum(&mgr), slots(2, 2));
        mgr.tasks.update(held[1], |t| t.phase = Phase::Merged);
        assert!(holds_slot(&mgr.tasks, ready[0]));
        assert_eq!(waiting(&mgr.tasks), order[2..]);
    }

    #[test]
    fn a_slot_is_kept_while_the_task_waits() {
        let mgr = limited(1);
        let first = create(&mgr, spec()).unwrap();
        let next = create(&mgr, spec()).unwrap();
        for reason in [
            AttentionReason::Question,
            AttentionReason::Error,
            AttentionReason::PaneClosed,
        ] {
            mgr.tasks.update(first, |t| {
                t.attention = Some(Attention {
                    reason,
                    message: None,
                    pane_id: None,
                    since: 1,
                })
            });
            assert_eq!(waiting(&mgr.tasks), [next], "{reason:?}");
        }
        // Nor does one waiting for its usage to reset give it up.
        mgr.tasks.update(first, |t| {
            t.attention = None;
            t.phase = Phase::Running;
            t.steps
                .push(Step::new(StepKind::Implement, None, t.implementer.clone()));
            t.set_limit_wait(Some(LimitWait {
                id: uuid::Uuid::nil(),
                pause: None,
                agent: t.implementer.cli,
                step: Some(0),
                since: 1,
                until: 2,
            }));
        });
        assert!(mgr.tasks.get(first).unwrap().limit_wait.is_some());
        assert!(holds_slot(&mgr.tasks, first));
        assert_eq!(waiting(&mgr.tasks), [next]);
        mgr.tasks.update(first, |t| t.phase = Phase::Blocked);
        assert!(holds_slot(&mgr.tasks, next));
    }

    #[test]
    fn one_held_for_the_user_lets_others_pass() {
        let mgr = limited(1);
        let first = create(&mgr, spec()).unwrap();
        let [held, next] = [0, 1].map(|_| create(&mgr, spec()).unwrap());
        let need = |reason| Attention {
            reason,
            message: None,
            pane_id: None,
            since: 1,
        };
        mgr.tasks
            .update(held, |t| t.attention = Some(need(AttentionReason::Missing)));
        assert_eq!(waiting(&mgr.tasks), [next]);
        mgr.tasks.update(first, |t| t.phase = Phase::Done);
        assert!(holds_slot(&mgr.tasks, next));
        mgr.tasks.update(held, |t| t.attention = None);
        assert_eq!(waiting(&mgr.tasks), [held]);
    }

    #[test]
    fn a_changed_limit_applies_at_once() {
        let mgr = limited(3);
        let ids: Vec<_> = (0..5).map(|_| create(&mgr, spec()).unwrap()).collect();
        assert_eq!(waiting(&mgr.tasks), ids[3..]);
        // Lowered, those at work go on.
        mgr.tasks.set_max_active(1);
        assert_eq!(mgr.tasks.list_queued().1.slots, slots(3, 1));
        mgr.tasks.update(ids[0], |t| t.phase = Phase::Ready);
        mgr.tasks.update(ids[1], |t| t.phase = Phase::Ready);
        assert_eq!(mgr.tasks.list_queued().1.slots, slots(1, 1));
        assert_eq!(waiting(&mgr.tasks), ids[3..]);
        mgr.tasks.set_max_active(2);
        assert_eq!(waiting(&mgr.tasks), ids[4..]);
        mgr.tasks.set_max_active(0);
        assert!(ids[2..].iter().all(|&id| holds_slot(&mgr.tasks, id)));
        assert_eq!(mgr.tasks.list_queued().1.slots, None);
    }

    #[test]
    fn a_config_reload_changes_the_limit() {
        let mut mgr = limited(0);
        let mut config = mgr.file_config().clone();
        config.tasks.max_active = 1;
        mgr.set_file_config(config.clone());
        let [first, next] = [0, 1].map(|_| create(&mgr, spec()).unwrap());
        assert!(holds_slot(&mgr.tasks, first));
        assert_eq!(waiting(&mgr.tasks), [next]);
        config.tasks.max_active = 2;
        mgr.set_file_config(config);
        assert!(holds_slot(&mgr.tasks, next));
    }

    #[tokio::test]
    async fn queued_tasks_can_be_canceled_or_drafts_again() {
        let mgr = limited(1);
        let [active, canceled, drafted, last] = [0; 4].map(|_| create(&mgr, spec()).unwrap());
        let state = state(mgr);
        let action = async |id, action| act(&state, id, action).await.map(|_| ());
        // Its start is what waits, so nothing of it changes meanwhile.
        for refused in [
            TaskAction::RestartStep,
            TaskAction::RemoveStage {
                index: 0,
                expected_stages: None,
            },
            TaskAction::SetMerge {
                merge: MergeMode::Auto,
            },
        ] {
            assert!(action(canceled, refused).await.is_err());
        }
        action(
            canceled,
            TaskAction::Cancel {
                keep_workspace: false,
            },
        )
        .await
        .unwrap();
        state.read().await.tasks.update(drafted, |t| {
            t.attention = Some(Attention {
                reason: AttentionReason::Error,
                message: None,
                pane_id: None,
                since: 1,
            })
        });
        action(drafted, TaskAction::BackToDraft).await.unwrap();
        // One set up has work to lose.
        assert!(action(active, TaskAction::BackToDraft).await.is_err());
        {
            let tasks = &state.read().await.tasks;
            let task = tasks.get(canceled).unwrap();
            assert_eq!((task.phase, task.queued), (Phase::Canceled, None));
            let task = tasks.get(drafted).unwrap();
            assert_eq!((task.phase, task.queued), (Phase::Draft, None));
            assert!(task.request.is_some() && task.workspace.is_none());
            assert_eq!(waiting(tasks), [last]);
        }
        // Canceling an active one frees its slot.
        action(
            active,
            TaskAction::Cancel {
                keep_workspace: false,
            },
        )
        .await
        .unwrap();
        assert!(holds_slot(&state.read().await.tasks, last));
        {
            // Nothing is held against a draft, as when its agent couldn't start.
            let tasks = &state.read().await.tasks;
            let task = tasks.get(drafted).unwrap();
            assert_eq!((task.attention, task.waits), (None, Vec::new()));
        }
        let start = TaskAction::Start {
            request: None,
            epic: None,
        };
        action(drafted, start).await.unwrap();
        assert_eq!(waiting(&state.read().await.tasks), [drafted]);
    }

    #[test]
    fn dependencies_are_waited_for_without_a_slot() {
        let mgr = limited(1);
        let first = create(&mgr, spec()).unwrap();
        let request = TaskRequest::Explicit(spec());
        let dependency = Dependency {
            task: first,
            on_cancel: OnCancel::Unblock,
        };
        let second = super::super::submit(&mgr, request, &[dependency], false).unwrap();
        let third = create(&mgr, spec()).unwrap();
        assert_eq!(waiting(&mgr.tasks), [third]);
        assert_eq!(mgr.tasks.get(second).unwrap().phase, Phase::Blocked);
        mgr.tasks.update(first, |t| t.phase = Phase::Canceled);
        // It joins the line once they're met.
        assert!(holds_slot(&mgr.tasks, third));
        mgr.tasks.settle_dependencies();
        assert_eq!(waiting(&mgr.tasks), [second]);
        assert!(mgr.tasks.get(second).unwrap().unstarted());
    }

    #[test]
    fn nothing_is_admitted_until_the_runner_starts() {
        let mgr = manager();
        mgr.tasks.set_max_active(2);
        let ids: Vec<_> = (0..3).map(|_| create(&mgr, spec()).unwrap()).collect();
        assert_eq!(waiting(&mgr.tasks), ids);
        mgr.tasks.set_max_active(3);
        assert_eq!(waiting(&mgr.tasks), ids);
        mgr.tasks.open_queue();
        assert!(waiting(&mgr.tasks).is_empty());
    }

    #[test]
    fn the_line_survives_a_restart() {
        let dir = crate::epics::Scratch::new();
        let mgr = loaded_from(dir.path());
        mgr.tasks.set_max_active(2);
        mgr.tasks.open_queue();
        let [active, recovers, active2, start] = [0; 4].map(|_| create(&mgr, spec()).unwrap());
        mgr.tasks.update(recovers, |t| t.phase = Phase::Ready);
        mgr.tasks.update(recovers, runner::resolve_conflicts);
        backdate(&mgr.tasks, recovers, 50);
        backdate(&mgr.tasks, start, 40);
        assert_eq!(waiting(&mgr.tasks), [recovers, start]);
        drop(mgr);

        let mgr = restarted(dir.path(), 2);
        assert_eq!(waiting(&mgr.tasks), [recovers, start]);
        assert!(holds_slot(&mgr.tasks, active) && holds_slot(&mgr.tasks, active2));
        let queued = Queued {
            since: 50,
            recovery: Some(Recovery::Conflicts),
        };
        assert_eq!(mgr.tasks.get(recovers).unwrap().queued, Some(queued));
        mgr.tasks.open_queue();
        assert_eq!(waiting(&mgr.tasks), [recovers, start]);
        mgr.tasks.update(active, |t| t.phase = Phase::Done);
        let task = mgr.tasks.get(recovers).unwrap();
        assert!(task.queued.is_none());
        // The timeline keeps how long it waited.
        let wait = task.waits.last().unwrap();
        assert_eq!((wait.since, wait.reason), (50, AttentionReason::TaskLimit));
        assert!(wait.until.is_some());
    }

    #[test]
    fn a_restart_without_a_limit_ends_the_line() {
        let dir = crate::epics::Scratch::new();
        let mgr = restarted(dir.path(), 1);
        let ids = [0; 2].map(|_| create(&mgr, spec()).unwrap());
        for id in ids {
            backdate(&mgr.tasks, id, 50);
        }
        assert_eq!(waiting(&mgr.tasks), ids);
        drop(mgr);
        // The runner never starts, as while automation is paused.
        let mgr = restarted(dir.path(), 0);
        assert!(ids.iter().all(|&id| holds_slot(&mgr.tasks, id)));
        drop(mgr);
        // It was saved.
        let mgr = restarted(dir.path(), 1);
        assert!(waiting(&mgr.tasks).is_empty());
        assert_eq!(mgr.tasks.get(ids[0]).unwrap().waits[0].since, 50);
    }

    #[test]
    fn a_slot_wait_follows_the_hold_it_was_in() {
        let mgr = limited(1);
        let [active, held] = [0; 2].map(|_| create(&mgr, spec()).unwrap());
        backdate(&mgr.tasks, held, 50);
        mgr.tasks.update(held, |t| {
            t.attention = Some(Attention {
                reason: AttentionReason::Missing,
                message: None,
                pane_id: None,
                since: 60,
            })
        });
        // The hold ends and a slot is freed at once.
        let done = mgr.tasks.try_update_all(|tasks| {
            for task in tasks.iter_mut() {
                task.attention = None;
                if task.id == active {
                    task.phase = Phase::Done;
                }
            }
            Ok(())
        });
        done.unwrap();
        assert!(holds_slot(&mgr.tasks, held));
        let waits = mgr.tasks.get(held).unwrap().waits;
        let hold = &waits[0];
        assert_eq!((hold.since, hold.reason), (60, AttentionReason::Missing));
        assert!(waits[1..].iter().all(|w| Some(w.since) >= hold.until));
    }

    #[test]
    fn a_failed_save_gives_no_slot() {
        let dir = crate::epics::Scratch::new();
        let mgr = loaded_from(dir.path());
        mgr.tasks.set_max_active(1);
        mgr.tasks.open_queue();
        let [active, next] = [0; 2].map(|_| create(&mgr, spec()).unwrap());
        let lock = crate::database::block(dir.path());
        let ended = mgr.tasks.try_update(active, |t| {
            t.phase = Phase::Done;
            Ok::<_, String>(())
        });
        assert!(ended.is_err());
        assert!(holds_slot(&mgr.tasks, active));
        assert_eq!(waiting(&mgr.tasks), [next]);
        drop(lock);
    }

    #[test]
    fn a_queued_tasks_agents_alert_the_user() {
        let mgr = limited(1);
        let active = create(&mgr, spec()).unwrap();
        let id = make_ready(&mgr);
        let pane = uuid::Uuid::new_v4();
        mgr.tasks.update(id, |t| {
            t.implementer_pane = Some(pane);
            runner::fix_checks(t);
        });
        assert_eq!(waiting(&mgr.tasks), [id]);
        // The runner watches none until the step has a slot.
        assert!(!mgr.tasks.handles_agent_alerts(pane));
        mgr.tasks.update(active, |t| t.phase = Phase::Done);
        assert!(holds_slot(&mgr.tasks, id));
        assert!(mgr.tasks.handles_agent_alerts(pane));
    }

    #[test]
    fn clients_see_why_it_waits() {
        let mgr = limited(1);
        let [active, next] = [0; 2].map(|_| create(&mgr, spec()).unwrap());
        let summary = TaskSummary::of(&mgr.tasks, next).unwrap();
        assert_eq!(summary.state, TaskState::Queued);
        assert_eq!(summary.queue_position, Some(1));
        assert_eq!(summary.slots, slots(1, 1));
        assert_eq!(summary.attention, None);
        let detail = serde_json::to_value(TaskDetail::of(&mgr.tasks, next).unwrap()).unwrap();
        assert_eq!(detail["queue_position"], 1);
        assert_eq!(detail["queued"]["recovery"], serde_json::Value::Null);
        assert_eq!(detail["slots"]["limit"], 1);
        let summary = TaskSummary::of(&mgr.tasks, active).unwrap();
        assert_eq!(
            (summary.state, summary.queue_position),
            (TaskState::Running, None)
        );
        let message: serde_json::Value = serde_json::from_str(&mgr.tasks.subscribe().1).unwrap();
        assert_eq!(message["slots"]["active"], 1);
        assert_eq!(message["tasks"][1]["queue_position"], 1);
    }
}
