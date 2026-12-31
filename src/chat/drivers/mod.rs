//! One driver per agent protocol, each a state machine from the agent's
//! output lines (and the server's commands) to `ChatEvent`s and the lines to
//! write back. Recorded sessions test their protocol handling.

pub mod acp;
pub mod claude;
pub mod codex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::event::{
    AgentCli, ChatEvent, ContextUsage, HostCommand, Question, QuestionOption, ToolKind,
};

/// Claude and Grok both key answers by question text.
fn ask_user_questions(input: &Value) -> Vec<Question> {
    input["questions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|q| Question {
            id: q["question"].as_str().unwrap_or_default().into(),
            header: q["header"].as_str().map(str::to_owned),
            question: q["question"].as_str().unwrap_or_default().into(),
            options: q["options"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|o| QuestionOption {
                    label: o["label"].as_str().unwrap_or_default().into(),
                    description: o["description"].as_str().map(str::to_owned),
                })
                .collect(),
            multi_select: q["multiSelect"] == true,
        })
        .collect()
}

/// How freely the agent may act, mapped onto each protocol.
#[derive(
    Serialize,
    Deserialize,
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    Default,
    clap::ValueEnum,
    schemars::JsonSchema,
)]
#[serde(rename_all = "kebab-case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Permissions {
    /// Ask before edits and commands.
    Ask,
    /// Edit files without asking; ask before commands.
    AcceptEdits,
    /// The agent decides what needs approval, as its auto mode does.
    #[default]
    Auto,
    /// Never ask.
    Bypass,
}

#[derive(Clone, Debug)]
pub struct Options {
    pub model: Option<String>,
    pub effort: Option<String>,
    /// The agent's session to resume.
    pub resume: Option<String>,
    pub cwd: String,
    pub permissions: Permissions,
    /// `[chat] *-args`.
    pub extra_args: Vec<String>,
    /// Ask the agent for `PromptSuggestion`s, where it can make them.
    pub prompt_suggestions: bool,
    /// Directories outside `cwd` the agent may work in too.
    pub add_dirs: Vec<String>,
    /// The task step the chat runs now, whose report needs no approval.
    pub task_step: TaskStep,
}

/// What the host knows of its chat's task step.
#[derive(Clone, Debug, Default)]
pub struct TaskStep {
    known: Known,
    /// Approvals asked for while the server had yet to name the step. Only
    /// these may turn out to be its report.
    early: Vec<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Known {
    /// The server hasn't named one since the launch.
    #[default]
    Launching,
    /// The step by its number, if any.
    Step(Option<usize>),
    /// The link dropped, and the step may have ended since.
    Dropped(Option<usize>),
}

impl TaskStep {
    /// The user is asked for approval of `request`.
    fn asked(&mut self, request: &str) {
        if !matches!(self.known, Known::Step(_)) {
            self.early.push(request.into());
        }
    }

    /// The server named the step. Returns the requests that may be its
    /// report: early ones, unless it changed while the link was down.
    fn name(&mut self, step: Option<usize>) -> Vec<String> {
        let early = std::mem::take(&mut self.early);
        let was = std::mem::replace(&mut self.known, Known::Step(step));
        match was {
            Known::Launching => early,
            Known::Dropped(was) if was == step => early,
            _ => Vec::new(),
        }
    }

    fn drop_link(&mut self) {
        if let Known::Step(step) = self.known {
            self.known = Known::Dropped(step);
        }
    }
}

impl Options {
    /// Whether `command` is the running task step's own report.
    fn reports_step(&self, command: &str) -> bool {
        matches!(self.task_step.known, Known::Step(Some(step))
            if super::report_command::reports(command, step))
    }
}

impl Default for Options {
    fn default() -> Self {
        Self {
            model: None,
            effort: None,
            resume: None,
            cwd: String::new(),
            permissions: Permissions::default(),
            extra_args: Vec::new(),
            prompt_suggestions: true,
            add_dirs: Vec::new(),
            task_step: TaskStep::default(),
        }
    }
}

/// What a driver wants done.
#[derive(Default, Debug)]
pub struct Out {
    pub events: Vec<ChatEvent>,
    /// JSON lines for the agent's stdin.
    pub writes: Vec<Value>,
}

impl Out {
    pub fn event(&mut self, event: ChatEvent) {
        self.events.push(event);
    }

    pub fn write(&mut self, line: Value) {
        self.writes.push(line);
    }
}

/// Whether the agent takes prompts yet.
#[derive(Debug, PartialEq)]
pub enum Startup {
    Starting,
    Ready,
    Failed(StartError),
}

/// Why the agent's session didn't open.
#[derive(Clone, Debug, PartialEq)]
pub struct StartError {
    pub message: String,
    /// It refused the model asked for, so a retry uses its default.
    pub model: bool,
}

impl From<String> for StartError {
    fn from(message: String) -> Self {
        Self {
            message,
            model: false,
        }
    }
}

pub trait Driver: Send {
    /// The agent's arguments after its program.
    fn args(&self) -> Vec<String>;
    /// What to write once the agent runs.
    fn start(&mut self, out: &mut Out);
    fn receive(&mut self, message: Value, out: &mut Out);
    /// Until this is ready, the host keeps prompts back.
    fn startup(&self) -> Startup;
    fn host_command(
        &mut self,
        command: HostCommand,
        automated: bool,
        out: &mut Out,
    ) -> Result<(), String>;
    fn command(&mut self, command: HostCommand, out: &mut Out) -> Result<(), String> {
        self.host_command(command, false, out)
    }
    /// The server named the task step the chat runs. Its report may already
    /// wait for approval, as an agent can be quicker than the server's word.
    fn set_task_step(&mut self, step: Option<usize>, out: &mut Out);
    /// The link to the server dropped: reports ask until it names the step.
    fn drop_task_step(&mut self);
    fn running(&self) -> bool;
    /// When the driver wants `wake` called, if ever.
    fn deadline(&self) -> Option<std::time::Instant> {
        None
    }
    /// The deadline passed.
    fn wake(&mut self, _out: &mut Out) {}
    fn session_id(&self) -> Option<String>;
}

pub fn driver(agent: AgentCli, options: Options) -> Box<dyn Driver> {
    match agent {
        AgentCli::Claude => Box::new(claude::Claude::new(options)),
        AgentCli::Codex => Box::new(codex::Codex::new(options)),
        AgentCli::Agy => Box::new(acp::Acp::new(acp::Flavor::Agy, options)),
        AgentCli::Opencode => Box::new(acp::Acp::new(acp::Flavor::Opencode, options)),
        AgentCli::Copilot => Box::new(acp::Acp::new(acp::Flavor::Copilot, options)),
        AgentCli::Grok => Box::new(acp::Acp::new(acp::Flavor::Grok, options)),
    }
}

/// The permissions a chat's mode stands for, to resume it in that mode.
pub fn permissions_of(agent: AgentCli, mode: &str) -> Option<Permissions> {
    match agent {
        AgentCli::Claude => claude::permissions_of(mode),
        AgentCli::Codex => codex::permissions_of(mode),
        // agy shows `default` for Bypass too, which is a flag.
        AgentCli::Agy => None,
        // Grok and OpenCode set approvals separately from session modes.
        AgentCli::Grok | AgentCli::Opencode | AgentCli::Copilot => None,
    }
}

/// The chat mode for approval mode `permissions`, for agents whose chats
/// report their mode and switch it (see `permissions_of`).
pub fn mode_id(agent: AgentCli, permissions: Permissions) -> Option<&'static str> {
    match agent {
        AgentCli::Claude => Some(claude::mode_for(permissions)),
        AgentCli::Codex => Some(codex::mode_id(permissions)),
        AgentCli::Agy | AgentCli::Grok | AgentCli::Opencode | AgentCli::Copilot => None,
    }
}

/// The agent's TUI command line resuming `session`.
pub fn tui_resume_args(agent: AgentCli, session: &str) -> Vec<String> {
    match agent {
        AgentCli::Claude => vec!["--resume".into(), session.into()],
        AgentCli::Codex => vec!["resume".into(), session.into()],
        AgentCli::Agy => vec!["--conversation".into(), session.into()],
        AgentCli::Opencode => vec!["--session".into(), session.into()],
        AgentCli::Grok | AgentCli::Copilot => vec!["--resume".into(), session.into()],
    }
}

/// The oldest version whose protocol oodi was checked against.
pub fn min_version(agent: AgentCli) -> [u64; 3] {
    match agent {
        AgentCli::Claude => [2, 1, 336],
        AgentCli::Codex => [0, 173, 0],
        AgentCli::Agy => [1, 5, 24],
        AgentCli::Opencode => [1, 19, 6],
        AgentCli::Copilot => [1, 0, 125],
        AgentCli::Grok => [2, 0, 9],
    }
}

/// The oldest version chats support, if `version` is older.
pub fn needs_newer(agent: AgentCli, version: &str) -> Option<String> {
    let min = min_version(agent);
    (!crate::agent_limits::version_at_least(version, min))
        .then(|| min.map(|n| n.to_string()).join("."))
}

/// Reports the context window's use if it changed since `last`. A zero
/// size is unknown.
pub(crate) fn report_context(
    last: &mut Option<ContextUsage>,
    used: u64,
    size: Option<u64>,
    out: &mut Out,
) {
    let size = size.filter(|size| *size > 0);
    let now = Some(ContextUsage { used, size });
    if *last != now {
        *last = now;
        out.event(ChatEvent::Context { used, size });
    }
}

/// A line of text from a JSON string or text blocks.
pub(crate) fn text_of(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|block| match block {
                Value::String(text) => Some(text.as_str()),
                block => block["text"].as_str(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// The first line of `text`, at most 120 characters.
pub(crate) fn headline(text: &str) -> String {
    let line = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("");
    let line = line.trim();
    if line.chars().count() > 120 {
        let cut: String = line.chars().take(119).collect();
        format!("{cut}…")
    } else {
        line.to_string()
    }
}

/// Keep the full request when the title only shows its first line.
fn permission_detail(subject: &str, reason: Option<&str>) -> Option<String> {
    if headline(subject) == subject {
        return reason.map(str::to_owned);
    }
    Some(match reason {
        Some(reason) => format!("{subject}\n\n{reason}"),
        None => subject.into(),
    })
}

pub(crate) fn kind_from(name: &str) -> ToolKind {
    match name {
        "read" => ToolKind::Read,
        "edit" | "delete" | "move" => ToolKind::Edit,
        "execute" => ToolKind::Execute,
        "search" => ToolKind::Search,
        "fetch" => ToolKind::Fetch,
        _ => ToolKind::Other,
    }
}

#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;

    /// A recorded session: lines the agent wrote (`<<`), and what the client
    /// wrote (`>>`), which tests compare with the driver's own writes.
    pub fn load(name: &str) -> Vec<(bool, Value)> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/chat")
            .join(name);
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("{}: {e}", path.display()))
            .lines()
            .filter(|line| !line.trim().is_empty() && !line.starts_with('#'))
            .map(|line| {
                let (dir, json) = line.split_at(2);
                (dir == "<<", serde_json::from_str(json.trim()).unwrap())
            })
            .collect()
    }

    /// Feeds the agent's lines to `driver`, returning all events.
    pub fn replay(driver: &mut dyn Driver, name: &str) -> Vec<ChatEvent> {
        let mut events = Vec::new();
        for (incoming, line) in load(name) {
            if incoming {
                let mut out = Out::default();
                driver.receive(line, &mut out);
                events.extend(out.events);
            }
        }
        events
    }
}
