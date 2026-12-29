//! Control socket projections. Keep the stored task and the automation API intact.

use super::*;
use std::hash::{DefaultHasher, Hash, Hasher};

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct TaskView {
    #[cfg_attr(test, ts(type = "number"))]
    pub id: TaskId,
    pub title: String,
    pub repo: String,
    pub requested_base: Option<String>,
    pub plan: Option<PlanStage>,
    pub implementer: AgentSpec,
    pub planner_implements: bool,
    pub stages: Vec<ReviewStage>,
    pub accepted: bool,
    pub outcome: Outcome,
    pub planner_questions: Questions,
    pub implementer_questions: Questions,
    pub reviewer_questions: Questions,
    pub interface: Interface,
    pub permissions: Permissions,
    #[cfg_attr(test, ts(type = "number"))]
    pub created_at: u64,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub finished_at: Option<u64>,
    pub blocked: Option<deps::Blocked>,
    pub phase: Phase,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub workspace: Option<WorkspaceId>,
    pub planner_pane: Option<Uuid>,
    pub implementer_pane: Option<Uuid>,
    pub pr: Option<TaskPr>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub merge_requested_at: Option<u64>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub merge_duration: Option<u64>,
    pub marked_ready: Option<bool>,
    pub attention: Option<Attention>,
    pub waits: Vec<Wait>,
    pub limit_wait: Option<LimitWait>,
    pub queued: Option<queue::Queued>,
    pub usage: Option<AgentUsage>,
    pub check_rounds: Vec<ChecksRound>,
    pub dependencies: Vec<Dependency>,
    pub cancel_reason: Option<String>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub released_workspace: Option<WorkspaceId>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub epic: Option<EpicId>,
    pub owner: Option<Uuid>,
    pub steps: Vec<StepView>,
    pub request: Option<DraftSettings>,
    pub repo_name: Option<String>,
    pub readiness: Option<Readiness>,
    pub queue_position: Option<u32>,
    /// Zero-based index of the report the task delivers.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub report_step: Option<usize>,
    /// Changes to text or quoted context invalidate just the open detail.
    pub detail_version: String,
}

/// Inputs needed to resolve a draft against today's profile and defaults.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct DraftSettings {
    pub profile: Option<String>,
    pub repo: Option<String>,
    pub fallback_repo: Option<String>,
    pub base: Option<String>,
    pub permissions: Option<Permissions>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StepView {
    pub kind: StepKind,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub stage: Option<usize>,
    pub agent: AgentSpec,
    pub pane_id: Option<Uuid>,
    pub launched: bool,
    #[cfg_attr(test, ts(type = "number"))]
    pub started_at: u64,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub ended_at: Option<u64>,
    pub head: Option<String>,
    pub changes_from: Option<String>,
    pub changes_base: Option<String>,
    pub restarted: bool,
    pub reminded: bool,
    pub dismissed: bool,
    pub models: Vec<String>,
    pub chat: Option<crate::chat::store::PaneChat>,
    pub adopted: bool,
    pub usage: Option<AgentUsage>,
    pub attempts: Vec<Attempt>,
    pub waits: Vec<Wait>,
    pub report_id: Option<String>,
    /// First line for the timeline tooltip.
    pub report_preview: Option<String>,
}

impl TaskView {
    pub(super) fn new(task: &Task, queue_position: Option<u32>) -> Self {
        let mut version = DefaultHasher::new();
        task.body.hash(&mut version);
        let request = task.request.as_ref().map(|request| match request {
            TaskRequest::Explicit(spec) => {
                spec.body.hash(&mut version);
                DraftSettings {
                    profile: None,
                    repo: None,
                    fallback_repo: None,
                    base: None,
                    permissions: spec.permissions,
                }
            }
            TaskRequest::Profile(spec) => {
                spec.body.hash(&mut version);
                DraftSettings {
                    profile: Some(spec.profile.clone()),
                    repo: spec.repo.clone(),
                    fallback_repo: spec.fallback_repo.clone(),
                    base: spec.base.clone(),
                    permissions: spec.permissions,
                }
            }
        });
        let steps = task
            .steps
            .iter()
            .map(|step| {
                let view = StepView::new(step);
                view.report_id.hash(&mut version);
                step.quoted.hash(&mut version);
                view
            })
            .collect();
        Self {
            id: task.id,
            title: task.title.clone(),
            repo: task.repo.clone(),
            requested_base: task.requested_base.clone(),
            plan: task.plan.clone(),
            implementer: task.implementer.clone(),
            planner_implements: task.planner_implements,
            stages: task.stages.clone(),
            accepted: task.accepted,
            outcome: task.outcome,
            planner_questions: task.planner_questions,
            implementer_questions: task.implementer_questions,
            reviewer_questions: task.reviewer_questions,
            interface: task.interface,
            permissions: task.permissions,
            created_at: task.created_at,
            finished_at: task.finished_at,
            blocked: task.blocked.clone(),
            phase: task.phase,
            workspace: task.workspace,
            planner_pane: task.planner_pane,
            implementer_pane: task.implementer_pane,
            pr: task.pr.clone(),
            merge_requested_at: task.merge_requested_at,
            merge_duration: task.merge_duration,
            marked_ready: task.marked_ready,
            attention: task.attention.clone(),
            waits: task.waits.clone(),
            limit_wait: task.limit_wait.clone(),
            queued: task.queued,
            usage: task.usage.clone(),
            check_rounds: task.check_rounds.clone(),
            dependencies: task.dependencies.clone(),
            cancel_reason: task.cancel_reason.clone(),
            released_workspace: task.released_workspace,
            epic: task.epic,
            owner: task.owner,
            steps,
            request,
            repo_name: None,
            readiness: task.readiness(),
            queue_position,
            report_step: task.report_step().map(|(index, _)| index),
            detail_version: format!("{:x}", version.finish()),
        }
    }
}

impl StepView {
    fn new(step: &Step) -> Self {
        let report_id = step.report.as_ref().map(|report| {
            let mut hash = DefaultHasher::new();
            report.hash(&mut hash);
            format!("{:x}", hash.finish())
        });
        let report_preview = step.report.as_ref().map(|report| {
            report
                .summary
                .chars()
                .take_while(|&c| c != '\n')
                .take(120)
                .collect()
        });
        Self {
            kind: step.kind,
            stage: step.stage,
            agent: step.agent.clone(),
            pane_id: step.pane_id,
            launched: step.launched,
            started_at: step.started_at,
            ended_at: step.ended_at,
            head: step.head.clone(),
            changes_from: step.changes_from.clone(),
            changes_base: step.changes_base.clone(),
            restarted: step.restarted,
            reminded: step.reminded,
            dismissed: step.dismissed,
            models: step.models.clone(),
            chat: step.chat.clone(),
            adopted: step.adopted,
            usage: step.usage.clone(),
            attempts: step.attempts.clone(),
            waits: step.waits.clone(),
            report_id,
            report_preview,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::tests::{manager, spec, task};
    use serde_json::{json, Value};

    fn finished() -> Task {
        let mut task = task(1, Phase::Done);
        task.outcome = Outcome::Report {
            accept: AcceptMode::Manual,
        };
        task.body = "Description ".repeat(130);
        task.accepted = true;
        let mut step = task.first_step();
        step.launched = true;
        step.report = Some(Report {
            kind: ReportKind::Done,
            summary: format!("{}\n{}", "é".repeat(130), "Markdown ".repeat(230)),
            findings: Some("Findings".into()),
            by_user: false,
        });
        step.quoted = Some(crate::epics::context::Quoted {
            epic: 123,
            commit: "a".repeat(40),
            by_reference: Default::default(),
            entries: Vec::new(),
            tokens: Some(1234),
        });
        step.usage = Some(AgentUsage::default());
        step.attempt_usage = step.usage.clone();
        task.steps = vec![step; 4];
        task
    }

    #[test]
    fn full_list_leaves_text_and_context_in_the_detail() {
        let mgr = manager();
        let tasks = &mgr.tasks;
        let done = finished();
        tasks.inner.lock().unwrap().saved.tasks =
            (1..=519).map(|id| Task { id, ..done.clone() }).collect();
        let (_, full, _) = tasks.subscribe();
        let list: Value = serde_json::from_str(&full).unwrap();
        let first = &list["tasks"][0];
        assert!(first.get("body").is_none());
        assert_eq!(first["report_step"], 3);
        let step = &first["steps"][0];
        for field in ["report", "quoted", "attempt_usage"] {
            assert!(step.get(field).is_none());
        }
        assert!(step["usage"].is_object());
        assert_eq!(step["report_preview"], "é".repeat(120));
        assert!(step["report_id"].is_string());
        assert!(!full.contains("Markdown"));
        assert!(!full.contains("Findings"));

        // T544 flattened the entire Task into each view.
        let mut old = list.clone();
        for (view, task) in old["tasks"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .zip(tasks.list())
        {
            let meta = view.take();
            *view = json!(task);
            for key in ["repo_name", "queue_position", "readiness"] {
                view[key] = meta[key].clone();
            }
        }
        let before = serde_json::to_vec(&old).unwrap().len();
        println!(
            "Full list with 519 finished tasks: {before} bytes before, {} after",
            full.len()
        );
        assert!(full.len() < before / 2);
    }

    #[test]
    fn detail_version_tracks_text_even_when_the_preview_is_unchanged() {
        let mgr = manager();
        let tasks = &mgr.tasks;
        tasks.inner.lock().unwrap().saved.tasks = vec![finished()];
        let (mut events, full, _) = tasks.subscribe();
        let first = serde_json::from_str::<Value>(&full).unwrap()["tasks"][0].clone();
        let mut update = |change: fn(&mut Task)| {
            tasks.update(1, change);
            let msg: Value = serde_json::from_str(&events.try_recv().unwrap()).unwrap();
            assert_eq!(msg["replace"], false);
            msg["tasks"][0].clone()
        };
        let body = update(|t| t.body.push('!'));
        let changed = update(|t| t.steps[3].report.as_mut().unwrap().summary.push('!'));
        let findings = update(|t| t.steps[3].report.as_mut().unwrap().findings = None);
        let context = update(|t| t.steps[3].quoted = None);
        let usage = update(|t| t.steps[3].usage = None);
        for (a, b) in [
            (&first, &body),
            (&body, &changed),
            (&changed, &findings),
            (&findings, &context),
        ] {
            assert_ne!(a["detail_version"], b["detail_version"]);
            assert_eq!(
                a["steps"][3]["report_preview"],
                b["steps"][3]["report_preview"]
            );
        }
        assert_ne!(
            changed["steps"][3]["report_id"],
            findings["steps"][3]["report_id"]
        );
        assert_eq!(context["detail_version"], usage["detail_version"]);
        let draft = update(|t| t.request = Some(TaskRequest::Explicit(spec())));
        assert!(draft["request"].get("body").is_none());
        let profile = update(|t| {
            t.request = Some(TaskRequest::Profile(ProfileTaskSpec {
                title: "Draft".into(),
                body: "secret".into(),
                profile: "Quick".into(),
                repo: None,
                fallback_repo: None,
                base: None,
                permissions: None,
            }))
        });
        assert_eq!(profile["request"]["profile"], "Quick");
        assert!(!profile.to_string().contains("secret"));
    }

    #[tokio::test]
    async fn task_detail_requires_authentication_and_accepts_a_team_member() {
        use crate::{auth, team};
        use axum::{
            body::Body,
            http::{header, Request, StatusCode},
            middleware,
        };
        use tower::ServiceExt;

        let mgr = manager();
        let done = finished();
        mgr.tasks.inner.lock().unwrap().saved.tasks = vec![done.clone()];
        let state = Arc::new(tokio::sync::RwLock::new(mgr));
        let token = "a".repeat(64);
        let auth = Arc::new(auth::Auth::new(token.clone(), "127.0.0.1", 8004, &[]).unwrap());
        let app = api::routes()
            .with_state(state)
            .layer(middleware::from_fn_with_state(auth.clone(), auth::protect));
        let get = |id, header, value| {
            app.clone().oneshot(
                Request::builder()
                    .uri(format!("/api/tasks/{id}"))
                    .header(header::HOST, "localhost:8004")
                    .header(header, value)
                    .body(Body::empty())
                    .unwrap(),
            )
        };
        let bearer = format!("Bearer {token}");
        assert_eq!(
            get(1, header::AUTHORIZATION, String::new())
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            get(2, header::AUTHORIZATION, bearer.clone())
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        let local = get(1, header::AUTHORIZATION, bearer).await.unwrap();
        let dir = crate::epics::Scratch::new();
        let team = Arc::new(
            team::Team::new("http://localhost:5173", &dir.join("state.json"), &token).unwrap(),
        );
        let (_, cookie) = team.add_test_member(team::users::Role::Member);
        auth.set_team(team).unwrap();
        let member = |cookie| {
            get(
                1,
                header::COOKIE,
                format!("{}={cookie}", team::MEMBER_COOKIE),
            )
        };
        assert_eq!(
            member("invalid").await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        for response in [local, member(&cookie).await.unwrap()] {
            assert_eq!(response.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(response.into_body(), 100_000)
                .await
                .unwrap();
            let detail: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(detail["body"], done.body);
            assert_eq!(detail["steps"], json!(done.steps));
        }
        assert!(auth::guest_route(&axum::http::Method::GET, "/api/tasks/1").is_none());
    }
}
