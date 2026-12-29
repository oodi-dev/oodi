//! Tasks: a job an implementer agent carries out in its own Git worktree and
//! window, checked by review stages one reviewer at a time, ending in a pull
//! request or a report. The runner (`runner.rs`) drives each task from its saved state,
//! so an upgrade or restart picks up where it left off; agents end each step
//! with `oodi task report`.

pub mod api;
pub mod cli;
pub mod control;
mod deps;
#[cfg(test)]
pub use deps::Blocked;
pub use deps::{Dependency, OnCancel};
pub(crate) mod git;
mod migrate;
#[cfg(test)]
mod persistence_tests;
pub(crate) use git::merge_conflicts;
pub use promote::promote;
pub mod profiles;
mod promote;
mod prompts;
pub mod queue;
mod resolution;
mod runner;
mod switch;
mod trust;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, watch, Notify};
use uuid::Uuid;

use crate::epics::EpicId;
use crate::saved_state::{unsaved, Saver, Saving, Stored};
use crate::telemetry::{Accepted, AgentUsage};
use crate::workspaces::control::{RunningProgram, WorkspaceError};
use crate::workspaces::{Owner, Workspace, WorkspaceId, WorkspacePhase, Workspaces};
use crate::worktree::Running;
use crate::AppState;
use control::CreateError;

pub use crate::agents::AgentCli;
pub use crate::chat::drivers::Permissions;
#[cfg(test)]
pub(crate) use runner::clean_up;
pub use runner::spawn;
pub(crate) use runner::{has_git, may_prompt};
pub(crate) use switch::restore_retired_pauses;

pub type TaskId = u64;

/// A task number for people. Wire IDs and branch names stay numeric.
pub(crate) fn task_ref(id: TaskId) -> String {
    format!("T{id}")
}

/// Titles and bodies longer than this are refused.
pub(crate) const MAX_TITLE: usize = 200;
pub(crate) const MAX_BODY: usize = 64 * 1024;
/// Reject larger deliverables. Shorten other summaries and findings.
pub(crate) const MAX_REPORT: usize = 64 * 1024;
const MAX_STAGES: usize = 8;
/// Waits kept per step, and per task outside steps; past it, the two
/// closest merge.
const MAX_WAITS: usize = 64;
/// Milliseconds after a step's report in which its agent's usage still
/// counts for it, as it finishes its last turn.
const WIND_DOWN_MS: u64 = 60_000;
const MARKED_DONE: &str = "Marked done by the user.";

/// Which agent CLI runs a step, with which model and effort (each `None`
/// for the CLI's default).
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct AgentSpec {
    pub cli: AgentCli,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

/// Who fixes what a review stage finds.
#[derive(
    Serialize,
    Deserialize,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Debug,
    Default,
    clap::ValueEnum,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Fixer {
    /// The reviewer fixes its own findings.
    #[default]
    Reviewer,
    /// The reviewer reports findings; the implementer fixes them.
    Implementer,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct ReviewStage {
    /// `None` has the implementer review its own work, in its session.
    pub reviewer: Option<AgentSpec>,
    /// Always the implementer when it reviews.
    #[serde(default)]
    pub fixer: Fixer,
}

#[derive(
    Serialize,
    Deserialize,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Debug,
    Default,
    schemars::JsonSchema,
    clap::ValueEnum,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum MergeMode {
    /// The user merges the pull request.
    #[default]
    Manual,
    /// Merged once it's ready and its checks pass.
    Auto,
    /// Merged once it's ready, without waiting for checks.
    AutoUnchecked,
}

/// Who accepts a report task's report.
#[derive(
    Serialize,
    Deserialize,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Debug,
    Default,
    schemars::JsonSchema,
    clap::ValueEnum,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum AcceptMode {
    /// The user accepts the report.
    #[default]
    Manual,
    /// Accepted once every step is done, unless cleaning up would lose work.
    Auto,
}

/// What the task delivers.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, schemars::JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Outcome {
    PullRequest {
        #[serde(default)]
        merge: MergeMode,
    },
    Report {
        #[serde(default)]
        accept: AcceptMode,
    },
}

impl Default for Outcome {
    fn default() -> Self {
        Self::PullRequest {
            merge: MergeMode::Manual,
        }
    }
}

impl Outcome {
    pub(crate) const AUTO: Self = Self::PullRequest {
        merge: MergeMode::Auto,
    };

    /// A report the user accepts.
    #[cfg(test)]
    pub(crate) const REPORT: Self = Self::Report {
        accept: AcceptMode::Manual,
    };

    pub(crate) const AUTO_REPORT: Self = Self::Report {
        accept: AcceptMode::Auto,
    };

    pub(crate) fn is_report(self) -> bool {
        matches!(self, Self::Report { .. })
    }

    /// Whether oodi merges the pull request without being asked.
    pub(crate) fn merges_itself(self) -> bool {
        matches!(
            self,
            Self::PullRequest {
                merge: MergeMode::Auto | MergeMode::AutoUnchecked
            }
        )
    }

    /// Whether oodi waits for the pull request's checks, and has failed ones
    /// fixed. The one place that decides it.
    pub(crate) fn waits_for_checks(self) -> bool {
        !matches!(
            self,
            Self::PullRequest {
                merge: MergeMode::AutoUnchecked
            }
        )
    }
}

/// What agents do with questions.
#[derive(
    Serialize,
    Deserialize,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Debug,
    Default,
    clap::ValueEnum,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Questions {
    /// Ask the user.
    #[default]
    Ask,
    /// Decide and say so in the report; a reviewer whose findings the
    /// implementer fixes passes them on as findings.
    Decide,
}

impl Questions {
    fn decide() -> Self {
        Self::Decide
    }
}

/// How a task's agents run.
#[derive(
    Serialize,
    Deserialize,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Debug,
    Default,
    clap::ValueEnum,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Interface {
    /// The agent's own TUI, in a terminal.
    #[default]
    Tui,
    /// Headless, shown as a chat over its pane.
    Chat,
}

/// Who revises a plan with what its review finds.
#[derive(
    Serialize,
    Deserialize,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Debug,
    Default,
    clap::ValueEnum,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Reviser {
    /// The reviewer revises the plan itself.
    #[default]
    Reviewer,
    /// The reviewer reports findings; the planner revises the plan.
    Planner,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct PlanReview {
    pub reviewer: AgentSpec,
    #[serde(default)]
    pub reviser: Reviser,
}

/// Planning before the implementation: the planner reports a plan, which a
/// review may check, and the implementer follows.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct PlanStage {
    pub planner: AgentSpec,
    #[serde(default)]
    pub review: Option<PlanReview>,
}

/// A task as submitted.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
#[serde(deny_unknown_fields)]
pub struct TaskSpec {
    /// Required, but when promoting a workspace, whose title it takes.
    #[serde(default)]
    pub title: String,
    /// What should be accomplished; agents read it as written.
    #[serde(default)]
    pub body: String,
    /// A directory in a Git repository (absolute, or `~/…`), or a URL to
    /// clone. Required, but when promoting a workspace, which has its own.
    #[serde(default)]
    pub repo: String,
    /// The branch to start from and merge into; the remote's default when absent.
    #[serde(default)]
    pub base: Option<String>,
    /// Plans first when given.
    #[serde(default)]
    pub plan: Option<PlanStage>,
    /// `None` has the planner implement its plan, in its session.
    #[serde(default)]
    pub implementer: Option<AgentSpec>,
    #[serde(default)]
    pub stages: Vec<ReviewStage>,
    #[serde(default)]
    pub outcome: Outcome,
    #[serde(default)]
    pub planner_questions: Questions,
    #[serde(default)]
    pub implementer_questions: Questions,
    /// Unlike the planner and implementer, reviewers decide unless told to ask.
    #[serde(default = "Questions::decide")]
    pub reviewer_questions: Questions,
    /// Terminals or chats; `[tasks] interface` when absent.
    #[serde(default)]
    pub interface: Option<Interface>,
    /// When its agents ask before acting; `[tasks] permissions` when absent.
    #[serde(default)]
    pub permissions: Option<Permissions>,
}

/// A task that takes its agents, stages, questions, and outcome from a profile.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
#[serde(deny_unknown_fields)]
pub struct ProfileTaskSpec {
    /// Required, but when promoting a workspace, whose title it takes.
    #[serde(default)]
    pub title: String,
    /// What should be accomplished; agents read it as written.
    #[serde(default)]
    pub body: String,
    /// The name of a saved task profile.
    pub profile: String,
    /// Overrides the profile's repository when given.
    pub repo: Option<String>,
    /// Used when neither the task nor its profile names a repository.
    pub fallback_repo: Option<String>,
    /// Overrides the profile's base branch. An empty string uses the remote's default.
    pub base: Option<String>,
    /// Overrides the profile's approval mode.
    #[serde(default)]
    pub permissions: Option<Permissions>,
}

/// Queue a task with explicit settings or with a saved profile.
// Deserialized by its `profile` key, not by trying each variant, so errors
// name the field at fault.
#[derive(Serialize, Clone, PartialEq, Eq, Debug, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
#[schemars(extend("type" = "object"))]
#[serde(untagged)]
pub enum TaskRequest {
    Profile(ProfileTaskSpec),
    Explicit(TaskSpec),
}

impl<'de> Deserialize<'de> for TaskRequest {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error;
        let mut value = serde_json::Value::deserialize(deserializer)?;
        let profiled = match &mut value {
            serde_json::Value::Object(map) => {
                // A null profile is none.
                if map.get("profile").is_some_and(serde_json::Value::is_null) {
                    map.remove("profile");
                }
                map.contains_key("profile")
            }
            _ => false,
        };
        if profiled {
            ProfileTaskSpec::deserialize(value)
                .map(Self::Profile)
                .map_err(|error| {
                    D::Error::custom(format!(
                        "{error} (with a profile, a task takes only title, body, repo, \
fallback_repo, and base; the profile sets the rest)"
                    ))
                })
        } else {
            TaskSpec::deserialize(value)
                .map(Self::Explicit)
                .map_err(D::Error::custom)
        }
    }
}

// Saved explicit drafts predate outcome. Keep incoming requests strict.
mod saved_request {
    use super::*;

    pub fn serialize<S: serde::Serializer>(
        request: &Option<TaskRequest>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        request.serialize(serializer)
    }

    pub fn deserialize<'de, D: serde::Deserializer<'de>>(
        d: D,
    ) -> Result<Option<TaskRequest>, D::Error> {
        let mut value = Option::<serde_json::Value>::deserialize(d)?;
        if let Some(serde_json::Value::Object(map)) = &mut value {
            map.remove("merge");
        }
        value
            .map(TaskRequest::deserialize)
            .transpose()
            .map_err(serde::de::Error::custom)
    }
}
impl TaskRequest {
    fn resolve(self, profiles: &profiles::Profiles) -> Result<TaskSpec, String> {
        match self {
            Self::Explicit(spec) => Ok(spec),
            Self::Profile(spec) => {
                let profile = profiles
                    .get(&spec.profile)
                    .ok_or_else(|| format!("No task profile named {:?}", spec.profile.trim()))?;
                Ok(profile.apply(spec))
            }
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Phase {
    /// Saved, not started: nothing runs until the user starts it.
    Draft,
    /// Started, waiting for dependencies.
    Blocked,
    /// Creating the worktree and window.
    Setup,
    /// Agents are working through the steps.
    Running,
    /// Every step is done. Waiting for acceptance, merge or cleanup.
    Ready,
    /// Merged; cleaning up.
    Merged,
    Done,
    Canceled,
}

impl Phase {
    pub fn finished(self) -> bool {
        matches!(self, Self::Done | Self::Canceled)
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum StepKind {
    /// The planner plans the task and reports the plan.
    Plan,
    /// A reviewer checks the plan.
    PlanReview,
    /// The planner revises the plan with its review's findings.
    Revise,
    Implement,
    Review,
    /// The implementer reviews its own work and fixes what it finds.
    SelfReview,
    /// The implementer fixes a review stage's findings.
    Fix,
    /// The implementer fixes the pull request's failed checks.
    FixChecks,
    /// The implementer merges the base branch into its own, resolving conflicts.
    ResolveConflicts,
}

impl StepKind {
    /// Carried out by the implementer.
    pub fn by_implementer(self) -> bool {
        self == Self::Implement || (self.follows_up() && !self.by_planner())
    }

    /// Carried out by the planner.
    pub fn by_planner(self) -> bool {
        matches!(self, Self::Plan | Self::Revise)
    }

    /// Part of planning, which changes no files.
    pub fn plans(self) -> bool {
        matches!(self, Self::Plan | Self::PlanReview | Self::Revise)
    }

    /// Sent to the implementer's (or, for a revision, the planner's) pane
    /// while it runs, rather than to a new one.
    pub fn follows_up(self) -> bool {
        matches!(
            self,
            Self::Revise | Self::SelfReview | Self::Fix | Self::FixChecks | Self::ResolveConflicts
        )
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum ReportKind {
    Done,
    /// Findings for the implementer to fix.
    Findings,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Report {
    pub kind: ReportKind,
    pub summary: String,
    pub findings: Option<String>,
    /// Marked done by the user rather than reported by the agent.
    #[serde(default)]
    pub by_user: bool,
}

/// The turn already announced or inherited from a previous step.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
enum NotifiedTurn {
    Chat(u64),
    Terminal(crate::session::agent::TerminalTurn),
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Step {
    pub kind: StepKind,
    /// The review stage, for reviews and fixes.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub stage: Option<usize>,
    pub agent: AgentSpec,
    pub pane_id: Option<Uuid>,
    /// The agent was started (or, for a fix, prompted).
    pub launched: bool,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub started_at: u64,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub ended_at: Option<u64>,
    pub report: Option<Report>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub reported_at: Option<u64>,
    /// The commit the step ended on.
    pub head: Option<String>,
    /// Start of the step diff, absent for steps with no changes.
    #[serde(default)]
    pub changes_from: Option<String>,
    /// Base commit brought into the step, resolved at completion.
    #[serde(default)]
    pub changes_base: Option<String>,
    /// An earlier agent started the step and was stopped.
    #[serde(default)]
    pub restarted: bool,
    /// oodi reminded the agent to decide and report.
    #[serde(default)]
    pub reminded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(skip))]
    notified_turn: Option<NotifiedTurn>,
    /// The user dismissed the agent's stop without a report, until it works
    /// again.
    #[serde(default)]
    pub dismissed: bool,
    /// The models observed in the agent's request telemetry for this step,
    /// the most used first.
    #[serde(default)]
    pub models: Vec<String>,
    /// The chat the step's agent ran in, with `interface: chat`.
    #[serde(default)]
    pub chat: Option<crate::chat::store::PaneChat>,
    /// It goes to the agent already in the workspace the task was promoted
    /// from, which keeps its context.
    #[serde(default)]
    pub adopted: bool,
    /// What its prompt quoted from its epic, recorded at launch, so a step
    /// resumed after a restart gets the same text.
    #[serde(default)]
    pub quoted: Option<crate::epics::context::Quoted>,
    /// It started an agent, given the folder of `quoted`'s epic.
    #[serde(default)]
    pub new_agent: bool,
    /// What the step's agents used, earlier attempts included, from their
    /// telemetry; `None` if none reported any.
    #[serde(default)]
    pub usage: Option<AgentUsage>,
    /// The current attempt's share of `usage`, which a restart keeps.
    #[serde(default)]
    #[cfg_attr(test, ts(skip))]
    attempt_usage: Option<AgentUsage>,
    /// Earlier attempts, stopped by restarting the step, oldest first.
    #[serde(default)]
    pub attempts: Vec<Attempt>,
    /// Pauses retired by a switch, in case the saved panes predate it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(skip))]
    retired_pauses: Vec<LimitPause>,
    /// When the task waited for the user during the step, oldest first.
    #[serde(default)]
    pub waits: Vec<Wait>,
    /// The time range for attributing requests in a reused pane.
    #[serde(default)]
    model_window: Option<ModelWindow>,
    /// Requests per model since startup. Only changes to `models` are published.
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    model_requests: HashMap<String, u32>,
}

impl Step {
    pub(crate) fn new(kind: StepKind, stage: Option<usize>, agent: AgentSpec) -> Self {
        Self {
            kind,
            stage,
            agent,
            pane_id: None,
            launched: false,
            started_at: now(),
            ended_at: None,
            report: None,
            reported_at: None,
            head: None,
            changes_from: None,
            changes_base: None,
            restarted: false,
            reminded: false,
            notified_turn: None,
            dismissed: false,
            models: Vec::new(),
            chat: None,
            adopted: false,
            quoted: None,
            new_agent: false,
            usage: None,
            attempt_usage: None,
            attempts: Vec::new(),
            retired_pauses: Vec::new(),
            waits: Vec::new(),
            model_window: None,
            model_requests: HashMap::new(),
        }
    }

    fn stop_model_window(&mut self) {
        if let Some(window) = &mut self.model_window {
            window.until.get_or_insert_with(now_millis);
        }
    }

    /// Starts afresh, keeping a launched attempt as an earlier one, with its
    /// usage.
    fn restart(&mut self) {
        self.restart_from(None);
    }

    /// Whether its latest attempt ended in a pause a provider switch retired.
    pub(crate) fn switched(&self) -> bool {
        self.retired_pauses.last().is_some_and(|pause| {
            self.attempts
                .last()
                .is_some_and(|a| a.pane_id == Some(pause.pane))
        })
    }

    /// As `restart`, for an attempt that ended at `ended`, if not now.
    pub(crate) fn restart_from(&mut self, ended: Option<u64>) {
        // A new agent takes it; the borrowed one's chat stays its workspace's.
        if std::mem::take(&mut self.adopted)
            || self
                .chat
                .as_ref()
                .is_some_and(|chat| chat.session_id.is_none())
        {
            self.chat = None;
        }
        self.stop_model_window();
        let started_at = self.started_at;
        self.started_at = now().max(started_at);
        if self.launched {
            self.attempts.push(Attempt {
                agent: Some(self.agent.clone()),
                started_at,
                ended_at: ended.map_or(self.started_at, |ended| {
                    ended.clamp(started_at, self.started_at)
                }),
                pane_id: self.pane_id,
                usage: self.attempt_usage.take(),
                model_window: self.model_window.take(),
            });
        }
        self.attempt_usage = None;
        self.model_window = None;
        self.pane_id = None;
        self.launched = false;
        self.new_agent = false;
        self.restarted = true;
        self.reminded = false;
        self.notified_turn = None;
        self.dismissed = false;
        self.models.clear();
        self.model_requests.clear();
    }
}

/// A step's earlier attempt, stopped by restarting the step.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Attempt {
    /// The agent before a restart or provider switch.
    #[serde(default)]
    pub agent: Option<AgentSpec>,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub started_at: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub ended_at: u64,
    /// The pane its agent ran in.
    pub pane_id: Option<Uuid>,
    /// Also counted in the step's.
    #[serde(default)]
    pub usage: Option<AgentUsage>,
    /// For usage it reports after it was stopped.
    #[serde(default)]
    model_window: Option<ModelWindow>,
}

/// A time the task waited for the user.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Wait {
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub since: u64,
    /// `None` while it waits.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub until: Option<u64>,
    pub reason: AttentionReason,
}

/// The task waits for an agent CLI's usage limit to reset (`[chat]
/// resume-after-limit`): its step's agent paused on it, or a launch of that
/// CLI held until then.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct LimitWait {
    /// Identifies this hold for switch_provider.
    #[serde(default = "Uuid::new_v4")]
    pub id: Uuid,
    /// The specific paused turn, including one holding a follow-up.
    #[serde(default)]
    pub pause: Option<LimitPause>,
    pub agent: AgentCli,
    /// The step whose agent is paused; `None` while launches are held.
    pub step: Option<usize>,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub since: u64,
    /// When oodi resumes the agent or launches, in Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub until: u64,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct LimitPause {
    pub pane: Uuid,
    pub chat: Uuid,
    #[cfg_attr(test, ts(type = "number"))]
    pub seq: u64,
}

impl LimitWait {
    fn same_hold(&self, other: &Self) -> bool {
        self.agent == other.agent && self.step == other.step && self.pause == other.pause
    }
}

/// Merges the two waits with the shortest time between them, counting that
/// time as waiting, so no wait goes unrecorded.
fn merge_closest(waits: &mut Vec<Wait>) {
    let gap = |i: usize| {
        let end = waits[i].until.unwrap_or(waits[i].since);
        waits[i + 1].since.saturating_sub(end)
    };
    // Waits of one reason first, so an open wait keeps its reason.
    let Some(i) = (0..waits.len().saturating_sub(1))
        .min_by_key(|&i| (waits[i].reason != waits[i + 1].reason, gap(i)))
    else {
        return;
    };
    let next = waits.remove(i + 1);
    waits[i].until = next.until;
    if next.until.is_none() {
        waits[i].reason = next.reason;
    }
}

/// The open wait for a usage limit (`limit`), or for the user.
fn open_wait(waits: &[Wait], limit: bool) -> Option<usize> {
    waits
        .iter()
        .rposition(|w| w.until.is_none() && (w.reason == AttentionReason::UsageLimit) == limit)
}

/// A step's launch and report times in Unix milliseconds.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub(crate) struct ModelWindow {
    #[cfg_attr(test, ts(type = "number"))]
    since: u64,
    #[cfg_attr(test, ts(type = "number | null"))]
    until: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum AttentionReason {
    /// The agent stopped without reporting, so it is likely asking something.
    Question,
    /// The agent's turn ended on an error, such as a rate limit.
    AgentError,
    /// The agent is waiting on a permission prompt or another dialog.
    Blocked,
    /// The agent isn't running in its pane anymore.
    AgentExited,
    /// The step's pane was closed.
    PaneClosed,
    /// Something oodi ran failed; retry once it's fixed.
    Error,
    /// A workflow needs attention while checks are pending.
    ChecksBlocked,
    ChecksFailed,
    /// The pull request still conflicts with its base.
    Conflicts,
    /// The forge CLI keeps failing to reach the pull request.
    ForgeUnreachable,
    /// The pull request was closed without being merged.
    PrClosed,
    /// Its repository or worktree is gone, as on another machine after a
    /// restore.
    Missing,
    /// Only a wait's reason, never attention: an agent CLI's usage limit
    /// ran out, so the task waited for its reset, not for the user.
    UsageLimit,
    /// Only a past wait's reason, never attention: the task waited for a
    /// slot (`[tasks] max-active`), as `Task::queued` says meanwhile.
    TaskLimit,
}

impl AttentionReason {
    /// Held until the user retries, rather than rechecked on every pass.
    pub fn holds(self) -> bool {
        matches!(self, Self::Error | Self::PrClosed | Self::Missing)
    }

    /// The user can dismiss it until the agent works again.
    pub fn dismissible(self) -> bool {
        matches!(self, Self::Question | Self::AgentError)
    }
}

/// Why a task waits for the user.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Attention {
    pub reason: AttentionReason,
    pub message: Option<String>,
    /// The pane to go to.
    pub pane_id: Option<Uuid>,
    #[cfg_attr(test, ts(type = "number"))]
    pub since: u64,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum PrStatus {
    Draft,
    Open,
    Merged,
    Closed,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum ChecksStatus {
    Pending,
    Success,
    Failure,
}

/// A check that failed, as the forge names it (a job, on GitLab).
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct FailedCheck {
    pub name: String,
    pub url: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct TaskPr {
    /// Where it is: a GitLab merge request, else a pull request.
    #[serde(default)]
    pub forge: crate::forge::Forge,
    pub number: u32,
    pub url: String,
    pub status: PrStatus,
    /// `None` without checks.
    pub checks: Option<ChecksStatus>,
    #[serde(default)]
    pub failed: Vec<FailedCheck>,
    /// The commit the checks are for.
    #[serde(default)]
    pub head: Option<String>,
    /// The forge merges it by itself once it can.
    #[serde(default)]
    pub auto_merge: bool,
    /// It can't be merged without resolving conflicts with its base.
    #[serde(default)]
    pub conflicts: bool,
    /// Its base branch now, which may have been changed since the task began.
    #[serde(default)]
    pub base: Option<String>,
    /// Checks that ended, of `checks_total`.
    #[serde(default)]
    pub checks_done: u32,
    #[serde(default)]
    pub checks_total: u32,
}

/// Where a round of checks stands, as oodi judges it.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum ChecksState {
    /// None have started on the pushed commit yet.
    Waiting,
    /// Some are running, or all passed and more may yet start.
    Running,
    /// All passed, or none started in time.
    Passed,
    Failed,
    /// The task moved on without a result, as when the pull request conflicts.
    Stopped,
}

/// Where a ready task's pull request stands: whether it's really ready to
/// merge, or what it waits on. One judgment for the Tasks page, epic
/// progress, and epic prompts.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Readiness {
    /// Waiting for the user to accept the report.
    Report,
    /// No pull request: the branch waits for the user.
    NoPr,
    /// Merged; cleanup is to come.
    Merged,
    /// Closed without a merge.
    Closed,
    /// It conflicts with its base.
    Conflicts,
    /// The current head's checks failed.
    ChecksFailed,
    /// The current round of checks ended without a result.
    ChecksStopped,
    ChecksRunning,
    /// No checks have started on the current head yet.
    ChecksWaiting,
    /// Checks passed, but the pull request is a draft.
    Draft,
    /// The forge accepted a merge (asked to, or auto-merge on), which it
    /// does once checks pass; or oodi merges it, once checks passed
    /// (`merge = "auto"`) or without them (`merge = "auto_unchecked"`).
    Merging,
    /// Checks passed or aren't waited for, but a held error (oodi's
    /// automatic merge failed, or a merge queue dropped the merge asked for)
    /// stops the runner until the user retries.
    MergeFailed,
    /// Checks passed; it waits for the user to merge.
    Mergeable,
    /// The forge keeps failing to reach the pull request, or finds none,
    /// so what oodi knows of it may be stale.
    Unreachable,
}

impl Readiness {
    /// Whether the task is ready to merge, or merging: what epic progress
    /// counts as ready.
    pub fn ready(self) -> bool {
        matches!(
            self,
            Self::Report | Self::NoPr | Self::Merged | Self::Merging | Self::Mergeable
        )
    }
}

/// The pull request's checks after a run of steps, while the task is ready.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct ChecksRound {
    /// Steps taken before it, which places it among them.
    #[cfg_attr(test, ts(type = "number"))]
    pub after: usize,
    /// The commit checked.
    pub head: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub started_at: u64,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub ended_at: Option<u64>,
    pub state: ChecksState,
    /// Checks that ended, of `total`.
    pub done: u32,
    pub total: u32,
    pub failed: Vec<FailedCheck>,
}

/// A commit oodi pushed to a task's branch.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Pushed {
    pub branch: String,
    pub commit: String,
}

/// A draft an epic's planner created, which it may delete until a user edits it.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct PlannerDraft {
    /// The planner's workspace, which tells it from the epic's other planners.
    #[cfg_attr(test, ts(type = "number"))]
    pub workspace: WorkspaceId,
    /// A user has since changed its request, dependencies, or epic. Never cleared.
    #[serde(default)]
    pub user_edited: bool,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Task {
    #[cfg_attr(test, ts(type = "number"))]
    pub id: TaskId,
    pub title: String,
    pub body: String,
    /// As submitted; its workspace has it resolved.
    pub repo: String,
    /// The base branch asked for, `None` for the remote's default; its
    /// workspace has the one it started from.
    pub requested_base: Option<String>,
    #[serde(default)]
    pub plan: Option<PlanStage>,
    /// The planner's agent when it implements.
    pub implementer: AgentSpec,
    /// The planner implements its plan, in its session.
    #[serde(default)]
    pub planner_implements: bool,
    pub stages: Vec<ReviewStage>,
    /// Set only when a ready report is accepted, by the user or automatically.
    #[serde(default)]
    pub accepted: bool,
    #[serde(default)]
    pub outcome: Outcome,
    #[serde(default)]
    pub planner_questions: Questions,
    #[serde(default)]
    pub implementer_questions: Questions,
    #[serde(default)]
    pub reviewer_questions: Questions,
    #[serde(default)]
    pub interface: Interface,
    /// When its agents ask before acting.
    #[serde(default)]
    pub permissions: Permissions,
    #[cfg_attr(test, ts(type = "number"))]
    pub created_at: u64,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub finished_at: Option<u64>,
    /// Set if this start waited, blocked, for its dependencies.
    #[serde(default)]
    pub blocked: Option<deps::Blocked>,
    pub phase: Phase,
    pub steps: Vec<Step>,
    /// Where it works: its worktree, branch, and window, created in setup.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub workspace: Option<WorkspaceId>,
    /// The pane the planner runs in, for revisions.
    #[serde(default)]
    pub planner_pane: Option<Uuid>,
    /// The pane the implementer runs in, for fixes.
    pub implementer_pane: Option<Uuid>,
    pub pr: Option<TaskPr>,
    /// What oodi last pushed, which its next push may overwrite.
    #[serde(default)]
    pub pushed: Option<Pushed>,
    /// Unix seconds when the forge accepted a merge, which may only queue it
    /// or turn on auto-merge; the task is merged once the forge says so.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub merge_requested_at: Option<u64>,
    /// Seconds from the accepted request until oodi saw the merge.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub merge_duration: Option<u64>,
    /// A merge oodi asked for may have turned on the forge's auto-merge,
    /// which outlasts failed checks and pushes.
    #[serde(default)]
    pub merge_armed: bool,
    /// oodi marked the pull request ready, or is about to. Older tasks
    /// didn't record this.
    #[serde(default)]
    pub marked_ready: Option<bool>,
    /// Pull request heads or report step counts already announced.
    #[serde(default)]
    pub ready_notified: Vec<String>,
    /// oodi told the user the pull request merged.
    #[serde(default)]
    pub merged_notified: bool,
    /// oodi is asking the forge to merge, or taking a merge back, so other
    /// merge actions and cancelling wait.
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub merge_in_flight: bool,
    pub attention: Option<Attention>,
    /// When the task waited for the user outside its steps, as when its
    /// pull request's checks failed, oldest first.
    #[serde(default)]
    pub waits: Vec<Wait>,
    /// What the task waits for now that isn't the user: an agent CLI's
    /// usage limit to reset.
    #[serde(default)]
    pub limit_wait: Option<LimitWait>,
    /// It is setting up or running, but waits for a slot (`[tasks]
    /// max-active`), so no agent starts for it yet.
    #[serde(default)]
    pub queued: Option<queue::Queued>,
    /// The sum of its steps' usage; `None` if none reported any.
    #[serde(default)]
    pub usage: Option<AgentUsage>,
    /// The pull request's checks each time the task was ready, oldest first.
    #[serde(default)]
    pub check_rounds: Vec<ChecksRound>,
    /// A draft's request as given, resolved again when it starts; kept
    /// until it's set up, for going back to a draft, then `None`. Its other
    /// fields are as resolved when it was saved or started.
    #[serde(default)]
    #[serde(with = "saved_request")]
    #[cfg_attr(test, ts(type = "TaskRequest | null"))]
    pub request: Option<TaskRequest>,
    /// Tasks to wait for until merged or accepted.
    #[serde(default)]
    pub dependencies: Vec<Dependency>,
    /// Why oodi canceled it, as when a task it depends on was.
    #[serde(default)]
    pub cancel_reason: Option<String>,
    /// The workspace it handed back when canceled, now a standalone one.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub released_workspace: Option<WorkspaceId>,
    /// Made from a standalone workspace, whose changes its first step
    /// commits, even a plan (see `promote`).
    #[serde(default)]
    pub promoted: bool,
    /// The epic it belongs to, whose context its prompts quote.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub epic: Option<EpicId>,
    /// The epic that logged this task or was deleted while it belonged to it.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub epic_logged: Option<EpicId>,
    /// The team member who created it, whom its work runs as (team mode);
    /// `None` runs as the server.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "string | null"))]
    pub owner: Option<Uuid>,
    /// Set if an epic's planner created it. Older drafts count as the user's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub planner_draft: Option<PlannerDraft>,
}

impl Task {
    /// A user changed it, so its planner may no longer delete it.
    fn note_user_edit(&mut self) {
        if let Some(draft) = &mut self.planner_draft {
            draft.user_edited = true;
        }
    }

    /// oodi asked the forge to merge, which it may still do. Older tasks
    /// recorded only the request.
    pub fn merge_asked(&self) -> bool {
        // A merged pull request keeps its request, for the timeline.
        let merged = self
            .pr
            .as_ref()
            .is_some_and(|pr| pr.status == PrStatus::Merged);
        !merged && (self.merge_armed || self.merge_requested_at.is_some())
    }

    pub fn current_step(&self) -> Option<&Step> {
        (self.phase == Phase::Running)
            .then(|| self.steps.last())
            .flatten()
    }

    /// The round of checks since the last step, if there is one.
    pub fn current_round(&self) -> Option<&ChecksRound> {
        let after = self.steps.len();
        self.check_rounds.last().filter(|r| r.after == after)
    }

    /// Where a ready task's pull request stands; `None` unless the task is
    /// ready. The current head passed its checks only if the current round
    /// (after the last step) passed for it.
    pub fn readiness(&self) -> Option<Readiness> {
        if self.phase != Phase::Ready {
            return None;
        }
        if self.outcome.is_report() {
            return Some(Readiness::Report);
        }
        let Some(pr) = &self.pr else {
            return Some(Readiness::NoPr);
        };
        let round = self.current_round();
        // The forge merges it once checks pass, as GitLab does with a
        // pipeline running.
        let accepted = self.merge_requested_at.is_some() || pr.auto_merge;
        // A held error stops the runner, so no merge comes until Retry.
        let failed = self.attention.as_ref().is_some_and(|a| a.reason.holds());
        let unreachable = self
            .attention
            .as_ref()
            .is_some_and(|a| a.reason == AttentionReason::ForgeUnreachable);
        Some(match pr.status {
            _ if unreachable => Readiness::Unreachable,
            PrStatus::Merged => Readiness::Merged,
            PrStatus::Closed => Readiness::Closed,
            _ if pr.conflicts => Readiness::Conflicts,
            _ if !self.outcome.waits_for_checks() => {
                // The forge holds the merge for them.
                let checks_failed = self
                    .attention
                    .as_ref()
                    .is_some_and(|a| a.reason == AttentionReason::ChecksFailed);
                match pr.status {
                    _ if failed => Readiness::MergeFailed,
                    _ if checks_failed => Readiness::ChecksFailed,
                    PrStatus::Draft => Readiness::Draft,
                    _ => Readiness::Merging,
                }
            }
            _ => match round.map(|r| r.state) {
                Some(ChecksState::Failed) => Readiness::ChecksFailed,
                Some(ChecksState::Stopped) => Readiness::ChecksStopped,
                _ if accepted && pr.status == PrStatus::Open => Readiness::Merging,
                Some(ChecksState::Passed) if round.is_some_and(|r| r.head == pr.head) => {
                    match (pr.status, self.outcome) {
                        (PrStatus::Draft, _) => Readiness::Draft,
                        _ if failed => Readiness::MergeFailed,
                        (_, Outcome::AUTO) => Readiness::Merging,
                        _ => Readiness::Mergeable,
                    }
                }
                Some(ChecksState::Running) => Readiness::ChecksRunning,
                _ => Readiness::ChecksWaiting,
            },
        })
    }

    /// oodi accepts its ready report by itself, unless it waits for the user.
    pub(crate) fn accepts_itself(&self) -> bool {
        self.phase == Phase::Ready
            && self.outcome == Outcome::AUTO_REPORT
            && self.attention.is_none()
            && self.report_text().is_some()
    }

    /// Ends the current round of checks, as the task moves on before they did.
    pub fn end_checks(&mut self) {
        let after = self.steps.len();
        let Some(round) = self
            .check_rounds
            .last_mut()
            .filter(|r| r.after == after && r.ended_at.is_none())
        else {
            return;
        };
        round.ended_at = Some(self.finished_at.unwrap_or_else(now).max(round.started_at));
        round.state = ChecksState::Stopped;
    }

    fn current_step_mut(&mut self) -> Option<&mut Step> {
        if self.phase != Phase::Running {
            return None;
        }
        self.steps.last_mut()
    }

    /// What `step`'s agent does with questions.
    fn questions(&self, step: &Step) -> Questions {
        if step.kind.by_planner() {
            self.planner_questions
        } else if step.kind.by_implementer() {
            self.implementer_questions
        } else {
            self.reviewer_questions
        }
    }

    /// Whether `step` goes to an agent still running from an earlier step:
    /// with the planner implementing, the implementation too.
    pub fn follows_up(&self, step: &Step) -> bool {
        step.adopted
            || step.kind.follows_up()
            || (step.kind == StepKind::Implement && self.planner_implements)
    }

    /// Whether `step` is carried out by the implementer, which also plans
    /// when it's the planner.
    pub fn by_implementer(&self, step: &Step) -> bool {
        step.kind.by_implementer() || (step.kind.by_planner() && self.planner_implements)
    }

    /// The pane a follow-up `step` goes to.
    pub(crate) fn follow_up_pane(&self, step: &Step) -> Option<Uuid> {
        if step.kind.by_planner() {
            self.planner_pane
        } else {
            self.implementer_pane
        }
    }

    /// The step's agent, including one waiting for its follow-up prompt.
    fn step_pane(&self, step: &Step) -> Option<Uuid> {
        if step.launched {
            step.pane_id
        } else if self.follows_up(step) {
            self.follow_up_pane(step)
        } else {
            None
        }
    }

    /// Who revises the plan with its review's findings.
    fn reviser(&self) -> Option<Reviser> {
        self.plan.as_ref()?.review.as_ref().map(|r| r.reviser)
    }

    /// The last plan, skipping steps marked done without a replacement.
    pub fn plan_text(&self) -> Option<&str> {
        let revises = self.reviser() == Some(Reviser::Reviewer);
        self.steps
            .iter()
            .rev()
            .filter(|s| s.kind.by_planner() || s.kind == StepKind::PlanReview && revises)
            .filter_map(|s| s.report.as_ref())
            .find(|r| r.kind == ReportKind::Done && !(r.by_user && r.summary == MARKED_DONE))
            .map(|r| r.summary.as_str())
    }

    fn delivers_report(&self, step: &Step) -> bool {
        self.outcome.is_report()
            && match step.kind {
                StepKind::Implement | StepKind::SelfReview | StepKind::Fix => true,
                StepKind::Review => !self.reports_findings(step),
                _ => false,
            }
    }

    /// Existing direct dependencies in the order the user specified.
    pub(crate) fn direct_dependencies<'a>(
        &'a self,
        tasks: &'a [Task],
    ) -> impl Iterator<Item = &'a Task> {
        self.dependencies
            .iter()
            .filter_map(|d| tasks.iter().find(|t| t.id == d.task))
    }

    /// Latest complete report, excluding findings and skipped steps.
    pub fn report_text(&self) -> Option<&str> {
        self.steps
            .iter()
            .rev()
            .filter(|s| self.delivers_report(s))
            .filter_map(|s| s.report.as_ref())
            .find(|r| r.kind == ReportKind::Done && !(r.by_user && r.summary == MARKED_DONE))
            .map(|r| r.summary.as_str())
    }

    fn step_summary(&self, step: &Step, text: &str) -> Result<String, String> {
        if !self.delivers_report(step) {
            return Ok(trimmed(text, MAX_REPORT));
        }
        // Leading spaces can start a Markdown code block.
        if text.len() > MAX_REPORT {
            return Err(format!("Report too long. Shorten the complete Markdown report to {MAX_REPORT} bytes or less and report again."));
        }
        Ok(text.to_owned())
    }

    /// Review stages up to and including the last scheduled stage.
    pub fn stages_started(&self) -> usize {
        self.steps
            .iter()
            .filter_map(|s| s.stage)
            .map(|s| s + 1)
            .max()
            .unwrap_or(0)
    }

    /// Whether `step` is a review whose findings another agent fixes.
    pub fn reports_findings(&self, step: &Step) -> bool {
        match step.kind {
            StepKind::Review => step
                .stage
                .and_then(|s| self.stages.get(s))
                .is_some_and(|s| s.fixer == Fixer::Implementer),
            StepKind::PlanReview => self.reviser() == Some(Reviser::Planner),
            _ => false,
        }
    }

    /// The step a task starts with.
    fn first_step(&self) -> Step {
        match &self.plan {
            Some(plan) => Step::new(StepKind::Plan, None, plan.planner.clone()),
            None => Step::new(StepKind::Implement, None, self.implementer.clone()),
        }
    }

    /// Sets what the task waits for that isn't the user, recording it as a
    /// `UsageLimit` wait: in the paused step, or the task for held launches.
    /// A wait whose step or agent changes is a new one.
    pub(crate) fn set_limit_wait(&mut self, next: Option<LimitWait>) {
        let next = next.filter(|_| self.phase == Phase::Running);
        if let (Some(current), Some(next)) = (&mut self.limit_wait, &next) {
            if current.same_hold(next) {
                if current.until != next.until {
                    current.id = Uuid::new_v4();
                }
                current.until = next.until;
                return;
            }
        }
        let now = now();
        if self.limit_wait.take().is_some() {
            for waits in
                std::iter::once(&mut self.waits).chain(self.steps.iter_mut().map(|s| &mut s.waits))
            {
                if let Some(i) = open_wait(waits, true) {
                    waits[i].until = Some(now.max(waits[i].since));
                }
            }
        }
        let Some(mut next) = next else { return };
        next.id = Uuid::new_v4();
        next.since = now;
        let waits = match next.step.and_then(|i| self.steps.get_mut(i)) {
            Some(step) => &mut step.waits,
            None => &mut self.waits,
        };
        waits.push(Wait {
            since: now,
            until: None,
            reason: AttentionReason::UsageLimit,
        });
        if waits.len() > MAX_WAITS {
            merge_closest(waits);
        }
        self.limit_wait = Some(next);
    }

    /// Whether it differs from `before` in what's saved and sent.
    fn differs(&self, before: &mut Task) -> bool {
        // Neither saved nor sent.
        let flight = std::mem::replace(&mut before.merge_in_flight, self.merge_in_flight);
        let differs = *before != *self;
        before.merge_in_flight = flight;
        differs
    }

    /// Records what it waits for: closes the open wait when its attention
    /// cleared or changed, or the step it was in ended, and opens one for a
    /// new attention, in the current step or, outside one, the task.
    fn sync_waits(&mut self, before: Option<&Attention>) {
        // The paused step ended, or the task stopped running.
        if self.limit_wait.as_ref().is_some_and(|wait| {
            self.phase != Phase::Running
                || self.steps.last().is_none_or(|step| step.report.is_some())
                || wait.step.is_some_and(|step| step + 1 != self.steps.len())
        }) {
            self.set_limit_wait(None);
        }
        let attention = self.attention.clone().filter(|_| !self.phase.finished());
        let owner =
            (self.phase == Phase::Running && !self.steps.is_empty()).then(|| self.steps.len() - 1);
        let open = std::iter::once((None, &self.waits))
            .chain(
                self.steps
                    .iter()
                    .enumerate()
                    .map(|(i, s)| (Some(i), &s.waits)),
            )
            .find(|(_, waits)| open_wait(waits, false).is_some())
            .map(|(owner, _)| owner);
        let key = |a: &Attention| (a.reason, a.since);
        let changed = before.map(key) != attention.as_ref().map(key);
        let keep = match (open, &attention) {
            (Some(open), Some(_)) => !changed && open == owner,
            (None, None) => true,
            _ => false,
        };
        if keep {
            return;
        }
        let now = self.finished_at.unwrap_or_else(now);
        if let Some(open) = open {
            let waits = match open {
                Some(index) => &mut self.steps[index].waits,
                None => &mut self.waits,
            };
            if let Some(wait) = open_wait(waits, false).map(|i| &mut waits[i]) {
                wait.until = Some(now.max(wait.since));
            }
        }
        let Some(attention) = attention else { return };
        let waits = match owner {
            Some(index) => &mut self.steps[index].waits,
            None => &mut self.waits,
        };
        waits.push(Wait {
            // Still the same attention, in the next step.
            since: if changed || open.is_none() {
                attention.since
            } else {
                now
            },
            until: None,
            reason: attention.reason,
        });
        if waits.len() > MAX_WAITS {
            merge_closest(waits);
        }
    }

    /// Adds usage reported at `at` (Unix ms) by `agent` in `pane` to the
    /// step, or earlier attempt, whose agent ran there then: the latest
    /// launched since, unless it ended more than `WIND_DOWN_MS` before. A
    /// delta metric point goes by its end, so one spanning a step boundary
    /// counts wholly for the later step.
    fn record_usage(&mut self, pane: Uuid, agent: &str, at: u64, usage: &AgentUsage) -> bool {
        let mut best: Option<(u64, usize, Option<usize>)> = None;
        for (index, step) in self.steps.iter().enumerate() {
            let current = step
                .model_window
                .as_ref()
                .filter(|_| {
                    step.launched && step.pane_id == Some(pane) && step.agent.cli.program() == agent
                })
                .map(|window| (window, None));
            let earlier = step.attempts.iter().enumerate().filter_map(|(i, attempt)| {
                let window = attempt.model_window.as_ref()?;
                (attempt.pane_id == Some(pane)
                    && attempt.agent.as_ref().unwrap_or(&step.agent).cli.program() == agent)
                    .then_some((window, Some(i)))
            });
            for (window, attempt) in current.into_iter().chain(earlier) {
                let open = window.until.is_none_or(|until| at < until + WIND_DOWN_MS);
                if window.since <= at && open && best.is_none_or(|(since, ..)| window.since > since)
                {
                    best = Some((window.since, index, attempt));
                }
            }
        }
        let Some((_, index, attempt)) = best else {
            return false;
        };
        let step = &mut self.steps[index];
        match attempt {
            Some(attempt) => step.attempts[attempt].usage.get_or_insert_default(),
            None => step.attempt_usage.get_or_insert_default(),
        }
        .add(usage);
        step.usage.get_or_insert_default().add(usage);
        self.usage.get_or_insert_default().add(usage);
        true
    }

    /// Panes running this task's agents.
    fn agent_panes(&self) -> Vec<Uuid> {
        let mut panes: Vec<Uuid> = self.steps.iter().filter_map(|s| s.pane_id).collect();
        panes.extend(self.planner_pane);
        panes.extend(self.implementer_pane);
        panes.sort();
        panes.dedup();
        panes
    }
}

/// Whether `pane` is workspace `ws`'s own: its shell, or the agent it
/// started with, which a task promoted from it may borrow. Its task's end
/// stops its turn but never closes it.
pub(crate) fn borrowed(ws: Option<&Workspace>, pane: Uuid) -> bool {
    ws.is_some_and(|ws| {
        ws.shell_pane == Some(pane) || ws.agent.as_ref().and_then(|a| a.pane_id) == Some(pane)
    })
}

/// A task with the workspace it owns, as one snapshot.
#[derive(Clone, Debug)]
pub struct Placed {
    pub task: Task,
    pub workspace: Option<Workspace>,
}

impl std::ops::Deref for Placed {
    type Target = Task;

    fn deref(&self) -> &Task {
        &self.task
    }
}

impl std::ops::DerefMut for Placed {
    fn deref_mut(&mut self) -> &mut Task {
        &mut self.task
    }
}

impl Placed {
    pub fn worktree(&self) -> Option<&str> {
        self.workspace.as_ref()?.worktree.as_deref()
    }

    pub fn branch(&self) -> Option<&str> {
        self.workspace.as_ref()?.branch.as_deref()
    }

    /// The base branch: the one it started from, else the one asked for.
    pub fn base(&self) -> Option<&str> {
        self.workspace
            .as_ref()
            .and_then(|w| w.base.as_deref())
            .or(self.task.requested_base.as_deref())
    }

    /// What the worktree started from, which reviews diff against.
    pub fn base_commit(&self) -> Option<&str> {
        self.workspace.as_ref()?.base_commit.as_deref()
    }

    pub fn repo_root(&self) -> Option<&str> {
        self.workspace.as_ref()?.repo_root.as_deref()
    }

    pub fn window_id(&self) -> Option<Uuid> {
        self.workspace.as_ref()?.window_id
    }

    /// The window's first pane, a shell in the worktree.
    pub fn shell_pane(&self) -> Option<Uuid> {
        self.workspace.as_ref()?.shell_pane
    }

    /// Whether `pane` is its workspace's own (see `borrowed`).
    pub fn borrowed(&self, pane: Uuid) -> bool {
        borrowed(self.workspace.as_ref(), pane)
    }

    /// The worktree and window were removed.
    pub fn cleaned_up(&self) -> bool {
        self.workspace.as_ref().is_some_and(Workspace::cleaned_up)
    }

    /// Where Git and forge commands about it run.
    pub fn dir(&self) -> Result<PathBuf, String> {
        self.workspace
            .as_ref()
            .and_then(Workspace::dir)
            .ok_or_else(|| "The task has no repository".into())
    }
}

/// A task as control sockets get it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct TaskView {
    #[serde(flatten)]
    pub task: Task,
    /// The name of the repository `repo` names, for tasks whose workspace
    /// hasn't resolved it.
    pub repo_name: Option<String>,
    /// Where it stands while ready, as `Task::readiness` judges it.
    pub readiness: Option<Readiness>,
    /// Its place in line for a slot, from 1, while `queued`.
    pub queue_position: Option<u32>,
}

/// For a field where `null` (`Some(None)`) differs from absent (`None`).
mod present {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer, T: Serialize>(
        value: &Option<Option<T>>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        value
            .as_ref()
            .and_then(Option::as_ref)
            .serialize(serializer)
    }

    pub fn deserialize<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
        deserializer: D,
    ) -> Result<Option<Option<T>>, D::Error> {
        Option::<T>::deserialize(deserializer).map(Some)
    }
}

/// What can be done to a task.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum TaskAction {
    /// Stop its agents; the worktree stays until cleaned up. With
    /// `keep_workspace`, its workspace becomes a standalone one instead,
    /// which the user cleans up.
    Cancel {
        #[serde(default)]
        #[cfg_attr(test, ts(as = "Option<bool>", optional))]
        keep_workspace: bool,
    },
    /// Clear what it's waiting on and try again.
    Retry,
    /// Start the current step again with a fresh agent.
    RestartStep,
    /// Give a step held by a usage limit to a fresh agent of another provider.
    SwitchProvider {
        /// Current step number, starting at 1.
        step: usize,
        /// The current limit_wait.id.
        hold: Uuid,
        agent: AgentSpec,
    },
    /// End the current step as if the agent had reported it done.
    MarkDone { summary: Option<String> },
    /// Remind the current step's agent to report.
    Nudge,
    /// Dismiss the notice that the agent stopped without reporting or on an
    /// error, until it works again.
    Dismiss,
    /// Have the implementer fix the pull request's failed checks.
    FixChecks,
    /// Ask the implementer to resolve conflicts with the base once.
    /// Epic planners need start permission and conflict attention in their own open epic.
    ResolveConflicts,
    /// Accept a ready report and clean up. Force confirms stopping programs and losing changes or commits.
    Accept {
        #[serde(default)]
        force: bool,
    },
    /// Merge the pull request now.
    Merge,
    /// Switch between merging by hand and once checks pass. Switching to
    /// manual takes back a merge oodi asked for.
    SetMerge { merge: MergeMode },
    /// Switch between accepting the report by hand and once every step is done.
    SetAccept { accept: AcceptMode },
    /// Add review stages after the others. A ready task goes back to review.
    AddStages { stages: Vec<ReviewStage> },
    /// Remove a review stage that hasn't started, by its index from 0.
    RemoveStage {
        #[cfg_attr(test, ts(type = "number"))]
        index: usize,
        /// The stage list the caller selected from, if it has one.
        #[serde(default)]
        expected_stages: Option<Vec<ReviewStage>>,
    },
    /// Remove the worktree, stopping programs in it, and its window.
    /// After a merge, delete the branch only if the PR includes its commits.
    /// Otherwise keep the branch when `keep_branch` is true.
    CleanUp {
        keep_branch: bool,
        /// The programs the user was shown, from `GET /api/tasks/{task_id}/programs`.
        /// With others running, it's refused with the current list. Without
        /// this, all of them stop.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        programs: Option<Vec<RunningProgram>>,
    },
    /// Forget a finished task or a draft.
    Delete,
    /// Replace a draft's request, and with `epic`, move it into that epic,
    /// or out of its epic with `null`; without, it stays in its epic.
    UpdateDraft {
        request: Box<TaskRequest>,
        #[serde(default, with = "present", skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional, type = "number | null"))]
        #[cfg_attr(test, schema(value_type = Option<u64>))]
        epic: Option<Option<EpicId>>,
    },
    /// Start a draft, keeping its number. An optional request replaces its
    /// settings as part of the same action. Refused while its epic is
    /// closed, even when moving out of it. It stays blocked until its
    /// dependencies are met.
    Start {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        request: Option<Box<TaskRequest>>,
        /// Moves it into an epic (`null`: out of one) as it starts.
        #[serde(default, with = "present", skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional, type = "number | null"))]
        #[cfg_attr(test, schema(value_type = Option<u64>))]
        epic: Option<Option<EpicId>>,
    },
    /// Replace the tasks a draft or blocked task waits for.
    SetDependencies { dependencies: Vec<Dependency> },
    /// Turn a task that hasn't started back into a draft: blocked, or queued
    /// before its setup.
    BackToDraft,
    /// Save a new draft with a finished task's title, description, and
    /// settings as it ran, and its dependencies but those that would cancel it.
    Duplicate,
    /// Move the task into an epic, which must be open, or out of its epic
    /// with `null`. Its next step's prompt follows.
    SetEpic {
        #[cfg_attr(test, ts(type = "number | null"))]
        epic: Option<EpicId>,
    },
}

impl TaskAction {
    /// Starts or goes on with work, so it's refused while automation is
    /// paused. The rest only change what happens once it's resumed, or stop
    /// and clean up.
    fn runs(&self) -> bool {
        matches!(
            self,
            Self::Start { .. }
                | Self::Retry
                | Self::RestartStep
                | Self::SwitchProvider { .. }
                | Self::Nudge
                | Self::FixChecks
                | Self::ResolveConflicts
                | Self::Merge
        )
    }

    /// Work a planner may request after launch with start permission.
    fn planner_work(&self) -> bool {
        matches!(
            self,
            Self::AddStages { .. } | Self::SwitchProvider { .. } | Self::ResolveConflicts
        )
    }
}

#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
pub(crate) struct Saved {
    // Required: a file without its records or their count is damaged.
    pub next_id: TaskId,
    pub tasks: Vec<Task>,
    /// Unix seconds when the server last shut down, which ends the attempts
    /// it stopped; cleared once the runner starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped_at: Option<u64>,
}

pub const FILE_NAME: &str = "tasks.json";

/// `tasks.json` as read.
#[derive(Default, Clone)]
pub(crate) struct File {
    pub saved: Saved,
    /// Workspaces embedded in older tasks.
    pub places: HashMap<TaskId, migrate::OldPlace>,
}

impl File {
    pub(crate) fn prepare(
        &mut self,
        places: &mut crate::workspaces::Saved,
        epics: &crate::epics::Saved,
        complete: bool,
        legacy: bool,
        task_floor: u64,
        place_floor: u64,
    ) {
        let saved = &mut self.saved;
        let used = saved
            .tasks
            .iter()
            .flat_map(|t| {
                let planner = t.planner_draft.map(|d| d.workspace);
                [t.workspace, t.released_workspace, planner]
            })
            .flatten()
            .chain(places.workspaces.iter().map(|w| w.id));
        places.next_id = places
            .next_id
            .max(place_floor)
            .max(used.max().map_or(0, |n| n.saturating_add(1)));
        let task_floor = places
            .workspaces
            .iter()
            .filter_map(|w| w.owner?.task())
            .max()
            .map_or(task_floor, |last| task_floor.max(last.saturating_add(1)));
        if legacy {
            migrate::ownership(saved, places, complete);
            migrate::convert(std::mem::take(&mut self.places), &mut saved.tasks, places);
        }
        // After the last damaged tasks copy is removed, its workspaces
        // can finally be discarded.
        if complete {
            places.workspaces.retain(|w| {
                w.owner
                    .and_then(Owner::task)
                    .is_none_or(|id| saved.tasks.iter().any(|t| t.id == id))
            });
        }
        let used = saved.tasks.iter().map(|t| t.id).chain(
            saved
                .tasks
                .iter()
                .flat_map(|t| t.dependencies.iter().map(|d| d.task)),
        );
        // Even a deleted task can still appear in a timeline or planner queue.
        let waits = saved
            .tasks
            .iter()
            .filter_map(|t| t.blocked.as_ref())
            .flat_map(|b| b.after.iter().copied());
        let news = epics
            .epics
            .iter()
            .filter_map(|e| e.planner.as_ref())
            .flat_map(|p| p.unheard.iter().map(|h| h.task));
        let used = used.chain(waits).chain(news);
        saved.next_id = saved
            .next_id
            .max(task_floor)
            .max(used.max().map_or(0, |n| n.saturating_add(1)));
    }

    pub(crate) fn parse(bytes: &[u8]) -> serde_json::Result<Self> {
        let mut raw = serde_json::from_slice(bytes)?;
        migrate::rename_fields(&mut raw);
        let saved = Saved::deserialize(&raw)?;
        let places = migrate::places(&raw)?;
        Ok(Self { saved, places })
    }
}

#[derive(Default)]
struct Inner {
    saved: Saved,
    saver: Saver,
    /// Tasks may be missing from `saved` (`Stored::complete`).
    incomplete: bool,
    /// Usage was recorded that clients don't have, which `flush` sends.
    unsent: bool,
    /// Repositories' names by `Task::repo`, for tasks without a workspace
    /// that has one.
    labels: HashMap<String, Option<String>>,
    /// `[tasks] max-active`; 0 is no limit.
    max_active: u32,
    /// The runner started, so queued tasks get slots.
    admitting: bool,
}

impl Inner {
    fn queue(&self) -> queue::Queue {
        queue::Queue::of(&self.saved.tasks, self.max_active)
    }

    /// Takes back what `Tasks::admit` did.
    fn undo(&mut self, admitted: Vec<Task>) {
        for before in admitted {
            if let Some(task) = self.saved.tasks.iter_mut().find(|t| t.id == before.id) {
                *task = before;
            }
        }
    }
}

#[derive(Default)]
struct Published {
    tasks: Vec<TaskView>,
    slots: Option<queue::Slots>,
}

/// Every task, saved to `oodi.db` on each change
/// and broadcast to control sockets.
pub struct Tasks {
    inner: Mutex<Inner>,
    /// Where tasks work; locked after `inner`, so a task and its workspace
    /// change together.
    workspaces: Arc<Workspaces>,
    events: broadcast::Sender<String>,
    /// Held from taking a snapshot until it's sent, so the newest is last.
    /// Locked before `inner`.
    sending: Mutex<Published>,
    wake: Arc<Notify>,
    /// Sent on every change.
    changes: watch::Sender<()>,
    /// Saved settings for new tasks.
    pub profiles: profiles::Profiles,
}

impl Tasks {
    pub fn new(events: broadcast::Sender<String>, workspaces: Arc<Workspaces>) -> Self {
        Self {
            inner: Mutex::default(),
            workspaces,
            profiles: profiles::Profiles::new(events.clone()),
            events,
            sending: Mutex::default(),
            wake: Arc::default(),
            changes: watch::Sender::default(),
        }
    }

    pub(crate) fn restore(
        &self,
        dir: &Path,
        tasks: Stored<File>,
        workspaces: Stored<crate::workspaces::Saved>,
    ) {
        self.workspaces.set_loaded(workspaces);
        self.profiles.load(dir.join(profiles::FILE_NAME));
        let mut inner = self.inner.lock().unwrap();
        inner.saved = tasks.value.saved;
        inner.saver = Saver::new(tasks.file, false);
        inner.incomplete = !tasks.complete;
        // The limit may have been lifted while oodi was stopped, so none
        // wait for the runner, which paused automation holds back.
        if inner.max_active == 0 && !self.admit(&mut inner).is_empty() {
            self.save(&mut inner);
        }
        drop(inner);
        self.publish();
    }

    /// `restore` from the files beside `path`.
    #[cfg(test)]
    pub(crate) fn load(&self, path: PathBuf) {
        let dir = path.parent().unwrap();
        let saved = crate::saved_state::load(dir);
        self.restore(dir, saved.tasks, saved.workspaces);
    }

    /// Whether tasks may be missing as their file was damaged or unreadable,
    /// so a record no task names isn't known to be unused.
    pub fn incomplete(&self) -> bool {
        self.inner.lock().unwrap().incomplete
    }

    fn check_report_cleanup(&self, task: &Task) -> Result<(), String> {
        if task.phase == Phase::Ready
            && task.outcome.is_report()
            && task.workspace.is_some_and(|id| self.workspaces.busy(id))
        {
            return Err("The report workspace is busy".into());
        }
        Ok(())
    }

    /// Refuses if `task`'s workspace is one that didn't load: which panes,
    /// worktree, and branch are its own isn't known.
    pub fn check_workspace(&self, task: &Placed) -> Result<(), String> {
        match task.task.workspace {
            Some(id) if task.workspace.is_none() && self.workspaces.incomplete() => Err(format!(
                "Its workspace W{id} didn't load, as {} is damaged or can't be read. Restore \
                 a backup, or delete the damaged copy listed in Health if you no longer need \
                 its records, then restart oodi and retry",
                crate::workspaces::FILE_NAME
            )),
            _ => Ok(()),
        }
    }

    /// Whether chat `id`'s file must stay once no pane has the chat: a step
    /// ran in it, or one that didn't load may have.
    pub fn keeps_chat(&self, id: uuid::Uuid) -> bool {
        self.incomplete() || self.references_chat(id)
    }

    /// Whether a step ran in chat `id`.
    pub fn references_chat(&self, id: uuid::Uuid) -> bool {
        let inner = self.inner.lock().unwrap();
        inner
            .saved
            .tasks
            .iter()
            .flat_map(|task| &task.steps)
            .any(|step| step.chat.as_ref().is_some_and(|chat| chat.id == id))
    }

    pub fn list(&self) -> Vec<Task> {
        self.inner.lock().unwrap().saved.tasks.clone()
    }

    /// Every task as control sockets get it, and the slots they share.
    pub fn views(&self) -> (Vec<TaskView>, Option<queue::Slots>) {
        let (tasks, queue) = {
            let inner = self.inner.lock().unwrap();
            (inner.saved.tasks.clone(), inner.queue())
        };
        self.learn_labels(tasks.iter().map(|t| t.repo.as_str()));
        let inner = self.inner.lock().unwrap();
        let views = tasks
            .into_iter()
            .map(|mut task| {
                // Ignore server-only changes when comparing views.
                task.merge_in_flight = false;
                for step in &mut task.steps {
                    step.model_requests.clear();
                }
                TaskView {
                    repo_name: inner.labels.get(&task.repo).cloned().flatten(),
                    readiness: task.readiness(),
                    queue_position: queue.position(task.id),
                    task,
                }
            })
            .collect();
        (views, queue.slots)
    }

    /// The name of the repository `repo` names, as a label until its
    /// workspace resolves it.
    pub fn label(&self, repo: &str) -> Option<String> {
        self.learn_labels([repo]);
        self.inner
            .lock()
            .unwrap()
            .labels
            .get(repo)
            .cloned()
            .flatten()
    }

    /// Finds the names of repositories it hasn't yet, off the lock.
    fn learn_labels<'a>(&self, repos: impl IntoIterator<Item = &'a str>) {
        let missing: Vec<&str> = {
            let inner = self.inner.lock().unwrap();
            repos
                .into_iter()
                .filter(|repo| !inner.labels.contains_key(*repo))
                .collect()
        };
        if missing.is_empty() {
            return;
        }
        let found: Vec<_> = missing
            .into_iter()
            .map(|repo| (repo.to_owned(), repo_name(repo)))
            .collect();
        self.inner.lock().unwrap().labels.extend(found);
    }

    /// Records the chat a step's agent runs in, as its pane's host says.
    pub fn record_chat(&self, pane_id: Uuid, chat: &crate::chat::store::PaneChat) {
        let Some((task, index)) = self.step_of_pane(pane_id) else {
            return;
        };
        self.update(task.id, |task| {
            if let Some(step) = task.steps.get_mut(index) {
                if step.pane_id == Some(pane_id)
                    && step.chat.as_ref().is_none_or(|old| old.id == chat.id)
                {
                    step.chat = Some(chat.clone());
                }
            }
        });
    }

    pub fn get(&self, id: TaskId) -> Option<Task> {
        let inner = self.inner.lock().unwrap();
        inner.saved.tasks.iter().find(|t| t.id == id).cloned()
    }

    fn place(&self, task: &Task) -> Placed {
        Placed {
            task: task.clone(),
            workspace: task.workspace.and_then(|id| self.workspaces.get(id)),
        }
    }

    /// Gives task `id` a workspace if it has none, active, then changes it.
    #[cfg(test)]
    pub(crate) fn set_workspace(&self, id: TaskId, f: impl FnOnce(&mut Workspace)) -> WorkspaceId {
        let mut inner = self.inner.lock().unwrap();
        let task = inner.saved.tasks.iter_mut().find(|t| t.id == id).unwrap();
        let mut places = self.workspaces.stage();
        let saved = places.records();
        let workspace = task.workspace.unwrap_or_else(|| {
            saved.insert(|ws| Workspace {
                phase: WorkspacePhase::Active,
                ..Workspace::new(
                    ws,
                    task.title.clone(),
                    task.repo.clone(),
                    Some(Owner::Task(id)),
                )
            })
        });
        f(saved.get_mut(workspace).unwrap());
        task.workspace = Some(workspace);
        let Inner { saved, saver, .. } = &mut *inner;
        let _ = places.keep_with(saver, saved, None);
        self.workspaces.finish(places);
        drop(inner);
        self.publish();
        workspace
    }

    /// Task `id` with its workspace.
    pub fn placed(&self, id: TaskId) -> Option<Placed> {
        let inner = self.inner.lock().unwrap();
        let task = inner.saved.tasks.iter().find(|t| t.id == id)?;
        Some(self.place(task))
    }

    /// Every task with its workspace.
    pub fn list_placed(&self) -> Vec<Placed> {
        self.list_queued().0
    }

    /// `list_placed`, with the line for slots at that time.
    pub fn list_queued(&self) -> (Vec<Placed>, queue::Queue) {
        let inner = self.inner.lock().unwrap();
        let placed = inner.saved.tasks.iter().map(|t| self.place(t)).collect();
        (placed, inner.queue())
    }

    /// `placed`, with the line for slots at that time.
    pub fn placed_queued(&self, id: TaskId) -> Option<(Placed, queue::Queue)> {
        let inner = self.inner.lock().unwrap();
        let task = inner.saved.tasks.iter().find(|t| t.id == id)?;
        Some((self.place(task), inner.queue()))
    }

    /// Applies `[tasks] max-active`. Lowered, tasks at work finish; raised,
    /// queued ones start.
    pub fn set_max_active(&self, limit: u32) {
        let mut inner = self.inner.lock().unwrap();
        if inner.max_active == limit {
            return;
        }
        inner.max_active = limit;
        self.fill_slots(inner);
    }

    /// Lets queued tasks have slots, once the runner starts: not while
    /// automation is paused.
    pub(crate) fn open_queue(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.admitting = true;
        self.fill_slots(inner);
    }

    fn fill_slots(&self, mut inner: std::sync::MutexGuard<'_, Inner>) {
        if !self.admit(&mut inner).is_empty() {
            self.save(&mut inner);
        }
        drop(inner);
        self.publish();
        self.wake();
    }

    /// Gives free slots to queued tasks, as part of the change being made.
    /// Returns those tasks as they were, for `undo` if it isn't saved.
    fn admit(&self, inner: &mut Inner) -> Vec<Task> {
        let limit = inner.max_active;
        let admitted = queue::admit(&mut inner.saved.tasks, limit, !inner.admitting);
        // Without a limit, whoever queued the task wakes the runner.
        if limit > 0 && !admitted.is_empty() {
            self.wake();
        }
        admitted
    }

    /// The workspace task `id` owns, created for it while it sets up.
    pub fn own_workspace(&self, id: TaskId) -> Result<WorkspaceId, String> {
        self.attach(id, WorkspacePhase::Setup, |task| {
            if task.phase == Phase::Setup {
                Ok(())
            } else {
                Err("The task isn't setting up".into())
            }
        })
    }

    /// Records that task `id`, which has no workspace record, was cleaned up.
    pub fn cleaned_up_unplaced(&self, id: TaskId) -> Result<(), String> {
        self.attach(id, WorkspacePhase::CleanedUp, |_| Ok(()))
            .map(drop)
    }

    /// Finish setup or cleanup in the same commit as the workspace.
    pub(crate) fn workspace_transition(
        &self,
        id: TaskId,
        ws: WorkspaceId,
        accept_report: bool,
        change: impl FnOnce(&mut Workspace),
    ) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        let task = inner
            .saved
            .tasks
            .iter_mut()
            .find(|t| t.id == id && t.workspace == Some(ws))
            .ok_or_else(|| format!("W{ws} no longer belongs to task {}", task_ref(id)))?;
        let mut places = self.workspaces.stage();
        let place = places
            .records()
            .get_mut(ws)
            .filter(|w| w.owner == Some(Owner::Task(id)))
            .ok_or_else(|| format!("Missing workspace W{ws} for task {}", task_ref(id)))?;
        change(place);
        match place.phase {
            WorkspacePhase::CleanedUp => {
                if accept_report {
                    task.accepted = true;
                }
                Self::finish_cleanup(task, place.cleaned_up_at);
            }
            WorkspacePhase::Active if task.phase == Phase::Setup => {
                task.phase = Phase::Running;
                task.steps = vec![task.first_step()];
                task.sync_waits(task.attention.clone().as_ref());
            }
            _ => {}
        }
        let Inner { saved, saver, .. } = &mut *inner;
        let _ = places.keep_with(saver, saved, None);
        self.workspaces.finish(places);
        drop(inner);
        self.publish();
        Ok(())
    }

    fn finish_cleanup(task: &mut Task, cleaned_up_at: Option<u64>) {
        if !task.phase.finished() {
            task.phase = Phase::Done;
            task.finished_at = Some(cleaned_up_at.unwrap_or_else(now));
            task.end_checks();
        }
        let before = task.attention.take();
        task.sync_waits(before.as_ref());
    }

    /// Gives task `id` a workspace in `phase` if `allowed`, unless it has
    /// one.
    fn attach(
        &self,
        id: TaskId,
        phase: WorkspacePhase,
        allowed: impl FnOnce(&Task) -> Result<(), String>,
    ) -> Result<WorkspaceId, String> {
        let mut inner = self.inner.lock().unwrap();
        let task = inner
            .saved
            .tasks
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| format!("No task {}", task_ref(id)))?;
        if let Some(workspace) = task.workspace {
            if phase == WorkspacePhase::CleanedUp && self.workspaces.get(workspace).is_none() {
                Self::finish_cleanup(task, None);
                self.save(&mut inner);
                drop(inner);
                self.publish();
            }
            return Ok(workspace);
        }
        allowed(task)?;
        let mut places = self.workspaces.stage();
        let workspace = {
            let saved = places.records();
            saved.insert(|ws| Workspace {
                base: task.requested_base.clone(),
                phase,
                cleaned_up_at: (phase == WorkspacePhase::CleanedUp).then(now),
                ..Workspace::new(
                    ws,
                    task.title.clone(),
                    task.repo.clone(),
                    Some(Owner::Task(id)),
                )
            })
        };
        task.workspace = Some(workspace);
        if phase == WorkspacePhase::CleanedUp {
            Self::finish_cleanup(task, None);
        }
        let Inner { saved, saver, .. } = &mut *inner;
        let _ = places.keep_with(saver, saved, None);
        self.workspaces.finish(places);
        drop(inner);
        self.publish();
        Ok(workspace)
    }

    /// The folder is gone. Detach tasks and forget cleaned planner workspaces.
    pub(crate) fn forget_epic(&self, epics: &crate::epics::Epics, id: EpicId) {
        let mut inner = self.inner.lock().unwrap();
        let mut docs = epics.stage();
        let mut places = self.workspaces.stage();
        for task in &mut inner.saved.tasks {
            if task.epic == Some(id) {
                // Keep the source even if deletion beat the logging pass.
                task.epic_logged = Some(id);
                task.epic = None;
            } else if task.epic_logged == Some(id) {
                // A task that left earlier isn't a dependency from this epic.
                task.epic_logged = None;
            }
        }
        docs.records().epics.retain(|e| e.id != id);
        places.records().workspaces.retain_mut(|w| {
            if w.owner != Some(Owner::Epic(id)) {
                return true;
            }
            if w.cleaned_up() {
                return false;
            }
            w.owner = None;
            true
        });
        let Inner { saved, saver, .. } = &mut *inner;
        let _ = docs.save_all(saver, saved, &mut places, None);
        self.workspaces.finish(places);
        epics.finish_removal(id, docs);
        drop(inner);
        self.publish();
    }

    /// Transfer all three kinds of ownership under the manager write lock.
    pub(crate) fn reassign(
        &self,
        epics: &crate::epics::Epics,
        members: &crate::team::users::Store,
        from: Uuid,
        to: Option<Uuid>,
    ) -> Result<crate::team::removal::Handed, String> {
        let from = Some(from);
        let mut inner = self.inner.lock().unwrap();
        let mut docs = epics.stage();
        let mut places = self.workspaces.stage();
        let mut handed = crate::team::removal::Handed::default();
        for task in &mut inner.saved.tasks {
            if task.owner == from {
                handed.tasks.push(task.id);
                task.owner = to;
            }
        }
        for epic in &mut docs.records().epics {
            if epic.owner == from {
                handed.epics.push(epic.id);
                epic.owner = to;
            }
        }
        for w in &mut places.records().workspaces {
            if w.created_by == from {
                handed.workspaces.push(w.id);
                w.created_by = to;
            }
        }
        let Inner { saved, saver, .. } = &mut *inner;
        if let Err(e) = docs.save_all(saver, saved, &mut places, Some(members)) {
            for t in &mut saved.tasks {
                if handed.tasks.contains(&t.id) {
                    t.owner = from;
                }
            }
            return Err(unsaved("member and ownership changes", &e));
        }
        self.workspaces.finish(places);
        epics.finish(docs);
        drop(inner);
        if !handed.tasks.is_empty() {
            self.publish();
        }
        Ok(handed)
    }

    /// Changes a task as a user asked, then saves and broadcasts if `f`
    /// changed it. Nothing changes if `f` refuses or saving fails.
    pub fn try_update<R, E: Into<String>>(
        &self,
        id: TaskId,
        f: impl FnOnce(&mut Task) -> Result<R, E>,
    ) -> Result<R, String> {
        let mut inner = self.inner.lock().unwrap();
        let index = inner
            .saved
            .tasks
            .iter()
            .position(|t| t.id == id)
            .ok_or_else(|| format!("No task {}", task_ref(id)))?;
        let mut before = inner.saved.tasks[index].clone();
        let mut changed = false;
        let mut admitted = Vec::new();
        let result = f(&mut inner.saved.tasks[index])
            .map_err(Into::into)
            .and_then(|value| {
                inner.saved.tasks[index].sync_waits(before.attention.as_ref());
                admitted = self.admit(&mut inner);
                changed = inner.saved.tasks[index].differs(&mut before) || !admitted.is_empty();
                if changed {
                    self.try_save(&mut inner)?;
                }
                Ok(value)
            });
        if result.is_err() {
            inner.undo(admitted);
            inner.saved.tasks[index] = before;
        } else if changed {
            drop(inner);
            self.publish();
        }
        result
    }

    /// Changes a task for the server itself, then saves and broadcasts if
    /// `f` changed it. A change that can't be saved stays in memory, to be
    /// saved later.
    pub fn update<R>(&self, id: TaskId, f: impl FnOnce(&mut Task) -> R) -> Option<R> {
        let mut inner = self.inner.lock().unwrap();
        let index = inner.saved.tasks.iter().position(|t| t.id == id)?;
        let task = &mut inner.saved.tasks[index];
        let mut before = task.clone();
        let result = f(task);
        task.sync_waits(before.attention.as_ref());
        let admitted = !self.admit(&mut inner).is_empty();
        if inner.saved.tasks[index].differs(&mut before) || admitted {
            self.save(&mut inner);
            drop(inner);
            self.publish();
        }
        Some(result)
    }

    /// Cancels task `id` with `f`, which refuses or changes it. With
    /// `release`, its workspace, which must be active and claimed by the
    /// caller, becomes a standalone one in the same change, so the two never
    /// disagree; a change SQLite didn't take is undone and refused.
    fn cancel<R>(
        &self,
        id: TaskId,
        release: bool,
        f: impl FnOnce(&mut Task) -> Result<R, String>,
    ) -> Option<Result<R, String>> {
        let mut inner = self.inner.lock().unwrap();
        let task = inner.saved.tasks.iter_mut().find(|t| t.id == id)?;
        let workspace = task.workspace;
        if release {
            let ws = workspace.and_then(|ws| self.workspaces.get(ws));
            let kept = match &ws {
                None => Err("The task has no workspace to keep".to_string()),
                Some(ws) if ws.phase != WorkspacePhase::Active => Err(format!(
                    "W{} isn't set up, so it can't be kept; cancel without keeping it",
                    ws.id
                )),
                Some(ws) if ws.missing => Err(format!("W{}'s worktree is gone", ws.id)),
                Some(ws) if ws.owner != Some(Owner::Task(id)) => {
                    Err(format!("W{} no longer belongs to the task", ws.id))
                }
                Some(_) => Ok(()),
            };
            if let Err(error) = kept {
                return Some(Err(error));
            }
        }
        let before = task.clone();
        let result = f(task);
        if result.is_ok() && release {
            task.workspace = None;
            task.released_workspace = workspace;
        }
        task.sync_waits(before.attention.as_ref());
        if result.is_err() {
            return Some(result);
        }
        let admitted = self.admit(&mut inner);
        let mut places = None;
        let saved = match workspace.filter(|_| release) {
            None => self.try_save(&mut inner),
            Some(ws) => {
                let places = places.insert(self.workspaces.stage());
                if let Some(w) = places.records().get_mut(ws) {
                    w.owner = None;
                    w.quiet_since = None;
                    w.git = None;
                }
                Self::save_with_places(&mut inner, places)
            }
        };
        if let Err(error) = saved {
            inner.undo(admitted);
            let task = inner.saved.tasks.iter_mut().find(|t| t.id == id)?;
            *task = before;
            return Some(Err(format!("The task wasn't canceled: {error}")));
        }
        if let Some(places) = places {
            self.workspaces.finish(places);
        }
        drop(inner);
        self.publish();
        Some(result)
    }

    /// Changes every task for the server itself, under one lock, so checks
    /// across tasks hold when written, then saves and broadcasts if `f` says
    /// it changed them. A change that can't be saved stays in memory, to be
    /// saved later.
    pub(crate) fn update_all<R>(&self, f: impl FnOnce(&mut Vec<Task>) -> (R, bool)) -> R {
        let mut inner = self.inner.lock().unwrap();
        // Runs on every pass, so it doesn't copy the tasks.
        let before: HashMap<_, _> = inner
            .saved
            .tasks
            .iter()
            .map(|task| (task.id, task.attention.clone()))
            .collect();
        let (result, mut changed) = f(&mut inner.saved.tasks);
        if changed {
            for task in &mut inner.saved.tasks {
                if let Some(attention) = before.get(&task.id) {
                    task.sync_waits(attention.as_ref());
                }
            }
        }
        changed |= !self.admit(&mut inner).is_empty();
        if changed {
            self.save(&mut inner);
            drop(inner);
            self.publish();
        }
        result
    }

    /// `update_all` as a user asked: nothing changes if `f` refuses or
    /// saving fails.
    pub(crate) fn try_update_all<R>(
        &self,
        f: impl FnOnce(&mut Vec<Task>) -> Result<R, String>,
    ) -> Result<R, String> {
        let mut inner = self.inner.lock().unwrap();
        let mut before = inner.saved.tasks.clone();
        let mut changed = false;
        let result = f(&mut inner.saved.tasks).and_then(|value| {
            // First, so a slot wait starts after the one that just ended.
            sync_all(&before, &mut inner.saved.tasks);
            self.admit(&mut inner);
            changed = differ(&mut before, &inner.saved.tasks);
            if changed {
                self.try_save(&mut inner)?;
            }
            Ok(value)
        });
        if result.is_err() {
            inner.saved.tasks = before;
        } else if changed {
            drop(inner);
            self.publish();
        }
        result
    }

    /// Adds the task `make` returns, given its number and the other tasks,
    /// unless it can't be saved.
    fn insert(
        &self,
        make: impl FnOnce(TaskId, &[Task]) -> Result<Task, String>,
    ) -> Result<TaskId, CreateError> {
        let mut inner = self.inner.lock().unwrap();
        let id = inner.saved.next_id.max(1);
        let task = make(id, &inner.saved.tasks).map_err(CreateError::Invalid)?;
        let next = id
            .checked_add(1)
            .ok_or_else(|| CreateError::Unsaved("Task IDs exhausted".into()))?;
        let next_id = std::mem::replace(&mut inner.saved.next_id, next);
        inner.saved.tasks.push(task);
        let admitted = self.admit(&mut inner);
        if let Err(error) = self.try_save(&mut inner) {
            inner.undo(admitted);
            inner.saved.tasks.pop();
            inner.saved.next_id = next_id;
            return Err(CreateError::Unsaved(error));
        }
        drop(inner);
        self.publish();
        self.wake();
        Ok(id)
    }

    /// Deletes a finished task or a draft. Tasks depending on it take it
    /// as canceled unless its pull request merged or its report was accepted.
    fn remove(&self, id: TaskId) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        self.remove_locked(&mut inner, id)?;
        drop(inner);
        self.publish();
        self.wake();
        Ok(())
    }

    /// Deletes a draft for the planner that created it. The checks and the
    /// removal share the tasks and epic locks, so no edit comes between them.
    fn remove_as_planner(
        &self,
        mgr: &crate::session::manager::SessionManager,
        within: Within,
        id: TaskId,
        actor: Option<Uuid>,
    ) -> Result<(), String> {
        let ask = |refusal: String| {
            format!(
                "{refusal}. You can ask the user to delete {}.",
                task_ref(id)
            )
        };
        let mut inner = self.inner.lock().unwrap();
        let index = within
            .planner_task(mgr, &inner.saved.tasks, id, actor)
            .map_err(ask)?;
        let planner = within
            .planner
            .and_then(|pane| crate::workspaces::control::of_pane(mgr, pane))
            .map(|ws| ws.id);
        within
            .with_own_epic(mgr, actor, |_| {
                planner_deletable(&inner.saved.tasks, index, planner)?;
                Ok(self.remove_locked(&mut inner, id))
            })
            .map_err(ask)??;
        drop(inner);
        self.publish();
        self.wake();
        Ok(())
    }

    fn remove_locked(&self, inner: &mut Inner, id: TaskId) -> Result<(), String> {
        let remove = |tasks: &mut Vec<Task>| -> Result<(), String> {
            let index = tasks
                .iter()
                .position(|task| task.id == id)
                .ok_or_else(|| format!("No task {}", task_ref(id)))?;
            let phase = tasks[index].phase;
            if !phase.finished() && phase != Phase::Draft {
                return Err("Cancel the task first".into());
            }
            deps::forget(id, tasks);
            tasks.remove(index);
            Ok(())
        };
        let before = inner.saved.tasks.clone();
        remove(&mut inner.saved.tasks)?;
        sync_all(&before, &mut inner.saved.tasks);
        let mut places = self.workspaces.stage();
        places
            .records()
            .workspaces
            .retain(|w| w.owner != Some(Owner::Task(id)));
        if let Err(e) = Self::save_with_places(inner, &mut places) {
            inner.saved.tasks = before;
            return Err(e);
        }
        self.workspaces.finish(places);
        Ok(())
    }

    /// Moves task `id` into epic `epic`, which must be open, or out of its
    /// epic with `None`. Its next step's prompt follows.
    pub fn set_epic(
        &self,
        id: TaskId,
        epic: Option<EpicId>,
        epics: &crate::epics::Epics,
    ) -> Result<(), String> {
        self.try_update(id, |task| {
            if let Some(epic) = epic.filter(|_| task.epic != epic) {
                epics.check_joinable(epic)?;
            }
            if task.epic != epic {
                // Only users move tasks.
                task.note_user_edit();
            }
            task.epic = epic;
            Ok::<_, String>(())
        })
    }

    /// Cancels draft `id` as it is, as its epic's group cancel does.
    pub fn cancel_draft(&self, id: TaskId, reason: &str) -> Result<(), String> {
        let canceled = self.try_update(id, |task| {
            if task.phase != Phase::Draft {
                return Err("The task isn't a draft".to_string());
            }
            task.phase = Phase::Canceled;
            task.finished_at = Some(now());
            task.request = None;
            task.cancel_reason = Some(reason.to_string());
            Ok(())
        });
        if canceled.is_ok() {
            self.wake();
        }
        canceled
    }

    /// Runs `f` on every task under their lock, so what it checks across
    /// them holds while it changes an epic (locked after the tasks').
    pub fn with_tasks<R>(&self, f: impl FnOnce(&[Task]) -> R) -> R {
        let inner = self.inner.lock().unwrap();
        f(&inner.saved.tasks)
    }

    /// Unblocks tasks whose dependencies were met and cancels those whose
    /// dependencies were canceled. Returns whether any changed.
    pub fn settle_dependencies(&self) -> bool {
        self.update_all(|tasks| {
            let changed = deps::settle(tasks);
            (changed, changed)
        })
    }

    /// The task whose current step runs in `pane_id`, and that step.
    pub fn step_of_pane(&self, pane_id: Uuid) -> Option<(Task, usize)> {
        let inner = self.inner.lock().unwrap();
        inner.saved.tasks.iter().find_map(|task| {
            let step = task.current_step()?;
            (step.pane_id == Some(pane_id)).then(|| (task.clone(), task.steps.len() - 1))
        })
    }

    /// The number of the step that runs in `pane_id`, or whose prompt goes
    /// there next, and has yet to report.
    pub fn unreported_step(&self, pane_id: Uuid) -> Option<usize> {
        let inner = self.inner.lock().unwrap();
        inner.saved.tasks.iter().find_map(|task| {
            let step = task.current_step()?;
            (task.step_pane(step) == Some(pane_id) && step.report.is_none())
                .then_some(task.steps.len())
        })
    }

    /// Whether an unfinished task's agent runs in this pane, as a chat or not.
    pub fn agent_pane(&self, pane_id: Uuid) -> bool {
        let inner = self.inner.lock().unwrap();
        inner.saved.tasks.iter().any(|task| {
            matches!(task.phase, Phase::Setup | Phase::Running | Phase::Ready)
                && task.agent_panes().contains(&pane_id)
        })
    }

    /// Whether the runner handles alerts from this pane: any step's of a
    /// running task, as agents kept for later steps report late (an idle
    /// reminder a minute after their turn). Held attention, and ready and
    /// queued tasks, whose agents it doesn't watch, leave them to the user.
    pub fn handles_agent_alerts(&self, pane_id: Uuid) -> bool {
        let inner = self.inner.lock().unwrap();
        inner.saved.tasks.iter().any(|task| {
            task.phase == Phase::Running
                && task.queued.is_none()
                && task.attention.as_ref().is_none_or(|a| !a.reason.holds())
                && task.agent_panes().contains(&pane_id)
        })
    }

    /// Records named requests from an OTLP export in their original steps.
    pub(crate) fn record_models(&self, pane: Uuid, requests: &[(u64, &str, &str)]) {
        if requests.is_empty() {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        let mut changed = false;
        for step in inner
            .saved
            .tasks
            .iter_mut()
            .flat_map(|task| &mut task.steps)
        {
            if step.pane_id != Some(pane) || !step.launched {
                continue;
            }
            let Some(window) = &step.model_window else {
                continue;
            };
            let agent = step.agent.cli.program();
            let before = step.models.clone();
            for &(at, cli, model) in requests {
                if cli != agent
                    || at < window.since
                    || window.until.is_some_and(|until| at >= until)
                {
                    continue;
                }
                let known = step.models.iter().any(|m| m == model);
                if !known && step.models.len() >= 32 {
                    continue;
                }
                if !known {
                    step.models.push(model.to_owned());
                }
                *step.model_requests.entry(model.to_owned()).or_default() += 1;
            }
            // Stable, so ties keep the order first seen.
            let counts = &step.model_requests;
            step.models
                .sort_by_key(|m| std::cmp::Reverse(counts.get(m).copied().unwrap_or(0)));
            changed |= step.models != before;
        }
        if changed {
            self.save(&mut inner);
            drop(inner);
            self.publish();
        }
    }

    /// Adds newly counted usage from a pane's OTLP export to the steps that
    /// used it. Saved and sent by `flush`, or with the next change.
    pub(crate) fn record_usage(&self, pane: Uuid, accepted: &[Accepted]) {
        if accepted.is_empty() {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        let mut recorded = false;
        for sample in accepted {
            recorded |= inner
                .saved
                .tasks
                .iter_mut()
                .any(|task| task.record_usage(pane, sample.agent, sample.at, &sample.usage));
        }
        if recorded {
            inner.unsent = true;
            inner.saver.changed();
        }
    }

    /// Saves and sends usage recorded since the last save.
    pub fn flush(&self) {
        let mut inner = self.inner.lock().unwrap();
        // A failed save is retried apart from this (`saved_state::spawn`).
        if inner.saver.can_retry() && !inner.saver.failing() {
            let _ = self.try_save(&mut inner);
        }
        if !std::mem::take(&mut inner.unsent) {
            return;
        }
        drop(inner);
        // Not a change the runner or waiters need.
        self.send();
    }

    /// Saves, noting the time, as the server shuts down.
    pub fn stop(&self) {
        let mut inner = self.inner.lock().unwrap();
        // Unless the runner never ran: agents stopped before.
        inner.saved.stopped_at.get_or_insert_with(now);
        self.save(&mut inner);
    }

    /// Include pending changes and the stop time only in the snapshot.
    pub(crate) fn backup(&self, epics: &crate::epics::Epics, staging: &Path) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        inner.saver.check()?;
        let before = inner.saved.stopped_at;
        inner.saved.stopped_at.get_or_insert_with(now);
        let result = epics.backup(staging, &inner.saved, &self.workspaces);
        inner.saved.stopped_at = before;
        result
    }

    /// When the previous server shut down, if it did so cleanly. Kept until
    /// the runner takes it, which it doesn't while automation is paused.
    fn take_stopped_at(&self) -> Option<u64> {
        self.inner.lock().unwrap().saved.stopped_at.take()
    }

    /// Wakes the runner.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    fn waker(&self) -> Arc<Notify> {
        self.wake.clone()
    }

    /// Start the control stream exactly after this full list. Publish any
    /// pending changes first so every tab shares the same baseline.
    pub fn subscribe(&self) -> (broadcast::Receiver<String>, String) {
        let mut sent = self.sending.lock().unwrap();
        self.send_changes(&mut sent);
        let events = self.events.subscribe();
        let message = crate::ws::control::ServerMessage::Tasks {
            tasks: sent.tasks.clone(),
            slots: sent.slots,
            replace: true,
            order: None,
        };
        drop(sent);
        (events, serde_json::to_string(&message).unwrap())
    }

    pub fn changes(&self) -> watch::Receiver<()> {
        self.changes.subscribe()
    }

    fn publish(&self) {
        self.changes.send_replace(());
        self.send();
    }

    fn send(&self) {
        self.send_changes(&mut self.sending.lock().unwrap());
    }

    fn send_changes(&self, sent: &mut Published) {
        let (tasks, slots) = self.views();
        let id = |view: &TaskView| view.task.id;
        let order = tasks
            .iter()
            .map(id)
            .ne(sent.tasks.iter().map(id))
            .then(|| tasks.iter().map(id).collect());
        let before: HashMap<_, _> = sent.tasks.iter().map(|v| (id(v), v)).collect();
        let changed: Vec<_> = tasks
            .iter()
            .filter(|view| before.get(&id(view)) != Some(view))
            .cloned()
            .collect();
        if changed.is_empty() && order.is_none() && slots == sent.slots {
            return;
        }
        let message = crate::ws::control::ServerMessage::Tasks {
            tasks: changed,
            slots,
            replace: false,
            order,
        };
        let _ = self.events.send(serde_json::to_string(&message).unwrap());
        *sent = Published { tasks, slots };
    }

    /// Saves a change the caller then publishes and keeps either way.
    fn save(&self, inner: &mut Inner) {
        inner.saver.changed();
        let _ = self.persist(inner, true);
        inner.unsent = false;
    }

    fn try_save(&self, inner: &mut Inner) -> Result<(), String> {
        self.persist(inner, false)
    }

    fn persist(&self, inner: &mut Inner, retain: bool) -> Result<(), String> {
        self.workspaces.with_saved(|places, other| {
            other.check().map_err(|e| unsaved("tasks", &e))?;
            let pending = other.pending().then_some(places);
            let result = if retain {
                inner.saver.retain(Some(&inner.saved), None, pending)
            } else {
                inner.saver.commit(Some(&inner.saved), None, pending)
            };
            if result.is_ok() && other.pending() {
                other.record(Ok(()))?;
            }
            result.map_err(|e| unsaved("tasks", &e))
        })
    }

    fn save_with_places(
        inner: &mut Inner,
        places: &mut crate::saved_state::Staged<'_, crate::workspaces::Inner>,
    ) -> Result<(), String> {
        places
            .save_with(&mut inner.saver, Some(&inner.saved), None)
            .map_err(|e| unsaved("tasks and workspaces", &e))
    }

    pub(crate) fn save_pending(&self) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        if !inner.saver.pending() {
            return Ok(());
        }
        self.try_save(&mut inner)
    }

    pub(crate) fn check_saving(&self) -> Result<(), String> {
        self.try_save(&mut self.inner.lock().unwrap())
    }

    pub(crate) fn turn_off_saving(&self, why: &str) {
        self.inner.lock().unwrap().saver = Saver::off(why);
    }

    pub(crate) fn describe_saving(&self, saving: &mut Saving) {
        self.inner.lock().unwrap().saver.describe(saving);
    }
}

/// `task`'s place in `before`, likely still `index`.
fn earlier(before: &[Task], index: usize, task: &Task) -> Option<usize> {
    let same = |old: &Task| old.id == task.id;
    match before.get(index).is_some_and(same) {
        true => Some(index),
        false => before.iter().position(same),
    }
}

/// Records what each task waits for, changed from `before`.
fn sync_all(before: &[Task], tasks: &mut [Task]) {
    for (index, task) in tasks.iter_mut().enumerate() {
        if let Some(old) = earlier(before, index, task) {
            task.sync_waits(before[old].attention.as_ref());
        }
    }
}

/// Whether `tasks` changed from `before`.
fn differ(before: &mut [Task], tasks: &[Task]) -> bool {
    before.len() != tasks.len()
        || tasks.iter().enumerate().any(|(index, task)| {
            earlier(before, index, task).is_none_or(|old| task.differs(&mut before[old]))
        })
}

pub(crate) fn now() -> u64 {
    now_millis() / 1000
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn trimmed(text: &str, max: usize) -> String {
    excerpt(text.trim(), max)
}

pub(crate) fn excerpt(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    format!("{}…", &text[..text.floor_char_boundary(max)])
}

impl AgentSpec {
    pub(crate) fn check_terminal_effort(&self) -> Result<(), String> {
        self.cli.check_terminal_effort(self.effort.as_deref())
    }
}

impl AgentCli {
    pub(crate) fn check_terminal_effort(self, effort: Option<&str>) -> Result<(), String> {
        if self == AgentCli::Opencode && effort.is_some() {
            return Err(
                "OpenCode's terminal has no effort setting. Omit effort or use chat.".into(),
            );
        }
        Ok(())
    }
}

pub(crate) fn check_agent(agent: &AgentSpec) -> Result<AgentSpec, String> {
    agent.cli.require_task_support()?;
    let clean = |value: &Option<String>, what: &str| -> Result<Option<String>, String> {
        let Some(value) = value.as_deref().map(str::trim).filter(|v| !v.is_empty()) else {
            return Ok(None);
        };
        if value.starts_with('-')
            || value.len() > 100
            || value.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(format!("Invalid {what}: {value:?}"));
        }
        Ok(Some(value.to_string()))
    };
    Ok(AgentSpec {
        cli: agent.cli,
        model: clean(&agent.model, "model")?,
        effort: clean(&agent.effort, "effort")?,
    })
}

fn check_stage(stage: &ReviewStage) -> Result<ReviewStage, String> {
    let reviewer = stage.reviewer.as_ref().map(check_agent).transpose()?;
    Ok(ReviewStage {
        fixer: match reviewer {
            Some(_) => stage.fixer,
            None => Fixer::Implementer,
        },
        reviewer,
    })
}

pub(crate) fn check_repo(repo: &str) -> Result<String, String> {
    let repo = repo.trim().to_string();
    if repo.starts_with('-') {
        return Err(format!("Invalid repository: {repo:?}"));
    }
    if !git::is_url(&repo) && !crate::config::expand_home(&repo).is_absolute() {
        return Err(format!("{repo:?} is neither an absolute path nor a URL"));
    }
    Ok(repo)
}

/// The name of the repository `repo` (a clone URL or a directory in it)
/// names, as its main worktree has it.
pub(crate) fn repo_name(repo: &str) -> Option<String> {
    if git::is_url(repo) {
        return git::clone_name(repo);
    }
    let dir = crate::config::expand_home(repo);
    crate::pane_git::worktree_of(&dir)
        .map(|(git, _)| git.repo_name)
        .or_else(|| Some(crate::pane_git::repo_name(&dir)))
        .filter(|name| !name.is_empty())
}

/// The base branch, `None` if empty.
pub(crate) fn check_base(base: Option<&str>) -> Result<Option<String>, String> {
    let base = base.map(str::trim).filter(|b| !b.is_empty());
    if base.is_some_and(|b| b.starts_with('-')) {
        return Err("Invalid base branch".into());
    }
    Ok(base.map(str::to_string))
}

fn check_plan(plan: &PlanStage) -> Result<PlanStage, String> {
    Ok(PlanStage {
        planner: check_agent(&plan.planner)?,
        review: plan
            .review
            .as_ref()
            .map(|review| {
                Ok::<_, String>(PlanReview {
                    reviewer: check_agent(&review.reviewer)?,
                    reviser: review.reviser,
                })
            })
            .transpose()?,
    })
}

/// The agents and stages, checked; the implementer is `None` when the planner implements.
type Agents = (Option<PlanStage>, Option<AgentSpec>, Vec<ReviewStage>);

fn check_terminal_reviewers(stages: &[ReviewStage]) -> Result<(), String> {
    stages
        .iter()
        .filter_map(|s| s.reviewer.as_ref())
        .try_for_each(AgentSpec::check_terminal_effort)
}

fn check_agents(
    interface: Option<Interface>,
    plan: Option<&PlanStage>,
    implementer: Option<&AgentSpec>,
    stages: &[ReviewStage],
) -> Result<Agents, String> {
    if stages.len() > MAX_STAGES {
        return Err(format!("At most {MAX_STAGES} review stages"));
    }
    let plan = plan.map(check_plan).transpose()?;
    let implementer = implementer.map(check_agent).transpose()?;
    if implementer.is_none() && plan.is_none() {
        return Err("Name an implementer: only a planner can implement without one".into());
    }
    let stages = stages
        .iter()
        .map(check_stage)
        .collect::<Result<Vec<_>, String>>()?;
    if interface == Some(Interface::Tui) {
        if let Some(agent) = &implementer {
            agent.check_terminal_effort()?;
        }
        if let Some(plan) = &plan {
            plan.planner.check_terminal_effort()?;
            if let Some(review) = &plan.review {
                review.reviewer.check_terminal_effort()?;
            }
        }
        check_terminal_reviewers(&stages)?;
    }
    Ok((plan, implementer, stages))
}

/// Checks a submitted task, returning it unsaved and numbered 0. `config`
/// gives what the spec leaves out.
fn checked(spec: TaskSpec, config: &crate::config::TasksConfig) -> Result<Task, String> {
    let title = spec.title.trim().to_string();
    if title.is_empty() {
        return Err("The task needs a title".into());
    }
    if title.chars().count() > MAX_TITLE {
        return Err(format!("The title is longer than {MAX_TITLE} characters"));
    }
    let body = spec.body.trim().to_string();
    if body.len() > MAX_BODY {
        return Err("The description is too long".into());
    }
    if spec.repo.trim().is_empty() {
        return Err("The task needs a repository".into());
    }
    let repo = check_repo(&spec.repo)?;
    let base = check_base(spec.base.as_deref())?;
    let interface = spec.interface.unwrap_or(config.interface);
    let (plan, implementer, stages) = check_agents(
        Some(interface),
        spec.plan.as_ref(),
        spec.implementer.as_ref(),
        &spec.stages,
    )?;
    let planner_implements = implementer.is_none();
    let Some(implementer) = implementer.or_else(|| plan.as_ref().map(|p| p.planner.clone())) else {
        return Err("The task needs an implementer".into());
    };
    Ok(Task {
        id: 0,
        title,
        body,
        repo,
        requested_base: base,
        planner_implements,
        plan,
        implementer,
        stages,
        accepted: false,
        outcome: spec.outcome,
        planner_questions: spec.planner_questions,
        implementer_questions: spec.implementer_questions,
        reviewer_questions: spec.reviewer_questions,
        interface,
        permissions: spec.permissions.unwrap_or(config.permissions),
        created_at: now(),
        finished_at: None,
        blocked: None,
        phase: Phase::Setup,
        queued: None,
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
        owner: None,
        planner_draft: None,
        ready_notified: Vec::new(),
        merged_notified: false,
    })
}

/// A task's settings as it ran, spelled out, for a new draft like it.
fn spec_of(task: &Task, workspace: Option<&Workspace>) -> TaskSpec {
    TaskSpec {
        title: task.title.clone(),
        body: task.body.clone(),
        repo: workspace
            .and_then(|w| w.repo_root.clone())
            .unwrap_or_else(|| task.repo.clone()),
        base: workspace
            .and_then(|w| w.base.clone())
            .or_else(|| task.requested_base.clone()),
        plan: task.plan.clone(),
        implementer: (!task.planner_implements).then(|| task.implementer.clone()),
        stages: task.stages.clone(),
        outcome: task.outcome,
        planner_questions: task.planner_questions,
        implementer_questions: task.implementer_questions,
        reviewer_questions: task.reviewer_questions,
        interface: Some(task.interface),
        permissions: Some(task.permissions),
    }
}

/// A draft of `request`, checked as a task would be.
fn draft_of(
    profiles: &profiles::Profiles,
    request: TaskRequest,
    config: &crate::config::TasksConfig,
) -> Result<Task, String> {
    let task = checked(request.clone().resolve(profiles)?, config)?;
    Ok(Task {
        phase: Phase::Draft,
        request: Some(request),
        ..task
    })
}

/// How long a chat's host gets to stop before its pane closes.
const STOP_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

pub(crate) fn stop_chat(mgr: &crate::session::manager::SessionManager, pane: Uuid) -> bool {
    mgr.chats
        .send(pane, crate::chat::event::HostCommand::Stop, true)
        .is_ok()
}

pub(crate) async fn wait_for_chats_to_stop(state: &AppState, panes: &[Uuid]) {
    let deadline = tokio::time::Instant::now() + STOP_WAIT;
    while !panes.is_empty() && tokio::time::Instant::now() < deadline {
        let gone = {
            let mgr = state.read().await;
            panes.iter().all(|pane| !mgr.chats.live(*pane))
        };
        if gone {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

/// How long borrowed agents get to end their turns (`halt_agents`).
const HALT_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// Ends the turns of the borrowed agents in `panes` (see `borrowed`) and
/// drops their queued prompts, waiting until they've stopped, so they stay
/// in their workspace without working for the task. One that won't stop is
/// ended. Agents in terminals aren't borrowed, as their approval mode is
/// unknown.
pub(crate) async fn halt_agents(state: &AppState, panes: &[Uuid]) {
    use crate::chat::event::HostCommand;
    let halted: Vec<Uuid> = {
        let mgr = state.read().await;
        panes
            .iter()
            .copied()
            .filter(|pane| mgr.chats.send(*pane, HostCommand::Halt, true).is_ok())
            .collect()
    };
    let deadline = tokio::time::Instant::now() + HALT_WAIT;
    loop {
        let running: Vec<Uuid> = {
            let mgr = state.read().await;
            halted
                .iter()
                .copied()
                .filter(|pane| {
                    mgr.chats.live(*pane) && mgr.chats.state(*pane).is_some_and(|c| c.running)
                })
                .collect()
        };
        if running.is_empty() {
            return;
        }
        if tokio::time::Instant::now() >= deadline {
            tracing::warn!("borrowed agents didn't stop; ending their chats");
            let stopping: Vec<Uuid> = {
                let mgr = state.read().await;
                running
                    .into_iter()
                    .filter(|pane| stop_chat(&mgr, *pane))
                    .collect()
            };
            wait_for_chats_to_stop(state, &stopping).await;
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

/// Closes an agent's pane. A chat's host is told to stop first, so its chat
/// ends rather than waiting to be resumed; its pane closes once it has.
pub(crate) fn close_agent_pane(
    state: &AppState,
    mgr: &mut crate::session::manager::SessionManager,
    pane: Uuid,
) {
    if !stop_chat(mgr, pane) {
        let _ = mgr.kill_pane_by_id(pane);
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        wait_for_chats_to_stop(&state, &[pane]).await;
        let mut mgr = state.write().await;
        if mgr.kill_pane_by_id(pane).is_ok() {
            crate::ws::control::broadcast_state(&mgr);
        }
    });
}

/// Checks a submitted task and queues it.
#[cfg(test)]
pub fn create(
    state: &crate::session::manager::SessionManager,
    spec: TaskSpec,
) -> Result<TaskId, String> {
    submit(state, TaskRequest::Explicit(spec), &[], false)
}

/// Checks a request and saves it as a draft.
#[cfg(test)]
pub fn create_draft(
    state: &crate::session::manager::SessionManager,
    request: TaskRequest,
) -> Result<TaskId, String> {
    submit(state, request, &[], true)
}

/// Checks a request and its dependencies, and queues it, or saves it as a
/// draft.
#[cfg(test)]
pub fn submit(
    state: &crate::session::manager::SessionManager,
    request: TaskRequest,
    dependencies: &[Dependency],
    draft: bool,
) -> Result<TaskId, String> {
    submit_in(state, request, dependencies, draft, None, None, None).map_err(CreateError::message)
}

/// `submit`, in `epic`, which must be open, owned by `owner`. `planner` is
/// the workspace of the epic's planner if it's the one creating it.
pub fn submit_in(
    state: &crate::session::manager::SessionManager,
    request: TaskRequest,
    dependencies: &[Dependency],
    draft: bool,
    epic: Option<EpicId>,
    owner: Option<Uuid>,
    planner: Option<WorkspaceId>,
) -> Result<TaskId, CreateError> {
    if !draft {
        state.automation.check().map_err(CreateError::Invalid)?;
    }
    let profiles = &state.tasks.profiles;
    let config = state.tasks_config();
    let task = if draft {
        draft_of(profiles, request.clone(), config)
    } else {
        request
            .clone()
            .resolve(profiles)
            .and_then(|spec| checked(spec, config))
    }
    .map_err(CreateError::Invalid)?;
    state.tasks.insert(|id, tasks| {
        crate::team::check_owner(owner)?;
        let dependencies = deps::check(id, dependencies, &[], tasks)?;
        if let Some(epic) = epic {
            state.epics.check_joinable(epic)?;
        }
        let mut task = Task {
            id,
            dependencies,
            epic,
            owner,
            planner_draft: planner.map(|workspace| PlannerDraft {
                workspace,
                user_edited: false,
            }),
            ..task
        };
        if !draft {
            begin(&mut task, request, tasks)?;
        }
        Ok(task)
    })
}

/// Moves a task being started on to setup, once it has a slot, or to blocked
/// while its dependencies are unmet, keeping `request` for going back to a
/// draft.
fn begin(task: &mut Task, request: TaskRequest, tasks: &[Task]) -> Result<(), String> {
    if let Some(reason) = deps::dead(task, tasks) {
        return Err(format!(
            "{reason}, which would cancel this task: remove that dependency, or make it unblock \
this task"
        ));
    }
    task.request = Some(request);
    if deps::met(task, tasks) {
        task.phase = Phase::Setup;
        task.enqueue(None);
        task.blocked = None;
    } else {
        task.phase = Phase::Blocked;
        task.blocked = Some(deps::Blocked::default());
        deps::note_waiting(task, tasks);
    }
    Ok(())
}

/// How long an action waits for a prompt being submitted.
const SUBMIT_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

const STEP_ENDED: &str = "The step already ended";

async fn prompt_lock(state: &AppState, pane: Uuid) -> Option<Arc<crate::session::PromptLock>> {
    let mgr = state.read().await;
    mgr.find_pane(pane).map(|pane| pane.prompt.clone())
}

/// Waits out a prompt between its paste and its Enter, so what's done next
/// doesn't leave it in the agent's input.
async fn submitted(
    lock: &Option<Arc<crate::session::PromptLock>>,
) -> Option<tokio::sync::MutexGuard<'_, ()>> {
    let lock = lock.as_ref()?;
    tokio::time::timeout(SUBMIT_WAIT, lock.submit.lock())
        .await
        .ok()
}

const MERGING: &str =
    "oodi is asking the forge to merge the pull request, or not to; try again in a moment";

/// Runs a user action on a task. Returns the task it created, if any.
pub async fn act(
    state: &AppState,
    id: TaskId,
    action: TaskAction,
) -> Result<Option<TaskId>, String> {
    act_within(state, id, action, None).await
}

/// Limits a task action to its epic. Keep the planner's pane to recheck
/// its role at the write. A user starting all drafts has no planner pane.
#[derive(Clone, Copy, Debug)]
pub struct Within {
    pub epic: EpicId,
    pub planner: Option<Uuid>,
}

impl Within {
    fn check_task(self, task: &Task) -> Result<(), String> {
        let epic = self.epic;
        if task.epic != Some(epic) {
            return Err(format!("Task {} isn't in epic E{epic}", task_ref(task.id)));
        }
        Ok(())
    }

    fn check_starts(epic: &crate::epics::Epic) -> Result<(), String> {
        if !epic.planner_starts {
            return Err(format!(
                "E{} doesn't let its planner start tasks, add reviews, switch providers or request conflict resolution. Create drafts \
(`--draft`) for the user to start.",
                epic.id
            ));
        }
        Ok(())
    }

    fn check(self, epics: &crate::epics::Epics, task: &Task, starts: bool) -> Result<(), String> {
        self.check_task(task)?;
        if self.planner.is_some() && starts {
            epics.with_open(self.epic, Self::check_starts)?;
        }
        Ok(())
    }

    /// Check the planner's workspace before taking the epic lock.
    fn planner_task(
        self,
        mgr: &crate::session::manager::SessionManager,
        tasks: &[Task],
        id: TaskId,
        actor: Option<Uuid>,
    ) -> Result<usize, String> {
        let pane = self
            .planner
            .ok_or("Only a planner can request this change here")?;
        if control::role_with_tasks(mgr, pane, tasks) != Some(control::Role::Planner(self.epic)) {
            return Err(format!(
                "This pane no longer belongs to E{}'s planner",
                self.epic
            ));
        }
        let index = tasks
            .iter()
            .position(|t| t.id == id)
            .ok_or_else(|| format!("No task {}", task_ref(id)))?;
        self.check_task(&tasks[index])?;
        if tasks[index].owner != actor || mgr.find_pane(pane).map(|p| p.owner) != Some(actor) {
            return Err("The planner and task must belong to the same team member".into());
        }
        if let (Some(team), Some(owner)) = (crate::team::get(), actor) {
            if !team.enabled(owner) {
                return Err("The planner's owner is no longer an enabled member".into());
            }
        }
        Ok(index)
    }

    fn with_start_permission<R>(
        self,
        mgr: &crate::session::manager::SessionManager,
        actor: Option<Uuid>,
        work: impl FnOnce() -> Result<R, String>,
    ) -> Result<R, String> {
        self.with_own_epic(mgr, actor, |epic| {
            Self::check_starts(epic)?;
            work()
        })
    }

    /// Runs `work` while the epic stays open and `actor`'s.
    fn with_own_epic<R>(
        self,
        mgr: &crate::session::manager::SessionManager,
        actor: Option<Uuid>,
        work: impl FnOnce(&crate::epics::Epic) -> Result<R, String>,
    ) -> Result<R, String> {
        mgr.epics.with_open(self.epic, |epic| {
            if epic.owner != actor {
                return Err("The planner and task must belong to the same team member".into());
            }
            work(epic)
        })
    }

    /// A planner may launch more work only for its own team member.
    fn as_planner(
        self,
        mgr: &crate::session::manager::SessionManager,
        tasks: &mut [Task],
        id: TaskId,
        actor: Option<Uuid>,
        change: impl FnOnce(&mut Task) -> Result<(), String>,
    ) -> Result<(), String> {
        let index = self.planner_task(mgr, tasks, id, actor)?;
        self.with_start_permission(mgr, actor, || change(&mut tasks[index]))
    }
}

/// Why the planner in workspace `planner` may not delete task `index`, if so.
fn planner_deletable(
    tasks: &[Task],
    index: usize,
    planner: Option<WorkspaceId>,
) -> Result<(), String> {
    let task = &tasks[index];
    let name = task_ref(task.id);
    if task.phase != Phase::Draft {
        return Err(format!("{name} isn't a draft"));
    }
    if !task.steps.is_empty()
        || task.workspace.is_some()
        || task.released_workspace.is_some()
        || task.pr.is_some()
    {
        return Err(format!("{name} has already run"));
    }
    let Some(draft) = task.planner_draft else {
        return Err(format!("{name} wasn't created by an epic's planner"));
    };
    if Some(draft.workspace) != planner {
        return Err(format!("{name} was created by another planner"));
    }
    if draft.user_edited {
        return Err(format!(
            "A user has edited {name}, its dependencies or its epic"
        ));
    }
    let dependents: Vec<String> = tasks
        .iter()
        .filter(|t| t.dependencies.iter().any(|d| d.task == task.id))
        .map(|t| task_ref(t.id))
        .collect();
    if !dependents.is_empty() {
        return Err(format!(
            "Deleting {name} could cancel the tasks that depend on it ({}): change their \
dependencies first",
            dependents.join(", ")
        ));
    }
    Ok(())
}

/// `act`, limited to the actions permitted in an epic.
pub async fn act_within(
    state: &AppState,
    id: TaskId,
    action: TaskAction,
    within: Option<Within>,
) -> Result<Option<TaskId>, String> {
    act_detailed(state, id, action, within, control::TaskCaller::default())
        .await
        .map_err(|e| e.into_message())
}

async fn act_detailed(
    state: &AppState,
    id: TaskId,
    action: TaskAction,
    within: Option<Within>,
    caller: control::TaskCaller,
) -> Result<Option<TaskId>, WorkspaceError> {
    let planner_work = within.is_some() && action.planner_work();
    if within.is_some()
        && !planner_work
        && !matches!(
            action,
            TaskAction::UpdateDraft { .. }
                | TaskAction::Start { .. }
                | TaskAction::SetDependencies { .. }
                | TaskAction::BackToDraft
                | TaskAction::Delete
        )
    {
        return Err(
            "Only draft and blocked task actions, adding reviews, switching held providers and requesting conflict resolution are allowed here".into(),
        );
    }
    // A disconnected client must not interrupt a task mutation halfway through.
    let state = state.clone();
    let actor = crate::team::actor();
    crate::audit::spawn(async move {
        // As the task's owner, as the runner works: its merges, pushes,
        // and panes are theirs.
        let task = state
            .read()
            .await
            .tasks
            .get(id)
            .ok_or_else(|| format!("No task {}", task_ref(id)))?;
        let owner = task.owner;
        // A delayed request must not apply to a later conflict.
        let conflict =
            (planner_work && matches!(action, TaskAction::ResolveConflicts)).then_some(task);
        let switch = matches!(action, TaskAction::SwitchProvider { .. });
        if planner_work && owner != actor {
            return Err("A planner can't launch work for another team member".into());
        }
        let available = match crate::team::RunAs::member(owner).await {
            Ok(_) => true,
            Err(error) if planner_work || switch => return Err(error.into()),
            Err(_) => false,
        };
        let acts_as = acts_as(&action, owner, available, actor);
        let task = {
            let mgr = state.read().await;
            match conflict {
                Some(seen) => mgr.tasks.place(&seen),
                None => mgr
                    .tasks
                    .placed(id)
                    .ok_or_else(|| format!("No task {}", task_ref(id)))?,
            }
        };
        crate::team::acting(
            acts_as,
            act_inner(&state, task, action, within, actor, caller),
        )
        .await
    })
    .await
    .map_err(|error| format!("Task action failed: {error}"))?
}

/// Whom an action on a task owned by `owner` runs as: the owner, but with
/// the owner gone, disabled, or suspended (not `available`), stopping and cleaning up
/// run as `actor`, who asks, so a removed member's tasks can still be
/// cleaned up. Anything else fails as the owner.
fn acts_as(
    action: &TaskAction,
    owner: Option<Uuid>,
    available: bool,
    actor: Option<Uuid>,
) -> Option<Uuid> {
    match action {
        TaskAction::Cancel { .. } | TaskAction::CleanUp { .. } if !available => actor,
        _ => owner,
    }
}

/// `actor` asked for it, and owns a task it creates.
async fn act_inner(
    state: &AppState,
    task: Placed,
    action: TaskAction,
    within: Option<Within>,
    actor: Option<Uuid>,
    caller: control::TaskCaller,
) -> Result<Option<TaskId>, WorkspaceError> {
    let allows = |epics: &crate::epics::Epics, task: &Task, starts: bool| {
        within.map_or(Ok(()), |within| within.check(epics, task, starts))
    };
    let by_planner = within.is_some_and(|w| w.planner.is_some());
    let id = task.id;
    if task.outcome.is_report()
        && matches!(
            action,
            TaskAction::Merge
                | TaskAction::SetMerge { .. }
                | TaskAction::FixChecks
                | TaskAction::ResolveConflicts
        )
    {
        return Err(
            "This action requires a pull request task. This task delivers a report.".into(),
        );
    }
    if !task.outcome.is_report() && matches!(action, TaskAction::SetAccept { .. }) {
        return Err(
            "This action requires a report task. This task delivers a pull request.".into(),
        );
    }
    if action.runs() {
        state.read().await.automation.check()?;
    }
    if matches!(
        action,
        TaskAction::Cancel { .. }
            | TaskAction::RestartStep
            | TaskAction::SwitchProvider { .. }
            | TaskAction::FixChecks
            | TaskAction::ResolveConflicts
            | TaskAction::Merge
            | TaskAction::Accept { .. }
            | TaskAction::CleanUp { .. }
            | TaskAction::Delete
    ) {
        state.read().await.tasks.check_workspace(&task)?;
    }
    // Before effects on the forge or the worktree, which stay even if the
    // outcome can't be saved.
    if matches!(
        action,
        TaskAction::FixChecks
            | TaskAction::ResolveConflicts
            | TaskAction::Merge
            | TaskAction::SetMerge { .. }
            | TaskAction::SetAccept { .. }
            | TaskAction::Accept { .. }
            | TaskAction::CleanUp { .. }
    ) {
        state.read().await.check_saving()?;
    }
    let done: Result<(), String> = match action {
        TaskAction::Cancel { keep_workspace } => {
            let kept = keep_workspace.then(|| task.workspace.clone()).flatten();
            // As cleanup and promotion take it, so neither runs on it meanwhile.
            let _claim = match &kept {
                Some(ws) => Some(
                    state
                        .read()
                        .await
                        .workspaces
                        .clone()
                        .claim(ws.id)
                        .ok_or_else(|| {
                            format!(
                                "W{} is busy: wait for it, or cancel without keeping it",
                                ws.id
                            )
                        })?,
                ),
                None => None,
            };
            let (task, requested, halting) = {
                let mut mgr = state.write().await;
                // Stop the current agents before a waiter can observe cancellation.
                let canceled = mgr.tasks.cancel(id, keep_workspace, |task| {
                    if !keep_workspace {
                        mgr.tasks.check_report_cleanup(task)?;
                    }
                    if task.phase.finished() {
                        return Err("The task already ended".to_string());
                    }
                    if task.phase == Phase::Draft {
                        return Err("A draft hasn't started: delete it instead".to_string());
                    }
                    if task.merge_in_flight {
                        return Err(MERGING.into());
                    }
                    let asked = task.merge_asked();
                    task.end_checks();
                    if let Some(step) = task.current_step_mut() {
                        step.stop_model_window();
                    }
                    task.phase = Phase::Canceled;
                    task.attention = None;
                    task.finished_at = Some(now());
                    task.merge_requested_at = None;
                    task.request = None;
                    Ok((task.clone(), asked))
                });
                let (canceled, asked) =
                    canceled.ok_or_else(|| format!("No task {}", task_ref(id)))??;
                let task = Placed {
                    task: canceled,
                    ..task
                };
                // The workspace's shell and the agent it started with stay,
                // without the task's turn.
                let mut halting = Vec::new();
                for pane in task.agent_panes() {
                    if task.borrowed(pane) {
                        halting.push(pane);
                    } else if mgr.find_pane(pane).is_some() {
                        close_agent_pane(state, &mut mgr, pane);
                    }
                }
                crate::ws::control::broadcast_state(&mgr);
                if let Some(ws) = &kept {
                    mgr.workspaces.request_check(ws.id);
                }
                // Its dependents.
                mgr.tasks.wake();
                let requested = task.pr.clone().filter(|_| asked);
                (task, requested, halting)
            };
            halt_agents(state, &halting).await;
            // Auto-merge that oodi turned on; a merge queue keeps its entry.
            if let Some(pr) = requested {
                let shell = state.read().await.shell().to_owned();
                if let Ok(dir) = task.dir() {
                    if let Err(error) = git::pr_disable_auto(&shell, &dir, pr.forge, &pr.url).await
                    {
                        tracing::warn!("task {}: {error}", task_ref(id));
                    }
                }
            }
            Ok(())
        }
        TaskAction::Retry => {
            runner::check_place(state, &task).await?;
            let mgr = state.read().await;
            mgr.tasks.try_update(id, |task| {
                task.attention = None;
                Ok::<_, String>(())
            })?;
            mgr.tasks.wake();
            // Its chat may be due, which the hold kept.
            mgr.chats.waker().notify_one();
            Ok(())
        }
        TaskAction::SwitchProvider { step, hold, agent } => {
            let agent = check_agent(&agent)?;
            let mut mgr = state.write().await;
            let workspace = task.task.workspace.and_then(|ws| mgr.workspaces.get(ws));
            let mut retired = None;
            let change = |task: &mut Task| {
                retired = switch::reassign(&mgr, task, workspace.as_ref(), step, hold, agent)?;
                Ok(())
            };
            if let Some(within) = within {
                mgr.tasks
                    .try_update_all(|tasks| within.as_planner(&mgr, tasks, id, actor, change))?;
            } else {
                mgr.tasks.try_update(id, change)?;
            }
            if let Some(pause) = retired {
                switch::retire(state, &mut mgr, pause);
            }
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::RestartStep => {
            let step = task.current_step().ok_or("No step is running")?.clone();
            if task.queued.is_some() {
                return Err(QUEUED.into());
            }
            let follows_up = task.follows_up(&step);
            let reuse_pane = follows_up && task.interface == Interface::Tui;
            let prompting = match step.pane_id.filter(|_| follows_up) {
                Some(pane) => prompt_lock(state, pane).await,
                None => None,
            };
            let _submitting = submitted(&prompting).await;
            let mut mgr = state.write().await;
            let current = mgr.tasks.get(id).filter(|t| t.current_step().is_some());
            if current.is_none_or(|current| {
                current.steps.len() != task.steps.len()
                    || current
                        .steps
                        .last()
                        .is_none_or(|s| s.agent != step.agent || s.pane_id != step.pane_id)
            }) {
                return Err(STEP_ENDED.into());
            }
            // A TUI follow-up can reuse the implementer's pane. A chat's
            // goes, even if the follow-up never reached it.
            let old = match step.pane_id {
                None if follows_up && !reuse_pane => task.follow_up_pane(&step),
                pane => pane,
            };
            // A borrowed agent stays, without the step.
            let halting = old.filter(|pane| task.borrowed(*pane));
            mgr.tasks.try_update(id, |task| {
                if let Some(step) = task.current_step_mut() {
                    // A fresh chat, not the old one resumed, quoting the
                    // epic's docs as they are now.
                    step.chat = None;
                    step.quoted = None;
                }
                task.set_limit_wait(None);
                // Its new agent takes over the role.
                if !reuse_pane && task.by_implementer(&step) {
                    task.implementer_pane = None;
                }
                if !reuse_pane && step.kind.by_planner() {
                    task.planner_pane = None;
                }
                if let Some(step) = task.current_step_mut() {
                    step.restart();
                    step.report = None;
                    step.reported_at = None;
                }
                task.attention = None;
                Ok::<_, String>(())
            })?;
            if let Some(pane) = old.filter(|_| halting.is_none()) {
                if mgr.find_pane(pane).is_some() && !reuse_pane {
                    close_agent_pane(state, &mut mgr, pane);
                    crate::ws::control::broadcast_state(&mgr);
                }
            }
            drop(mgr);
            // Before its new agent starts, so the two don't edit together.
            halt_agents(state, &Vec::from_iter(halting)).await;
            state.read().await.tasks.wake();
            Ok(())
        }
        TaskAction::MarkDone { summary } => {
            let step = task.current_step().ok_or("No step is running")?;
            let summary = task.step_summary(step, summary.as_deref().unwrap_or_default())?;
            let prompting = match step.pane_id {
                Some(pane) => prompt_lock(state, pane).await,
                None => None,
            };
            let _submitting = submitted(&prompting).await;
            let steps = task.steps.len();
            let mgr = state.read().await;
            mgr.tasks.try_update(id, |task| {
                if task.steps.len() != steps || task.phase != Phase::Running {
                    return Err(STEP_ENDED);
                }
                if let Some(step) = task.current_step_mut() {
                    if step.report.is_some() {
                        return Err(STEP_ENDED);
                    }
                    step.report = Some(Report {
                        kind: ReportKind::Done,
                        summary: if summary.trim().is_empty() {
                            MARKED_DONE.into()
                        } else {
                            summary
                        },
                        findings: None,
                        by_user: true,
                    });
                    // Nothing to wait for.
                    step.reported_at = Some(0);
                    step.stop_model_window();
                }
                task.attention = None;
                Ok(())
            })?;
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::Nudge => {
            let step = task.current_step().ok_or("No step is running")?;
            let pane = step.pane_id.ok_or("The step has no agent yet")?;
            let steps = task.steps.len();
            crate::automation::send_prompt_unless(
                state,
                pane,
                &prompts::nudge(&task, step),
                &|mgr| {
                    let current = mgr
                        .tasks
                        .get(id)
                        .is_some_and(|t| t.phase == Phase::Running && t.steps.len() == steps);
                    if !current {
                        return Some("the step has ended");
                    }
                    crate::automation::refuse_draft(mgr, pane)
                },
            )
            .await
            .map_err(|e| e.to_string())
        }
        TaskAction::Dismiss => {
            let mgr = state.read().await;
            mgr.tasks.try_update(id, |task| {
                if !task
                    .attention
                    .as_ref()
                    .is_some_and(|a| a.reason.dismissible())
                {
                    return Err("Nothing to dismiss");
                }
                let step = task.current_step_mut().ok_or("No step is running")?;
                step.dismissed = true;
                task.attention = None;
                Ok(())
            })?;
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::FixChecks => {
            if task.merge_in_flight {
                return Err(MERGING.into());
            }
            // The fix isn't to merge by itself.
            runner::disarm(state, &task).await?;
            let mgr = state.read().await;
            mgr.tasks.try_update(id, |task| {
                let Some(pr) = task.pr.as_ref().filter(|_| task.phase == Phase::Ready) else {
                    return Err("The task has no pull request waiting");
                };
                if !matches!(pr.status, PrStatus::Draft | PrStatus::Open) {
                    return Err("The pull request isn't open");
                }
                if pr.checks != Some(ChecksStatus::Failure) && pr.failed.is_empty() {
                    return Err("The pull request's checks haven't failed");
                }
                if task.merge_in_flight {
                    return Err(MERGING);
                }
                runner::fix_checks(task);
                Ok(())
            })?;
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::ResolveConflicts if let Some(within) = within => {
            resolution::request(state, within, actor, &task).await
        }
        TaskAction::ResolveConflicts => {
            if task.merge_in_flight {
                return Err(MERGING.into());
            }
            // The resolution isn't to merge by itself.
            runner::disarm(state, &task).await?;
            let mgr = state.read().await;
            mgr.tasks
                .try_update(id, |task| -> Result<(), &'static str> {
                    resolution::conflicting_pr(task)?;
                    runner::resolve_conflicts(task);
                    Ok(())
                })?;
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::AddStages { stages } => {
            if stages.is_empty() {
                return Err("No review stages given".into());
            }
            if stages.len() > MAX_STAGES {
                return Err(format!("At most {MAX_STAGES} review stages").into());
            }
            let stages = stages
                .iter()
                .map(check_stage)
                .collect::<Result<Vec<_>, String>>()?;
            let mgr = state.read().await;
            let add = |task: &mut Task| {
                mgr.tasks.check_report_cleanup(task)?;
                changing_stages(task)?;
                if task.stages.len() + stages.len() > MAX_STAGES {
                    return Err(format!("At most {MAX_STAGES} review stages"));
                }
                if task.interface == Interface::Tui {
                    check_terminal_reviewers(&stages)?;
                }
                task.stages.extend(stages);
                // The runner turns off auto-merge and drafts the pull request first.
                runner::review_again(task);
                Ok(())
            };
            if let Some(within) = within {
                mgr.tasks
                    .try_update_all(|tasks| within.as_planner(&mgr, tasks, id, actor, add))?;
            } else {
                mgr.tasks.try_update(id, add)?;
            }
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::RemoveStage {
            index,
            expected_stages,
        } => {
            let mgr = state.read().await;
            mgr.tasks.try_update(id, |task| {
                changing_stages(task)?;
                if expected_stages.is_some_and(|stages| stages != task.stages) {
                    return Err("Review stages changed; choose a stage again".into());
                }
                if index >= task.stages.len() {
                    return Err("Review stage is out of range".into());
                }
                if index < task.stages_started() {
                    return Err(format!("Review stage {} has already started", index + 1));
                }
                task.stages.remove(index);
                Ok(())
            })?;
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::Accept { force } => {
            return runner::accept(state, &task, force, caller)
                .await
                .map(|()| None)
        }
        TaskAction::Merge => match runner::merge(state, id, None).await? {
            true => Ok(()),
            false => Err("The task isn't ready to merge".into()),
        },
        TaskAction::SetMerge { merge } => {
            let cleaned_up = task.cleaned_up();
            let mgr = state.read().await;
            let claimed = mgr.tasks.try_update(id, |task| {
                if task.phase == Phase::Draft {
                    return Err("Edit the draft instead");
                }
                if task.unstarted() {
                    return Err(BLOCKED);
                }
                if task.phase.finished() || task.phase == Phase::Merged || cleaned_up {
                    return Err("The task has finished");
                }
                if task.merge_in_flight {
                    return Err(MERGING);
                }
                if task.outcome == (Outcome::PullRequest { merge }) {
                    return Ok(None);
                }
                // A running task's earlier request was taken back when it left Ready.
                let asked = task.phase == Phase::Ready && task.merge_asked() && task.pr.is_some();
                if merge != MergeMode::Manual || !asked {
                    task.outcome = Outcome::PullRequest { merge };
                    return Ok(None);
                }
                // Nothing else changes the merge until it's taken back; the
                // mode changes with it, so an interrupted one can be retried.
                task.merge_in_flight = true;
                Ok(Some(task.clone()))
            })?;
            mgr.tasks.wake();
            drop(mgr);
            let Some(claimed) = claimed else {
                return Ok(None);
            };
            let task = Placed {
                task: claimed,
                ..task
            };
            let withdrawn = runner::withdraw_merge(state, &task).await;
            let mgr = state.read().await;
            let set = mgr.tasks.update(id, |t| {
                t.merge_in_flight = false;
                withdrawn.clone()?;
                match t.phase {
                    Phase::Ready => {}
                    // A poll saw the merge.
                    Phase::Merged => return Err(runner::ALREADY_MERGED.into()),
                    _ => return Err("The task moved on; the merge mode is unchanged".into()),
                }
                t.outcome = Outcome::default();
                t.merge_armed = false;
                t.merge_requested_at = None;
                if let Some(pr) = t.pr.as_mut() {
                    pr.auto_merge = false;
                }
                Ok(())
            });
            mgr.tasks.wake();
            set.ok_or_else(|| format!("No task {}", task_ref(id)))?
        }
        TaskAction::SetAccept { accept } => {
            let cleaned_up = task.cleaned_up();
            let mgr = state.read().await;
            mgr.tasks.try_update(id, |task| {
                if task.phase == Phase::Draft {
                    return Err("Edit the draft instead".to_string());
                }
                if task.unstarted() {
                    return Err(BLOCKED.into());
                }
                if task.phase.finished() || cleaned_up {
                    return Err("The task has finished".into());
                }
                // An acceptance under way goes through.
                mgr.tasks.check_report_cleanup(task)?;
                task.outcome = Outcome::Report { accept };
                // Why oodi couldn't accept it no longer matters.
                if accept == AcceptMode::Manual
                    && task.phase == Phase::Ready
                    && task
                        .attention
                        .as_ref()
                        .is_some_and(|a| a.reason == AttentionReason::Error)
                {
                    task.attention = None;
                }
                Ok(())
            })?;
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::CleanUp {
            keep_branch,
            programs,
        } => {
            if let Some(ws) = task.released_workspace {
                return Err(format!(
                    "The task handed its workspace back as W{ws}; clean that up instead"
                )
                .into());
            }
            if !matches!(
                task.phase,
                Phase::Ready | Phase::Merged | Phase::Done | Phase::Canceled
            ) {
                return Err("Cancel the task first".into());
            }
            if task.cleaned_up() {
                return Err("Already cleaned up".into());
            }
            if task.merge_in_flight {
                return Err(MERGING.into());
            }
            // Confirmed by the user, so the worktree's changes and programs go too.
            let running = match &programs {
                Some(shown) => Running::Confirmed(shown),
                None => Running::Stop,
            };
            return runner::clean_up(state, &task, keep_branch, true, running)
                .await
                .map(|()| None);
        }
        TaskAction::Delete => {
            let mgr = state.read().await;
            match within {
                Some(within) => mgr.tasks.remove_as_planner(&mgr, within, id, actor),
                None => mgr.tasks.remove(id),
            }
        }
        TaskAction::UpdateDraft { request, epic } => {
            let mgr = state.read().await;
            let draft = draft_of(&mgr.tasks.profiles, *request, mgr.tasks_config())?;
            mgr.tasks.try_update(id, |task| {
                if task.phase != Phase::Draft {
                    return Err(NOT_DRAFT.to_string());
                }
                allows(&mgr.epics, task, false)?;
                // Checked with the rest, so a refusal changes nothing.
                let epic = epic.unwrap_or(task.epic);
                if let Some(within) = within.filter(|w| epic != Some(w.epic)) {
                    return Err(format!("It would leave epic E{}", within.epic));
                }
                if let Some(joined) = epic.filter(|e| task.epic != Some(*e)) {
                    mgr.epics.check_joinable(joined)?;
                }
                *task = Task {
                    id,
                    created_at: task.created_at,
                    dependencies: std::mem::take(&mut task.dependencies),
                    epic,
                    // Whoever edits it, it stays its creator's.
                    owner: task.owner,
                    planner_draft: task.planner_draft,
                    ..draft
                };
                if !by_planner {
                    task.note_user_edit();
                }
                Ok::<_, String>(())
            })?;
            Ok(())
        }
        TaskAction::Start { request, epic } => {
            let mgr = state.read().await;
            let profiles = &mgr.tasks.profiles;
            let config = mgr.tasks_config();
            mgr.tasks.try_update_all(|tasks| {
                let index = tasks
                    .iter()
                    .position(|t| t.id == id)
                    .ok_or_else(|| format!("No task {}", task_ref(id)))?;
                let task = &tasks[index];
                if task.phase != Phase::Draft {
                    return Err(NOT_DRAFT.to_string());
                }
                allows(&mgr.epics, task, true)?;
                let edited = !by_planner
                    && (request.is_some() || epic.is_some_and(|epic| epic != task.epic));
                let request = request
                    .map(|request| *request)
                    .or_else(|| task.request.clone())
                    .ok_or_else(|| "The draft has no request".to_string())?;
                // Checked with the rest, so a refusal changes nothing.
                // A closed epic keeps its drafts parked, even from moving
                // out as they start.
                if let Some(current) = task.epic {
                    if mgr
                        .epics
                        .get(current)
                        .is_some_and(|e| e.state == crate::epics::EpicState::Closed)
                    {
                        return Err(format!("E{current} is closed: reopen it first"));
                    }
                }
                let epic = epic.unwrap_or(task.epic);
                if let Some(within) = within.filter(|w| epic != Some(w.epic)) {
                    return Err(format!("It would leave epic E{}", within.epic));
                }
                if let Some(epic) = epic {
                    mgr.epics.check_joinable(epic)?;
                }
                // Profiles may have changed since it was saved.
                let started = checked(request.clone().resolve(profiles)?, config)?;
                let mut started = Task {
                    id,
                    dependencies: task.dependencies.clone(),
                    epic,
                    // Whoever starts it, it runs as its creator.
                    owner: task.owner,
                    planner_draft: task.planner_draft,
                    ..started
                };
                if edited {
                    started.note_user_edit();
                }
                begin(&mut started, request, tasks)?;
                tasks[index] = started;
                Ok(())
            })?;
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::SetDependencies { dependencies } => {
            let mgr = state.read().await;
            mgr.tasks.try_update_all(|tasks| {
                let task = tasks
                    .iter()
                    .find(|t| t.id == id)
                    .ok_or_else(|| format!("No task {}", task_ref(id)))?;
                if !matches!(task.phase, Phase::Draft | Phase::Blocked) {
                    return Err("Only a draft's or a blocked task's dependencies can change".into());
                }
                // Changing a blocked task's may free it to start.
                allows(&mgr.epics, task, task.phase == Phase::Blocked)?;
                let checked = deps::check(id, &dependencies, &task.dependencies, tasks)?;
                if let Some(index) = tasks.iter().position(|t| t.id == id) {
                    tasks[index].dependencies = checked;
                    let mut task = tasks[index].clone();
                    deps::note_waiting(&mut task, tasks);
                    if !by_planner {
                        task.note_user_edit();
                    }
                    tasks[index] = task;
                }
                Ok(())
            })?;
            // A blocked task may be free to start.
            mgr.tasks.wake();
            Ok(())
        }
        TaskAction::BackToDraft => {
            let mgr = state.read().await;
            mgr.tasks.try_update(id, |task| {
                if !task.unstarted() {
                    return Err(
                        "Only a blocked task, or one queued before its setup, can go back to a draft"
                            .to_string(),
                    );
                }
                allows(&mgr.epics, task, false)?;
                task.phase = Phase::Draft;
                // A draft hasn't started, so it waited for nothing.
                task.blocked = None;
                task.attention = None;
                task.waits.clear();
                if task.request.is_none() {
                    task.request = Some(TaskRequest::Explicit(spec_of(task, None)));
                }
                Ok::<_, String>(())
            })?;
            Ok(())
        }
        TaskAction::Duplicate => {
            let mgr = state.read().await;
            return duplicate(&mgr, id, actor).map(Some).map_err(Into::into);
        }
        TaskAction::SetEpic { epic } => {
            let mgr = state.read().await;
            mgr.tasks.set_epic(id, epic, &mgr.epics)
        }
    };
    done.map(|()| None).map_err(Into::into)
}

/// Saves a draft like finished task `id`, as it ran, depending on what it
/// did but for links that would cancel it.
fn duplicate(
    mgr: &crate::session::manager::SessionManager,
    id: TaskId,
    owner: Option<Uuid>,
) -> Result<TaskId, String> {
    let profiles = &mgr.tasks.profiles;
    let config = mgr.tasks_config();
    mgr.tasks
        .insert(|new, tasks| {
            crate::team::check_owner(owner)?;
            let task = tasks
                .iter()
                .find(|t| t.id == id)
                .ok_or_else(|| format!("No task {}", task_ref(id)))?;
            if !task.phase.finished() {
                return Err("Only a finished task can be duplicated".into());
            }
            let workspace = task.workspace.and_then(|w| mgr.workspaces.get(w));
            let spec = spec_of(task, workspace.as_ref());
            let draft = draft_of(profiles, TaskRequest::Explicit(spec), config)?;
            let dependencies = task
                .dependencies
                .iter()
                .filter(|d| {
                    tasks.iter().any(|t| t.id == d.task)
                        && !matches!(deps::link(d, tasks), deps::Link::Dead(_))
                })
                .copied()
                .collect();
            Ok(Task {
                id: new,
                dependencies,
                // Its epic, unless closed or gone.
                epic: task
                    .epic
                    .filter(|epic| mgr.epics.check_joinable(*epic).is_ok()),
                owner,
                ..draft
            })
        })
        .map_err(CreateError::message)
}

const NOT_DRAFT: &str = "The task isn't a draft";
const BLOCKED: &str = "The task hasn't started: move it back to a draft to change it";
const QUEUED: &str = "The step hasn't started: it waits for a task slot ([tasks] max-active)";

/// Whether a task's review stages may change now.
fn changing_stages(task: &Task) -> Result<(), String> {
    if task.phase == Phase::Draft {
        return Err("Edit the draft instead".into());
    }
    if task.unstarted() {
        return Err(BLOCKED.into());
    }
    if task.phase.finished() || task.phase == Phase::Merged {
        return Err("The task has finished".into());
    }
    if task
        .pr
        .as_ref()
        .is_some_and(|pr| pr.status == PrStatus::Merged)
    {
        return Err("The pull request was merged".into());
    }
    if task.merge_in_flight {
        return Err(MERGING.into());
    }
    Ok(())
}

const ENDED: &str = "This step has already ended: stop here, without further changes";

/// Records an agent's report for the step running in `pane_id`, the task's
/// `number`th when given: one report per step, as the runner goes by the first.
pub fn report(
    mgr: &crate::session::manager::SessionManager,
    pane_id: Uuid,
    kind: ReportKind,
    summary: &str,
    findings: Option<&str>,
    number: Option<usize>,
) -> Result<TaskId, String> {
    let (task, index) = mgr
        .tasks
        .step_of_pane(pane_id)
        .ok_or("No task step in this pane is waiting for a report")?;
    let step = &task.steps[index];
    if step.report.is_some() {
        return Err(ENDED.into());
    }
    if let Some(number) = number.filter(|&number| number != index + 1) {
        let current = index + 1;
        return Err(format!(
            "Step {number} isn't this pane's step: step {current} is. Once you've done what \
your latest prompt asks, report with --step {current}"
        ));
    }
    let findings = findings
        .map(|f| trimmed(f, MAX_REPORT))
        .filter(|f| !f.is_empty());
    let summary = task.step_summary(step, summary)?;
    match kind {
        ReportKind::Findings => {
            if step.kind == StepKind::PlanReview && !task.reports_findings(step) {
                return Err(
                    "This step revises the plan itself: report the whole plan, revised, as done"
                        .into(),
                );
            }
            if !task.reports_findings(step) {
                return Err(
                    "This step fixes what it finds itself: fix the findings, then report done"
                        .into(),
                );
            }
            if findings.is_none() {
                return Err("Pass the findings, or report done if there are none".into());
            }
        }
        ReportKind::Done if summary.trim().is_empty() => return Err("Pass a summary".into()),
        ReportKind::Done => {}
    }
    let summary = if summary.is_empty() {
        match step.kind {
            StepKind::PlanReview => "Findings for the planner.".into(),
            _ if task.outcome.is_report() => "Findings for the researcher.".into(),
            _ => "Findings for the implementer.".into(),
        }
    } else {
        summary
    };
    mgr.tasks.try_update(task.id, |task| {
        if task.steps.len() != index + 1 {
            return Err(ENDED);
        }
        let Some(step) = task
            .current_step_mut()
            .filter(|s| s.report.is_none() && s.pane_id == Some(pane_id))
        else {
            return Err(ENDED);
        };
        step.report = Some(Report {
            kind,
            summary,
            findings,
            by_user: false,
        });
        step.reported_at = Some(now());
        step.stop_model_window();
        if task.attention.as_ref().is_some_and(|a| !a.reason.holds()) {
            task.attention = None;
        }
        Ok(())
    })?;
    mgr.tasks.wake();
    Ok(task.id)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn agent() -> AgentSpec {
        AgentSpec {
            cli: AgentCli::Claude,
            model: Some(" opus ".into()),
            effort: None,
        }
    }

    /// A window like a user's preview, whose commands run in the workspace's
    /// worktree; returns their panes.
    #[cfg(unix)]
    pub(crate) async fn leave_preview(
        state: &crate::AppState,
        ws: &Workspace,
        commands: &[&str],
    ) -> Vec<Uuid> {
        let mut mgr = state.write().await;
        let dir = std::path::PathBuf::from(ws.worktree.as_deref().unwrap());
        let launch = |command: &str| {
            let command = crate::popup::PopupCommand::Shell(command.into());
            crate::pane_exit::launch_of(Some(command), None, true).unwrap()
        };
        let name = Some("signal-preview".into());
        let first = mgr
            .create_window_with(
                ws.session_id.unwrap(),
                name,
                Some(dir.clone()),
                false,
                launch(commands[0]),
            )
            .await
            .unwrap()
            .unwrap();
        let mut panes = vec![first];
        for command in &commands[1..] {
            let pane = mgr
                .split_pane_with(first, "right", Some(dir.clone()), false, launch(command))
                .await
                .unwrap()
                .unwrap();
            panes.push(pane);
        }
        panes
    }

    #[test]
    fn repo_names_are_the_main_repos() {
        assert_eq!(
            repo_name("https://github.com/o/castle.git").as_deref(),
            Some("castle")
        );
        assert_eq!(
            repo_name("git@github.com:o/castle").as_deref(),
            Some("castle")
        );
        let dir = crate::epics::Scratch::new();
        let main = dir.join("proj");
        let linked = dir.join("proj-task-3");
        std::fs::create_dir_all(main.join(".git/worktrees/proj-task-3")).unwrap();
        std::fs::create_dir_all(main.join("src")).unwrap();
        std::fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let wt = main.join(".git/worktrees/proj-task-3");
        std::fs::write(wt.join("HEAD"), "ref: refs/heads/task-3\n").unwrap();
        std::fs::write(wt.join("commondir"), "../..\n").unwrap();
        std::fs::create_dir_all(linked.join("sub")).unwrap();
        std::fs::write(linked.join(".git"), format!("gitdir: {}\n", wt.display())).unwrap();
        for path in [&main, &main.join("src"), &linked, &linked.join("sub")] {
            assert_eq!(repo_name(path.to_str().unwrap()).as_deref(), Some("proj"));
        }
        let missing = dir.join("gone");
        assert_eq!(
            repo_name(missing.to_str().unwrap()).as_deref(),
            Some("gone")
        );
        // A bare repository's main worktree is the repository itself.
        let bare = dir.join("castle.git");
        std::fs::create_dir_all(&bare).unwrap();
        assert_eq!(repo_name(bare.to_str().unwrap()).as_deref(), Some("castle"));
    }

    pub(crate) fn manager() -> crate::session::manager::SessionManager {
        manager_with_shell("/bin/sh")
    }

    pub(crate) fn manager_with_shell(shell: &str) -> crate::session::manager::SessionManager {
        let (exit_tx, _) = tokio::sync::mpsc::unbounded_channel();
        let (meta_tx, _) = tokio::sync::mpsc::unbounded_channel();
        crate::session::manager::SessionManager::new(
            shell.into(),
            crate::config::FileConfig::default(),
            exit_tx,
            meta_tx,
            8044,
            None,
        )
    }

    pub(crate) fn spec() -> TaskSpec {
        TaskSpec {
            title: " Fix it ".into(),
            body: "Details".into(),
            repo: std::env::temp_dir()
                .join("repo")
                .to_string_lossy()
                .into_owned(),
            base: Some(" ".into()),
            plan: None,
            implementer: Some(agent()),
            stages: vec![ReviewStage {
                reviewer: Some(agent()),
                fixer: Fixer::Implementer,
            }],
            outcome: Outcome::default(),
            planner_questions: Questions::Ask,
            implementer_questions: Questions::Ask,
            reviewer_questions: Questions::Ask,
            interface: None,
            permissions: None,
        }
    }

    /// A checked task from `spec`, numbered `id`, in `phase`.
    pub(crate) fn task(id: TaskId, phase: Phase) -> Task {
        let mut task = super::checked(spec(), &crate::config::TasksConfig::default()).unwrap();
        task.id = id;
        task.phase = phase;
        task
    }

    /// A ready task with one step and an open pull request at `abc`, with
    /// a round of checks for that head in `state`, if any.
    pub(crate) fn ready(state: Option<ChecksState>) -> Task {
        let mut task = task(27, Phase::Ready);
        task.steps = vec![Step::new(StepKind::Implement, None, agent())];
        task.pr = Some(TaskPr {
            forge: Default::default(),
            number: 1,
            url: "https://github.com/o/r/pull/1".into(),
            status: PrStatus::Open,
            checks: None,
            failed: Vec::new(),
            head: Some("abc".into()),
            auto_merge: false,
            conflicts: false,
            base: None,
            checks_done: 0,
            checks_total: 0,
        });
        task.check_rounds = state
            .map(|state| ChecksRound {
                after: 1,
                head: Some("abc".into()),
                started_at: 0,
                ended_at: None,
                state,
                done: 0,
                total: 0,
                failed: Vec::new(),
            })
            .into_iter()
            .collect();
        task
    }

    #[test]
    fn readiness_needs_passed_checks_on_the_current_head() {
        use ChecksState as C;
        let of = |task: &Task| task.readiness().unwrap();
        assert_eq!(task(1, Phase::Running).readiness(), None);
        assert_eq!(of(&ready(None)), Readiness::ChecksWaiting);
        assert_eq!(of(&ready(Some(C::Waiting))), Readiness::ChecksWaiting);
        assert_eq!(of(&ready(Some(C::Running))), Readiness::ChecksRunning);
        assert_eq!(of(&ready(Some(C::Failed))), Readiness::ChecksFailed);
        assert_eq!(of(&ready(Some(C::Stopped))), Readiness::ChecksStopped);
        assert_eq!(of(&ready(Some(C::Passed))), Readiness::Mergeable);
        // Passed for an older head.
        let mut task = ready(Some(C::Passed));
        task.pr.as_mut().unwrap().head = Some("def".into());
        assert_eq!(of(&task), Readiness::ChecksWaiting);
        // A round before the last step isn't the current one.
        let mut task = ready(Some(C::Passed));
        task.steps
            .push(Step::new(StepKind::FixChecks, None, agent()));
        assert_eq!(of(&task), Readiness::ChecksWaiting);
        let mut task = ready(Some(C::Passed));
        task.pr.as_mut().unwrap().conflicts = true;
        assert_eq!(of(&task), Readiness::Conflicts);
        let mut task = ready(Some(C::Passed));
        task.pr.as_mut().unwrap().status = PrStatus::Draft;
        assert_eq!(of(&task), Readiness::Draft);
        let mut task = ready(Some(C::Passed));
        task.pr.as_mut().unwrap().status = PrStatus::Closed;
        assert_eq!(of(&task), Readiness::Closed);
        let mut task = ready(Some(C::Running));
        task.pr.as_mut().unwrap().status = PrStatus::Merged;
        assert_eq!(of(&task), Readiness::Merged);
        let mut task = ready(None);
        task.pr = None;
        assert_eq!(of(&task), Readiness::NoPr);
    }

    #[test]
    fn readiness_without_waiting_for_checks_is_merging() {
        use ChecksState as C;
        let unchecked = |round| {
            let mut task = ready(round);
            task.outcome = Outcome::PullRequest {
                merge: MergeMode::AutoUnchecked,
            };
            task
        };
        for round in [
            None,
            Some(C::Waiting),
            Some(C::Running),
            Some(C::Failed),
            Some(C::Passed),
        ] {
            assert_eq!(unchecked(round).readiness(), Some(Readiness::Merging));
        }
        let mut task = unchecked(Some(C::Running));
        for (reason, readiness) in [
            (AttentionReason::Error, Readiness::MergeFailed),
            (AttentionReason::ChecksFailed, Readiness::ChecksFailed),
            (AttentionReason::ForgeUnreachable, Readiness::Unreachable),
        ] {
            task.attention = Some(Attention {
                reason,
                message: None,
                pane_id: None,
                since: 0,
            });
            assert_eq!(task.readiness(), Some(readiness));
        }
        task.attention = None;
        task.pr.as_mut().unwrap().status = PrStatus::Draft;
        assert_eq!(task.readiness(), Some(Readiness::Draft));
        task.pr.as_mut().unwrap().conflicts = true;
        assert_eq!(task.readiness(), Some(Readiness::Conflicts));
    }

    #[test]
    fn readiness_merges_once_asked_and_checks_pass() {
        use ChecksState as C;
        let of = |task: &Task| task.readiness().unwrap();
        let mut task = ready(Some(C::Passed));
        task.merge_requested_at = Some(1);
        assert_eq!(of(&task), Readiness::Merging);
        // An accepted merge waits for checks on the forge.
        task.check_rounds[0].state = C::Running;
        assert_eq!(of(&task), Readiness::Merging);
        task.check_rounds.clear();
        assert_eq!(of(&task), Readiness::Merging);
        // Not once they fail, nor on a draft.
        task.check_rounds = ready(Some(C::Failed)).check_rounds;
        assert_eq!(of(&task), Readiness::ChecksFailed);
        task.check_rounds = ready(Some(C::Running)).check_rounds;
        task.pr.as_mut().unwrap().status = PrStatus::Draft;
        assert_eq!(of(&task), Readiness::ChecksRunning);
        let mut task = ready(Some(C::Running));
        task.pr.as_mut().unwrap().auto_merge = true;
        assert_eq!(of(&task), Readiness::Merging);
        // Merging by itself needs the current head's checks passed.
        let mut task = ready(Some(C::Running));
        task.outcome = Outcome::AUTO;
        assert_eq!(of(&task), Readiness::ChecksRunning);
        task.check_rounds[0].state = C::Passed;
        assert_eq!(of(&task), Readiness::Merging);
        // The forge refused oodi's merge: the runner holds it until Retry.
        task.attention = Some(Attention {
            reason: AttentionReason::Error,
            message: Some("merge refused".into()),
            pane_id: None,
            since: 0,
        });
        assert_eq!(of(&task), Readiness::MergeFailed);
        // Also by hand: a merge queue dropped the merge, so the runner
        // cleared the request and holds an error.
        task.outcome = Outcome::default();
        assert_eq!(of(&task), Readiness::MergeFailed);
        // Unless a merge was accepted before.
        task.merge_requested_at = Some(1);
        assert_eq!(of(&task), Readiness::Merging);
        // The forge can't find the pull request: what oodi knew is stale.
        let mut task = ready(Some(C::Passed));
        task.attention = Some(Attention {
            reason: AttentionReason::ForgeUnreachable,
            message: None,
            pane_id: None,
            since: 0,
        });
        assert_eq!(of(&task), Readiness::Unreachable);
        task.merge_requested_at = Some(1);
        assert_eq!(of(&task), Readiness::Unreachable);
        // Only mergeable or merging tasks count as ready.
        let ready_ones = [
            Readiness::NoPr,
            Readiness::Merged,
            Readiness::Merging,
            Readiness::Mergeable,
        ];
        for readiness in ready_ones {
            assert!(readiness.ready(), "{readiness:?}");
        }
        let waiting = [
            Readiness::Closed,
            Readiness::Conflicts,
            Readiness::ChecksFailed,
            Readiness::ChecksStopped,
            Readiness::ChecksRunning,
            Readiness::ChecksWaiting,
            Readiness::Draft,
            Readiness::MergeFailed,
            Readiness::Unreachable,
        ];
        for readiness in waiting {
            assert!(!readiness.ready(), "{readiness:?}");
        }
    }

    #[test]
    fn agent_panes_are_the_unfinished_tasks_agents() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let (implementer, other) = (Uuid::new_v4(), Uuid::new_v4());
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            task.implementer_pane = Some(implementer);
        });
        assert!(mgr.tasks.agent_pane(implementer));
        assert!(!mgr.tasks.agent_pane(other));
        mgr.tasks.update(id, |task| task.phase = Phase::Done);
        assert!(!mgr.tasks.agent_pane(implementer));
    }

    #[test]
    fn creates_numbered_tasks_with_clean_fields() {
        let mgr = manager();
        let mut events = mgr.events().subscribe();
        assert_eq!(create(&mgr, spec()).unwrap(), 1);
        assert_eq!(create(&mgr, spec()).unwrap(), 2);
        let task = mgr.tasks.get(1).unwrap();
        assert_eq!(task.title, "Fix it");
        assert_eq!(task.requested_base, None);
        assert_eq!(task.implementer.model.as_deref(), Some("opus"));
        assert_eq!(task.phase, Phase::Setup);
        let message: serde_json::Value = serde_json::from_str(&events.try_recv().unwrap()).unwrap();
        assert_eq!(message["type"], "tasks");
    }

    /// A step of `cli` whose agent ran in `pane` from `since` until `until` (Unix ms).
    pub(crate) fn launched(
        kind: StepKind,
        cli: AgentCli,
        pane: Uuid,
        since: u64,
        until: Option<u64>,
    ) -> Step {
        let mut step = Step::new(
            kind,
            None,
            AgentSpec {
                cli,
                model: None,
                effort: None,
            },
        );
        step.pane_id = Some(pane);
        step.launched = true;
        step.model_window = Some(ModelWindow { since, until });
        step
    }

    fn tokens(input: f64, output: f64) -> AgentUsage {
        AgentUsage {
            input_tokens: input,
            output_tokens: output,
            requests: 1.0,
            ..AgentUsage::default()
        }
    }

    fn sample(agent: &'static str, at: u64, usage: AgentUsage) -> Accepted {
        Accepted { agent, at, usage }
    }

    #[test]
    fn usage_sends_only_the_changed_task() {
        let mgr = manager();
        let tasks = &mgr.tasks;
        let mut done = task(1, Phase::Done);
        let mut step = done.first_step();
        step.report = Some(Report {
            kind: ReportKind::Done,
            summary: "x".repeat(9_216),
            findings: None,
            by_user: false,
        });
        done.steps.push(step);
        let pane = Uuid::new_v4();
        let mut running = task(520, Phase::Running);
        running.steps.push(launched(
            StepKind::Implement,
            AgentCli::Claude,
            pane,
            10,
            None,
        ));
        tasks.inner.lock().unwrap().saved.tasks = (1..520)
            .map(|id| Task { id, ..done.clone() })
            .chain([running])
            .collect();
        let (mut events, _) = tasks.subscribe();
        tasks.record_usage(pane, &[sample("claude", 15, tokens(100.0, 10.0))]);
        tasks.flush();
        let update = events.try_recv().unwrap();
        let message: serde_json::Value = serde_json::from_str(&update).unwrap();
        let (views, slots) = tasks.views();
        assert_eq!(message["replace"], false);
        assert!(message["order"].is_null());
        assert_eq!(message["tasks"], serde_json::json!([views.last().unwrap()]));
        assert_eq!(message["tasks"][0]["usage"]["input_tokens"], 100.0);
        assert!(events.is_empty());
        let old = serde_json::json!({"type": "tasks", "tasks": views, "slots": slots});
        let bytes = serde_json::to_vec(&old).unwrap().len();
        println!(
            "Usage update with 519 finished tasks: {bytes} bytes before, {} after",
            update.len()
        );
        assert!(update.len() < bytes / 100);
    }

    #[test]
    fn server_only_changes_do_not_resend_a_task() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            task.steps.push(launched(
                StepKind::Implement,
                AgentCli::Claude,
                pane,
                10,
                None,
            ));
        });
        let request = [(15, "claude", "opus")];
        mgr.tasks.record_models(pane, &request);
        let (mut events, _) = mgr.tasks.subscribe();
        mgr.tasks.record_models(pane, &request);
        mgr.tasks.update(id, |task| task.merge_in_flight = true);
        let other = create(&mgr, spec()).unwrap();
        let update: serde_json::Value = serde_json::from_str(&events.try_recv().unwrap()).unwrap();
        assert_eq!(update["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(update["tasks"][0]["id"], other);
        assert!(events.is_empty());
    }

    #[test]
    fn task_updates_match_fresh_views() {
        use serde_json::{json, Value};
        let mgr = manager();
        let tasks = &mgr.tasks;
        tasks.set_max_active(1);
        tasks.open_queue();
        let [active, next, last] = [0; 3].map(|_| create(&mgr, spec()).unwrap());
        let (mut events, full) = tasks.subscribe();
        let full: Value = serde_json::from_str(&full).unwrap();
        assert_eq!(full["replace"], true);
        let mut list = full["tasks"].as_array().unwrap().clone();
        let mut apply = |expected: &[TaskId]| {
            let update: Value = serde_json::from_str(&events.try_recv().unwrap()).unwrap();
            assert_eq!(update["type"], "tasks");
            assert_eq!(update["replace"], false);
            let changed = update["tasks"].as_array().unwrap();
            let ids: Vec<_> = changed.iter().map(|v| v["id"].as_u64().unwrap()).collect();
            assert_eq!(ids, expected);
            // Like applyTasks, keep the previous membership when order is null.
            let order = update["order"]
                .as_array()
                .cloned()
                .unwrap_or_else(|| list.iter().map(|v| v["id"].clone()).collect());
            list = order
                .iter()
                .map(|id| {
                    changed
                        .iter()
                        .chain(&list)
                        .find(|v| v["id"] == *id)
                        .unwrap()
                        .clone()
                })
                .collect();
            let (views, slots) = tasks.views();
            assert_eq!(json!(list), json!(views));
            assert_eq!(update.get("slots"), Some(&json!(slots)));
        };
        let draft = submit(
            &mgr,
            TaskRequest::Explicit(spec()),
            &[Dependency {
                task: active,
                on_cancel: OnCancel::Unblock,
            }],
            true,
        )
        .unwrap();
        apply(&[draft]);
        // Releasing a slot admits one task and moves another up in line.
        tasks.update(active, |task| task.phase = Phase::Ready);
        apply(&[active, next, last]);
        tasks.update(active, |task| task.phase = Phase::Done);
        apply(&[active]);
        tasks.remove(active).unwrap();
        apply(&[draft]);
        tasks.remove(draft).unwrap();
        apply(&[]);
        tasks.set_max_active(2);
        apply(&[last]);
        tasks.set_max_active(0);
        apply(&[]);
        tasks.update_all(|tasks| {
            tasks.reverse();
            ((), true)
        });
        apply(&[]);
        assert!(events.is_empty());
    }

    #[test]
    fn subscribing_publishes_pending_changes_before_the_new_stream() {
        let mgr = manager();
        let tasks = &mgr.tasks;
        let id = create(&mgr, spec()).unwrap();
        let (mut existing, _) = tasks.subscribe();
        // A writer dropped inner but hasn't reached publish yet.
        tasks.inner.lock().unwrap().saved.tasks[0].title = "Pending".into();
        let (new, full) = tasks.subscribe();
        let title = |message: &str| {
            serde_json::from_str::<serde_json::Value>(message).unwrap()["tasks"][0]["title"].clone()
        };
        assert_eq!(title(&full), "Pending");
        assert_eq!(title(&existing.try_recv().unwrap()), "Pending");
        assert!(new.is_empty());
        tasks.update(id, |t| t.title = "Fix it".into());
        tasks.publish();
        for mut events in [existing, new] {
            assert_eq!(title(&events.try_recv().unwrap()), "Fix it");
            assert!(events.is_empty());
        }
    }

    #[test]
    fn usage_goes_to_the_step_whose_agent_used_it() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            let claude = AgentCli::Claude;
            task.steps = vec![
                launched(StepKind::Implement, claude, pane, 10_000, Some(20_000)),
                launched(
                    StepKind::Review,
                    AgentCli::Codex,
                    Uuid::new_v4(),
                    20_000,
                    None,
                ),
                launched(StepKind::Fix, claude, pane, 30_000, None),
            ];
        });
        let accepted = [
            sample("claude", 15_000, tokens(100.0, 10.0)),
            // Its last turn, after it reported.
            sample("claude", 25_000, tokens(5.0, 1.0)),
            // Exported late, after the fix began.
            sample("claude", 19_000, tokens(20.0, 2.0)),
            sample("claude", 31_000, tokens(1000.0, 100.0)),
            sample("claude", 9_000, tokens(7.0, 7.0)),
            sample("codex", 31_000, tokens(7.0, 7.0)),
        ];
        mgr.tasks.record_usage(pane, &accepted);
        let task = mgr.tasks.get(id).unwrap();
        let usage = |i: usize| task.steps[i].usage.clone();
        assert_eq!(usage(0).unwrap().input_tokens, 125.0);
        assert_eq!(usage(0).unwrap().requests, 3.0);
        assert_eq!(usage(1), None, "another pane");
        assert_eq!(usage(2).unwrap().output_tokens, 100.0);
        assert_eq!(task.usage.clone().unwrap().input_tokens, 1125.0);
        assert_eq!(task.usage.unwrap().cost_usd, None);

        // Long after the step ended, nothing claims it.
        mgr.tasks.update(id, |task| task.steps.truncate(1));
        let late = [sample("claude", 20_000 + WIND_DOWN_MS, tokens(1.0, 1.0))];
        mgr.tasks.record_usage(pane, &late);
        let task = mgr.tasks.get(id).unwrap();
        assert_eq!(task.steps[0].usage.as_ref().unwrap().requests, 3.0);
    }

    /// Tabs keep the last message they get.
    #[test]
    fn changes_at_once_are_sent_in_order() {
        let (events, mut sent) = broadcast::channel(1024);
        let tasks = Tasks::new(events.clone(), Arc::new(Workspaces::new(events)));
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        tasks.inner.lock().unwrap().saved.tasks = mgr.tasks.list();
        tasks.update(id, |t| t.merge_requested_at = Some(0));
        std::thread::scope(|scope| {
            for flushes in [false, false, false, true] {
                let tasks = &tasks;
                scope.spawn(move || {
                    for _ in 0..100 {
                        if flushes {
                            tasks.inner.lock().unwrap().unsent = true;
                            tasks.flush();
                        } else {
                            tasks.update(id, |t| *t.merge_requested_at.as_mut().unwrap() += 1);
                        }
                    }
                });
            }
        });
        let mut last = 0;
        while let Ok(message) = sent.try_recv() {
            let message: serde_json::Value = serde_json::from_str(&message).unwrap();
            let count = message["tasks"][0]["merge_requested_at"].as_u64().unwrap();
            assert!(count >= last, "{count} after {last}");
            last = count;
        }
        assert_eq!(last, 300);
    }

    #[test]
    fn usage_is_saved_on_flush() {
        let dir = crate::epics::Scratch::new();
        let path = dir.join("tasks.json");
        let mgr = manager();
        mgr.tasks.load(path.clone());
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            task.steps = vec![launched(
                StepKind::Implement,
                AgentCli::Claude,
                pane,
                10_000,
                None,
            )];
        });
        let mut events = mgr.events().subscribe();
        let accepted = [sample("claude", 15_000, tokens(100.0, 10.0))];
        mgr.tasks.record_usage(pane, &accepted);
        let saved = || {
            let other = manager();
            other.tasks.load(path.clone());
            other.tasks.get(id).unwrap().usage
        };
        assert_eq!(saved(), None, "not on every export");
        assert!(events.try_recv().is_err());
        mgr.tasks.flush();
        assert_eq!(saved().unwrap().input_tokens, 100.0);
        assert!(events.try_recv().unwrap().contains("\"tasks\""));
        mgr.tasks.flush();
        assert!(events.try_recv().is_err(), "only once");
    }

    #[tokio::test(start_paused = true)]
    async fn usage_is_not_saved_by_the_retry() {
        let dir = crate::epics::Scratch::new();
        let disk = || loaded_from(dir.path()).tasks.list();
        let mgr = loaded_from(dir.path());
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            let claude = AgentCli::Claude;
            task.steps = vec![launched(StepKind::Implement, claude, pane, 10_000, None)];
        });
        let before = disk();
        let accepted = [sample("claude", 15_000, tokens(100.0, 10.0))];
        mgr.tasks.record_usage(pane, &accepted);
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let retries = crate::saved_state::spawn(state.clone());
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        assert!(disk() == before);
        retries.abort();
        let _ = retries.await;
        // Stopping or upgrading does.
        state.read().await.save_pending().unwrap();
        assert!(disk() != before);
    }

    #[test]
    fn restarting_a_step_keeps_the_stopped_attempt() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let (old, new) = (Uuid::new_v4(), Uuid::new_v4());
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            let mut step = launched(StepKind::Implement, AgentCli::Claude, old, 10_000, None);
            step.started_at = 10;
            step.models = vec!["opus".into()];
            task.steps = vec![step];
        });
        let costly = AgentUsage {
            cost_usd: Some(0.25),
            ..tokens(100.0, 10.0)
        };
        mgr.tasks
            .record_usage(old, &[sample("claude", 11_000, costly)]);
        mgr.tasks.update(id, |task| {
            let step = task.current_step_mut().unwrap();
            step.restart();
            assert!(step.models.is_empty() && !step.launched && step.pane_id.is_none());
            step.agent.cli = AgentCli::Codex;
            step.pane_id = Some(new);
            step.launched = true;
            step.model_window = Some(ModelWindow {
                since: now_millis(),
                until: None,
            });
        });
        mgr.tasks
            .record_usage(new, &[sample("codex", now_millis(), tokens(1000.0, 100.0))]);
        // The stopped agent's last export.
        mgr.tasks
            .record_usage(old, &[sample("claude", 12_000, tokens(20.0, 2.0))]);
        let task = mgr.tasks.get(id).unwrap();
        let step = &task.steps[0];
        assert!(step.restarted);
        assert_eq!(step.attempts.len(), 1);
        let attempt = &step.attempts[0];
        assert_eq!(attempt.started_at, 10);
        assert_eq!(attempt.ended_at, step.started_at);
        assert_eq!(attempt.pane_id, Some(old));
        assert_eq!(attempt.usage.as_ref().unwrap().input_tokens, 120.0);
        assert_eq!(step.usage.as_ref().unwrap().input_tokens, 1120.0);
        assert_eq!(task.usage.unwrap().requests, 3.0);

        assert_eq!(attempt.usage.as_ref().unwrap().cost_usd, Some(0.25));

        // Again: the second attempt's usage is its own, with no cost reported.
        mgr.tasks.update(id, |task| task.steps[0].restart());
        let step = &mgr.tasks.get(id).unwrap().steps[0];
        assert_eq!(step.attempts.len(), 2);
        let second = step.attempts[1].usage.clone().unwrap();
        assert_eq!((second.input_tokens, second.cost_usd), (1000.0, None));
        assert_eq!(step.usage.as_ref().unwrap().input_tokens, 1120.0);

        // A restart before the new attempt launched keeps no attempt.
        mgr.tasks.update(id, |task| task.steps[0].restart());
        assert_eq!(mgr.tasks.get(id).unwrap().steps[0].attempts.len(), 2);

        // One that launched and reported nothing has no usage.
        mgr.tasks.update(id, |task| {
            let step = &mut task.steps[0];
            step.pane_id = Some(new);
            step.launched = true;
            step.restart();
        });
        let step = &mgr.tasks.get(id).unwrap().steps[0];
        assert_eq!(step.attempts.len(), 3);
        assert_eq!(step.attempts[2].usage, None);
        assert_eq!(step.usage.as_ref().unwrap().cost_usd, Some(0.25));
    }

    #[test]
    fn attempts_a_shutdown_stopped_end_then() {
        let dir = crate::epics::Scratch::new();
        let path = dir.join("tasks.json");
        let mgr = manager();
        mgr.tasks.load(path.clone());
        mgr.tasks.stop();
        let started = now() - 100;
        let mut step = launched(
            StepKind::Implement,
            AgentCli::Claude,
            Uuid::new_v4(),
            0,
            None,
        );
        step.started_at = started;
        let other = manager();
        other.tasks.load(path.clone());
        let stopped = other.tasks.take_stopped_at().unwrap();
        assert!(stopped >= started);
        step.restart_from(Some(stopped));
        assert_eq!(step.attempts[0].ended_at, stopped);
        // Not once loaded again, as the server may not stop cleanly next time.
        other.tasks.flush();
        create(&other, spec()).unwrap();
        let again = manager();
        again.tasks.load(path);
        assert_eq!(again.tasks.take_stopped_at(), None);
        // Never before the attempt started.
        let mut step = launched(
            StepKind::Implement,
            AgentCli::Claude,
            Uuid::new_v4(),
            0,
            None,
        );
        step.started_at = started;
        step.restart_from(Some(started - 50));
        assert_eq!(step.attempts[0].ended_at, started);
    }

    #[test]
    fn waits_open_and_close_with_attention() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let attention = |reason, since| {
            Some(Attention {
                reason,
                message: None,
                pane_id: None,
                since,
            })
        };
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            task.steps = vec![Step::new(StepKind::Implement, None, agent())];
            task.attention = attention(AttentionReason::Question, 100);
        });
        let task = mgr.tasks.get(id).unwrap();
        let wait = &task.steps[0].waits[0];
        assert_eq!((wait.since, wait.until), (100, None));
        assert_eq!(wait.reason, AttentionReason::Question);

        // A new message for the same attention is the same wait.
        mgr.tasks.update(id, |task| {
            task.attention.as_mut().unwrap().message = Some("still".into());
        });
        assert_eq!(mgr.tasks.get(id).unwrap().steps[0].waits.len(), 1);

        // Another reason is another wait.
        mgr.tasks.update(id, |task| {
            task.attention = attention(AttentionReason::Blocked, 200);
        });
        mgr.tasks.update(id, |task| task.attention = None);
        let task = mgr.tasks.get(id).unwrap();
        let waits = &task.steps[0].waits;
        assert_eq!(waits.len(), 2);
        assert!(waits[0].until.is_some_and(|until| until >= 100));
        assert_eq!(waits[1].reason, AttentionReason::Blocked);
        assert!(waits[1].until.is_some());
        assert!(task.waits.is_empty());

        // Outside a step, the task waits.
        mgr.tasks.update(id, |task| {
            task.steps[0].ended_at = Some(300);
            task.phase = Phase::Ready;
            task.attention = attention(AttentionReason::ChecksFailed, 300);
        });
        let task = mgr.tasks.get(id).unwrap();
        assert_eq!(task.steps[0].waits.len(), 2);
        assert_eq!(task.waits.len(), 1);
        assert_eq!(task.waits[0].until, None);

        // A step starting while it still waits moves the wait there.
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            task.steps
                .push(Step::new(StepKind::FixChecks, None, agent()));
        });
        let task = mgr.tasks.get(id).unwrap();
        assert!(task.waits[0].until.is_some());
        assert_eq!(task.steps[1].waits.len(), 1);
        assert_eq!(task.steps[1].waits[0].until, None);

        // Ending the task ends its wait.
        mgr.tasks.update(id, |task| task.phase = Phase::Canceled);
        let task = mgr.tasks.get(id).unwrap();
        assert!(task.steps[1].waits[0].until.is_some());

        // Bounded, merging the closest waits rather than dropping later ones.
        let mut waits = (0..MAX_WAITS as u64)
            .map(|i| Wait {
                since: i * 100,
                until: Some(i * 100 + 10 + u64::from(i == 7) * 85),
                reason: AttentionReason::Blocked,
            })
            .collect::<Vec<_>>();
        waits.push(Wait {
            since: 100_000,
            until: None,
            reason: AttentionReason::Question,
        });
        merge_closest(&mut waits);
        assert_eq!(waits.len(), MAX_WAITS);
        assert_eq!((waits[7].since, waits[7].until), (700, Some(810)));
        assert_eq!(waits.last().unwrap().until, None);
        mgr.tasks.update(id, |task| task.phase = Phase::Running);
        for since in 0..2 * MAX_WAITS as u64 {
            mgr.tasks.update(id, |task| {
                task.attention = attention(AttentionReason::Question, 1000 + since);
            });
        }
        let waits = &mgr.tasks.get(id).unwrap().steps[1].waits;
        assert_eq!(waits.len(), MAX_WAITS);
        assert_eq!(waits.last().unwrap().until, None, "the latest still waits");
    }

    #[test]
    fn attributes_delayed_model_requests_to_the_step_that_used_them() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            for (kind, since, until) in [
                (StepKind::Implement, 10_100, Some(10_300)),
                (StepKind::FixChecks, 10_600, None),
            ] {
                let mut step = Step::new(kind, None, task.implementer.clone());
                step.pane_id = Some(pane);
                step.launched = true;
                step.model_window = Some(ModelWindow { since, until });
                task.steps.push(step);
            }
        });
        mgr.tasks.record_models(
            pane,
            &[
                (10_700, "claude", "fix-model"),
                (10_250, "claude", "implement-model"),
                (10_100, "claude", "helper-model"),
                (10_100, "claude", "helper-model"),
                (10_300, "claude", "between-turns"),
                (10_900, "codex", "other-agent"),
                (10_050, "claude", "before-launch"),
            ],
        );
        let task = mgr.tasks.get(id).unwrap();
        // Named once each, the most used first.
        assert_eq!(task.steps[0].models, ["helper-model", "implement-model"]);
        assert_eq!(task.steps[1].models, ["fix-model"]);
        mgr.tasks.record_models(
            pane,
            &[
                (10_200, "claude", "implement-model"),
                (10_210, "claude", "implement-model"),
            ],
        );
        let task = mgr.tasks.get(id).unwrap();
        assert_eq!(task.steps[0].models, ["implement-model", "helper-model"]);
    }

    #[test]
    fn opencode_effort_requires_chat() {
        let mgr = manager();
        let mut spec = spec();
        spec.implementer = Some(AgentSpec {
            cli: AgentCli::Opencode,
            model: None,
            effort: Some("high".into()),
        });
        spec.interface = Some(Interface::Tui);
        assert!(create(&mgr, spec.clone()).unwrap_err().contains("effort"));
        spec.interface = Some(Interface::Chat);
        create(&mgr, spec).unwrap();
    }

    #[test]
    fn planners_can_implement_their_plans() {
        let mgr = manager();
        let mut spec = spec();
        spec.implementer = None;
        let error = create(&mgr, spec.clone()).unwrap_err();
        assert!(error.contains("Name an implementer"), "{error}");
        spec.plan = Some(PlanStage {
            planner: AgentSpec {
                cli: AgentCli::Codex,
                model: Some("gpt ".into()),
                effort: None,
            },
            review: Some(PlanReview {
                reviewer: agent(),
                reviser: Reviser::Planner,
            }),
        });
        let id = create(&mgr, spec.clone()).unwrap();
        let task = mgr.tasks.get(id).unwrap();
        assert!(task.planner_implements);
        assert_eq!(task.implementer.cli, AgentCli::Codex);
        assert_eq!(task.implementer.model.as_deref(), Some("gpt"));
        assert_eq!(
            task.plan.unwrap().review.unwrap().reviewer.model.as_deref(),
            Some("opus")
        );
        let first = mgr.tasks.get(id).unwrap().first_step();
        assert_eq!(
            (first.kind, first.agent.cli),
            (StepKind::Plan, AgentCli::Codex)
        );

        spec.implementer = Some(agent());
        let task = mgr.tasks.get(create(&mgr, spec).unwrap()).unwrap();
        assert!(!task.planner_implements);
        assert_eq!(task.implementer.cli, AgentCli::Claude);
        let mut bad = spec_with_plan();
        bad.plan.as_mut().unwrap().planner.effort = Some("-x".into());
        assert!(create(&mgr, bad).is_err());
    }

    fn spec_with_plan() -> TaskSpec {
        TaskSpec {
            plan: Some(PlanStage {
                planner: agent(),
                review: None,
            }),
            ..spec()
        }
    }

    #[test]
    fn roles_follow_the_planner() {
        let mgr = manager();
        let mut spec = spec_with_plan();
        spec.implementer = None;
        let id = create(&mgr, spec).unwrap();
        let task = mgr.tasks.get(id).unwrap();
        let step = |kind| Step::new(kind, None, agent());
        // The planner's session implements.
        assert!(task.follows_up(&step(StepKind::Implement)));
        assert!(task.by_implementer(&step(StepKind::Plan)));
        assert!(!task.follows_up(&step(StepKind::Plan)));
        assert_eq!(task.questions(&step(StepKind::Plan)), Questions::Ask);
        let other = create(&mgr, spec_with_plan()).unwrap();
        let other = mgr.tasks.get(other).unwrap();
        assert!(!other.follows_up(&step(StepKind::Implement)));
        assert!(!other.by_implementer(&step(StepKind::Plan)));
        assert!(other.follows_up(&step(StepKind::Revise)));
    }

    #[test]
    fn outcomes_take_only_their_own_mode() {
        let read = |json| serde_json::from_str::<Outcome>(json);
        for wrong in [
            r#"{"type":"report","merge":"auto"}"#,
            r#"{"type":"pull_request","accept":"auto"}"#,
            r#"{"type":"report","accept":"later"}"#,
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
        // As saved before reports had a mode.
        assert_eq!(read(r#"{"type":"report"}"#).unwrap(), Outcome::REPORT);
        assert_eq!(
            read(r#"{"type":"report","accept":"auto"}"#).unwrap(),
            Outcome::AUTO_REPORT
        );
    }

    /// Requests, tasks and profiles saved before reports had a mode.
    #[test]
    fn stored_reports_without_a_mode_are_accepted_by_hand() {
        let plain = serde_json::json!({"type": "report"});
        let mut saved = task(1, Phase::Draft);
        let mut request = spec();
        request.outcome = Outcome::REPORT;
        saved.outcome = Outcome::REPORT;
        saved.request = Some(TaskRequest::Explicit(request));
        let mut old = serde_json::to_value(&saved).unwrap();
        old["outcome"] = plain.clone();
        old["request"]["outcome"] = plain.clone();
        assert_eq!(serde_json::from_value::<Task>(old).unwrap(), saved);
        let profile = serde_json::json!({"name": "p", "outcome": plain});
        let profile: profiles::TaskProfile = serde_json::from_value(profile).unwrap();
        assert_eq!(profile.outcome, Outcome::REPORT);
    }

    #[tokio::test]
    async fn accept_mode_changes_after_start() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let set = |accept| act(&state, id, TaskAction::SetAccept { accept });
        let update = async |f: &dyn Fn(&mut Task)| {
            state.read().await.tasks.update(id, f);
        };
        let refused = set(AcceptMode::Auto).await.unwrap_err();
        assert!(refused.contains("report task"), "{refused}");
        update(&|task| task.outcome = Outcome::REPORT).await;
        for phase in [Phase::Setup, Phase::Running, Phase::Ready] {
            update(&|task| task.phase = phase).await;
            for accept in [AcceptMode::Auto, AcceptMode::Manual] {
                set(accept).await.unwrap();
                let outcome = state.read().await.tasks.get(id).unwrap().outcome;
                assert_eq!(outcome, Outcome::Report { accept });
            }
        }
        for (phase, why) in [
            (Phase::Draft, "draft"),
            (Phase::Blocked, "back to a draft"),
            (Phase::Done, "finished"),
            (Phase::Canceled, "finished"),
        ] {
            update(&|task| task.phase = phase).await;
            let refused = set(AcceptMode::Auto).await.unwrap_err();
            assert!(refused.contains(why), "{refused}");
        }
    }

    #[test]
    fn report_text_only_uses_complete_deliveries() {
        let mut task = task(1, Phase::Running);
        task.outcome = Outcome::REPORT;
        task.stages.push(ReviewStage {
            reviewer: Some(agent()),
            fixer: Fixer::Reviewer,
        });
        let mut add = |kind, stage, summary: &str, by_user, expected: &str| {
            let mut step = Step::new(kind, stage, agent());
            step.report = Some(Report {
                kind: ReportKind::Done,
                summary: summary.into(),
                by_user,
                findings: None,
            });
            task.steps.push(step);
            assert_eq!(task.report_text(), Some(expected));
        };
        add(StepKind::Implement, None, "First", false, "First");
        add(StepKind::Review, Some(0), "Looks good", false, "First");
        add(StepKind::Fix, Some(0), "Second", false, "Second");
        add(StepKind::Review, Some(1), "Third", false, "Third");
        add(StepKind::SelfReview, Some(2), "Fourth", false, "Fourth");
        add(StepKind::SelfReview, Some(3), MARKED_DONE, true, "Fourth");
        add(StepKind::SelfReview, Some(4), "Final", true, "Final");
        task.outcome = Outcome::default();
        assert_eq!(task.report_text(), None);
    }

    #[test]
    fn the_plan_is_the_last_one_reported() {
        let mgr = manager();
        let mut spec = spec_with_plan();
        spec.plan.as_mut().unwrap().review = Some(PlanReview {
            reviewer: agent(),
            reviser: Reviser::Planner,
        });
        let id = create(&mgr, spec).unwrap();
        let report = |summary: &str, kind| Report {
            kind,
            summary: summary.into(),
            findings: (kind == ReportKind::Findings).then(|| "1. x".into()),
            by_user: false,
        };
        mgr.tasks.update(id, |task| {
            let mut plan = Step::new(StepKind::Plan, None, agent());
            plan.report = Some(report("Plan A", ReportKind::Done));
            let mut review = Step::new(StepKind::PlanReview, None, agent());
            review.report = Some(report("Checked", ReportKind::Findings));
            task.steps = vec![plan, review];
        });
        let task = mgr.tasks.get(id).unwrap();
        // Findings for the planner aren't a plan.
        assert_eq!(task.plan_text(), Some("Plan A"));
        let mut revised = task.clone();
        let mut revise = Step::new(StepKind::Revise, None, agent());
        revise.report = Some(report("Plan B", ReportKind::Done));
        revised.steps.push(revise);
        assert_eq!(revised.plan_text(), Some("Plan B"));
        // A reviewer that revises reports the plan.
        let mut by_reviewer = task.clone();
        by_reviewer
            .plan
            .as_mut()
            .unwrap()
            .review
            .as_mut()
            .unwrap()
            .reviser = Reviser::Reviewer;
        by_reviewer.steps[1].report = Some(report("Plan C", ReportKind::Done));
        assert_eq!(by_reviewer.plan_text(), Some("Plan C"));
        let review = by_reviewer.steps[1].report.as_mut().unwrap();
        review.by_user = true;
        review.summary = MARKED_DONE.into();
        assert_eq!(by_reviewer.plan_text(), Some("Plan A"));
        by_reviewer.steps[1].report.as_mut().unwrap().summary = "Plan D".into();
        assert_eq!(by_reviewer.plan_text(), Some("Plan D"));
        // Marked done by the user: no plan to follow.
        let mut marked = task;
        marked.steps[0].report.as_mut().unwrap().by_user = true;
        marked.steps[0].report.as_mut().unwrap().summary = MARKED_DONE.into();
        marked.steps.pop();
        assert_eq!(marked.plan_text(), None);
    }

    #[test]
    fn plan_reviews_report_findings_only_for_the_planner() {
        let mgr = manager();
        let mut spec = spec_with_plan();
        spec.plan.as_mut().unwrap().review = Some(PlanReview {
            reviewer: agent(),
            reviser: Reviser::Reviewer,
        });
        let id = create(&mgr, spec).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            let mut step = Step::new(StepKind::PlanReview, None, agent());
            step.pane_id = Some(pane);
            task.steps.push(step);
        });
        let findings = || report(&mgr, pane, ReportKind::Findings, "", Some("1. x"), None);
        assert!(findings().unwrap_err().contains("revises the plan"));
        mgr.tasks.update(id, |task| {
            task.plan.as_mut().unwrap().review.as_mut().unwrap().reviser = Reviser::Planner;
        });
        findings().unwrap();
        let task = mgr.tasks.get(id).unwrap();
        assert_eq!(
            task.steps[0].report.as_ref().unwrap().summary,
            "Findings for the planner."
        );
    }

    #[test]
    fn implementers_fix_what_they_review() {
        let mgr = manager();
        let mut spec = spec();
        spec.stages = vec![ReviewStage {
            reviewer: None,
            fixer: Fixer::Reviewer,
        }];
        let id = create(&mgr, spec).unwrap();
        let stages = mgr.tasks.get(id).unwrap().stages;
        assert_eq!(stages[0].fixer, Fixer::Implementer);
    }

    #[tokio::test]
    async fn cancel_and_merge_exclude_each_other() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Ready;
            task.pr = Some(TaskPr {
                forge: crate::forge::Forge::Github,
                number: 7,
                url: "https://github.com/o/r/pull/7".into(),
                status: PrStatus::Open,
                checks: Some(ChecksStatus::Success),
                failed: Vec::new(),
                head: Some("a".into()),
                auto_merge: false,
                conflicts: false,
                base: None,
                checks_done: 0,
                checks_total: 0,
            });
            task.merge_in_flight = true;
        });
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        // A merge being requested holds off a cancel, and a second merge.
        let refused = act(
            &state,
            id,
            TaskAction::Cancel {
                keep_workspace: false,
            },
        )
        .await
        .unwrap_err();
        assert!(refused.contains("merge"), "{refused}");
        assert_eq!(runner::merge(&state, id, None).await, Ok(false));
        // Once canceled, a poll that saw passing checks can't merge it.
        state
            .read()
            .await
            .tasks
            .update(id, |task| task.merge_in_flight = false);
        act(
            &state,
            id,
            TaskAction::Cancel {
                keep_workspace: false,
            },
        )
        .await
        .unwrap();
        assert_eq!(runner::merge(&state, id, None).await, Ok(false));
        assert_eq!(
            state.read().await.tasks.get(id).unwrap().phase,
            Phase::Canceled
        );
    }

    #[tokio::test]
    async fn merge_mode_changes_after_start() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Ready;
            task.pr = Some(TaskPr {
                forge: crate::forge::Forge::Github,
                number: 7,
                url: "https://github.com/o/r/pull/7".into(),
                status: PrStatus::Open,
                checks: Some(ChecksStatus::Success),
                failed: Vec::new(),
                head: Some("a".into()),
                auto_merge: true,
                conflicts: false,
                base: None,
                checks_done: 0,
                checks_total: 0,
            });
        });
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let set = |merge| act(&state, id, TaskAction::SetMerge { merge });
        let get = async || state.read().await.tasks.get(id).unwrap();
        let update = async |f: &dyn Fn(&mut Task)| {
            state.read().await.tasks.update(id, f);
        };

        // Another mode only sets it; the next poll merges.
        set(MergeMode::AutoUnchecked).await.unwrap();
        assert!(!get().await.outcome.waits_for_checks());
        // A merge the runner started for the other mode doesn't go through.
        assert_eq!(
            runner::merge(&state, id, Some(Outcome::AUTO)).await,
            Ok(false)
        );
        set(MergeMode::Auto).await.unwrap();
        assert_eq!(get().await.outcome, Outcome::AUTO);
        // A merge already asked for stays when the task still merges itself.
        update(&|task| task.merge_requested_at = Some(1)).await;
        set(MergeMode::AutoUnchecked).await.unwrap();
        set(MergeMode::Auto).await.unwrap();
        assert_eq!(get().await.merge_requested_at, Some(1));
        update(&|task| task.merge_requested_at = None).await;
        // The runner's merge only while the task wants it.
        update(&|task| task.outcome = Outcome::default()).await;
        assert_eq!(
            runner::merge(&state, id, Some(Outcome::AUTO)).await,
            Ok(false)
        );
        update(&|task| task.outcome = Outcome::AUTO).await;
        update(&|task| task.merge_requested_at = Some(1)).await;
        assert_eq!(
            runner::merge(&state, id, Some(Outcome::AUTO)).await,
            Ok(false)
        );
        assert!(!get().await.merge_in_flight);

        // Not while oodi asks the forge to merge.
        update(&|task| task.merge_in_flight = true).await;
        let refused = set(MergeMode::Manual).await.unwrap_err();
        assert!(refused.contains("merge"), "{refused}");
        assert_eq!(get().await.outcome, Outcome::AUTO);
        update(&|task| task.merge_in_flight = false).await;

        // A merge oodi asked for that can't be taken back keeps the mode.
        update(&|task| task.merge_armed = true).await;
        let refused = set(MergeMode::Manual).await.unwrap_err();
        assert!(refused.contains("no repository"), "{refused}");
        let task = get().await;
        assert_eq!(task.outcome, Outcome::AUTO);
        assert_eq!(task.merge_requested_at, Some(1));

        // Nothing to take back.
        update(&|task| {
            task.merge_armed = false;
            task.merge_requested_at = None;
        })
        .await;
        set(MergeMode::Manual).await.unwrap();
        assert_eq!(get().await.outcome, Outcome::default());
        // The same mode again does nothing.
        set(MergeMode::Manual).await.unwrap();

        // Not on finished tasks or drafts.
        for phase in [Phase::Merged, Phase::Done, Phase::Canceled] {
            update(&|task| task.phase = phase).await;
            let refused = set(MergeMode::Auto).await.unwrap_err();
            assert!(refused.contains("finished"), "{refused}");
        }
        update(&|task| task.phase = Phase::Ready).await;
        let cleaned = |phase| {
            let state = state.clone();
            async move {
                let mgr = state.read().await;
                mgr.tasks.set_workspace(id, |w| w.phase = phase);
            }
        };
        cleaned(crate::workspaces::WorkspacePhase::CleanedUp).await;
        assert!(set(MergeMode::Auto).await.is_err());
        cleaned(crate::workspaces::WorkspacePhase::Active).await;
        update(&|task| task.phase = Phase::Draft).await;
        let refused = set(MergeMode::Auto).await.unwrap_err();
        assert!(refused.contains("draft"), "{refused}");
        assert_eq!(get().await.outcome, Outcome::default());
    }

    /// A fake `gh` serving one pull request from files in its directory:
    /// `state` (OPEN, CLOSED, or MERGED), `conflict` (`unknown` for not known
    /// yet), `automerge`, `queued`, `draft`, `fail`, and `missing` (no pull
    /// request found). While
    /// `hold-NAME` exists, the first `view`, `disable`, or `queue` call waits,
    /// having made `held-NAME`.
    #[cfg(unix)]
    pub(crate) struct FakeGh {
        pub dir: crate::epics::Scratch,
    }

    #[cfg(unix)]
    impl FakeGh {
        pub fn new() -> Self {
            let dir = crate::epics::Scratch::new();
            let script = format!(
                r#"#!/bin/sh
d='{}'
echo "$*" >> "$d/log"
hold() {{
  if [ -e "$d/hold-$1" ] && mkdir "$d/held-$1" 2>/dev/null; then
    while [ -e "$d/hold-$1" ]; do sleep 0.02; done
  fi
}}
case "$*" in
*actions/runs*)
  if [ -e "$d/runs-error" ]; then
    if [ -e "$d/runs" ]; then cat "$d/runs"; fi
    cat "$d/runs-error" >&2; exit 1
  fi
  if [ -e "$d/runs" ]; then cat "$d/runs"; else echo '{{"total_count":0,"workflow_runs":[]}}'; fi ;;
"pr view "*)
  hold view
  [ -e "$d/missing" ] && {{ echo "no pull requests found for branch \"task-1\"" >&2; exit 1; }}
  auto=null; [ -e "$d/automerge" ] && auto='{{}}'
  mergeable=MERGEABLE; [ -e "$d/conflict" ] && mergeable=CONFLICTING
  [ -e "$d/unknown" ] && mergeable=UNKNOWN
  draft=false; [ -e "$d/draft" ] && draft=true
  printf '{{"number":7,"url":"https://github.com/o/r/pull/7","state":"%s","isDraft":%s,"headRefOid":"%s","baseRefName":"main","mergeable":"%s","autoMergeRequest":%s,"statusCheckRollup":[%s]}}\n' "$(cat "$d/state")" "$draft" "$(cat "$d/head")" "$mergeable" "$auto" "$(cat "$d/checks")" ;;
"pr ready "*--undo*)
  touch "$d/draft" ;;
*--disable-auto*)
  hold disable
  [ -e "$d/fail" ] && {{ echo "disable failed" >&2; exit 1; }}
  rm -f "$d/automerge" ;;
"pr merge "*)
  [ -e "$d/late-conflict" ] && {{ touch "$d/conflict"; echo "not mergeable" >&2; exit 1; }}
  [ -e "$d/refuse" ] && {{ cat "$d/refuse" >&2; exit 1; }}
  [ -e "$d/merges" ] && {{ echo MERGED >"$d/state"; exit 0; }}
  touch "$d/automerge" ;;
*dequeuePullRequest*)
  rm -f "$d/queued"
  echo '{{"data":{{"dequeuePullRequest":{{"mergeQueueEntry":{{"id":"e"}}}}}}}}' ;;
*isInMergeQueue*)
  hold queue
  q=false; [ -e "$d/queued" ] && q=true
  printf '{{"data":{{"resource":{{"id":"PR_1","state":"%s","isInMergeQueue":%s}}}}}}\n' "$(cat "$d/state")" "$q" ;;
*) echo "unsupported: $*" >&2; exit 1 ;;
esac
"#,
                dir.display()
            );
            crate::health::tests::write_script(&dir.join("gh"), &script, 0o755);
            std::fs::write(dir.join("state"), "OPEN\n").unwrap();
            std::fs::write(dir.join("head"), "a").unwrap();
            std::fs::write(dir.join("checks"), "").unwrap();
            Self { dir }
        }

        pub fn shell(&self) -> String {
            format!("{}{}", crate::forge::TEST_CLIS, self.dir.display())
        }

        pub fn has(&self, name: &str) -> bool {
            self.dir.join(name).exists()
        }

        pub fn write(&self, name: &str, text: &str) {
            std::fs::write(self.dir.join(name), text).unwrap();
        }

        /// One check with this conclusion, or still running if it's empty.
        pub fn check(&self, conclusion: &str) {
            let check = format!(r#"{{"name":"test","status":"","conclusion":"{conclusion}"}}"#);
            self.write("checks", &check);
        }

        pub fn touch(&self, name: &str) {
            std::fs::write(self.dir.join(name), "").unwrap();
        }

        pub fn remove(&self, name: &str) {
            let _ = std::fs::remove_file(self.dir.join(name));
        }

        pub async fn held(&self, name: &str) {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            while !self.has(&format!("held-{name}")) {
                assert!(std::time::Instant::now() < deadline, "{name} never held");
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }

        pub fn log(&self) -> String {
            std::fs::read_to_string(self.dir.join("log")).unwrap_or_default()
        }
    }

    /// A ready task whose merge oodi asked for, with `gh` as its forge CLI.
    #[cfg(unix)]
    pub(crate) fn asked_to_merge(gh: &FakeGh) -> (crate::AppState, TaskId) {
        let mgr = manager_with_shell(&gh.shell());
        let id = create(&mgr, spec()).unwrap();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Ready;
            task.outcome = Outcome::AUTO;
            task.merge_requested_at = Some(1);
            task.merge_armed = true;
            task.pr = Some(TaskPr {
                forge: crate::forge::Forge::Github,
                number: 7,
                url: "https://github.com/o/r/pull/7".into(),
                status: PrStatus::Open,
                checks: None,
                failed: Vec::new(),
                head: Some("a".into()),
                auto_merge: false,
                conflicts: false,
                base: Some("main".into()),
                checks_done: 0,
                checks_total: 0,
            });
        });
        mgr.tasks.set_workspace(id, |w| {
            w.repo_root = Some(gh.dir.to_string_lossy().into_owned());
        });
        (std::sync::Arc::new(tokio::sync::RwLock::new(mgr)), id)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn switching_to_manual_holds_off_other_merge_actions() {
        let gh = FakeGh::new();
        gh.touch("automerge");
        let (state, id) = asked_to_merge(&gh);
        let get = async || state.read().await.tasks.get(id).unwrap();
        let manual = TaskAction::SetMerge {
            merge: MergeMode::Manual,
        };
        gh.touch("hold-disable");
        let switching = tokio::spawn({
            let (state, manual) = (state.clone(), manual.clone());
            async move { act(&state, id, manual).await }
        });
        gh.held("disable").await;
        // Until the forge took it back, the task still merges by itself, as
        // it would after a restart, which forgets the claim.
        let task = get().await;
        assert_eq!(task.outcome, Outcome::AUTO);
        assert_eq!(task.merge_requested_at, Some(1));
        let saved = serde_json::to_value(&task).unwrap();
        assert_eq!(saved["outcome"]["merge"], "auto");
        assert!(saved.get("merge_in_flight").is_none());
        // Nothing else changes the merge meanwhile.
        for action in [
            manual.clone(),
            TaskAction::SetMerge {
                merge: MergeMode::Auto,
            },
            TaskAction::Merge,
            TaskAction::Cancel {
                keep_workspace: false,
            },
            TaskAction::FixChecks,
            TaskAction::CleanUp {
                keep_branch: true,
                programs: None,
            },
        ] {
            let refused = act(&state, id, action.clone()).await.unwrap_err();
            assert!(refused.contains("merge"), "{action:?}: {refused}");
        }
        assert_eq!(
            runner::merge(&state, id, Some(Outcome::AUTO)).await,
            Ok(false)
        );
        gh.remove("hold-disable");
        switching.await.unwrap().unwrap();
        let task = get().await;
        assert_eq!(task.outcome, Outcome::default());
        assert_eq!(task.merge_requested_at, None);
        assert!(!task.merge_armed && !task.merge_in_flight);
        assert!(!gh.has("automerge"));
        assert_eq!(gh.log().matches("--disable-auto").count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn switching_to_manual_keeps_auto_when_the_forge_refuses() {
        let gh = FakeGh::new();
        gh.touch("automerge");
        gh.touch("fail");
        let (state, id) = asked_to_merge(&gh);
        let manual = TaskAction::SetMerge {
            merge: MergeMode::Manual,
        };
        let refused = act(&state, id, manual.clone()).await.unwrap_err();
        assert!(refused.contains("disable failed"), "{refused}");
        let task = state.read().await.tasks.get(id).unwrap();
        assert_eq!(task.outcome, Outcome::AUTO);
        assert_eq!(task.merge_requested_at, Some(1));
        assert!(task.merge_armed && !task.merge_in_flight);
        // Retried once the forge answers.
        gh.remove("fail");
        act(&state, id, manual).await.unwrap();
        assert!(!gh.has("automerge"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn requests_saved_before_merge_armed_are_taken_back() {
        for disarming in [false, true] {
            let gh = FakeGh::new();
            gh.touch("automerge");
            let (state, id) = asked_to_merge(&gh);
            // Tasks saved before `merge_armed` load without it.
            state.read().await.tasks.update(id, |task| {
                task.merge_armed = false;
                if let Some(pr) = task.pr.as_mut() {
                    pr.auto_merge = true;
                }
            });
            if disarming {
                let task = state.read().await.tasks.placed(id).unwrap();
                runner::disarm(&state, &task).await.unwrap();
            } else {
                let manual = TaskAction::SetMerge {
                    merge: MergeMode::Manual,
                };
                act(&state, id, manual).await.unwrap();
            }
            assert!(!gh.has("automerge"), "disarming: {disarming}");
            let task = state.read().await.tasks.get(id).unwrap();
            assert_eq!(task.merge_requested_at, None);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn switching_a_merged_task_to_manual_is_refused() {
        let gh = FakeGh::new();
        std::fs::write(gh.dir.join("state"), "MERGED\n").unwrap();
        let (state, id) = asked_to_merge(&gh);
        let manual = TaskAction::SetMerge {
            merge: MergeMode::Manual,
        };
        let refused = act(&state, id, manual).await.unwrap_err();
        assert!(refused.contains("already merged"), "{refused}");
        let task = state.read().await.tasks.get(id).unwrap();
        assert_eq!(task.outcome, Outcome::AUTO);
        assert_eq!(task.merge_requested_at, Some(1));
        assert!(!task.merge_in_flight);
    }

    #[tokio::test]
    async fn fixes_checks_only_on_an_open_pull_request() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let set = async |status, checks| {
            state.read().await.tasks.update(id, |task| {
                task.phase = Phase::Ready;
                task.pr = Some(TaskPr {
                    forge: crate::forge::Forge::Github,
                    number: 7,
                    url: "u".into(),
                    status,
                    checks,
                    failed: vec![FailedCheck {
                        name: "lint".into(),
                        url: None,
                    }],
                    head: None,
                    auto_merge: false,
                    conflicts: false,
                    base: None,
                    checks_done: 0,
                    checks_total: 0,
                });
            });
        };
        set(PrStatus::Closed, Some(ChecksStatus::Failure)).await;
        assert!(act(&state, id, TaskAction::FixChecks).await.is_err());
        // Asked for while other checks still run.
        set(PrStatus::Open, Some(ChecksStatus::Pending)).await;
        state
            .read()
            .await
            .tasks
            .update(id, |task| task.merge_in_flight = true);
        assert!(act(&state, id, TaskAction::FixChecks).await.is_err());
        state
            .read()
            .await
            .tasks
            .update(id, |task| task.merge_in_flight = false);
        act(&state, id, TaskAction::FixChecks).await.unwrap();
        assert_eq!(
            state.read().await.tasks.get(id).unwrap().phase,
            Phase::Running
        );
    }

    #[test]
    fn merge_claims_are_not_sent() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let mut events = mgr.events().subscribe();
        mgr.tasks.update(id, |task| task.merge_in_flight = true);
        assert!(mgr.tasks.get(id).unwrap().merge_in_flight);
        assert!(events.try_recv().is_err());
    }

    #[tokio::test]
    async fn restarts_steps_whose_agent_was_stopped() {
        let mut mgr = manager();
        let session = mgr
            .create_session_in(None, None, None, crate::session::Runtime::Local)
            .await;
        let shell = mgr
            .sessions
            .iter()
            .find(|s| s.id == session)
            .unwrap()
            .windows[0]
            .panes[0]
            .id;
        // Beside the task window's shell. Restored after a restart, it runs
        // no shell until a tab attaches.
        let pane = mgr
            .split_pane_with(
                shell,
                "right",
                None,
                false,
                crate::pane_exit::Launch::default(),
            )
            .await
            .unwrap()
            .unwrap();
        let id = create(&mgr, spec()).unwrap();
        let other = create(&mgr, spec()).unwrap();
        for (task_id, pane_id) in [(id, pane), (other, Uuid::new_v4())] {
            mgr.tasks.update(task_id, |task| {
                task.phase = Phase::Running;
                task.implementer_pane = Some(pane_id);
                let mut step = Step::new(StepKind::Implement, None, agent());
                step.pane_id = Some(pane_id);
                step.launched = true;
                task.steps.push(step);
            });
        }
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        runner::resume_interrupted(&state).await;
        let mgr = state.read().await;
        let task = mgr.tasks.get(id).unwrap();
        let step = &task.steps[0];
        assert!(!step.launched && step.restarted && step.pane_id.is_none());
        assert_eq!(task.implementer_pane, None);
        assert!(
            mgr.find_pane(pane).is_none(),
            "the fresh shell's pane is closed"
        );
        // A closed pane is left for the runner to report.
        assert!(mgr.tasks.get(other).unwrap().steps[0].launched);
    }

    #[test]
    fn refuses_option_like_values() {
        let mgr = manager();
        let mut bad = spec();
        bad.implementer.as_mut().unwrap().model = Some("--dangerously-skip-permissions".into());
        assert!(create(&mgr, bad).is_err());
        let mut bad = spec();
        bad.repo = "repo".into();
        assert!(create(&mgr, bad.clone()).is_err());
        bad.repo = "--upload-pack=x".into();
        assert!(create(&mgr, bad).is_err());
        let mut bad = spec();
        bad.title = "  ".into();
        assert!(create(&mgr, bad).is_err());
    }

    #[tokio::test]
    async fn report_deliveries_preserve_markdown_and_count_all_bytes() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            task.outcome = Outcome::REPORT;
            task.phase = Phase::Running;
            let mut step = Step::new(StepKind::Implement, None, agent());
            step.pane_id = Some(pane);
            task.steps.push(step);
        });
        let markdown = format!("    {}\n", "x".repeat(MAX_REPORT - 5));
        let oversized = format!("{markdown}\n");
        let done = |text| report(&mgr, pane, ReportKind::Done, text, None, Some(1));
        assert!(done(&oversized).unwrap_err().contains("Shorten"));
        assert!(done("  \n").is_err());
        assert_eq!(done(&markdown), Ok(id));
        assert_eq!(
            mgr.tasks.get(id).unwrap().report_text(),
            Some(markdown.as_str())
        );

        mgr.tasks.update(id, |task| {
            task.steps
                .push(Step::new(StepKind::SelfReview, Some(0), agent()));
        });
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let mark = |text| {
            act(
                &state,
                id,
                TaskAction::MarkDone {
                    summary: Some(text),
                },
            )
        };
        assert!(mark(oversized).await.unwrap_err().contains("Shorten"));
        mark("    example\n".into()).await.unwrap();
        assert_eq!(
            state.read().await.tasks.get(id).unwrap().report_text(),
            Some("    example\n")
        );
    }

    #[test]
    fn reports_go_to_the_current_step_of_the_pane() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        assert!(report(&mgr, pane, ReportKind::Done, "x", None, None).is_err());
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            let mut step = Step::new(StepKind::Implement, None, agent());
            step.pane_id = Some(pane);
            task.steps.push(step);
        });
        // Implementers fix their own work.
        assert!(report(&mgr, pane, ReportKind::Findings, "", Some("1. bug"), None).is_err());
        assert_eq!(
            report(&mgr, pane, ReportKind::Done, "Did it", None, None),
            Ok(id)
        );
        let task = mgr.tasks.get(id).unwrap();
        assert_eq!(task.steps[0].report.as_ref().unwrap().summary, "Did it");

        mgr.tasks.update(id, |task| {
            let mut step = Step::new(StepKind::Review, Some(0), agent());
            step.pane_id = Some(pane);
            task.steps.push(step);
        });
        assert!(report(&mgr, pane, ReportKind::Findings, "", None, None).is_err());
        report(&mgr, pane, ReportKind::Findings, "", Some("1. bug"), None).unwrap();
        let report = mgr.tasks.get(id).unwrap().steps[1].report.clone().unwrap();
        assert_eq!(report.kind, ReportKind::Findings);
        assert_eq!(report.findings.as_deref(), Some("1. bug"));

        // Reviewing its own work, the implementer has no one to report findings to.
        mgr.tasks.update(id, |task| {
            let mut step = Step::new(StepKind::SelfReview, Some(0), agent());
            step.pane_id = Some(pane);
            task.steps.push(step);
        });
        assert!(super::report(&mgr, pane, ReportKind::Findings, "", Some("1. bug"), None).is_err());
        // A report meant for an earlier step in the same pane isn't this one's.
        let late = super::report(&mgr, pane, ReportKind::Done, "Late", None, Some(2)).unwrap_err();
        assert!(late.contains("report with --step 3") && !late.contains("stop"));
        super::report(&mgr, pane, ReportKind::Done, "Fixed it", None, Some(3)).unwrap();
        // The runner goes by the first report.
        assert!(super::report(&mgr, pane, ReportKind::Done, "Again", None, Some(3)).is_err());
        let summary = |id| mgr.tasks.get(id).unwrap().steps[2].report.clone().unwrap();
        assert_eq!(summary(id).summary, "Fixed it");
    }

    #[tokio::test]
    async fn late_reports_dont_replace_the_users() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            let mut step = Step::new(StepKind::Review, Some(0), agent());
            step.pane_id = Some(pane);
            task.steps.push(step);
        });
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let done = TaskAction::MarkDone {
            summary: Some("Looks fine".into()),
        };
        act(&state, id, done).await.unwrap();
        let mgr = state.read().await;
        let late = report(
            &mgr,
            pane,
            ReportKind::Findings,
            "",
            Some("1. bug"),
            Some(1),
        );
        assert!(late.unwrap_err().contains("already ended"));
        let report = mgr.tasks.get(id).unwrap().steps[0].report.clone().unwrap();
        assert!(report.by_user && report.summary == "Looks fine");
        // Before what's wrong with the report, which the agent would fix.
        let late = super::report(&mgr, pane, ReportKind::Done, "", None, Some(1));
        assert!(late.unwrap_err().contains("already ended"));
    }

    #[tokio::test]
    async fn marking_done_keeps_the_agents_report() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        let pane = Uuid::new_v4();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            let mut step = Step::new(StepKind::Review, Some(0), agent());
            step.pane_id = Some(pane);
            task.steps.push(step);
        });
        report(&mgr, pane, ReportKind::Findings, "", Some("1. bug"), None).unwrap();
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let done = TaskAction::MarkDone { summary: None };
        assert!(act(&state, id, done).await.is_err());
        let task = state.read().await.tasks.get(id).unwrap();
        assert!(task.steps[0].report.as_ref().unwrap().findings.is_some());
    }

    #[test]
    fn saves_and_loads_tasks() {
        let dir = crate::epics::Scratch::new();
        let path = dir.join("tasks.json");
        let mgr = manager();
        mgr.tasks.load(path.clone());
        create(&mgr, spec()).unwrap();
        let other = manager();
        other.tasks.load(path);
        assert_eq!(other.tasks.list().len(), 1);
        assert_eq!(create(&other, spec()).unwrap(), 2);
    }

    pub(crate) fn loaded_from(dir: &std::path::Path) -> crate::session::manager::SessionManager {
        let mgr = manager();
        mgr.tasks.load(dir.join("tasks.json"));
        mgr
    }

    /// Capture launch commands in a PTY without executing them.
    #[cfg(unix)]
    pub(crate) fn capturing_launches(
        dir: &std::path::Path,
    ) -> crate::session::manager::SessionManager {
        let mgr = manager_with_shell("/bin/cat");
        mgr.tasks.load(dir.join("tasks.json"));
        mgr
    }

    #[test]
    fn setup_retries_the_pair_after_a_failed_save() {
        let dir = crate::epics::Scratch::new();
        let mgr = loaded_from(dir.path());
        let id = create(&mgr, spec()).unwrap();
        let lock = crate::database::block(dir.path());
        assert_eq!(mgr.tasks.own_workspace(id), Ok(1));
        assert_eq!(mgr.tasks.get(id).unwrap().workspace, Some(1));
        drop(lock);
        let before = loaded_from(dir.path());
        assert!(before.workspaces.list().is_empty());
        assert_eq!(before.tasks.get(id).unwrap().workspace, None);
        mgr.save_pending().unwrap();
        let again = loaded_from(dir.path());
        assert_eq!(again.tasks.get(id).unwrap().workspace, Some(1));
        assert_eq!(again.workspaces.list().len(), 1);
    }

    #[test]
    fn deleting_removes_the_workspace_in_the_same_commit() {
        let dir = crate::epics::Scratch::new();
        let mgr = loaded_from(&dir);
        let id = create(&mgr, spec()).unwrap();
        let kept = create(&mgr, spec()).unwrap();
        mgr.tasks.own_workspace(id).unwrap();
        mgr.tasks.own_workspace(kept).unwrap();
        mgr.tasks.update(id, |t| t.phase = Phase::Canceled);
        let lock = crate::database::block(&dir);
        assert!(mgr.tasks.remove(id).is_err());
        assert!(mgr.tasks.get(id).is_some());
        assert_eq!(mgr.workspaces.list().len(), 2);
        drop(lock);
        mgr.tasks.remove(id).unwrap();
        let again = loaded_from(&dir);
        let left: Vec<_> = again.workspaces.list().iter().map(|w| w.owner).collect();
        assert_eq!(left, [Some(Owner::Task(kept))]);
        assert_eq!(create(&again, spec()).unwrap(), 3);
        assert_eq!(again.tasks.own_workspace(3), Ok(3));
    }

    #[test]
    fn never_reuses_a_workspace_id_a_task_names() {
        let dir = crate::epics::Scratch::new();
        let mgr = manager();
        let first = create(&mgr, spec()).unwrap();
        assert_eq!(mgr.tasks.own_workspace(first), Ok(1));
        std::fs::write(
            dir.join(FILE_NAME),
            serde_json::to_vec(&mgr.tasks.inner.lock().unwrap().saved).unwrap(),
        )
        .unwrap();
        let again = loaded_from(&dir);
        let second = create(&again, spec()).unwrap();
        assert_eq!(again.tasks.own_workspace(second), Ok(2));
        assert_eq!(again.tasks.placed(first).unwrap().workspace, None);
    }

    #[test]
    fn never_reuses_the_workspace_id_of_a_drafts_planner() {
        let dir = crate::epics::Scratch::new();
        let mgr = manager();
        let draft = create_draft(&mgr, TaskRequest::Explicit(spec())).unwrap();
        mgr.tasks.update(draft, |t| {
            t.planner_draft = Some(PlannerDraft {
                workspace: 7,
                user_edited: false,
            });
        });
        std::fs::write(
            dir.join(FILE_NAME),
            serde_json::to_vec(&mgr.tasks.inner.lock().unwrap().saved).unwrap(),
        )
        .unwrap();
        let again = loaded_from(&dir);
        let next = create(&again, spec()).unwrap();
        assert_eq!(again.tasks.own_workspace(next), Ok(8));
    }

    #[tokio::test]
    async fn cleaning_up_a_task_without_a_workspace_is_recorded() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        mgr.tasks.update(id, |t| t.phase = Phase::Canceled);
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let clean_up = TaskAction::CleanUp {
            keep_branch: false,
            programs: None,
        };
        act(&state, id, clean_up.clone()).await.unwrap();
        let task = state.read().await.tasks.placed(id).unwrap();
        assert!(task.cleaned_up());
        assert_eq!(task.workspace.unwrap().owner, Some(Owner::Task(id)));
        let again = act(&state, id, clean_up).await.unwrap_err();
        assert!(again.contains("Already cleaned up"), "{again}");
    }

    fn reviewer(cli: AgentCli) -> ReviewStage {
        ReviewStage {
            reviewer: Some(AgentSpec {
                cli,
                model: None,
                effort: None,
            }),
            fixer: Fixer::Reviewer,
        }
    }

    #[tokio::test]
    async fn adding_opencode_reviews_checks_the_running_tasks_interface() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            task.interface = Interface::Tui;
        });
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let mut stage = reviewer(AgentCli::Opencode);
        stage.reviewer.as_mut().unwrap().effort = Some("high".into());
        let add = || TaskAction::AddStages {
            stages: vec![stage.clone()],
        };
        assert!(act(&state, id, add()).await.unwrap_err().contains("effort"));
        state
            .read()
            .await
            .tasks
            .update(id, |task| task.interface = Interface::Chat);
        act(&state, id, add()).await.unwrap();
    }

    #[tokio::test]
    async fn stages_change_only_where_they_have_not_started() {
        let dir = crate::epics::Scratch::new();
        let path = dir.join("tasks.json");
        let mgr = manager();
        mgr.tasks.load(path.clone());
        let id = create(&mgr, spec()).unwrap();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Running;
            let mut review = Step::new(StepKind::Review, Some(0), agent());
            review.launched = true;
            task.steps = vec![Step::new(StepKind::Implement, None, agent()), review];
        });
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let stages = async || state.read().await.tasks.get(id).unwrap().stages;
        let add = |clis: &[AgentCli]| TaskAction::AddStages {
            stages: clis.iter().map(|&cli| reviewer(cli)).collect(),
        };

        act(&state, id, add(&[AgentCli::Codex, AgentCli::Agy]))
            .await
            .unwrap();
        let clis = |stages: Vec<ReviewStage>| {
            stages
                .iter()
                .map(|s| s.reviewer.as_ref().unwrap().cli)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            clis(stages().await),
            [AgentCli::Claude, AgentCli::Codex, AgentCli::Agy]
        );
        // Checked as on creation.
        let mut bad = reviewer(AgentCli::Codex);
        bad.reviewer.as_mut().unwrap().model = Some("-x".into());
        let refused = act(&state, id, TaskAction::AddStages { stages: vec![bad] }).await;
        assert!(refused.unwrap_err().contains("Invalid model"));
        let many = act(&state, id, add(&[AgentCli::Codex; MAX_STAGES])).await;
        assert!(many.unwrap_err().contains("At most"));
        assert!(act(&state, id, add(&[])).await.is_err());

        // The stage underway stays; one that hasn't started goes.
        let remove = |index| TaskAction::RemoveStage {
            index,
            expected_stages: None,
        };
        let started = act(&state, id, remove(0)).await.unwrap_err();
        assert!(started.contains("already started"), "{started}");
        assert!(act(&state, id, remove(3)).await.is_err());
        assert_eq!(
            act(&state, id, remove(usize::MAX)).await.unwrap_err(),
            "Review stage is out of range"
        );
        let previous = stages().await;
        act(&state, id, remove(1)).await.unwrap();
        let stale = TaskAction::RemoveStage {
            index: 1,
            expected_stages: Some(previous),
        };
        assert!(act(&state, id, stale)
            .await
            .unwrap_err()
            .contains("stages changed"));
        assert_eq!(clis(stages().await), [AgentCli::Claude, AgentCli::Agy]);

        // Kept across restarts.
        let other = manager();
        other.tasks.load(path);
        assert_eq!(
            clis(other.tasks.get(id).unwrap().stages),
            [AgentCli::Claude, AgentCli::Agy]
        );

        // Not while merging, nor once merged or finished.
        let set = async |f: fn(&mut Task)| {
            state.read().await.tasks.update(id, f);
        };
        set(|t| t.merge_in_flight = true).await;
        assert!(act(&state, id, remove(1)).await.is_err());
        set(|t| t.merge_in_flight = false).await;
        for phase in [Phase::Merged, Phase::Done, Phase::Canceled] {
            state.read().await.tasks.update(id, |t| t.phase = phase);
            let refused = act(&state, id, add(&[AgentCli::Codex])).await.unwrap_err();
            assert!(refused.contains("finished"), "{refused}");
            assert!(act(&state, id, remove(1)).await.is_err());
        }
        assert_eq!(stages().await.len(), 2);
    }

    #[tokio::test]
    async fn a_stage_added_to_a_ready_task_reviews_it_again() {
        let mgr = manager();
        let id = create(&mgr, spec()).unwrap();
        mgr.tasks.update(id, |task| {
            task.phase = Phase::Ready;
            let mut implement = Step::new(StepKind::Implement, None, agent());
            implement.ended_at = Some(1);
            let mut review = Step::new(StepKind::Review, Some(0), agent());
            review.ended_at = Some(2);
            task.steps = vec![implement, review];
            task.merge_requested_at = Some(3);
            task.attention = Some(Attention {
                reason: AttentionReason::ChecksFailed,
                message: None,
                pane_id: None,
                since: 0,
            });
        });
        let state: crate::AppState = std::sync::Arc::new(tokio::sync::RwLock::new(mgr));
        let stage = ReviewStage {
            reviewer: None,
            fixer: Fixer::Reviewer,
        };
        let action = TaskAction::AddStages {
            stages: vec![stage],
        };
        act(&state, id, action).await.unwrap();
        let task = state.read().await.tasks.get(id).unwrap();
        assert_eq!(task.phase, Phase::Running);
        assert_eq!(task.merge_requested_at, None);
        assert!(task.attention.is_none());
        let step = task.current_step().unwrap();
        assert_eq!((step.kind, step.stage), (StepKind::SelfReview, Some(1)));
        assert_eq!(task.stages[1].fixer, Fixer::Implementer);
        // It has started, so it stays.
        let refused = act(
            &state,
            id,
            TaskAction::RemoveStage {
                index: 1,
                expected_stages: None,
            },
        )
        .await;
        assert!(refused.unwrap_err().contains("already started"));
    }

    fn after(task: TaskId, on_cancel: OnCancel) -> Dependency {
        Dependency { task, on_cancel }
    }

    fn explicit() -> TaskRequest {
        TaskRequest::Explicit(spec())
    }

    async fn phase(state: &AppState, id: TaskId) -> Phase {
        state.read().await.tasks.get(id).unwrap().phase
    }

    #[tokio::test]
    async fn dependencies_block_a_start_until_merged() {
        let mgr = manager();
        let first = submit(&mgr, explicit(), &[], true).unwrap();
        let second = submit(&mgr, explicit(), &[after(first, OnCancel::Cancel)], true).unwrap();
        let refused = submit(&mgr, explicit(), &[after(99, OnCancel::Cancel)], true);
        assert!(refused.unwrap_err().contains("T99"));
        let state: AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        let set = |deps: Vec<Dependency>| TaskAction::SetDependencies { dependencies: deps };
        // Bob's, whoever edits or starts it.
        let (ada, bob) = (uuid::Uuid::new_v4(), Some(uuid::Uuid::new_v4()));
        state.read().await.tasks.update(second, |t| t.owner = bob);

        // Cycles and self-dependencies are refused.
        let cycle = act(&state, first, set(vec![after(second, OnCancel::Cancel)]))
            .await
            .unwrap_err();
        assert!(cycle.ends_with("T1 → T2 → T1"), "{cycle}");
        assert!(
            act(&state, first, set(vec![after(first, OnCancel::Cancel)]))
                .await
                .is_err()
        );

        // Started, it waits for the draft.
        act(
            &state,
            second,
            TaskAction::Start {
                request: None,
                epic: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(phase(&state, second).await, Phase::Blocked);
        assert!(!state.read().await.tasks.settle_dependencies());
        let blocked = state.read().await.tasks.get(second).unwrap();
        assert_eq!(blocked.request, Some(explicit()));
        for action in [
            TaskAction::SetMerge {
                merge: MergeMode::Auto,
            },
            TaskAction::AddStages { stages: Vec::new() },
            TaskAction::UpdateDraft {
                request: Box::new(explicit()),
                epic: None,
            },
            TaskAction::Duplicate,
        ] {
            assert!(act(&state, second, action).await.is_err());
        }
        act(&state, second, TaskAction::BackToDraft).await.unwrap();
        let draft = state.read().await.tasks.get(second).unwrap();
        assert_eq!(draft.phase, Phase::Draft);
        assert_eq!(draft.request, Some(explicit()));
        assert_eq!(draft.blocked, None);
        // Amending a draft keeps its dependencies and owner.
        let as_ada = |action| crate::team::acting(Some(ada), act(&state, second, action));
        as_ada(TaskAction::UpdateDraft {
            request: Box::new(explicit()),
            epic: None,
        })
        .await
        .unwrap();
        let draft = state.read().await.tasks.get(second).unwrap();
        assert_eq!(draft.dependencies, [after(first, OnCancel::Cancel)]);
        assert_eq!(draft.owner, bob);
        as_ada(TaskAction::Start {
            request: Some(Box::new(explicit())),
            epic: None,
        })
        .await
        .unwrap();
        assert_eq!(state.read().await.tasks.get(second).unwrap().owner, bob);

        // Merged, it starts.
        state.read().await.tasks.update(first, |task| {
            task.phase = Phase::Merged;
        });
        assert!(state.read().await.tasks.settle_dependencies());
        let started = state.read().await.tasks.get(second).unwrap();
        assert_eq!(started.phase, Phase::Setup);
        assert_eq!(started.request, None);
        // Its dependencies are fixed from now on.
        assert!(act(&state, second, set(Vec::new())).await.is_err());
        assert!(act(&state, second, TaskAction::BackToDraft).await.is_err());
    }

    #[test]
    fn a_gone_owners_task_is_cleaned_up_as_whoever_asks() {
        let (owner, admin) = (Some(uuid::Uuid::new_v4()), Some(uuid::Uuid::new_v4()));
        let cancel = TaskAction::Cancel {
            keep_workspace: false,
        };
        let clean_up = TaskAction::CleanUp {
            keep_branch: false,
            programs: None,
        };
        for action in [&cancel, &clean_up] {
            assert_eq!(acts_as(action, owner, true, admin), owner);
            assert_eq!(acts_as(action, owner, false, admin), admin);
        }
        // Anything else still runs as the owner, and fails.
        assert_eq!(acts_as(&TaskAction::Retry, owner, false, admin), owner);
        assert_eq!(acts_as(&TaskAction::Merge, owner, false, admin), owner);
    }

    #[tokio::test]
    async fn removing_the_last_unmet_dependency_unblocks() {
        let mgr = manager();
        let first = submit(&mgr, explicit(), &[], true).unwrap();
        let second = submit(&mgr, explicit(), &[after(first, OnCancel::Cancel)], false).unwrap();
        let state: AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        assert_eq!(phase(&state, second).await, Phase::Blocked);
        let none = TaskAction::SetDependencies {
            dependencies: Vec::new(),
        };
        act(&state, second, none).await.unwrap();
        assert_eq!(phase(&state, second).await, Phase::Blocked);
        assert!(state.read().await.tasks.settle_dependencies());
        assert_eq!(phase(&state, second).await, Phase::Setup);
        // The timeline still names what it waited for.
        let blocked = state
            .read()
            .await
            .tasks
            .get(second)
            .unwrap()
            .blocked
            .unwrap();
        assert_eq!(blocked.after, [first]);
        assert!(blocked.until.is_some());
    }

    #[tokio::test]
    async fn blocking_records_what_it_waited_for_until_canceled() {
        let mgr = manager();
        let first = submit(&mgr, explicit(), &[], true).unwrap();
        let second = submit(&mgr, explicit(), &[], true).unwrap();
        let third = submit(&mgr, explicit(), &[after(first, OnCancel::Cancel)], false).unwrap();
        let fourth = submit(&mgr, explicit(), &[], false).unwrap();
        let state: AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        let get = |id| {
            let state = state.clone();
            async move { state.read().await.tasks.get(id).unwrap() }
        };
        // Never blocked.
        assert_eq!(get(fourth).await.blocked, None);
        // Links added while blocked count too.
        let set = TaskAction::SetDependencies {
            dependencies: vec![after(second, OnCancel::Cancel)],
        };
        act(&state, third, set).await.unwrap();
        let blocked = get(third).await.blocked.unwrap();
        assert_eq!(blocked.after, [first, second]);
        assert_eq!(blocked.until, None);
        // Canceled while blocked: it never unblocked.
        act(
            &state,
            third,
            TaskAction::Cancel {
                keep_workspace: false,
            },
        )
        .await
        .unwrap();
        let task = get(third).await;
        assert_eq!(task.phase, Phase::Canceled);
        assert!(task.finished_at.is_some());
        assert_eq!(task.blocked.unwrap().until, None);
    }

    #[tokio::test]
    async fn cancels_propagate_and_drafts_show_them() {
        let mgr = manager();
        let first = submit(&mgr, explicit(), &[], false).unwrap();
        let second = submit(&mgr, explicit(), &[after(first, OnCancel::Cancel)], false).unwrap();
        let third = submit(&mgr, explicit(), &[after(second, OnCancel::Cancel)], false).unwrap();
        let fourth = submit(&mgr, explicit(), &[after(second, OnCancel::Unblock)], false).unwrap();
        let draft = submit(&mgr, explicit(), &[after(first, OnCancel::Cancel)], true).unwrap();
        let state: AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        assert_eq!(phase(&state, first).await, Phase::Setup);
        // A blocked task can be canceled; this one is the first's.
        act(
            &state,
            first,
            TaskAction::Cancel {
                keep_workspace: false,
            },
        )
        .await
        .unwrap();
        assert!(state.read().await.tasks.settle_dependencies());
        let tasks = state.read().await.tasks.list();
        let get = |id: TaskId| tasks.iter().find(|t| t.id == id).unwrap();
        assert_eq!(get(second).phase, Phase::Canceled);
        assert_eq!(get(third).phase, Phase::Canceled);
        assert_eq!(
            get(third).cancel_reason.as_deref(),
            Some("Canceled because T2 was canceled")
        );
        assert_eq!(get(fourth).phase, Phase::Setup);
        assert_eq!(get(draft).phase, Phase::Draft);
        let refused = act(
            &state,
            draft,
            TaskAction::Start {
                request: None,
                epic: None,
            },
        )
        .await
        .unwrap_err();
        assert!(refused.starts_with("T1 was canceled"), "{refused}");
        // Nor can such a link be added.
        let set = |on_cancel| TaskAction::SetDependencies {
            dependencies: vec![after(first, OnCancel::Cancel), after(second, on_cancel)],
        };
        assert!(act(&state, draft, set(OnCancel::Cancel)).await.is_err());
        act(&state, draft, set(OnCancel::Unblock)).await.unwrap();
        let unblocked = TaskAction::SetDependencies {
            dependencies: vec![after(first, OnCancel::Unblock)],
        };
        act(&state, draft, unblocked).await.unwrap();
        act(
            &state,
            draft,
            TaskAction::Start {
                request: None,
                epic: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(phase(&state, draft).await, Phase::Setup);
    }

    #[tokio::test]
    async fn deleting_a_draft_cancels_whats_waiting_for_it() {
        let mgr = manager();
        let draft = submit(&mgr, explicit(), &[], true).unwrap();
        let canceled = submit(&mgr, explicit(), &[after(draft, OnCancel::Cancel)], false).unwrap();
        let started = submit(&mgr, explicit(), &[after(draft, OnCancel::Unblock)], false).unwrap();
        let state: AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        act(&state, draft, TaskAction::Delete).await.unwrap();
        assert!(state.read().await.tasks.settle_dependencies());
        let task = state.read().await.tasks.get(canceled).unwrap();
        assert_eq!(task.phase, Phase::Canceled);
        assert_eq!(
            task.cancel_reason.as_deref(),
            Some("Canceled because T1 was deleted")
        );
        assert_eq!(phase(&state, started).await, Phase::Setup);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_edits_cannot_form_a_cycle() {
        let mgr = manager();
        let ids: Vec<TaskId> = (0..2)
            .map(|_| submit(&mgr, explicit(), &[], true).unwrap())
            .collect();
        let state: AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        for _ in 0..50 {
            let edit = |id: TaskId, other: TaskId| {
                let state = state.clone();
                tokio::spawn(async move {
                    let deps = vec![after(other, OnCancel::Cancel)];
                    act(
                        &state,
                        id,
                        TaskAction::SetDependencies { dependencies: deps },
                    )
                    .await
                })
            };
            let (a, b) = tokio::join!(edit(ids[0], ids[1]), edit(ids[1], ids[0]));
            assert!(a.unwrap().is_ok() != b.unwrap().is_ok());
            for id in &ids {
                let clear = TaskAction::SetDependencies {
                    dependencies: Vec::new(),
                };
                act(&state, *id, clear).await.unwrap();
            }
        }
    }

    #[tokio::test]
    async fn duplicates_run_as_their_original_did() {
        let mgr = manager();
        let canceled = submit(&mgr, explicit(), &[], false).unwrap();
        let merged = submit(&mgr, explicit(), &[], false).unwrap();
        let original = submit(
            &mgr,
            explicit(),
            &[
                after(merged, OnCancel::Cancel),
                after(canceled, OnCancel::Unblock),
            ],
            false,
        )
        .unwrap();
        let state: AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        assert!(act(&state, original, TaskAction::Duplicate).await.is_err());
        act(
            &state,
            canceled,
            TaskAction::Cancel {
                keep_workspace: false,
            },
        )
        .await
        .unwrap();
        state.read().await.tasks.update(merged, |t| {
            t.phase = Phase::Merged;
        });
        state.read().await.tasks.settle_dependencies();
        let stage = ReviewStage {
            reviewer: None,
            fixer: Fixer::Implementer,
        };
        let root = std::env::temp_dir().join("repo-root").display().to_string();
        state
            .read()
            .await
            .tasks
            .set_workspace(original, |w| w.repo_root = Some(root.clone()));
        state.read().await.tasks.update(original, |t| {
            t.requested_base = Some("develop".into());
            t.stages.push(stage.clone());
            t.interface = Interface::Tui;
            t.phase = Phase::Canceled;
        });
        let copy = act(&state, original, TaskAction::Duplicate)
            .await
            .unwrap()
            .unwrap();
        let copy = state.read().await.tasks.get(copy).unwrap();
        assert_eq!(copy.phase, Phase::Draft);
        assert_eq!(copy.title, "Fix it");
        let Some(TaskRequest::Explicit(spec)) = copy.request else {
            panic!("not spelled out");
        };
        assert_eq!(spec.repo, root);
        assert_eq!(spec.base.as_deref(), Some("develop"));
        assert_eq!(spec.stages.last(), Some(&stage));
        assert_eq!(spec.interface, Some(Interface::Tui));
        assert!(spec.permissions.is_some());
        assert_eq!(
            copy.dependencies,
            [
                after(merged, OnCancel::Cancel),
                after(canceled, OnCancel::Unblock)
            ]
        );
        // But for links that would cancel it.
        state.read().await.tasks.update(original, |t| {
            t.dependencies = vec![after(canceled, OnCancel::Cancel)];
        });
        let copy = act(&state, original, TaskAction::Duplicate)
            .await
            .unwrap()
            .unwrap();
        assert!(state
            .read()
            .await
            .tasks
            .get(copy)
            .unwrap()
            .dependencies
            .is_empty());
    }

    #[test]
    fn trims_on_a_char_boundary() {
        assert_eq!(trimmed("ééé", 3), "é…");
        assert_eq!(trimmed(" ab ", 3), "ab");
    }
}
