//! An epic's planner: what its panes may do, its workspace, and what it
//! hears.

use std::sync::Arc;

use axum::http::HeaderMap;
use tokio::sync::RwLock;
use uuid::Uuid;

use super::control::{self, EpicAction, NewEpic};
use super::{EpicId, EpicState, Scratch};
use crate::tasks::control::{Role, TaskCaller, PANE_HEADER};
use crate::tasks::tests::{manager, spec};
use crate::tasks::{AgentCli, AgentSpec, Phase, TaskAction, TaskId, TaskRequest};
use crate::workspaces::{Owner, Workspace, WorkspaceId, WorkspacePhase};
use crate::AppState;

/// A server with a session (its first pane is the planner's) and two epics.
async fn app() -> (Scratch, AppState, Uuid, EpicId, EpicId) {
    let scratch = Scratch::new();
    let mut mgr = manager();
    mgr.epics.set_dir(scratch.path().to_path_buf());
    let session = mgr.create_session(None).await;
    // The last session is never closed.
    mgr.create_session(Some("other".into())).await;
    let pane = mgr
        .sessions
        .iter()
        .find(|s| s.id == session)
        .unwrap()
        .windows[0]
        .panes[0]
        .id;
    let state: AppState = Arc::new(RwLock::new(mgr));
    let mine = epic(&state, "Mine").await;
    let other = epic(&state, "Other").await;
    (scratch, state, pane, mine, other)
}

async fn persist_epics(state: &AppState, scratch: &Scratch) {
    let mgr = state.read().await;
    let saved = super::Saved {
        next_id: 3,
        epics: mgr.epics.list(),
    };
    crate::database::schema_one(scratch.path(), &saved);
    let loaded = crate::saved_state::load(scratch.path());
    mgr.tasks
        .restore(scratch.path(), loaded.tasks, loaded.workspaces);
    mgr.epics.restore(scratch.path(), loaded.epics);
    mgr.epics.set_dir(scratch.path().to_owned());
}

async fn epic(state: &AppState, title: &str) -> EpicId {
    let new = NewEpic {
        title: title.into(),
        ..Default::default()
    };
    control::create(state, TaskCaller::default(), new)
        .await
        .unwrap()
        .epic
        .epic
        .id
}

/// Makes the window of `pane` epic `epic`'s planner's workspace.
async fn plan_in(state: &AppState, pane: Uuid, epic: EpicId) -> WorkspaceId {
    let mgr = state.read().await;
    let window = crate::workspaces::window_of(&mgr, pane).unwrap();
    let id = mgr.workspaces.transact(|saved| {
        saved.insert(|id| Workspace {
            phase: WorkspacePhase::Active,
            window_id: Some(window),
            shell_pane: Some(pane),
            ..Workspace::new(id, "planner".into(), "/r".into(), Some(Owner::Epic(epic)))
        })
    });
    mgr.epics
        .update(epic, |e| e.planner = Some(super::Planner::default()));
    id
}

fn from(pane: Uuid) -> TaskCaller {
    let mut headers = HeaderMap::new();
    headers.insert(PANE_HEADER, pane.to_string().parse().unwrap());
    TaskCaller::from_request(&headers, None)
}

fn request() -> TaskRequest {
    TaskRequest::Explicit(spec())
}

async fn draft(state: &AppState, epic: Option<EpicId>) -> TaskId {
    let caller = TaskCaller::default();
    control_create(state, caller, true, epic).await.unwrap()
}

async fn control_create(
    state: &AppState,
    caller: TaskCaller,
    draft: bool,
    epic: Option<EpicId>,
) -> Result<TaskId, String> {
    crate::tasks::control::create(state, caller, request(), &[], draft, epic)
        .await
        .map(|task| task.id)
        .map_err(|error| error.message())
}

async fn task_act(
    state: &AppState,
    caller: TaskCaller,
    id: TaskId,
    action: TaskAction,
) -> Result<(), String> {
    crate::tasks::control::act(state, caller, id, action)
        .await
        .map(drop)
}

async fn epic_act(
    state: &AppState,
    caller: TaskCaller,
    id: EpicId,
    action: EpicAction,
) -> Result<(), String> {
    control::act(state, caller, id, action).await.map(drop)
}

#[tokio::test]
async fn planners_draft_and_edit_in_their_epic_only() {
    let (_scratch, state, pane, mine, other) = app().await;
    plan_in(&state, pane, mine).await;
    let planner = from(pane);
    let role = crate::tasks::control::role_of(&state, planner).await;
    assert_eq!(role, Some(Role::Planner(mine)));

    // Drafts join its epic by default; other epics are refused.
    let id = control_create(&state, planner, true, None).await.unwrap();
    assert_eq!(state.read().await.tasks.get(id).unwrap().epic, Some(mine));
    control_create(&state, planner, true, Some(mine))
        .await
        .unwrap();
    let elsewhere = control_create(&state, planner, true, Some(other))
        .await
        .unwrap_err();
    assert!(elsewhere.contains("outside its epic"), "{elsewhere}");
    // Starting needs the epic's leave.
    let start = control_create(&state, planner, false, None)
        .await
        .unwrap_err();
    assert!(start.contains("doesn't let its planner start"), "{start}");

    // It edits its epic's drafts and their dependencies, never others'.
    let update = |epic| TaskAction::UpdateDraft {
        request: Box::new(request()),
        epic,
    };
    task_act(&state, planner, id, update(None)).await.unwrap();
    task_act(&state, planner, id, update(Some(Some(mine))))
        .await
        .unwrap();
    assert!(task_act(&state, planner, id, update(Some(None)))
        .await
        .is_err());
    let deps = TaskAction::SetDependencies {
        dependencies: Vec::new(),
    };
    task_act(&state, planner, id, deps.clone()).await.unwrap();
    let theirs = draft(&state, Some(other)).await;
    let refused = task_act(&state, planner, theirs, update(None))
        .await
        .unwrap_err();
    assert!(refused.contains("outside its epic"), "{refused}");
    let loose = draft(&state, None).await;
    assert!(task_act(&state, planner, loose, deps).await.is_err());

    // Never cancels or moves tasks.
    for action in [
        TaskAction::Cancel {
            keep_workspace: false,
        },
        TaskAction::SetEpic { epic: None },
        TaskAction::Duplicate,
    ] {
        let refused = task_act(&state, planner, id, action).await.unwrap_err();
        assert!(refused.contains("planner"), "{refused}");
    }
    let start = TaskAction::Start {
        request: None,
        epic: None,
    };
    assert!(task_act(&state, planner, id, start.clone()).await.is_err());
    assert_eq!(
        state.read().await.tasks.get(id).unwrap().phase,
        Phase::Draft
    );

    // With the epic's leave, it starts its own.
    state
        .read()
        .await
        .epics
        .update(mine, |e| e.planner_starts = true);
    // Nor out of its epic as it starts it.
    let moving = TaskAction::Start {
        request: None,
        epic: Some(Some(other)),
    };
    let refused = task_act(&state, planner, id, moving.clone())
        .await
        .unwrap_err();
    assert!(refused.contains("planner"), "{refused}");
    let within = crate::tasks::Within {
        epic: mine,
        planner: Some(pane),
    };
    let refused = crate::tasks::act_within(&state, id, moving, Some(within))
        .await
        .unwrap_err();
    assert!(refused.contains("leave epic E1"), "{refused}");
    assert_eq!(
        state.read().await.tasks.get(id).unwrap().phase,
        Phase::Draft
    );
    task_act(&state, planner, id, start.clone()).await.unwrap();
    assert_ne!(
        state.read().await.tasks.get(id).unwrap().phase,
        Phase::Draft
    );
    assert!(task_act(&state, planner, theirs, start).await.is_err());
    control_create(&state, planner, false, None).await.unwrap();

    // Anyone else is unaffected.
    let user = TaskCaller::default();
    task_act(&state, user, theirs, TaskAction::Delete)
        .await
        .unwrap();
}

#[tokio::test]
async fn only_start_enabled_planners_can_append_reviews_in_their_epic() {
    let (_scratch, state, pane, mine, other) = app().await;
    plan_in(&state, pane, mine).await;
    let planner = from(pane);
    let user = TaskCaller::default();
    let id = control_create(&state, user, false, Some(mine))
        .await
        .unwrap();
    let original = state.read().await.tasks.get(id).unwrap().stages;
    let add = |id| task_act(&state, planner, id, add_review());
    assert!(add(id)
        .await
        .unwrap_err()
        .contains("doesn't let its planner start"));

    let mgr = state.read().await;
    mgr.epics.update(mine, |e| e.planner_starts = true);
    mgr.tasks.update(id, |t| t.phase = Phase::Running);
    drop(mgr);
    for epic in [None, Some(other)] {
        let outside = control_create(&state, user, false, epic).await.unwrap();
        assert!(add(outside).await.is_err());
        assert_eq!(
            state.read().await.tasks.get(outside).unwrap().stages,
            original
        );
    }
    let draft = draft(&state, Some(mine)).await;
    assert!(add(draft).await.unwrap_err().contains("Edit the draft"));
    let empty = TaskAction::AddStages { stages: vec![] };
    assert!(task_act(&state, planner, id, empty)
        .await
        .unwrap_err()
        .contains("No review stages"));
    add(id).await.unwrap();
    for action in [
        TaskAction::RemoveStage {
            index: 1,
            expected_stages: None,
        },
        TaskAction::Merge,
        TaskAction::Accept { force: true },
        TaskAction::SetMerge {
            merge: crate::tasks::MergeMode::Auto,
        },
        TaskAction::Cancel {
            keep_workspace: false,
        },
        TaskAction::RestartStep,
    ] {
        let refused = task_act(&state, planner, id, action).await.unwrap_err();
        assert!(refused.contains("planner"), "{refused}");
    }
    kept(&state, pane, id, "isn't a draft").await;
    let task = state.read().await.tasks.get(id).unwrap();
    assert_eq!(task.phase, Phase::Running);
    assert_eq!(task.stages.len(), 2);
    assert_eq!(task.stages[..1], original);
    assert_eq!(
        task.stages[1].reviewer.as_ref().unwrap().cli,
        AgentCli::Codex
    );
}

fn add_review() -> TaskAction {
    let mut stages = spec().stages;
    stages[0].reviewer = Some(AgentSpec {
        cli: AgentCli::Codex,
        model: None,
        effort: None,
    });
    TaskAction::AddStages { stages }
}

#[tokio::test]
async fn planner_review_authority_is_rechecked_at_the_write() {
    let (_scratch, state, pane, mine, other) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let id = control_create(&state, TaskCaller::default(), false, Some(mine))
        .await
        .unwrap();
    let within = crate::tasks::Within {
        epic: mine,
        planner: Some(pane),
    };
    let add = || crate::tasks::act_within(&state, id, add_review(), Some(within));
    let mgr = state.read().await;
    mgr.epics.update(mine, |e| e.planner_starts = true);
    mgr.tasks.update(id, |t| t.phase = Phase::Running);
    let refused = async |reason: &str| {
        let before = mgr.tasks.get(id).unwrap();
        let error = add().await.unwrap_err();
        assert!(error.contains(reason), "{error}");
        assert_eq!(mgr.tasks.get(id).unwrap(), before);
    };
    mgr.tasks.set_epic(id, Some(other), &mgr.epics).unwrap();
    refused("isn't in epic").await;
    mgr.tasks.set_epic(id, Some(mine), &mgr.epics).unwrap();
    mgr.epics.update(mine, |e| e.state = EpicState::Closed);
    refused("closed").await;
    mgr.epics.update(mine, |e| {
        e.state = EpicState::Open;
        e.planner_starts = false;
    });
    refused("doesn't let its planner start").await;
    mgr.epics.update(mine, |e| e.planner_starts = true);
    for phase in [Phase::Blocked, Phase::Merged, Phase::Done, Phase::Canceled] {
        mgr.tasks.update(id, |t| t.phase = phase);
        refused(if phase == Phase::Blocked {
            "hasn't started"
        } else {
            "finished"
        })
        .await;
    }
    mgr.tasks.update(id, |t| {
        t.phase = Phase::Running;
        t.merge_in_flight = true;
    });
    refused("merge").await;
    mgr.tasks.update(id, |t| t.merge_in_flight = false);
    mgr.workspaces.update(ws, |w| w.owner = None);
    refused("no longer belongs").await;
    mgr.workspaces
        .update(ws, |w| w.owner = Some(Owner::Epic(mine)));
    mgr.tasks.update(id, |t| {
        t.phase = Phase::Ready;
        t.stages.clear();
        t.pr = crate::tasks::tests::ready(None).pr;
        t.pr.as_mut().unwrap().status = crate::tasks::PrStatus::Merged;
        t.marked_ready = Some(true);
        t.merge_armed = true;
        t.merge_requested_at = Some(1);
    });
    refused("pull request was merged").await;
    mgr.tasks.update(id, |t| {
        t.pr.as_mut().unwrap().status = crate::tasks::PrStatus::Open
    });
    add().await.unwrap();
    let task = mgr.tasks.get(id).unwrap();
    assert_eq!(task.phase, Phase::Running);
    assert_eq!(task.merge_requested_at, None);
    assert_eq!(task.marked_ready, Some(true));
    assert!(task.merge_armed);
    assert_eq!(
        task.steps.last().unwrap().kind,
        crate::tasks::StepKind::Review
    );
}

#[tokio::test]
async fn planner_reviews_stay_with_the_same_team_member() {
    let (_scratch, state, pane, mine, _) = app().await;
    plan_in(&state, pane, mine).await;
    let (ada, bob) = (Some(Uuid::new_v4()), Some(Uuid::new_v4()));
    state.write().await.find_pane_mut(pane).unwrap().owner = ada;
    state.read().await.epics.update(mine, |e| {
        e.owner = ada;
        e.planner_starts = true;
    });
    let id = control_create(&state, from(pane), false, None)
        .await
        .unwrap();
    let add = |actor| crate::team::acting(actor, task_act(&state, from(pane), id, add_review()));
    add(ada).await.unwrap();
    assert!(add(bob).await.is_err());
    state.read().await.tasks.update(id, |t| t.owner = bob);
    assert!(add(ada).await.is_err());
    state.read().await.tasks.update(id, |t| t.owner = ada);
    state.read().await.epics.update(mine, |e| e.owner = bob);
    assert!(add(ada).await.is_err());
    state.write().await.find_pane_mut(pane).unwrap().owner = bob;
    state.read().await.epics.update(mine, |e| e.owner = ada);
    assert!(add(ada).await.is_err());
    let task = state.read().await.tasks.get(id).unwrap();
    assert_eq!(task.owner, ada);
    assert_eq!(task.stages.len(), 2);
}

#[tokio::test]
async fn switching_a_paused_step_rechecks_planner_authority_and_survives_restart() {
    use crate::chat::event::{ChatEvent, SeqEvent, TurnEnd};
    use crate::chat::store::{resume_delay, PaneChat};
    use crate::tasks::{Interface, LimitPause, LimitWait, Step, StepKind};

    let (scratch, state, planner, mine, other) = app().await;
    let path = scratch.path().join("tasks.json");
    persist_epics(&state, &scratch).await;
    let ws = plan_in(&state, planner, mine).await;
    let id = control_create(&state, TaskCaller::default(), false, Some(mine))
        .await
        .unwrap();
    let old = PaneChat {
        id: Uuid::new_v4(),
        agent: AgentCli::Claude,
        session_id: Some("old".into()),
        limit: None,
    };
    let reset = crate::tasks::now() + 600;
    let pane = {
        let mut mgr = state.write().await;
        let pane = mgr
            .sessions
            .iter()
            .flat_map(|s| &s.windows)
            .flat_map(|w| &w.panes)
            .find(|p| p.id != planner)
            .unwrap()
            .id;
        mgr.find_pane_mut(pane).unwrap().chat = Some(old.clone());
        mgr.chats.insert_loaded(
            pane,
            old.clone(),
            vec![SeqEvent {
                seq: 1,
                at: 0,
                event: ChatEvent::TurnEnded {
                    reason: TurnEnd::UsageLimit,
                    usage: None,
                    message: None,
                    resets_at: Some(reset),
                },
            }],
        );
        mgr.tasks.update(id, |t| {
            t.phase = Phase::Running;
            t.interface = Interface::Chat;
            t.implementer_pane = Some(pane);
            let mut s = Step::new(StepKind::Implement, None, t.implementer.clone());
            s.launched = true;
            s.new_agent = true;
            s.pane_id = Some(pane);
            s.chat = Some(old.clone());
            t.steps.push(s);
            t.set_limit_wait(Some(LimitWait {
                id: Uuid::nil(),
                agent: old.agent,
                step: Some(0),
                since: 0,
                until: reset + resume_delay(),
                pause: Some(LimitPause {
                    pane,
                    chat: old.id,
                    seq: 1,
                }),
            }));
        });
        pane
    };
    let before = state.read().await.tasks.get(id).unwrap();
    let action = TaskAction::SwitchProvider {
        step: 1,
        hold: before.limit_wait.as_ref().unwrap().id,
        agent: AgentSpec {
            cli: AgentCli::Codex,
            model: Some(" fake ".into()),
            effort: None,
        },
    };
    let switch = |caller| task_act(&state, from(caller), id, action.clone());
    assert!(switch(planner)
        .await
        .unwrap_err()
        .contains("doesn't let its planner start"));
    assert!(switch(pane)
        .await
        .unwrap_err()
        .contains("can't switch providers"));
    let within = crate::tasks::Within {
        epic: mine,
        planner: Some(planner),
    };
    let at_write = || crate::tasks::act_within(&state, id, action.clone(), Some(within));
    assert!(at_write().await.is_err());
    {
        let mgr = state.read().await;
        mgr.epics.update(mine, |e| e.planner_starts = true);
        mgr.tasks.set_epic(id, Some(other), &mgr.epics).unwrap();
    }
    assert!(switch(planner).await.is_err());
    assert!(at_write().await.unwrap_err().contains("isn't in epic"));
    {
        let mgr = state.read().await;
        mgr.tasks.set_epic(id, Some(mine), &mgr.epics).unwrap();
        mgr.epics.update(mine, |e| e.state = EpicState::Closed);
    }
    assert!(at_write().await.unwrap_err().contains("closed"));
    state
        .read()
        .await
        .epics
        .update(mine, |e| e.state = EpicState::Open);
    assert!(crate::team::acting(Some(Uuid::new_v4()), switch(planner))
        .await
        .is_err());
    state.read().await.workspaces.update(ws, |w| w.owner = None);
    assert!(at_write().await.unwrap_err().contains("no longer belongs"));
    state
        .read()
        .await
        .workspaces
        .update(ws, |w| w.owner = Some(Owner::Epic(mine)));
    assert_eq!(state.read().await.tasks.get(id).unwrap(), before);
    let due = state
        .read()
        .await
        .chats
        .review(reset + resume_delay(), false)
        .due[0];
    switch(planner).await.unwrap();
    let mut mgr = state.write().await;
    assert!(!mgr.chats.begin_launch(&due, reset + resume_delay()));
    assert!(mgr.chats.stopped_on_limit(pane));
    let saved = mgr.tasks.get(id).unwrap();
    assert_eq!(saved.implementer.cli, AgentCli::Codex);
    assert_eq!(saved.implementer.model.as_deref(), Some("fake"));
    assert_eq!(saved.implementer_pane, None);
    assert!(saved.steps[0].restarted && saved.steps[0].chat.is_none());
    assert_eq!(saved.steps[0].attempts[0].pane_id, Some(pane));
    assert_eq!(saved.steps[0].waits.len(), 1);
    assert!(saved.steps[0].waits[0].until.is_some());
    assert!(saved.limit_wait.is_none());
    mgr.tasks.load(path);
    assert_eq!(mgr.tasks.get(id).unwrap(), saved);
    mgr.find_pane_mut(pane).unwrap().chat = Some(old);
    crate::tasks::restore_retired_pauses(&mut mgr);
    let limit = mgr
        .find_pane(pane)
        .unwrap()
        .chat
        .as_ref()
        .unwrap()
        .limit
        .unwrap();
    assert!(limit.dont_resume && limit.seq == 1);
}

#[tokio::test]
async fn planners_edit_and_close_their_epic_only() {
    let (_scratch, state, pane, mine, other) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let planner = from(pane);
    let doc = |doc: &str| EpicAction::Reference { doc: doc.into() };
    epic_act(&state, planner, mine, doc("spec.md"))
        .await
        .unwrap();
    let refused = epic_act(&state, planner, other, doc("spec.md"))
        .await
        .unwrap_err();
    assert!(refused.contains("E1's planner"), "{refused}");
    let close = |cancel_tasks| EpicAction::Close {
        cancel_tasks,
        force: false,
    };
    for action in [
        EpicAction::CancelAll,
        EpicAction::Delete,
        EpicAction::StartAll,
        close(true),
        EpicAction::Close {
            cancel_tasks: false,
            force: true,
        },
        EpicAction::StartPlanner {
            repo: None,
            agent: None,
            model: None,
            effort: None,
            planner_starts: None,
        },
    ] {
        assert!(epic_act(&state, planner, mine, action).await.is_err());
    }
    assert!(epic_act(&state, planner, other, close(false))
        .await
        .is_err());

    // Closing waits for its started tasks, then cleans its workspace up.
    let docs = control::docs_pane(&state, mine).await.unwrap();
    let task = draft(&state, Some(mine)).await;
    let set = |phase| {
        let state = state.clone();
        async move { state.read().await.tasks.update(task, |t| t.phase = phase) }
    };
    set(crate::tasks::Phase::Blocked).await;
    let refused = epic_act(&state, planner, mine, close(false))
        .await
        .unwrap_err();
    assert!(refused.contains(&format!("task T{task}")), "{refused}");
    assert!(state.read().await.find_pane(docs).is_some());
    set(crate::tasks::Phase::Draft).await;
    let user = TaskCaller::default();
    task_act(&state, user, task, TaskAction::Delete)
        .await
        .unwrap();
    epic_act(&state, planner, mine, close(false)).await.unwrap();
    let mgr = state.read().await;
    assert!(mgr.find_pane(docs).is_none());
    let epic = mgr.epics.get(mine).unwrap();
    assert_eq!(epic.state, EpicState::Closed);
    assert_eq!(epic.planner, None);
    let ws = mgr.workspaces.get(ws).unwrap();
    assert!(ws.cleaned_up());
    assert_eq!(ws.owner, Some(Owner::Epic(mine)));
    assert!(super::planner::workspace(&mgr, mine).is_none());
    // Its pane is no planner's now.
    drop(mgr);
    assert_eq!(crate::tasks::control::role_of(&state, planner).await, None);

    // Reopened, it may have another; deleted, the old workspace goes.
    epic_act(&state, user, mine, EpicAction::Reopen)
        .await
        .unwrap();
    let refused = epic_act(
        &state,
        user,
        mine,
        EpicAction::StartPlanner {
            repo: None,
            agent: None,
            model: None,
            effort: None,
            planner_starts: None,
        },
    )
    .await
    .unwrap_err();
    assert!(refused.contains("no primary repository"), "{refused}");
    epic_act(&state, user, mine, EpicAction::Delete)
        .await
        .unwrap();
    assert!(state.read().await.workspaces.list().is_empty());
}

#[tokio::test]
async fn tasks_agents_and_planners_start_no_planners() {
    let (_scratch, state, pane, mine, _) = app().await;
    plan_in(&state, pane, mine).await;
    let new = NewEpic {
        title: "Nested".into(),
        repo: Some("/r".into()),
        planner: true,
        ..Default::default()
    };
    let refused = control::create(&state, from(pane), new)
        .await
        .unwrap_err()
        .message;
    assert!(
        refused.contains("can't start an epic's planner"),
        "{refused}"
    );
    let start = EpicAction::StartPlanner {
        repo: None,
        agent: None,
        model: None,
        effort: None,
        planner_starts: None,
    };
    let task = crate::tasks::create(&*state.read().await, spec()).unwrap();
    let mgr = state.read().await;
    let other = mgr.sessions.last().unwrap().windows[0].panes[0].id;
    mgr.tasks.update(task, |t| t.implementer_pane = Some(other));
    drop(mgr);
    let refused = epic_act(&state, from(other), mine, start)
        .await
        .unwrap_err();
    assert!(refused.contains(&format!("task T{task}'s")), "{refused}");
    // A task's agent may still switch docs.
    let doc = EpicAction::Include { doc: "a.md".into() };
    epic_act(&state, from(other), mine, doc).await.unwrap();
}

#[tokio::test]
async fn delete_waits_for_the_planners_workspace() {
    let (_scratch, state, pane, mine, _) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let user = TaskCaller::default();
    let refused = epic_act(&state, user, mine, EpicAction::Delete)
        .await
        .unwrap_err();
    assert!(refused.contains(&format!("W{ws}")), "{refused}");
    // Owned by an open epic, it isn't cleaned up on its own.
    let cleanup = crate::workspaces::control::WorkspaceAction::CleanUp {
        force: true,
        keep_branch: false,
    };
    let refused = crate::workspaces::control::act(&state, ws, cleanup, Default::default())
        .await
        .err()
        .unwrap()
        .message();
    assert!(refused.contains("closes"), "{refused}");
}

#[tokio::test]
async fn planners_hear_of_finished_tasks_once_logged() {
    let (_scratch, state, pane, mine, _) = app().await;
    plan_in(&state, pane, mine).await;
    let task = draft(&state, Some(mine)).await;
    let quiet = draft(&state, None).await;
    let mgr = state.read().await;
    for id in [task, quiet] {
        mgr.tasks.update(id, |t| {
            t.phase = Phase::Canceled;
            t.title = "Split the work".into();
        });
    }
    drop(mgr);
    super::log::log_finished(&state).await;
    super::log::log_finished(&state).await;
    let planner = state.read().await.epics.get(mine).unwrap().planner.unwrap();
    let heard: Vec<TaskId> = planner.unheard.iter().map(|h| h.task).collect();
    assert_eq!(heard, [task]);
    // Deleted meanwhile, it's still told as logged.
    task_act(&state, TaskCaller::default(), task, TaskAction::Delete)
        .await
        .unwrap();
    let news = super::planner::news(&state, mine, &planner.unheard).await;
    assert!(
        news.contains(&format!("## T{task} Split the work: canceled")),
        "{news}"
    );
    assert!(news.contains("The epic's tasks now"), "{news}");

    // Off, nothing is queued.
    let other = draft(&state, Some(mine)).await;
    let mut mgr = state.write().await;
    let mut config = mgr.file_config().clone();
    config.epics.notify_planner = false;
    mgr.set_file_config(config);
    mgr.tasks.update(other, |t| t.phase = Phase::Canceled);
    drop(mgr);
    super::log::log_finished(&state).await;
    let planner = state.read().await.epics.get(mine).unwrap().planner.unwrap();
    assert_eq!(planner.unheard.len(), 1);
}

#[tokio::test]
async fn the_planners_prompt_has_its_job_and_the_context() {
    let (_scratch, state, _, mine, _) = app().await;
    let text = super::planner::prompt(&state, mine, "").await.unwrap();
    assert!(text.starts_with("You are the planner of oodi epic E1: Mine."));
    assert!(
        text.contains("oodi task create --epic E1 --draft"),
        "{text}"
    );
    assert!(text.contains("oodi epic close E1"), "{text}");
    assert!(text.contains("doesn't let you start tasks"), "{text}");
    assert!(text.contains("oodi task delete N"), "{text}");
    assert!(!text.contains("add-review"), "{text}");
    assert!(!text.contains("switch-provider"), "{text}");
    assert!(!text.contains("resolve-conflicts"), "{text}");
    assert!(text.contains("<doc path=\"index.md\">"), "{text}");
    assert!(text.contains("The epic has no tasks yet."), "{text}");
    state
        .read()
        .await
        .epics
        .update(mine, |e| e.planner_starts = true);
    let text = super::planner::prompt(&state, mine, "Lead.").await.unwrap();
    assert!(text.starts_with("Lead.\n\nYou are the planner"), "{text}");
    assert!(text.contains("lets you start tasks"), "{text}");
    assert!(text.contains("oodi task add-review N codex"), "{text}");
    assert!(text.contains("oodi task resolve-conflicts N"), "{text}");
    assert!(
        text.contains("oodi task switch-provider N codex --step S --hold H"),
        "{text}"
    );
}

#[tokio::test]
async fn standalone_workspaces_become_planners() {
    let (_scratch, state, pane, mine, other) = app().await;
    let ws = {
        let mgr = state.read().await;
        let window = crate::workspaces::window_of(&mgr, pane).unwrap();
        mgr.workspaces.transact(|saved| {
            saved.insert(|id| Workspace {
                phase: WorkspacePhase::Active,
                window_id: Some(window),
                shell_pane: Some(pane),
                repo_root: Some("/r".into()),
                agent: Some(crate::workspaces::WorkspaceAgent {
                    interface: crate::workspaces::WorkspaceInterface::Terminal,
                    cli: AgentCli::Claude,
                    model: Some("opus".into()),
                    effort: Some("high".into()),
                    pane_id: Some(pane),
                    prompt: None,
                    chat_id: None,
                    error: None,
                    launched_at: None,
                }),
                ..Workspace::new(id, "research".into(), "/r".into(), None)
            })
        })
    };
    // An agent there becomes the planner, briefed once idle.
    state.write().await.set_agent_status(
        pane,
        crate::session::AgentStatus {
            state: crate::session::AgentState::Working,
            agent: Some("claude".into()),
            ..Default::default()
        },
    );
    // Only the epic's owner's agent: another's runs as them, so adopting
    // starts a new one instead.
    {
        let bob = Some(Uuid::new_v4());
        let mut mgr = state.write().await;
        let found = |mgr: &crate::session::manager::SessionManager, owner| {
            let w = mgr.workspaces.get(ws).unwrap();
            super::planner::found_agent(mgr, &w, owner).is_some()
        };
        mgr.find_pane_mut(pane).unwrap().owner = bob;
        assert!(!found(&mgr, None));
        assert!(found(&mgr, bob));
        mgr.find_pane_mut(pane).unwrap().owner = None;
        assert!(!found(&mgr, bob));
        assert!(found(&mgr, None));
    }
    super::planner::adopt(&state, mine, ws).await.unwrap();
    let mgr = state.read().await;
    let adopted = mgr.workspaces.get(ws).unwrap();
    assert_eq!(adopted.owner, Some(Owner::Epic(mine)));
    assert_eq!(adopted.agent.as_ref().unwrap().pane_id, Some(pane));
    let epic = mgr.epics.get(mine).unwrap();
    assert_eq!(epic.repo.as_deref(), Some("/r"));
    assert_eq!(
        epic.planner_agent,
        Some(AgentSpec {
            cli: AgentCli::Claude,
            model: Some("opus".into()),
            effort: Some("high".into()),
        })
    );
    assert!(!epic.planner.unwrap().briefed);
    drop(mgr);
    // One workspace per planner, one planner per workspace.
    assert!(super::planner::adopt(&state, other, ws).await.is_err());
    assert_eq!(
        crate::tasks::control::role_of(&state, from(pane)).await,
        Some(Role::Planner(mine))
    );
}

fn git(dir: &std::path::Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=t", "-c", "user.email=t@t"])
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

/// Gives workspace `ws` a real worktree on its own branch.
async fn with_worktree(state: &AppState, scratch: &Scratch, ws: WorkspaceId) -> std::path::PathBuf {
    let root = crate::pane_git::real_path(scratch.path()).join("repo");
    std::fs::create_dir_all(&root).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    git(&root, &["commit", "-q", "--allow-empty", "-m", "a"]);
    let worktree = root.with_file_name("repo-ws");
    let path = worktree.to_str().unwrap();
    git(&root, &["worktree", "add", "-q", "-b", "ws-1", path]);
    state.read().await.workspaces.update(ws, |w| {
        w.repo_root = Some(root.display().to_string());
        w.worktree = Some(path.to_string());
        w.branch = Some("ws-1".into());
        w.own_branch = true;
    });
    worktree
}

#[tokio::test]
async fn closing_changes_nothing_until_the_planners_workspace_can_go() {
    let (scratch, state, pane, mine, _) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let worktree = with_worktree(&state, &scratch, ws).await;
    let root = worktree.with_file_name("repo");
    git(&root, &["worktree", "lock", worktree.to_str().unwrap()]);
    let planner = from(pane);
    let close = |force| EpicAction::Close {
        cancel_tasks: true,
        force,
    };
    let user = TaskCaller::default();
    let task = draft(&state, Some(mine)).await;
    // Locked: nothing is canceled or closed, and the planner stays one.
    for force in [false, true] {
        let refused = epic_act(&state, user, mine, close(force))
            .await
            .unwrap_err();
        assert!(refused.contains("wasn't closed"), "{refused}");
        assert!(refused.contains("locked"), "{refused}");
    }
    {
        let mgr = state.read().await;
        let epic = mgr.epics.get(mine).unwrap();
        assert_eq!(epic.state, EpicState::Open);
        assert!(epic.planner.is_some());
        assert_eq!(mgr.tasks.get(task).unwrap().phase, Phase::Draft);
        assert!(!mgr.workspaces.get(ws).unwrap().cleaned_up());
    }
    assert_eq!(
        crate::tasks::control::role_of(&state, planner).await,
        Some(Role::Planner(mine))
    );
    git(&root, &["worktree", "unlock", worktree.to_str().unwrap()]);
    epic_act(&state, user, mine, close(false)).await.unwrap();
    let mgr = state.read().await;
    assert_eq!(mgr.epics.get(mine).unwrap().state, EpicState::Closed);
    assert_eq!(mgr.tasks.get(task).unwrap().phase, Phase::Canceled);
    assert!(mgr.workspaces.get(ws).unwrap().cleaned_up());
    assert!(!worktree.exists());
}

#[tokio::test]
async fn a_failed_cleanup_is_retried_by_closing_again() {
    let (_scratch, state, pane, mine, _) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    // As left by a cleanup that failed after the epic closed.
    state.read().await.epics.update(mine, |e| {
        e.state = EpicState::Closed;
    });
    // Retrying its agent would start a planner for a closed epic.
    state.read().await.workspaces.update(ws, |w| {
        w.agent = Some(crate::workspaces::WorkspaceAgent {
            interface: crate::workspaces::WorkspaceInterface::Terminal,
            cli: crate::tasks::AgentCli::Claude,
            model: None,
            effort: None,
            prompt: None,
            pane_id: None,
            chat_id: None,
            error: Some("failed".into()),
            launched_at: None,
        });
    });
    let retry = crate::workspaces::control::WorkspaceAction::Retry;
    let refused = crate::workspaces::control::act(&state, ws, retry, Default::default())
        .await
        .err()
        .unwrap()
        .message();
    assert!(refused.contains("isn't open"), "{refused}");
    // Nor does a restart's resume start one.
    crate::workspaces::control::launch_agent_in(
        &state,
        ws,
        None,
        crate::saved_state::Unsaved::Keep,
    )
    .await
    .unwrap();
    let agent = state
        .read()
        .await
        .workspaces
        .get(ws)
        .unwrap()
        .agent
        .unwrap();
    assert_eq!(agent.pane_id, None);
    let planner = from(pane);
    assert_eq!(
        crate::tasks::control::role_of(&state, planner).await,
        Some(Role::Planner(mine))
    );
    let close = EpicAction::Close {
        cancel_tasks: false,
        force: false,
    };
    epic_act(&state, planner, mine, close.clone())
        .await
        .unwrap();
    let mgr = state.read().await;
    assert!(mgr.workspaces.get(ws).unwrap().cleaned_up());
    assert_eq!(mgr.epics.get(mine).unwrap().planner, None);
    drop(mgr);
    let again = epic_act(&state, TaskCaller::default(), mine, close)
        .await
        .unwrap_err();
    assert!(again.contains("already closed"), "{again}");
}

#[tokio::test]
async fn planners_promote_no_workspaces() {
    let (_scratch, state, pane, mine, _) = app().await;
    plan_in(&state, pane, mine).await;
    let standalone = state.read().await.workspaces.transact(|saved| {
        saved.insert(|id| Workspace {
            phase: WorkspacePhase::Active,
            ..Workspace::new(id, "loose".into(), "/r".into(), None)
        })
    });
    let promote = crate::workspaces::control::WorkspaceAction::Promote {
        task: Box::new(request()),
    };
    let caller = crate::workspaces::control::Caller {
        pane: Some(pane),
        ..Default::default()
    };
    let refused = crate::workspaces::control::act(&state, standalone, promote, caller)
        .await
        .err()
        .unwrap()
        .message();
    assert!(refused.contains("E1's planner"), "{refused}");
    let mgr = state.read().await;
    assert_eq!(mgr.workspaces.get(standalone).unwrap().owner, None);
    assert!(mgr.tasks.list().is_empty());
}

#[tokio::test]
async fn planner_selection_survives_retries_and_can_be_replaced() {
    let (scratch, state, _, _, _) = app().await;
    let user = TaskCaller::default();
    let spec = AgentSpec {
        cli: AgentCli::Codex,
        model: Some("custom".into()),
        effort: Some("high".into()),
    };
    let new = NewEpic {
        title: "Plan".into(),
        // Setup fails so we can retry without running a real agent.
        repo: Some(scratch.path().join("missing").display().to_string()),
        planner: true,
        agent: Some(spec.cli),
        model: Some(" custom ".into()),
        effort: spec.effort.clone(),
        ..Default::default()
    };
    let made = control::create(&state, user, new).await.unwrap();
    let id = made.epic.epic.id;
    assert_eq!(made.epic.epic.planner_agent, Some(spec.clone()));
    let ws = made.planner_workspace.unwrap().id;
    let workspaces = state.read().await.workspaces.clone();
    let failed = || async {
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                let w = workspaces.get(ws).unwrap();
                if w.phase == WorkspacePhase::Error && workspaces.claim(ws).is_some() {
                    return w.agent.unwrap();
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap()
    };
    let start = |agent| EpicAction::StartPlanner {
        repo: None,
        planner_starts: None,
        agent,
        model: None,
        effort: None,
    };
    failed().await;
    workspaces.update(ws, |w| w.agent = None);
    let blank = EpicAction::StartPlanner {
        repo: None,
        planner_starts: None,
        agent: None,
        model: Some(String::new()),
        effort: Some("  ".into()),
    };
    for action in [start(None), blank] {
        epic_act(&state, user, id, action).await.unwrap();
        let agent = failed().await;
        assert_eq!(agent.cli, spec.cli);
        assert_eq!(agent.model, spec.model);
        assert_eq!(agent.effort, spec.effort);
        let saved = state.read().await.epics.get(id).unwrap();
        assert_eq!(saved.planner_agent.as_ref(), Some(&spec));
    }
    epic_act(&state, user, id, start(Some(AgentCli::Claude)))
        .await
        .unwrap();
    let agent = failed().await;
    assert_eq!(
        (agent.cli, agent.model, agent.effort),
        (AgentCli::Claude, None, None)
    );
    assert_eq!(
        state.read().await.epics.get(id).unwrap().planner_agent,
        Some(AgentSpec {
            cli: AgentCli::Claude,
            model: None,
            effort: None
        })
    );
}

#[tokio::test]
async fn planner_options_require_a_new_planner_and_valid_values() {
    let (_scratch, state, _, id, _) = app().await;
    let new = NewEpic {
        title: "No planner".into(),
        model: Some("  ".into()),
        effort: Some(String::new()),
        ..Default::default()
    };
    let made = control::create(&state, TaskCaller::default(), new)
        .await
        .unwrap();
    assert_eq!(made.epic.epic.planner_agent, None);
    for (planner, from_workspace, model, error) in [
        (false, None, "ok", "planner"),
        (true, Some(1), "ok", "from_workspace"),
        (true, None, "--flag", "Invalid model"),
    ] {
        let new = NewEpic {
            title: "Plan".into(),
            planner,
            from_workspace,
            model: Some(model.into()),
            ..Default::default()
        };
        let refused = control::create(&state, TaskCaller::default(), new)
            .await
            .unwrap_err();
        assert!(refused.message.contains(error), "{refused:?}");
    }
    let start = EpicAction::StartPlanner {
        repo: None,
        planner_starts: None,
        agent: None,
        model: None,
        effort: Some("two words".into()),
    };
    let error = epic_act(&state, TaskCaller::default(), id, start)
        .await
        .unwrap_err();
    assert!(error.contains("Invalid effort"), "{error}");
}

#[tokio::test]
async fn legacy_log_planner_news_uses_task_numbers() {
    let (_scratch, state, _, mine, _) = app().await;
    let unheard = super::Heard {
        task: 7,
        entry: "## #7 Fix #8: done\n\nSee #8.\n".into(),
    };
    let news = super::planner::news(&state, mine, &[unheard]).await;
    assert!(news.contains("## T7 Fix #8: done\n\nSee #8."), "{news}");
}

#[tokio::test]
async fn shutdown_while_preparing_the_planner_prompt_leaves_it_pending() {
    let (scratch, state, pane, mine, _) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let agent = crate::workspaces::WorkspaceAgent {
        interface: crate::workspaces::WorkspaceInterface::None,
        cli: AgentCli::Claude,
        model: None,
        effort: None,
        prompt: None,
        pane_id: None,
        chat_id: None,
        error: None,
        launched_at: None,
    };
    let mgr = state.read().await;
    mgr.workspaces.update(ws, |w| w.agent = Some(agent.clone()));
    let epics = mgr.epics.clone();
    drop(mgr);
    let git = epics.git.lock().await;
    let mut launch = std::pin::pin!(crate::workspaces::control::launch_agent_in(
        &state,
        ws,
        None,
        crate::saved_state::Unsaved::Keep,
    ));
    assert!(futures_util::poll!(&mut launch).is_pending());
    assert!(state.try_write().is_ok());
    let path = scratch.join("state.json");
    crate::save_on_shutdown(&state, &path, &tokio::sync::Mutex::new(())).await;
    drop(git);
    launch.await.unwrap();
    assert_eq!(
        state.read().await.workspaces.get(ws).unwrap().agent,
        Some(agent)
    );
}

#[tokio::test]
async fn a_refused_restart_changes_nothing() {
    let (_scratch, state, pane, mine, _) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let heard = super::Heard {
        task: 7,
        entry: "## T7 Done: merged\n".into(),
    };
    {
        let mut mgr = state.write().await;
        mgr.workspaces.update(ws, |w| {
            w.agent = Some(crate::workspaces::WorkspaceAgent {
                interface: crate::workspaces::WorkspaceInterface::Terminal,
                cli: crate::tasks::AgentCli::Claude,
                model: None,
                effort: None,
                prompt: None,
                pane_id: Some(pane),
                chat_id: None,
                error: None,
                launched_at: None,
            });
        });
        mgr.epics.update(mine, |e| {
            e.planner = Some(super::Planner {
                briefed: false,
                unheard: vec![heard.clone()],
            });
        });
        mgr.set_agent_status(
            pane,
            crate::session::AgentStatus {
                state: crate::session::AgentState::Working,
                agent: Some("claude".into()),
                ..Default::default()
            },
        );
    }
    let start = EpicAction::StartPlanner {
        repo: None,
        agent: Some(AgentCli::Codex),
        model: None,
        effort: None,
        planner_starts: Some(true),
    };
    let refused = epic_act(&state, TaskCaller::default(), mine, start)
        .await
        .unwrap_err();
    assert!(refused.contains("runs in"), "{refused}");
    let epic = state.read().await.epics.get(mine).unwrap();
    assert!(!epic.planner_starts);
    assert_eq!(epic.planner_agent, None);
    let planner = epic.planner.unwrap();
    assert!(!planner.briefed);
    assert_eq!(planner.unheard, [heard]);
}

#[tokio::test]
async fn only_the_planners_agent_counts_as_it() {
    let (_scratch, state, pane, mine, _) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let mut mgr = state.write().await;
    let agent = |launched_at| crate::workspaces::WorkspaceAgent {
        interface: crate::workspaces::WorkspaceInterface::Terminal,
        cli: crate::tasks::AgentCli::Claude,
        model: None,
        effort: None,
        prompt: None,
        pane_id: Some(pane),
        chat_id: None,
        error: None,
        launched_at,
    };
    mgr.workspaces
        .update(ws, |w| w.agent = Some(agent(Some(crate::tasks::now()))));
    let runs = |mgr: &crate::session::manager::SessionManager| {
        super::planner::agent_pane(mgr, &mgr.workspaces.get(ws).unwrap())
    };
    // Just started, with nothing running yet, and nothing reporting.
    assert_eq!(runs(&mgr), None);
    let report = |agent: &str| crate::session::AgentStatus {
        state: crate::session::AgentState::Idle,
        agent: Some(agent.into()),
        ..Default::default()
    };
    // Another agent in its pane isn't it.
    mgr.set_agent_status(pane, report("codex"));
    assert_eq!(runs(&mgr), None);
    mgr.set_agent_status(pane, report("claude"));
    assert_eq!(runs(&mgr), Some(pane));
    // Long after its launch (seconds), it counts while it reports.
    let long_ago = crate::tasks::now() - 3600;
    mgr.workspaces
        .update(ws, |w| w.agent = Some(agent(Some(long_ago))));
    assert_eq!(runs(&mgr), Some(pane));
    // Unnamed, it counts only while a program runs in its pane.
    let unnamed = crate::session::AgentStatus {
        state: crate::session::AgentState::Idle,
        ..Default::default()
    };
    mgr.set_agent_status(pane, unnamed);
    assert_eq!(runs(&mgr), None);
    // A chat whose host hasn't attached yet counts only just after launch.
    mgr.find_pane_mut(pane).unwrap().chat = Some(crate::chat::store::PaneChat {
        id: uuid::Uuid::new_v4(),
        agent: crate::tasks::AgentCli::Claude,
        session_id: None,
        limit: None,
    });
    let chat = |launched_at| crate::workspaces::WorkspaceAgent {
        interface: crate::workspaces::WorkspaceInterface::Chat,
        ..agent(launched_at)
    };
    mgr.workspaces
        .update(ws, |w| w.agent = Some(chat(Some(crate::tasks::now()))));
    assert_eq!(runs(&mgr), Some(pane));
    mgr.workspaces
        .update(ws, |w| w.agent = Some(chat(Some(long_ago))));
    assert_eq!(runs(&mgr), None);
}

#[tokio::test]
async fn planners_writes_are_checked_with_them() {
    let (_scratch, state, pane, mine, other) = app().await;
    let within = crate::tasks::Within {
        epic: mine,
        planner: Some(pane),
    };
    let act = |id, action| crate::tasks::act_within(&state, id, action, Some(within));
    // Moved out of its epic meanwhile.
    let moved = draft(&state, Some(other)).await;
    let update = TaskAction::UpdateDraft {
        request: Box::new(request()),
        epic: None,
    };
    assert!(act(moved, update)
        .await
        .unwrap_err()
        .contains("isn't in epic E1"));
    // Started meanwhile and blocked: changing its dependencies would start it.
    let blocked = draft(&state, Some(mine)).await;
    state
        .read()
        .await
        .tasks
        .update(blocked, |t| t.phase = Phase::Blocked);
    let deps = TaskAction::SetDependencies {
        dependencies: Vec::new(),
    };
    let refused = act(blocked, deps.clone()).await.unwrap_err();
    assert!(
        refused.contains("doesn't let its planner start"),
        "{refused}"
    );
    state
        .read()
        .await
        .epics
        .update(mine, |e| e.planner_starts = true);
    act(blocked, deps).await.unwrap();
    // Never anything else.
    assert!(act(blocked, TaskAction::Delete).await.is_err());
}

async fn planned(state: &AppState, pane: Uuid) -> TaskId {
    control_create(state, from(pane), true, None).await.unwrap()
}

fn after(ids: &[TaskId]) -> TaskAction {
    TaskAction::SetDependencies {
        dependencies: ids
            .iter()
            .map(|&task| crate::tasks::Dependency {
                task,
                on_cancel: Default::default(),
            })
            .collect(),
    }
}

fn update(epic: Option<Option<EpicId>>) -> TaskAction {
    TaskAction::UpdateDraft {
        request: Box::new(request()),
        epic,
    }
}

/// Deletes `id` as the planner in `pane`, which must be refused with `why`,
/// name the user as the way out, and change nothing.
async fn kept(state: &AppState, pane: Uuid, id: TaskId, why: &str) {
    let before = state.read().await.tasks.list();
    let refused = task_act(state, from(pane), id, TaskAction::Delete)
        .await
        .unwrap_err();
    assert!(refused.contains(why), "{refused}");
    assert!(refused.to_lowercase().contains("the user"), "{refused}");
    assert_eq!(state.read().await.tasks.list(), before);
}

#[tokio::test]
async fn planners_delete_their_own_unstarted_drafts() {
    let (_scratch, state, pane, mine, other) = app().await;
    plan_in(&state, pane, mine).await;
    let (planner, user) = (from(pane), TaskCaller::default());

    // Its own edits keep it deletable, and it needs no `planner_starts`.
    let base = draft(&state, Some(mine)).await;
    let id = planned(&state, pane).await;
    task_act(&state, planner, id, update(None)).await.unwrap();
    task_act(&state, planner, id, after(&[base])).await.unwrap();
    task_act(&state, planner, id, TaskAction::Delete)
        .await
        .unwrap();
    assert!(state.read().await.tasks.get(id).is_none());

    // The user's drafts stay, wherever they were, and older ones.
    kept(&state, pane, base, "wasn't created by an epic's planner").await;
    let moved_in = draft(&state, None).await;
    kept(&state, pane, moved_in, "isn't in an epic").await;
    let join = TaskAction::SetEpic { epic: Some(mine) };
    task_act(&state, user, moved_in, join.clone())
        .await
        .unwrap();
    kept(&state, pane, moved_in, "wasn't created by").await;
    let elsewhere = draft(&state, Some(other)).await;
    kept(&state, pane, elsewhere, "outside its epic").await;

    // A dependent is named, until the planner changes its dependencies.
    let id = planned(&state, pane).await;
    let dependent = planned(&state, pane).await;
    task_act(&state, planner, dependent, after(&[id]))
        .await
        .unwrap();
    kept(&state, pane, id, &format!("(T{dependent})")).await;
    task_act(&state, planner, dependent, after(&[]))
        .await
        .unwrap();
    task_act(&state, planner, id, TaskAction::Delete)
        .await
        .unwrap();

    // The user deletes any draft, even with dependents.
    task_act(&state, user, dependent, after(&[base]))
        .await
        .unwrap();
    for id in [base, dependent] {
        task_act(&state, user, id, TaskAction::Delete)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn a_users_edit_keeps_a_planners_draft_for_good() {
    let (_scratch, state, pane, mine, _) = app().await;
    plan_in(&state, pane, mine).await;
    let (planner, user) = (from(pane), TaskCaller::default());
    let base = draft(&state, Some(mine)).await;
    let moves = |epic| TaskAction::SetEpic { epic };
    for edits in [
        vec![update(None)],
        vec![after(&[base])],
        vec![moves(None), moves(Some(mine))],
        vec![update(Some(None)), update(Some(Some(mine)))],
    ] {
        let id = planned(&state, pane).await;
        for edit in edits {
            task_act(&state, user, id, edit).await.unwrap();
        }
        // The planner's own edits don't clear it.
        task_act(&state, planner, id, update(None)).await.unwrap();
        task_act(&state, planner, id, after(&[])).await.unwrap();
        kept(&state, pane, id, "A user has edited").await;
    }

    // So does starting it with changes, though it only blocked.
    let start = |request: Option<TaskRequest>, epic| TaskAction::Start {
        request: request.map(Box::new),
        epic,
    };
    for (action, edits) in [
        (start(Some(request()), None), true),
        (start(None, Some(None)), true),
        (start(None, Some(Some(mine))), false),
        (start(None, None), false),
    ] {
        let id = planned(&state, pane).await;
        task_act(&state, planner, id, after(&[base])).await.unwrap();
        task_act(&state, user, id, action).await.unwrap();
        task_act(&state, user, id, TaskAction::BackToDraft)
            .await
            .unwrap();
        let task = state.read().await.tasks.get(id).unwrap();
        assert_eq!(task.phase, Phase::Draft);
        assert_eq!(task.planner_draft.unwrap().user_edited, edits);
    }
}

#[tokio::test]
async fn planners_delete_only_drafts_that_never_ran() {
    let (_scratch, state, pane, mine, _) = app().await;
    plan_in(&state, pane, mine).await;
    let (planner, user) = (from(pane), TaskCaller::default());
    let base = draft(&state, Some(mine)).await;
    let id = planned(&state, pane).await;
    task_act(&state, planner, id, after(&[base])).await.unwrap();
    // Starting it as it is changes nothing in it.
    let start = TaskAction::Start {
        request: None,
        epic: None,
    };
    task_act(&state, user, id, start).await.unwrap();
    kept(&state, pane, id, "isn't a draft").await;
    task_act(&state, planner, id, TaskAction::BackToDraft)
        .await
        .unwrap();

    let ran: [fn(&mut crate::tasks::Task); 3] = [
        |t| {
            let kind = crate::tasks::StepKind::Implement;
            t.steps = vec![crate::tasks::Step::new(kind, None, t.implementer.clone())];
        },
        |t| t.workspace = Some(99),
        |t| t.pr = crate::tasks::tests::ready(None).pr,
    ];
    let before = state.read().await.tasks.get(id).unwrap();
    for run in ran {
        state.read().await.tasks.update(id, run);
        kept(&state, pane, id, "has already run").await;
        state.read().await.tasks.update(id, |t| *t = before.clone());
    }
    for phase in [Phase::Running, Phase::Done, Phase::Canceled] {
        state.read().await.tasks.update(id, |t| t.phase = phase);
        kept(&state, pane, id, "isn't a draft").await;
    }
    state.read().await.tasks.update(id, |t| *t = before.clone());
    task_act(&state, planner, id, TaskAction::Delete)
        .await
        .unwrap();
}

#[tokio::test]
async fn planner_deletions_are_checked_at_the_write() {
    let (_scratch, state, pane, mine, other) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let id = planned(&state, pane).await;
    let within = crate::tasks::Within {
        epic: mine,
        planner: Some(pane),
    };
    let refused = async |why: &str| {
        let refused = crate::tasks::act_within(&state, id, TaskAction::Delete, Some(within))
            .await
            .unwrap_err();
        assert!(refused.contains(why), "{refused}");
        assert!(refused.contains("ask the user to delete"), "{refused}");
        assert!(state.read().await.tasks.get(id).is_some());
    };
    let mgr = state.read().await;
    mgr.epics.update(mine, |e| e.state = EpicState::Closed);
    refused("E1 is closed").await;
    mgr.epics.update(mine, |e| e.state = EpicState::Open);
    mgr.tasks.update(id, |t| t.epic = Some(other));
    refused("isn't in epic E1").await;
    mgr.tasks.update(id, |t| t.epic = Some(mine));
    mgr.workspaces.update(ws, |w| w.owner = None);
    refused("no longer belongs to E1's planner").await;
    mgr.workspaces
        .update(ws, |w| w.owner = Some(Owner::Epic(mine)));
    drop(mgr);
    // An edit after the request was let through, before the write.
    task_act(&state, TaskCaller::default(), id, update(None))
        .await
        .unwrap();
    refused("A user has edited").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_user_edit_racing_a_planners_deletion_is_never_lost() {
    let (_scratch, state, pane, mine, _) = app().await;
    plan_in(&state, pane, mine).await;
    for _ in 0..30 {
        let id = planned(&state, pane).await;
        let spawn = |caller, action| {
            let state = state.clone();
            tokio::spawn(async move { task_act(&state, caller, id, action).await })
        };
        let edit = spawn(TaskCaller::default(), update(None));
        let delete = spawn(from(pane), TaskAction::Delete);
        let (edited, deleted) = (edit.await.unwrap(), delete.await.unwrap());
        assert_ne!(edited.is_ok(), deleted.is_ok(), "{edited:?} {deleted:?}");
        assert_eq!(state.read().await.tasks.get(id).is_some(), edited.is_ok());
    }
}

#[tokio::test]
async fn planner_drafts_stay_told_apart_after_a_restart() {
    let (scratch, state, pane, mine, _) = app().await;
    persist_epics(&state, &scratch).await;
    plan_in(&state, pane, mine).await;
    let own = planned(&state, pane).await;
    let edited = planned(&state, pane).await;
    task_act(&state, TaskCaller::default(), edited, update(None))
        .await
        .unwrap();
    let users = draft(&state, Some(mine)).await;
    {
        let mgr = state.read().await;
        let before = mgr.tasks.list();
        mgr.tasks.load(scratch.path().join(crate::tasks::FILE_NAME));
        assert_eq!(mgr.tasks.list(), before);
    }
    kept(&state, pane, edited, "A user has edited").await;
    kept(&state, pane, users, "wasn't created by").await;
    task_act(&state, from(pane), own, TaskAction::Delete)
        .await
        .unwrap();
    let mgr = state.read().await;
    mgr.tasks.load(scratch.path().join(crate::tasks::FILE_NAME));
    assert!(mgr.tasks.get(own).is_none());
}

#[tokio::test]
async fn a_new_planner_cannot_delete_the_last_ones_drafts() {
    let (_scratch, state, pane, mine, _) = app().await;
    let first = plan_in(&state, pane, mine).await;
    let id = planned(&state, pane).await;
    let users = draft(&state, Some(mine)).await;
    state.read().await.workspaces.update(first, |w| {
        w.phase = WorkspacePhase::CleanedUp;
        w.window_id = None;
    });
    let second = plan_in(&state, pane, mine).await;
    assert_ne!(first, second);
    kept(&state, pane, id, "created by another planner").await;
    kept(&state, pane, users, "wasn't created by").await;
    // Not even once it edits it.
    task_act(&state, from(pane), id, update(None))
        .await
        .unwrap();
    kept(&state, pane, id, "created by another planner").await;
    let own = planned(&state, pane).await;
    task_act(&state, from(pane), own, TaskAction::Delete)
        .await
        .unwrap();
}

#[tokio::test]
async fn planners_delete_only_their_own_members_drafts() {
    let (_scratch, state, pane, mine, _) = app().await;
    plan_in(&state, pane, mine).await;
    let (ada, bob) = (Some(Uuid::new_v4()), Some(Uuid::new_v4()));
    state.write().await.find_pane_mut(pane).unwrap().owner = ada;
    state.read().await.epics.update(mine, |e| e.owner = ada);
    let id = planned(&state, pane).await;
    let delete = async |actor| {
        let act = task_act(&state, from(pane), id, TaskAction::Delete);
        crate::team::acting(actor, act).await
    };
    let refused = async |actor| {
        let refused = delete(actor).await.unwrap_err();
        assert!(refused.contains("same team member"), "{refused}");
        assert!(refused.contains("ask the user"), "{refused}");
    };
    refused(bob).await;
    state.read().await.tasks.update(id, |t| t.owner = bob);
    refused(ada).await;
    refused(bob).await;
    state.read().await.tasks.update(id, |t| t.owner = ada);
    state.write().await.find_pane_mut(pane).unwrap().owner = bob;
    refused(ada).await;
    state.write().await.find_pane_mut(pane).unwrap().owner = ada;
    delete(ada).await.unwrap();
}

#[tokio::test]
async fn tasks_agents_draft_in_their_epic_and_cannot_edit_drafts() {
    let (_scratch, state, _, mine, other) = app().await;
    let (task, agent) = {
        let mgr = state.read().await;
        let task = crate::tasks::create(&mgr, spec()).unwrap();
        let agent = mgr.sessions.last().unwrap().windows[0].panes[0].id;
        mgr.tasks.update(task, |t| {
            t.implementer_pane = Some(agent);
            t.epic = Some(mine);
        });
        (task, agent)
    };
    let caller = from(agent);
    // Its drafts join its epic, never another.
    let id = control_create(&state, caller, true, None).await.unwrap();
    assert_eq!(state.read().await.tasks.get(id).unwrap().epic, Some(mine));
    let refused = control_create(&state, caller, true, Some(other))
        .await
        .unwrap_err();
    assert!(refused.contains("join its epic, E1"), "{refused}");
    // No planner anywhere, and still it can't edit drafts.
    assert!(!super::planner::workspace(&*state.read().await, mine).is_some());
    for action in [
        TaskAction::UpdateDraft {
            request: Box::new(request()),
            epic: None,
        },
        TaskAction::SetDependencies {
            dependencies: Vec::new(),
        },
        TaskAction::Delete,
        TaskAction::SetEpic { epic: None },
    ] {
        let refused = task_act(&state, caller, id, action).await.unwrap_err();
        assert!(refused.contains(&format!("task T{task}")), "{refused}");
    }
    let cancel = TaskAction::Cancel {
        keep_workspace: false,
    };
    assert!(task_act(&state, caller, task, cancel).await.is_err());
    // The planner's start permission doesn't govern a task agent.
    task_act(&state, caller, task, add_review()).await.unwrap();
    // A task outside an epic drafts where it's asked to.
    state.read().await.tasks.update(task, |t| t.epic = None);
    let loose = control_create(&state, caller, true, Some(other))
        .await
        .unwrap();
    assert_eq!(
        state.read().await.tasks.get(loose).unwrap().epic,
        Some(other)
    );
}

#[tokio::test]
async fn planners_compact_their_docs_but_leave_accepting_to_the_user() {
    let (_scratch, state, pane, mine, other) = app().await;
    plan_in(&state, pane, mine).await;
    let planner = from(pane);
    let compact = || EpicAction::Compact { doc: None };
    let refused = epic_act(&state, planner, other, compact()).await;
    assert!(refused.unwrap_err().contains("can't compact the docs of"));
    epic_act(&state, planner, mine, compact()).await.unwrap();
    let number = state
        .read()
        .await
        .epics
        .get(mine)
        .unwrap()
        .compaction
        .unwrap()
        .number;
    let accept = EpicAction::Accept {
        number,
        head: "0123456789abcdef0123456789abcdef01234567".into(),
        current: None,
        resolutions: Default::default(),
    };
    let refused = epic_act(&state, planner, mine, accept).await;
    assert!(refused
        .unwrap_err()
        .contains("can't accept the compaction of"));
    let discard = || EpicAction::Discard { number };
    let refused = epic_act(&state, planner, mine, discard()).await;
    assert!(refused
        .unwrap_err()
        .contains("can't discard the compaction of"));
    epic_act(&state, TaskCaller::default(), mine, discard())
        .await
        .unwrap();
    assert!(state
        .read()
        .await
        .epics
        .get(mine)
        .unwrap()
        .compaction
        .is_none());
}

#[cfg(unix)]
mod conflicts {
    use super::*;
    use crate::tasks::tests::{asked_to_merge, FakeGh};
    use crate::tasks::{Attention, AttentionReason, PrStatus, Step, StepKind, Task, Within};

    async fn waiting(gh: &FakeGh) -> (AppState, TaskId, Uuid, EpicId, WorkspaceId) {
        gh.touch("conflict");
        let (state, id) = asked_to_merge(gh);
        let mut mgr = state.write().await;
        mgr.create_session(None).await;
        let pane = mgr.sessions[0].windows[0].panes[0].id;
        let epic = mgr
            .epics
            .insert(|id| super::super::new_epic(id, "Mine".into(), None));
        mgr.epics.update(epic, |e| e.planner_starts = true);
        mgr.tasks.update(id, |t| {
            t.epic = Some(epic);
            t.outcome = crate::tasks::Outcome::default();
            t.merge_armed = false;
            t.merge_requested_at = None;
            t.pr.as_mut().unwrap().conflicts = true;
            for head in ["d", "c", "b", "a"] {
                let kind = if t.steps.is_empty() {
                    StepKind::Implement
                } else {
                    StepKind::ResolveConflicts
                };
                let mut step = Step::new(kind, None, t.implementer.clone());
                step.head = Some(head.into());
                step.ended_at = Some(1);
                t.steps.push(step);
            }
            t.attention = Some(Attention {
                reason: AttentionReason::Conflicts,
                message: None,
                pane_id: None,
                since: 2,
            });
        });
        drop(mgr);
        let ws = plan_in(&state, pane, epic).await;
        (state, id, pane, epic, ws)
    }

    async fn resolve(state: &AppState, pane: Uuid, id: TaskId) -> Result<(), String> {
        task_act(state, from(pane), id, TaskAction::ResolveConflicts).await
    }

    #[tokio::test]
    async fn concurrent_planner_requests_start_one_step_after_three_resolutions() {
        let gh = FakeGh::new();
        let (state, id, pane, _, _) = waiting(&gh).await;
        gh.touch("hold-view");
        let first = tokio::spawn({
            let state = state.clone();
            async move { resolve(&state, pane, id).await }
        });
        gh.held("view").await;
        resolve(&state, pane, id).await.unwrap();
        gh.remove("hold-view");
        assert!(first.await.unwrap().is_err());
        let task = state.read().await.tasks.get(id).unwrap();
        assert_eq!(task.steps.len(), 5);
        let step = task.current_step().unwrap();
        assert_eq!(step.kind, StepKind::ResolveConflicts);
        assert_eq!(step.agent, task.implementer);
        assert!(task.attention.is_none());
        assert!(task.waits.last().unwrap().until.is_some());
        assert_eq!(task.outcome, crate::tasks::Outcome::default());
        assert!(!task.merge_asked() && !task.merge_in_flight);
        assert!(!gh.log().contains("pr merge"));
        assert!(resolve(&state, pane, id).await.is_err());
        assert_eq!(state.read().await.tasks.get(id).unwrap(), task);
    }

    #[tokio::test]
    async fn denied_requests_never_contact_the_forge() {
        let gh = FakeGh::new();
        let (state, id, pane, epic, _) = waiting(&gh).await;
        let mgr = state.read().await;
        let original = mgr.tasks.get(id).unwrap();
        let denied = async || {
            let before = mgr.tasks.get(id).unwrap();
            assert!(resolve(&state, pane, id).await.is_err());
            assert_eq!(mgr.tasks.get(id).unwrap(), before);
            assert_eq!(gh.log(), "");
        };
        mgr.epics.update(epic, |e| e.planner_starts = false);
        denied().await;
        mgr.epics.update(epic, |e| e.planner_starts = true);
        mgr.epics.update(epic, |e| e.owner = Some(Uuid::new_v4()));
        denied().await;
        mgr.epics.update(epic, |e| e.owner = None);
        let other = mgr
            .epics
            .insert(|id| super::super::new_epic(id, "Other".into(), None));
        let cases: &[fn(&mut Task)] = &[
            |t| t.epic = None,
            |t| t.owner = Some(Uuid::new_v4()),
            |t| t.phase = Phase::Running,
            |t| t.phase = Phase::Canceled,
            |t| t.attention = None,
            |t| t.attention.as_mut().unwrap().reason = AttentionReason::ChecksFailed,
            |t| t.pr = None,
            |t| t.pr.as_mut().unwrap().conflicts = false,
            |t| t.pr.as_mut().unwrap().status = PrStatus::Draft,
            |t| t.pr.as_mut().unwrap().status = PrStatus::Closed,
            |t| t.pr.as_mut().unwrap().status = PrStatus::Merged,
            |t| t.pr.as_mut().unwrap().auto_merge = true,
            |t| t.merge_requested_at = Some(3),
            |t| t.merge_in_flight = true,
        ];
        mgr.tasks.update(id, |t| t.epic = Some(other));
        denied().await;
        for change in cases {
            mgr.tasks.update(id, |t| {
                *t = original.clone();
                change(t);
            });
            denied().await;
        }
        mgr.tasks.update(id, |t| {
            *t = original.clone();
            t.implementer_pane = Some(pane);
        });
        let error = resolve(&state, pane, id).await.unwrap_err();
        assert!(
            error.contains("task's agents can't request conflict resolution"),
            "{error}"
        );
        let within = Within {
            epic,
            planner: Some(pane),
        };
        assert!(
            crate::tasks::act_within(&state, id, TaskAction::ResolveConflicts, Some(within))
                .await
                .is_err()
        );
        assert_eq!(gh.log(), "");
    }

    #[tokio::test]
    async fn a_stale_or_merging_pull_request_stays_untouched() {
        let gh = FakeGh::new();
        let (state, id, pane, _, _) = waiting(&gh).await;
        let before = state.read().await.tasks.get(id).unwrap();
        for file in ["queued", "automerge", "missing"] {
            gh.touch(file);
            assert!(resolve(&state, pane, id).await.is_err(), "{file}");
            assert!(gh.has(file));
            gh.remove(file);
        }
        gh.remove("conflict");
        assert!(resolve(&state, pane, id).await.is_err());
        gh.touch("conflict");
        std::fs::write(gh.dir.join("state"), "MERGED\n").unwrap();
        assert!(resolve(&state, pane, id).await.is_err());
        assert_eq!(state.read().await.tasks.get(id).unwrap(), before);
        assert!(!gh.log().contains("pr merge"));
        assert!(!gh.log().contains("dequeuePullRequest"));
    }

    #[tokio::test]
    async fn planner_authority_and_conflicts_must_survive_forge_reads() {
        for change in [
            "permission",
            "epic",
            "pane",
            "role",
            "owner",
            "membership",
            "attention",
            "phase",
            "head",
            "base",
            "merge",
            "auto",
            "steps",
        ] {
            let gh = FakeGh::new();
            let (state, id, pane, epic, ws) = waiting(&gh).await;
            let hold = if change == "permission" {
                "queue"
            } else {
                "view"
            };
            gh.touch(&format!("hold-{hold}"));
            let request = tokio::spawn({
                let state = state.clone();
                async move { resolve(&state, pane, id).await }
            });
            gh.held(hold).await;
            let mut mgr = state.write().await;
            match change {
                "permission" => {
                    mgr.epics.update(epic, |e| e.planner_starts = false);
                }
                "epic" => {
                    mgr.epics.update(epic, |e| e.state = EpicState::Closed);
                }
                "pane" => mgr.find_pane_mut(pane).unwrap().owner = Some(Uuid::new_v4()),
                "role" => {
                    mgr.workspaces.update(ws, |w| w.owner = None);
                }
                _ => {
                    mgr.tasks.update(id, |t| match change {
                        "owner" => t.owner = Some(Uuid::new_v4()),
                        "membership" => t.epic = None,
                        "attention" => t.attention.as_mut().unwrap().since += 1,
                        "phase" => t.phase = Phase::Canceled,
                        "head" => t.pr.as_mut().unwrap().head = Some("new".into()),
                        "base" => t.pr.as_mut().unwrap().base = Some("next".into()),
                        "merge" => t.merge_in_flight = true,
                        "auto" => t.pr.as_mut().unwrap().auto_merge = true,
                        "steps" => t.steps.push(t.steps.last().unwrap().clone()),
                        _ => unreachable!(),
                    });
                }
            }
            let before = mgr.tasks.get(id).unwrap();
            drop(mgr);
            gh.remove(&format!("hold-{hold}"));
            assert!(request.await.unwrap().is_err(), "{change}");
            assert_eq!(
                state.read().await.tasks.get(id).unwrap(),
                before,
                "{change}"
            );
            assert!(!gh.log().contains("pr merge"));
            if hold == "queue" {
                assert!(!gh.log().contains("pr view"));
            }
        }
    }

    #[tokio::test]
    async fn task_managers_can_still_resolve_before_attention_and_disarm_oodis_merge() {
        let gh = FakeGh::new();
        let (state, id) = asked_to_merge(&gh);
        gh.touch("automerge");
        state.read().await.tasks.update(id, |task| {
            let pr = task.pr.as_mut().unwrap();
            pr.conflicts = true;
            pr.auto_merge = true;
        });
        task_act(
            &state,
            TaskCaller::default(),
            id,
            TaskAction::ResolveConflicts,
        )
        .await
        .unwrap();
        let task = state.read().await.tasks.get(id).unwrap();
        assert_eq!(
            task.current_step().unwrap().kind,
            StepKind::ResolveConflicts
        );
        assert!(!task.merge_asked());
        assert!(!gh.has("automerge"));
    }
}

/// With tasks or workspaces missing, an epic's unfinished tasks or planner
/// could be among them: it can't be closed or deleted.
#[tokio::test]
async fn epics_stay_while_tasks_or_workspaces_did_not_load() {
    for name in [crate::tasks::FILE_NAME, crate::workspaces::FILE_NAME] {
        let (scratch, state, pane, mine, _) = app().await;
        let path = scratch.path().join(crate::tasks::FILE_NAME);
        persist_epics(&state, &scratch).await;
        plan_in(&state, pane, mine).await;
        draft(&state, Some(mine)).await;
        let owner = crate::session::SessionOwner::Epic { id: mine };
        state
            .write()
            .await
            .open_owned_window(owner, "docs".into(), None)
            .await
            .unwrap();
        std::fs::write(scratch.path().join(format!("{name}.damaged-5")), "{").unwrap();
        // Also at a later start, with the damage only in the copy.
        for _ in 0..2 {
            state.read().await.tasks.load(path.clone());
            for action in [
                EpicAction::Close {
                    cancel_tasks: true,
                    force: true,
                },
                EpicAction::Delete,
            ] {
                let refused = epic_act(&state, TaskCaller::default(), mine, action)
                    .await
                    .unwrap_err();
                assert!(refused.contains(name), "{refused}");
            }
        }
        let mgr = state.read().await;
        let epic = mgr.epics.get(mine).unwrap();
        assert_eq!(epic.state, EpicState::Open);
        assert!(epic.planner.is_some());
        assert!(mgr.epics.dir(mine).unwrap().join(".git").is_dir());
        assert!(mgr.owned_session(owner).is_some());
        assert!(mgr.find_pane(pane).is_some());
    }
}

/// An epic that didn't load may be open: its planner's workspace isn't
/// cleaned up, and a task's log entry waits for it.
#[tokio::test]
async fn what_belongs_to_an_epic_that_did_not_load_waits() {
    use crate::workspaces::control::{Caller, WorkspaceAction};
    let (scratch, state, pane, mine, _) = app().await;
    let ws = plan_in(&state, pane, mine).await;
    let task = draft(&state, Some(mine)).await;
    {
        let mgr = state.read().await;
        mgr.tasks.update(task, |t| t.phase = Phase::Done);
        std::fs::write(scratch.path().join(crate::epics::FILE_NAME), "{").unwrap();
        mgr.epics.load(scratch.path().join(crate::epics::FILE_NAME));
    }
    for action in [
        WorkspaceAction::CleanUp {
            force: true,
            keep_branch: false,
        },
        WorkspaceAction::Delete,
    ] {
        let refused = crate::workspaces::control::act(&state, ws, action, Caller::default())
            .await
            .unwrap_err();
        assert!(refused.message().contains("epics.json"));
    }
    let failed = crate::epics::log::log_finished(&state).await;
    assert!(failed.contains(&task));
    let mgr = state.read().await;
    assert_eq!(mgr.tasks.get(task).unwrap().epic_logged, None);
    assert!(mgr.find_pane(pane).is_some());
    assert!(!mgr.workspaces.get(ws).unwrap().cleaned_up());
}

async fn planner_chat(
    state: &AppState,
    pane: Uuid,
    mine: EpicId,
) -> (
    u64,
    tokio::sync::mpsc::UnboundedReceiver<crate::chat::event::ServerToHost>,
) {
    use crate::chat::store::PaneChat;
    use crate::workspaces::{WorkspaceAgent, WorkspaceInterface};

    let ws = plan_in(state, pane, mine).await;
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = {
        let mut mgr = state.write().await;
        let chat = PaneChat {
            id: Uuid::new_v4(),
            agent: AgentCli::Claude,
            session_id: None,
            limit: None,
        };
        mgr.find_pane_mut(pane).unwrap().chat = Some(chat.clone());
        mgr.workspaces.update(ws, |w| {
            w.agent = Some(WorkspaceAgent {
                interface: WorkspaceInterface::Chat,
                cli: chat.agent,
                model: None,
                effort: None,
                prompt: None,
                pane_id: Some(pane),
                chat_id: Some(chat.id),
                error: None,
                launched_at: None,
            });
        });
        mgr.epics.update(mine, |e| {
            e.planner = Some(super::Planner {
                briefed: true,
                unheard: vec![super::Heard {
                    task: 7,
                    entry: "## T7 Done: merged\n".into(),
                }],
            });
        });
        mgr.chats.attach(pane, chat, true, tx).1
    };
    (conn, rx)
}

#[tokio::test]
async fn planner_hears_news_after_a_limit_only_when_resuming_is_disabled() {
    use super::planner::{tend, Tending};
    use crate::chat::event::{ChatEvent, HostCommand, SeqEvent, ServerToHost, TurnEnd};
    use crate::session::AgentState;

    for enabled in [true, false] {
        let (_scratch, state, pane, mine, _) = app().await;
        let (conn, mut rx) = planner_chat(&state, pane, mine).await;
        {
            let mut mgr = state.write().await;
            mgr.chats.set_resume_after_limit(enabled);
            let limit = SeqEvent {
                seq: 1,
                at: 1,
                event: ChatEvent::TurnEnded {
                    reason: TurnEnd::UsageLimit,
                    usage: None,
                    message: None,
                    resets_at: None,
                },
            };
            mgr.chats.host_events(pane, conn, vec![limit]).unwrap();
            if enabled {
                mgr.chats.dont_resume(pane, 1).unwrap();
            }
            let (agent, shown) = mgr.chats.shown(pane).unwrap();
            assert_eq!(
                shown.state,
                if enabled {
                    AgentState::Waiting
                } else {
                    AgentState::Done
                }
            );
            mgr.set_host_status(pane, shown.status(agent), shown.failure);
        }
        tend(&state, &mut Tending::default()).await;
        let planner = state.read().await.epics.get(mine).unwrap().planner.unwrap();
        assert_eq!(planner.unheard.is_empty(), !enabled);
        if enabled {
            assert!(rx.try_recv().is_err());
        } else {
            assert!(matches!(
                rx.try_recv(),
                Ok(ServerToHost::Command {
                    command: HostCommand::Prompt { .. },
                    automated: true
                })
            ));
        }
    }
}

#[tokio::test]
async fn planner_hears_news_between_turns_with_background_work() {
    use super::planner::{tend, Tending};
    use crate::chat::event::{
        BackgroundKind, BackgroundTask, ChatEvent, HostCommand, SeqEvent, ServerToHost, TurnEnd,
    };
    let (_scratch, state, pane, mine, _) = app().await;
    let (conn, mut rx) = planner_chat(&state, pane, mine).await;
    let mut tending = Tending::default();
    let ended = |reason| ChatEvent::TurnEnded {
        reason,
        usage: None,
        message: None,
        resets_at: None,
    };
    let record = |event| {
        let mgr = state.try_read().unwrap();
        let seq = mgr.chats.last_seq(pane).unwrap() + 1;
        mgr.chats
            .host_events(
                pane,
                conn,
                vec![SeqEvent {
                    seq,
                    at: seq,
                    event,
                }],
            )
            .unwrap()
            .shown
    };
    let host_event = |event| {
        if let Some(shown) = record(event) {
            state.try_write().unwrap().set_host_status(
                pane,
                shown.status(AgentCli::Claude),
                shown.failure,
            );
        }
    };
    let unheard = || {
        state
            .try_read()
            .unwrap()
            .epics
            .get(mine)
            .unwrap()
            .planner
            .unwrap()
            .unheard
    };
    for event in [
        ChatEvent::TurnStarted,
        ChatEvent::Background {
            tasks: vec![BackgroundTask {
                id: "ci".into(),
                kind: BackgroundKind::Shell,
                description: "watch CI".into(),
            }],
        },
        ended(TurnEnd::UsageLimit),
        ChatEvent::TurnStarted,
        ChatEvent::Question {
            request_id: "q".into(),
            questions: vec![],
        },
        ended(TurnEnd::Done),
    ] {
        host_event(event);
        tend(&state, &mut tending).await;
        assert_eq!(unheard().len(), 1);
        assert!(rx.try_recv().is_err());
    }
    host_event(ChatEvent::RequestDone {
        request_id: "q".into(),
        outcome: None,
    });

    // The host can hold a prompt while the pane still shows background work.
    state.read().await.chats.set_waiting(pane, conn, true);
    tend(&state, &mut tending).await;
    assert_eq!(unheard().len(), 1);
    assert!(rx.try_recv().is_err());
    state.read().await.chats.set_waiting(pane, conn, false);

    // A question can precede its pane status.
    record(ChatEvent::Question {
        request_id: "late".into(),
        questions: vec![],
    });
    tend(&state, &mut tending).await;
    assert_eq!(unheard().len(), 1);
    assert!(rx.try_recv().is_err());
    record(ChatEvent::RequestDone {
        request_id: "late".into(),
        outcome: None,
    });

    // A shell resumes the planner after the first check, before submission.
    {
        let lock = state.read().await.find_pane(pane).unwrap().prompt.clone();
        let submitting = lock.submit.lock().await;
        let mut pass = std::pin::pin!(tend(&state, &mut tending));
        assert!(futures_util::poll!(&mut pass).is_pending());
        // The pane status still shows background work.
        record(ChatEvent::TurnStarted);
        drop(submitting);
        pass.await;
        assert_eq!(unheard().len(), 1);
        assert!(rx.try_recv().is_err());
    }
    host_event(ended(TurnEnd::Done));
    tend(&state, &mut tending).await;
    assert!(unheard().is_empty());
    let ServerToHost::Command {
        command: HostCommand::Prompt { text, .. },
        automated: true,
    } = rx.try_recv().unwrap()
    else {
        panic!()
    };
    assert!(text.contains("T7 Done"));
    tend(&state, &mut tending).await;
    assert!(rx.try_recv().is_err());
}
