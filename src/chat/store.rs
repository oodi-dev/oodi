//! The server's copy of each pane's chat: its events (bounded as the host's
//! are), the host's socket, browsers following it, and its file under
//! `<state dir>/chats`.

use std::collections::{HashMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc};
use uuid::Uuid;

use super::event::{
    AgentCli, Answer, ChatEvent, ContextUsage, HostCommand, SeqEvent, ServerToHost, TurnEnd,
};
use super::transcript::{request_id_of, ChatState, StartFailure, BUDGET};
use crate::session::{AgentState, AgentStatus};

/// Chat files unchanged this long are removed.
const PRUNE_AFTER: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// A file grown past this is rewritten from the transcript.
const COMPACT_BYTES: u64 = 2 * BUDGET as u64;
pub(super) const LAUNCH_TIMEOUT: Duration = Duration::from_secs(10);

/// The chat a pane shows, saved with the pane.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct PaneChat {
    pub id: Uuid,
    pub agent: AgentCli,
    /// The agent's own session, which `--resume` continues.
    #[serde(default)]
    pub session_id: Option<String>,
    /// What oodi learned about the turn a usage limit ended, so restarts
    /// keep it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub limit: Option<LimitRecord>,
}

/// A usage-limited turn's reset from the plan limits, and whether the user
/// canceled its pause.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct LimitRecord {
    /// The turn's seq.
    #[cfg_attr(test, ts(type = "number"))]
    pub seq: u64,
    /// Unix seconds, from `agent_limits`, for a turn whose agent gave none.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub resets_at: Option<u64>,
    /// Don't resume.
    #[serde(default)]
    pub dont_resume: bool,
}

/// A chat paused on a usage limit, until oodi prompts it to go on.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct ChatPause {
    /// The turn that hit the limit, which actions on the pause name.
    #[cfg_attr(test, ts(type = "number"))]
    pub seq: u64,
    /// When oodi prompts the agent to continue, in Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub resumes_at: u64,
    /// When the limit resets, in Unix seconds; unknown, oodi tries again
    /// every 30 minutes.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub resets_at: Option<u64>,
}

/// The prompt a paused chat gets once its limit resets.
pub const RESUME_PROMPT: &str = "Your usage limit has reset; continue where you left off.";
/// How long after a reset oodi resumes, as limits may lift a little late.
const RESUME_DELAY: u64 = 60;
/// How often oodi tries again when the reset is unknown.
const RETRY_AFTER: u64 = 30 * 60;
/// What a paused chat's agent status says.
pub const LIMIT_REACHED: &str = "Usage limit reached";
/// How long a due pause without a known reset waits for its first plan
/// limits lookup.
const LOOKUP_WAIT: Duration = Duration::from_secs(60);
/// How long (seconds) a due resume waits for a host that went away to come
/// back, as one does after an upgrade.
const REHOST_WAIT: u64 = 5;

/// How long after the `count`th attempt to deliver a resume (or start its
/// host) oodi tries again, unless the host changes.
fn backoff(count: u32) -> u64 {
    (60_u64 << count.min(4)).min(15 * 60)
}

/// A resume oodi tried: the prompt sent to host `conn`, or a host started
/// (`conn` none).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Attempt {
    seq: u64,
    count: u32,
    at: u64,
    next_at: u64,
    conn: Option<u64>,
}

/// A pause due to resume, as `Chats::review` found it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Due {
    pub pane: Uuid,
    pub chat: Uuid,
    pub seq: u64,
    /// A host runs the chat; else one must start first.
    pub live: bool,
    /// The user resumes it, rather than its time having come.
    pub manual: bool,
}

/// `RESUME_DELAY`, or the hidden `OODI_LIMIT_RESUME_DELAY` (seconds) for
/// tests.
pub(crate) fn resume_delay() -> u64 {
    static DELAY: std::sync::LazyLock<u64> = std::sync::LazyLock::new(|| {
        std::env::var("OODI_LIMIT_RESUME_DELAY")
            .ok()
            .and_then(|delay| delay.parse().ok())
            .unwrap_or(RESUME_DELAY)
    });
    *DELAY
}

/// How full a pane's chat's context window is, for tabs not following the
/// chat (Live agents' tiles).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PaneContext {
    pub pane_id: Uuid,
    pub chat_id: Uuid,
    pub context: ContextUsage,
}

/// A chat as a browser first sees it.
#[derive(Serialize, Clone, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct ChatSnapshot {
    #[serde(flatten)]
    pub chat: PaneChat,
    /// A host runs the agent; otherwise the chat is read-only until resumed.
    pub live: bool,
    /// Paused on a usage limit.
    pub pause: Option<ChatPause>,
    #[cfg_attr(test, ts(type = "number"))]
    pub last_seq: u64,
    pub state: ChatState,
    /// Events after `since`, when the request named the chat and its events
    /// still reach back that far; otherwise all.
    pub events: Vec<SeqEvent>,
    /// `events` continue from `since`.
    pub partial: bool,
}

/// The state a chat gives its pane's agent.
#[derive(Clone, Debug, PartialEq)]
pub struct Shown {
    pub state: AgentState,
    pub message: Option<String>,
    pub failure: Option<String>,
    /// The agent's background work, summed up.
    pub background: Option<String>,
}

impl Shown {
    pub fn of(state: &ChatState) -> Self {
        let background = super::event::background_summary(&state.background);
        Self {
            background: background.clone(),
            ..Self::without_background(state, background.is_some())
        }
    }

    fn without_background(state: &ChatState, background: bool) -> Self {
        if let Some(pending) = state.pending.first() {
            let message = match &pending.event {
                ChatEvent::Permission { title, .. } => Some(title.clone()),
                ChatEvent::Question { questions, .. } => {
                    questions.first().map(|q| q.question.clone())
                }
                _ => None,
            };
            return Self {
                state: AgentState::Blocked,
                message: message.map(|m| super::drivers::headline(&m)),
                failure: None,
                background: None,
            };
        }
        if state.running {
            return Self {
                state: AgentState::Working,
                message: None,
                failure: None,
                background: None,
            };
        }
        // The agent may resume by itself once the work ends.
        if background {
            return Self {
                state: AgentState::Waiting,
                message: None,
                failure: None,
                background: None,
            };
        }
        if let Some(failure) = &state.start_failure {
            return Self {
                state: AgentState::Done,
                message: None,
                failure: Some(failure.message.clone()),
                background: None,
            };
        }
        match &state.last_turn {
            // Paused, or dismissed: the chat says when it resumes.
            Some(turn) if turn.reason == TurnEnd::UsageLimit => Self {
                state: AgentState::Waiting,
                message: Some(LIMIT_REACHED.into()),
                failure: None,
                background: None,
            },
            Some(turn) if matches!(turn.reason, TurnEnd::Error | TurnEnd::Limit) => Self {
                state: AgentState::Done,
                message: None,
                failure: Some(
                    turn.message
                        .clone()
                        .unwrap_or_else(|| "The turn failed".into()),
                ),
                background: None,
            },
            Some(turn) if turn.reason == TurnEnd::Done => Self {
                state: AgentState::Done,
                message: None,
                failure: None,
                background: None,
            },
            _ => Self {
                state: AgentState::Idle,
                message: None,
                failure: None,
                background: None,
            },
        }
    }

    pub fn status(&self, agent: AgentCli) -> AgentStatus {
        AgentStatus {
            state: self.state.clone(),
            agent: Some(agent.program().into()),
            source: Some("chat".into()),
            message: self.message.clone(),
            background: self.background.clone(),
        }
    }
}

struct Host {
    conn: u64,
    tx: mpsc::UnboundedSender<ServerToHost>,
}

struct Chat {
    info: PaneChat,
    transcript: super::transcript::Transcript,
    host: Option<Host>,
    viewers: broadcast::Sender<Arc<str>>,
    /// Requests answered here, until the host says so.
    answered: HashSet<String>,
    /// The state last given to the pane's agent.
    shown: Option<Shown>,
    /// Changes when someone prompts the chat themselves.
    typed: u64,
    /// The context last sent to control sockets.
    sent_context: Option<ContextUsage>,
    /// The limited turn whose pause a prompt ended: one accepted from a
    /// user, or any echoed after the turn.
    prompted: Option<u64>,
    /// The plan limits lookup for a turn: its seq, when it started, and
    /// whether it ended.
    lookup: Option<(u64, Instant, bool)>,
    /// The last resume attempt.
    attempt: Option<Attempt>,
    /// The turn whose pause ends now (Resume now), host or not.
    resume_now: Option<u64>,
    /// The pane's status was given while no host ran, for the pause.
    hostless_status: bool,
    /// When (Unix seconds) the last host went away without saying bye.
    detached_at: Option<u64>,
    /// A host is starting the agent again, so its last failure is past.
    retrying: bool,
    /// The host keeps a prompt until its agent has started.
    waiting: bool,
    /// The pause last sent to browsers.
    sent_pause: Option<ChatPause>,
    saved_seq: u64,
    saved_bytes: u64,
    /// The next save rewrites the file.
    rewrite: bool,
}

impl Chat {
    fn new(info: PaneChat) -> Self {
        Self {
            info,
            transcript: super::transcript::Transcript::new(BUDGET),
            host: None,
            viewers: broadcast::channel(256).0,
            answered: HashSet::new(),
            shown: None,
            typed: 0,
            sent_context: None,
            prompted: None,
            lookup: None,
            attempt: None,
            resume_now: None,
            hostless_status: false,
            detached_at: None,
            retrying: false,
            waiting: false,
            sent_pause: None,
            saved_seq: 0,
            saved_bytes: 0,
            rewrite: true,
        }
    }

    /// Why the agent couldn't start, unless one is starting.
    fn start_failure(&self) -> Option<&StartFailure> {
        self.transcript
            .state()
            .start_failure
            .as_ref()
            .filter(|_| !self.retrying)
    }

    /// Why nothing can be sent to the agent.
    fn not_running(&self) -> String {
        match self.start_failure() {
            Some(failure) => format!("the chat's agent couldn't start: {}", failure.message),
            None => "the chat's agent isn't running; resume it first".into(),
        }
    }

    /// The turn that ended on a usage limit, if no other runs since.
    fn limited_turn(&self) -> Option<&super::transcript::LastTurn> {
        let state = self.transcript.state();
        state
            .last_turn
            .as_ref()
            .filter(|turn| !state.running && turn.reason == TurnEnd::UsageLimit)
    }

    /// The usage-limit pause, unless off, canceled, or ended by a prompt.
    fn pause(&self, enabled: bool) -> Option<ChatPause> {
        let turn = self.limited_turn().filter(|_| enabled)?;
        let record = self.info.limit.filter(|record| record.seq == turn.seq);
        if record.is_some_and(|record| record.dont_resume) || self.prompted == Some(turn.seq) {
            return None;
        }
        // A reset that had passed when the turn ended is stale: resuming
        // at once would hit the limit again and again.
        let ended = turn.at / 1000;
        let fresh = |at: &u64| *at > ended;
        let resets_at = turn
            .resets_at
            .filter(fresh)
            .or(record.and_then(|record| record.resets_at).filter(fresh));
        let resumes_at = match resets_at {
            Some(at) => at + resume_delay(),
            None => ended + RETRY_AFTER,
        };
        Some(ChatPause {
            seq: turn.seq,
            resumes_at,
            resets_at,
        })
    }

    /// The state the pane's agent shows: a pause says when it resumes, even
    /// with background work, and with resuming off, a usage limit is the
    /// failure it was.
    fn shown(&self, enabled: bool) -> Shown {
        let mut shown = Shown::of(self.transcript.state());
        if self.retrying && self.transcript.state().start_failure.is_some() {
            shown.state = AgentState::Idle;
            shown.failure = None;
        }
        if self.waiting && matches!(shown.state, AgentState::Idle | AgentState::Done) {
            shown.state = AgentState::Working;
            shown.failure = None;
        }
        let Some(turn) = self.limited_turn() else {
            return shown;
        };
        if shown.state == AgentState::Blocked {
            return shown;
        }
        if let Some(pause) = self.pause(enabled) {
            let at = super::limit::local_time(pause.resumes_at);
            shown.state = AgentState::Waiting;
            shown.message = Some(format!("{LIMIT_REACHED} · resumes at {at}"));
            shown.failure = None;
        } else if !enabled && shown.message.as_deref() == Some(LIMIT_REACHED) {
            shown.state = AgentState::Done;
            shown.message = None;
            shown.failure = Some(turn.message.clone().unwrap_or_else(|| LIMIT_REACHED.into()));
        }
        shown
    }

    /// Sends a resume, if `due` still is: the same chat, turn, and pause,
    /// due by now, and not tried on this host lately. Checked under the
    /// lock the prompt is queued in, so a dismissal or a prompt can't race it.
    fn deliver(&mut self, due: &Due, enabled: bool, now: u64) -> Result<bool, String> {
        if !self.still_due(due, enabled, now) {
            return Ok(false);
        }
        let Some(host) = &self.host else {
            return Ok(false);
        };
        let conn = host.conn;
        host.tx
            .send(ServerToHost::Command {
                command: HostCommand::prompt(RESUME_PROMPT),
                automated: true,
            })
            .map_err(|_| "the chat's agent isn't running")?;
        self.attempted(due.seq, Some(conn), now);
        Ok(true)
    }

    fn still_due(&self, due: &Due, enabled: bool, now: u64) -> bool {
        let Some(pause) = self.pause(enabled) else {
            return false;
        };
        self.info.id == due.chat
            && pause.seq == due.seq
            && (self.resume_now == Some(pause.seq) || pause.resumes_at <= now)
            && self.hold(pause.seq, now).is_none()
    }

    /// Until when (Unix seconds) a due resume of turn `seq` waits: after
    /// an attempt on the same host, or one that couldn't start the agent, its
    /// backoff; after a prompt sent to a
    /// host since gone, or the host going, `REHOST_WAIT`, for it to come
    /// back (an upgrade) and replay what it took.
    fn hold(&self, seq: u64, now: u64) -> Option<u64> {
        let conn = self.host.as_ref().map(|host| host.conn);
        let rehost = |at: u64| at + REHOST_WAIT;
        let until = match self.attempt.filter(|a| a.seq == seq) {
            Some(a) if a.conn == conn => a.next_at,
            Some(a) if conn.is_none() && self.start_failure().is_some() => a.next_at,
            Some(a) if a.conn.is_some() => rehost(a.at),
            _ => 0,
        };
        let until = match self.detached_at {
            Some(at) if conn.is_none() => until.max(rehost(at)),
            _ => until,
        };
        (now < until).then_some(until)
    }

    fn attempted(&mut self, seq: u64, conn: Option<u64>, now: u64) {
        let count = self
            .attempt
            .filter(|a| a.seq == seq)
            .map_or(0, |a| a.count + 1);
        self.attempt = Some(Attempt {
            seq,
            count,
            at: now,
            next_at: now + backoff(count),
            conn,
        });
    }

    /// Tells browsers the pause if it changed.
    fn sync_pause(&mut self, enabled: bool) {
        let pause = self.pause(enabled);
        if pause != self.sent_pause {
            self.sent_pause = pause;
            self.send_viewers(&ChatServerMessage::Pause { pause });
        }
    }

    fn snapshot(&self, since: Option<u64>, enabled: bool) -> ChatSnapshot {
        let first = self.transcript.since(0).next().map(|e| e.seq);
        let partial = since.filter(|since| {
            *since <= self.transcript.last_seq() && first.is_none_or(|first| first <= since + 1)
        });
        ChatSnapshot {
            chat: self.info.clone(),
            live: self.host.is_some(),
            pause: self.pause(enabled),
            last_seq: self.transcript.last_seq(),
            state: self.transcript.state().clone(),
            events: self
                .transcript
                .since(partial.unwrap_or(0))
                .cloned()
                .collect(),
            partial: partial.is_some(),
        }
    }

    /// The context, if it changed since control sockets last got it.
    fn context_change(&mut self, pane: Uuid) -> Option<PaneContext> {
        let context = self.transcript.state().context;
        if context == self.sent_context {
            return None;
        }
        self.sent_context = context;
        Some(PaneContext {
            pane_id: pane,
            chat_id: self.info.id,
            context: context?,
        })
    }

    fn send_viewers(&self, message: &ChatServerMessage) {
        if self.viewers.receiver_count() > 0 {
            if let Ok(text) = serde_json::to_string(message) {
                let _ = self.viewers.send(text.into());
            }
        }
    }
}

/// Server to browser, on `/ws/chat/{pane_id}`.
#[derive(Serialize, Debug)]
#[serde(tag = "type", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum ChatServerMessage {
    /// The pane's chat, or none.
    Snapshot {
        chat: Option<Box<ChatSnapshot>>,
    },
    Events {
        events: Vec<SeqEvent>,
    },
    /// The host connected or went away.
    Live {
        live: bool,
    },
    /// The chat paused on a usage limit, or no longer is.
    Pause {
        pause: Option<ChatPause>,
    },
    /// The request was already answered, by another tab or the pane.
    RequestDone {
        request_id: String,
    },
    /// What this tab sent failed.
    Error {
        message: String,
        /// The request's, when it named one.
        request_id: Option<String>,
    },
    Pong,
}

/// What a host's events changed on the pane.
#[derive(Default)]
pub struct Changes {
    pub shown: Option<Shown>,
    pub session_id: Option<Option<String>>,
    pub context: Option<PaneContext>,
    /// Permission requests this batch left newly pending.
    pub permissions: Vec<String>,
    /// Why the agent couldn't start, or none once it did.
    pub start_failure: Option<Option<String>>,
}

/// A launch until its host has linked.
struct Launching {
    launch: Launch,
    /// Tells it from later ones.
    id: Instant,
    /// The host has `LAUNCH_TIMEOUT` from here: the start, then its fetch.
    since: Instant,
    fetched: bool,
}

impl Launching {
    fn deadline(&self) -> Instant {
        self.since + LAUNCH_TIMEOUT
    }
}

/// What became of a launch by its deadline.
#[derive(Debug, PartialEq)]
pub enum Expiry {
    /// It has until then.
    Pending(Instant),
    /// It linked, another took its place, or the pane's terminal shows why.
    Settled,
    /// Its chat now says so, with this message.
    Failed(String),
}

/// A launch waiting for its `oodi agent-host` to ask for it.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Launch {
    pub agent: AgentCli,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub resume: Option<String>,
    pub chat: Option<Uuid>,
    #[serde(default)]
    pub prompt: Option<String>,
    /// Directories outside the pane's the agent may work in, such as a
    /// task's epic's folder.
    #[serde(default)]
    pub add_dirs: Vec<String>,
}

/// The file a chat is saved in.
pub fn chat_file(dir: &Path, id: Uuid) -> PathBuf {
    dir.join(format!("{id}.jsonl"))
}

#[derive(Default)]
pub struct Chats {
    chats: Mutex<HashMap<Uuid, Chat>>,
    launches: Mutex<HashMap<Uuid, Launching>>,
    dir: Mutex<Option<PathBuf>>,
    next_conn: AtomicU64,
    /// `[chat] resume-after-limit` is off.
    no_resume: AtomicBool,
    /// Wakes the resumer (`resume::spawn`).
    wake: Arc<tokio::sync::Notify>,
}

/// What the resumer finds to do (`Chats::review`).
#[derive(Default)]
pub struct Review {
    /// Panes whose agent status changed; none ends a hostless one.
    pub shown: Vec<(Uuid, AgentCli, Option<Shown>)>,
    /// Paused chats due to resume.
    pub due: Vec<Due>,
    /// Usage limits without a reset, to ask `agent_limits` for: pane,
    /// chat, turn, agent.
    pub look_up: Vec<(Uuid, Uuid, u64, AgentCli)>,
    /// Seconds until the review should run again.
    pub next: Option<u64>,
}

/// A chat file's first line.
#[derive(Serialize, Deserialize)]
struct Header {
    chat: PaneChat,
}

pub struct Save {
    id: Uuid,
    path: PathBuf,
    /// The whole file, else lines to append.
    rewrite: bool,
    text: String,
}

impl Chat {
    fn save(&mut self, dir: &Path, force: bool) -> Option<Save> {
        let last = self.transcript.last_seq();
        let compact = self.saved_bytes > COMPACT_BYTES;
        if !force && !compact && last == self.saved_seq && !(self.rewrite && last > 0) {
            return None;
        }
        let rewrite = force || self.rewrite || compact;
        let id = self.info.id;
        let mut text = String::new();
        if rewrite {
            if let Ok(header) = serde_json::to_string(&Header {
                chat: self.info.clone(),
            }) {
                text.push_str(&header);
                text.push('\n');
            }
        }
        let from = if rewrite { 0 } else { self.saved_seq };
        for event in self.transcript.since(from) {
            if matches!(
                event.event,
                ChatEvent::AssistantDelta { .. } | ChatEvent::ThinkingDelta { .. }
            ) {
                continue;
            }
            if let Ok(line) = serde_json::to_string(event) {
                text.push_str(&line);
                text.push('\n');
            }
        }
        self.saved_seq = last;
        self.saved_bytes = if rewrite {
            text.len() as u64
        } else {
            self.saved_bytes + text.len() as u64
        };
        self.rewrite = false;
        Some(Save {
            id,
            path: chat_file(dir, id),
            rewrite,
            text,
        })
    }
}

impl Chats {
    fn enabled(&self) -> bool {
        !self.no_resume.load(Ordering::Relaxed)
    }

    /// `[chat] resume-after-limit`.
    pub fn set_resume_after_limit(&self, on: bool) {
        if self.no_resume.swap(!on, Ordering::Relaxed) == on {
            self.wake.notify_one();
        }
    }

    pub fn waker(&self) -> Arc<tokio::sync::Notify> {
        self.wake.clone()
    }

    /// Brings browsers' pauses and panes' statuses up to date, and finds
    /// pauses due at `now` (Unix seconds) and resets to look up. With
    /// automation `held`, only those the user resumed.
    pub fn review(&self, now: u64, held: bool) -> Review {
        let enabled = self.enabled();
        let mut review = Review::default();
        let mut soon = |wait: u64| {
            review.next = Some(review.next.map_or(wait, |next: u64| next.min(wait)));
        };
        let mut shown = Vec::new();
        let mut due = Vec::new();
        let mut look_up = Vec::new();
        for (pane, chat) in self.chats.lock().unwrap().iter_mut() {
            chat.sync_pause(enabled);
            let pause = chat.pause(enabled);
            let hosted = chat.host.is_some();
            // A paused chat's pane waits, host or not (after a restart,
            // until its resume starts one).
            if hosted || pause.is_some() {
                let now_shown = chat.shown(enabled);
                if chat.shown.as_ref() != Some(&now_shown) || (!hosted && !chat.hostless_status) {
                    chat.shown = Some(now_shown.clone());
                    shown.push((*pane, chat.info.agent, Some(now_shown)));
                }
                chat.hostless_status = !hosted;
            } else if chat.hostless_status {
                chat.hostless_status = false;
                chat.shown = None;
                shown.push((*pane, chat.info.agent, None));
            }
            let Some(pause) = pause else {
                continue;
            };
            let seq = pause.seq;
            if held && chat.resume_now != Some(seq) {
                continue;
            }
            if pause.resets_at.is_none() && chat.lookup.is_none_or(|(at, _, _)| at != seq) {
                chat.lookup = Some((seq, Instant::now(), false));
                look_up.push((*pane, chat.info.id, seq, chat.info.agent));
            }
            let forced = chat.resume_now == Some(seq);
            if !forced && pause.resumes_at > now {
                soon(pause.resumes_at - now);
                continue;
            }
            // A retry time falls back to now unless the plan limits say
            // otherwise: give their first lookup a moment.
            let looking = chat.lookup.is_some_and(|(at, started, done)| {
                at == seq && !done && started.elapsed() < LOOKUP_WAIT
            });
            if !forced && pause.resets_at.is_none() && looking {
                soon(1);
                continue;
            }
            match chat.hold(seq, now) {
                Some(until) => soon(until - now),
                None => due.push(Due {
                    pane: *pane,
                    chat: chat.info.id,
                    seq,
                    live: hosted,
                    manual: forced,
                }),
            }
        }
        review.shown = shown;
        review.due = due;
        review.look_up = look_up;
        review
    }

    /// `[chat] resume-after-limit`: usage limits pause chats.
    pub fn resumes_after_limit(&self) -> bool {
        self.enabled()
    }

    /// The pane's chat's pause on a usage limit.
    pub fn pause_of(&self, pane: Uuid) -> Option<ChatPause> {
        let enabled = self.enabled();
        self.chats.lock().unwrap().get(&pane)?.pause(enabled)
    }

    /// A resume can be queued before the host acknowledges the new turn.
    pub(crate) fn can_switch(&self, pane: Uuid, seq: u64) -> bool {
        self.chats.lock().unwrap().get(&pane).is_some_and(|chat| {
            let state = chat.transcript.state();
            chat.resume_now != Some(seq)
                && chat.attempt.is_none_or(|a| a.seq != seq)
                && state.background.is_empty()
                && state.pending.is_empty()
                && chat.typed == 0
                && !chat.transcript.since(0).any(|e| {
                    matches!(
                        e.event,
                        ChatEvent::UserMessage {
                            automated: false,
                            ..
                        }
                    )
                })
        })
    }

    /// Whether the pane's chat stopped on a usage limit it won't resume
    /// from by itself, as the user chose Don't resume.
    pub fn stopped_on_limit(&self, pane: Uuid) -> bool {
        let enabled = self.enabled();
        self.chats.lock().unwrap().get(&pane).is_some_and(|chat| {
            enabled && chat.limited_turn().is_some() && chat.pause(enabled).is_none()
        })
    }

    /// When the latest pause of `agent`'s chats resumes, if one does after
    /// `now` (Unix seconds): until then, its usage limit holds.
    pub fn exhausted(
        &self,
        agent: AgentCli,
        now: u64,
        applies: impl Fn(Uuid) -> bool,
    ) -> Option<u64> {
        let enabled = self.enabled();
        self.chats
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, chat)| chat.info.agent == agent)
            .filter_map(|(pane, chat)| chat.pause(enabled).filter(|_| applies(*pane)))
            .map(|pause| pause.resumes_at)
            .filter(|at| *at > now)
            .max()
    }

    /// Whether the pane's chat is paused on a usage limit.
    pub fn paused(&self, pane: Uuid) -> bool {
        let enabled = self.enabled();
        self.chats
            .lock()
            .unwrap()
            .get(&pane)
            .is_some_and(|chat| chat.pause(enabled).is_some())
    }

    /// The plan limits lookup for turn `seq` ended, with a reset or not.
    /// Returns the chat to save with its pane when it learned one.
    pub fn lookup_done(
        &self,
        pane: Uuid,
        chat: Uuid,
        seq: u64,
        at: Option<u64>,
    ) -> Option<PaneChat> {
        let mut chats = self.chats.lock().unwrap();
        let current = chats
            .get_mut(&pane)
            .filter(|current| current.info.id == chat)?;
        if let Some((looked, _, done)) = &mut current.lookup {
            if *looked == seq {
                *done = true;
            }
        }
        self.wake.notify_one();
        let at = at?;
        // A late answer for an earlier turn mustn't replace this one's.
        current.limited_turn().filter(|turn| turn.seq == seq)?;
        let record = current.info.limit.filter(|record| record.seq == seq);
        current.info.limit = Some(LimitRecord {
            seq,
            resets_at: Some(at),
            dont_resume: record.is_some_and(|record| record.dont_resume),
        });
        Some(current.info.clone())
    }

    /// Sends the resume `due` names, if still due (see `Chat::deliver`).
    pub fn deliver(&self, due: &Due, now: u64) -> Result<bool, String> {
        let enabled = self.enabled();
        let mut chats = self.chats.lock().unwrap();
        match chats.get_mut(&due.pane) {
            Some(chat) => chat.deliver(due, enabled, now),
            None => Ok(false),
        }
    }

    /// Records starting a host for `due`, if it is still due and has none.
    /// False if it needn't.
    pub fn begin_launch(&self, due: &Due, now: u64) -> bool {
        let enabled = self.enabled();
        let mut chats = self.chats.lock().unwrap();
        let Some(chat) = chats.get_mut(&due.pane) else {
            return false;
        };
        if chat.host.is_some() || !chat.still_due(due, enabled, now) {
            return false;
        }
        chat.attempted(due.seq, None, now);
        true
    }

    /// Resume now, for the pause on turn `seq`: due at once. Returns it if
    /// the chat has no host, which the caller starts.
    pub fn resume_now(&self, pane: Uuid, seq: u64, now: u64) -> Result<Option<Due>, String> {
        let enabled = self.enabled();
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.get_mut(&pane).ok_or("this pane has no chat")?;
        let pause = chat
            .pause(enabled)
            .filter(|pause| pause.seq == seq)
            .ok_or("the chat isn't paused on that usage limit anymore")?;
        chat.resume_now = Some(pause.seq);
        chat.attempt = None;
        self.wake.notify_one();
        if chat.host.is_some() {
            return Ok(None);
        }
        let due = Due {
            pane,
            chat: chat.info.id,
            seq,
            live: false,
            manual: true,
        };
        chat.attempted(seq, None, now);
        Ok(Some(due))
    }

    /// Don't resume, for the pause on turn `seq`. Returns the chat to save
    /// with its pane, so it stays canceled across restarts.
    pub fn dont_resume(&self, pane: Uuid, seq: u64) -> Result<PaneChat, String> {
        let enabled = self.enabled();
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.get_mut(&pane).ok_or("this pane has no chat")?;
        chat.pause(enabled)
            .filter(|pause| pause.seq == seq)
            .ok_or("the chat isn't paused on that usage limit anymore")?;
        let record = chat.info.limit.filter(|record| record.seq == seq);
        chat.info.limit = Some(LimitRecord {
            seq,
            resets_at: record.and_then(|record| record.resets_at),
            dont_resume: true,
        });
        self.wake.notify_one();
        Ok(chat.info.clone())
    }

    /// Chats are saved in `dir`; files nothing changed for 30 days go,
    /// unless a pane or task still has the chat (`keep`), or that isn't
    /// known (`None`).
    pub fn set_dir(&self, dir: PathBuf, keep: Option<HashSet<Uuid>>) {
        *self.dir.lock().unwrap() = Some(dir.clone());
        if let Some(keep) = keep {
            std::thread::spawn(move || prune(&dir, PRUNE_AFTER, &keep));
        }
    }

    pub fn dir(&self) -> Option<PathBuf> {
        self.dir.lock().unwrap().clone()
    }

    /// The transcript can change before the pane's status catches up.
    pub(crate) fn between_turns(&self, pane: Uuid) -> bool {
        self.chats.lock().unwrap().get(&pane).is_some_and(|chat| {
            let state = chat.transcript.state();
            chat.host.is_some()
                && !chat.waiting
                && !state.running
                && state.pending.is_empty()
                && (!self.enabled() || chat.limited_turn().is_none())
        })
    }

    /// A disconnected host may leave a running turn in the transcript.
    pub(crate) fn live_turn(&self, pane: Uuid) -> bool {
        self.chats
            .lock()
            .unwrap()
            .get(&pane)
            .is_some_and(|chat| chat.host.is_some() && chat.transcript.state().running)
    }

    pub fn live(&self, pane: Uuid) -> bool {
        self.chats
            .lock()
            .unwrap()
            .get(&pane)
            .is_some_and(|chat| chat.host.is_some())
    }

    pub fn loaded(&self, pane: Uuid, id: Uuid) -> bool {
        self.chats
            .lock()
            .unwrap()
            .get(&pane)
            .is_some_and(|chat| chat.info.id == id)
    }

    /// Keeps a chat read from its file, unless another took the pane.
    pub fn insert_loaded(&self, pane: Uuid, info: PaneChat, events: Vec<SeqEvent>) {
        let mut chats = self.chats.lock().unwrap();
        if chats.get(&pane).is_some_and(|chat| chat.info.id == info.id) {
            return;
        }
        let mut chat = Chat::new(info);
        for event in events {
            chat.transcript.push(event);
        }
        chat.saved_seq = chat.transcript.last_seq();
        // No host takes it up.
        chat.transcript.drop_suggestion();
        // The file may be missing or be an event-only file from an upgrade.
        // Write the header before any append.
        chat.rewrite = true;
        chat.shown = Some(chat.shown(self.enabled()));
        if let Some(old) = chats.insert(pane, chat) {
            old.send_viewers(&ChatServerMessage::Snapshot { chat: None });
        }
    }

    /// A host says hello: `fresh` for one that sent no events yet, whose
    /// agent was just started. Returns where the server's copy ends, and the
    /// chat it replaced in the pane, if any.
    pub fn attach(
        &self,
        pane: Uuid,
        info: PaneChat,
        fresh: bool,
        tx: mpsc::UnboundedSender<ServerToHost>,
    ) -> (u64, u64, Option<Uuid>) {
        let conn = self.next_conn.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut launches = self.launches.lock().unwrap();
            let linked = |a: &Launching| a.fetched && a.launch.chat.is_none_or(|id| id == info.id);
            if launches.get(&pane).is_some_and(linked) {
                launches.remove(&pane);
            }
        }
        let mut chats = self.chats.lock().unwrap();
        let mut replaced = None;
        if chats.get(&pane).is_some_and(|chat| chat.info.id != info.id) {
            // Dropped, so its browsers follow the new one.
            let old = chats.remove(&pane).expect("checked");
            replaced = Some(old.info.id);
        }
        let chat = chats.entry(pane).or_insert_with(|| Chat::new(info.clone()));
        chat.info.agent = info.agent;
        if info.session_id.is_some() {
            chat.info.session_id = info.session_id;
        }
        chat.host = Some(Host { conn, tx });
        // A host reconnecting (after an upgrade) keeps its agent's work.
        if fresh {
            chat.transcript.drop_background();
        }
        chat.retrying = true;
        chat.waiting = false;
        // Given again in full, whatever it was.
        chat.shown = None;
        chat.hostless_status = false;
        chat.send_viewers(&ChatServerMessage::Live { live: true });
        // A paused chat's resume may wait for its host.
        self.wake.notify_one();
        (chat.transcript.last_seq(), conn, replaced)
    }

    /// The host's socket closed. True if it was the pane's host.
    pub fn detach(&self, pane: Uuid, conn: u64) -> bool {
        let mut chats = self.chats.lock().unwrap();
        let Some(chat) = chats.get_mut(&pane) else {
            return false;
        };
        if chat.host.as_ref().is_none_or(|host| host.conn != conn) {
            return false;
        }
        chat.host = None;
        chat.retrying = false;
        chat.waiting = false;
        chat.detached_at = Some(super::limit::now_seconds());
        chat.answered.clear();
        chat.transcript.drop_suggestion();
        chat.send_viewers(&ChatServerMessage::Live { live: false });
        true
    }

    /// Whether `conn` (or any host, for `None`) runs the pane's chat now.
    pub fn hosted_by(&self, pane: Uuid, conn: Option<u64>) -> bool {
        self.chats
            .lock()
            .unwrap()
            .get(&pane)
            .and_then(|chat| chat.host.as_ref())
            .is_some_and(|host| conn.is_none_or(|conn| host.conn == conn))
    }

    /// Takes a host's events: keeps them, passes them to browsers, and says
    /// what changed for the pane.
    pub fn host_events(&self, pane: Uuid, conn: u64, events: Vec<SeqEvent>) -> Option<Changes> {
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.get_mut(&pane)?;
        if chat.host.as_ref().is_none_or(|host| host.conn != conn) {
            return None;
        }
        let mut kept = Vec::with_capacity(events.len());
        let mut changes = Changes::default();
        let enabled = self.enabled();
        let had_failed = chat.transcript.state().start_failure.clone();
        let was_pending: HashSet<String> = chat
            .transcript
            .state()
            .pending
            .iter()
            .filter_map(request_id_of)
            .cloned()
            .collect();
        for mut event in events {
            if event.seq <= chat.transcript.last_seq() || event.seq > (1_u64 << 53) - 1 {
                continue;
            }
            event.event = chat.transcript.prepare(event.event);
            if let ChatEvent::SessionInfo { info } = &mut event.event {
                info.session_id = info
                    .session_id
                    .take()
                    .filter(|id| super::sockets::valid_session(id));
            }
            match &event.event {
                ChatEvent::RequestDone { request_id, .. } => {
                    chat.answered.remove(request_id);
                }
                ChatEvent::TurnEnded { reason, .. } => {
                    // A reply to an async question may still be in flight.
                    if *reason != TurnEnd::Done {
                        chat.answered.clear();
                    }
                    self.wake.notify_one();
                }
                ChatEvent::StartFailed { .. } => {
                    chat.retrying = false;
                    chat.waiting = false;
                    self.wake.notify_one();
                }
                ChatEvent::UserMessage {
                    automated: true, ..
                } => {}
                ChatEvent::UserMessage { .. } => {
                    chat.typed += 1;
                }
                ChatEvent::SessionInfo { info }
                    if info.session_id.is_some() && info.session_id != chat.info.session_id =>
                {
                    chat.info.session_id = info.session_id.clone();
                    changes.session_id = Some(info.session_id.clone());
                }
                _ => {}
            }
            let prompt = matches!(event.event, ChatEvent::UserMessage { .. });
            let seq = event.seq;
            if chat.transcript.push(event.clone()) {
                kept.push(event);
            }
            // A prompt the agent took after the limit, oodi's or not, ends
            // its pause.
            if let Some(turn) = chat.limited_turn().filter(|turn| prompt && turn.seq < seq) {
                chat.prompted = Some(turn.seq);
                self.wake.notify_one();
            }
        }
        if kept.is_empty() {
            return Some(changes);
        }
        // Only requests still open after the batch, once per request.
        let first = kept[0].seq;
        changes.permissions = chat
            .transcript
            .state()
            .pending
            .iter()
            .filter(|pending| pending.seq >= first)
            .filter_map(|pending| match &pending.event {
                ChatEvent::Permission { request_id, .. } if !was_pending.contains(request_id) => {
                    Some(request_id.clone())
                }
                _ => None,
            })
            .collect();
        chat.send_viewers(&ChatServerMessage::Events { events: kept });
        let failed = &chat.transcript.state().start_failure;
        if *failed != had_failed {
            changes.start_failure = Some(failed.as_ref().map(|f| f.message.clone()));
        }
        chat.sync_pause(enabled);
        changes.context = chat.context_change(pane);
        let shown = chat.shown(enabled);
        // A whole turn can arrive in one batch. Broadcast even if it
        // ended on the same background work, so the task runner wakes.
        let ended_waiting = shown.state == AgentState::Waiting
            && shown.background.is_some()
            && chat
                .transcript
                .state()
                .last_turn
                .as_ref()
                .is_some_and(|turn| turn.seq >= first);
        if ended_waiting || chat.shown.as_ref() != Some(&shown) {
            chat.shown = Some(shown.clone());
            changes.shown = Some(shown);
        }
        Some(changes)
    }

    /// Whether the pane's host keeps a prompt for its starting agent.
    /// Returns what the pane shows now, if that changed.
    pub fn set_waiting(&self, pane: Uuid, conn: u64, waiting: bool) -> Option<Shown> {
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.get_mut(&pane)?;
        if chat.host.as_ref().is_none_or(|host| host.conn != conn) {
            return None;
        }
        chat.waiting = waiting;
        self.shown_change(chat)
    }

    /// The state the pane's agent should show now, for a host that just
    /// connected.
    pub fn shown(&self, pane: Uuid) -> Option<(AgentCli, Shown)> {
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.get_mut(&pane)?;
        let shown = chat.shown(self.enabled());
        chat.shown = Some(shown.clone());
        Some((chat.info.agent, shown))
    }

    /// Sends `command` to the pane's host.
    pub fn send(&self, pane: Uuid, command: HostCommand, automated: bool) -> Result<(), String> {
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.get_mut(&pane).ok_or("this pane has no chat")?;
        let host = chat
            .host
            .as_ref()
            // One that failed only waits to exit.
            .filter(|_| chat.start_failure().is_none())
            .ok_or_else(|| chat.not_running())?;
        let prompt = matches!(command, HostCommand::Prompt { .. });
        host.tx
            .send(ServerToHost::Command { command, automated })
            .map_err(|_| "the chat's agent isn't running")?;
        if prompt && !automated {
            chat.typed += 1;
        }
        // The user, or oodi's own follow-up, took over: no resume follows.
        if prompt {
            chat.prompted = chat.limited_turn().map(|turn| turn.seq).or(chat.prompted);
            self.wake.notify_one();
        }
        Ok(())
    }

    /// Why the pane's chat's agent couldn't start, unless one is starting.
    pub fn start_failure(&self, pane: Uuid) -> Option<StartFailure> {
        self.chats
            .lock()
            .unwrap()
            .get(&pane)?
            .start_failure()
            .cloned()
    }

    /// Why nothing can be sent to the pane's chat's agent, which isn't live.
    pub fn not_running(&self, pane: Uuid) -> String {
        self.chats.lock().unwrap().get(&pane).map_or_else(
            || "the chat's agent isn't running; resume it first".into(),
            Chat::not_running,
        )
    }

    /// Gives up launch `id` if no host linked for it in time, and says so in
    /// its chat, if the pane still shows it.
    pub fn expire_launch(&self, pane: Uuid, id: Instant, now: Instant) -> Expiry {
        let Launching {
            launch, fetched, ..
        } = {
            let mut launches = self.launches.lock().unwrap();
            match launches.get(&pane) {
                Some(attempt) if attempt.id == id => {
                    if now < attempt.deadline() {
                        return Expiry::Pending(attempt.deadline());
                    }
                }
                _ => return Expiry::Settled,
            }
            launches.remove(&pane).expect("checked")
        };
        let mut chats = self.chats.lock().unwrap();
        let Some(chat) = chats
            .get_mut(&pane)
            .filter(|chat| chat.host.is_none() && launch.chat == Some(chat.info.id))
        else {
            return Expiry::Settled;
        };
        let what = if fetched {
            "The agent's host didn't connect in time."
        } else {
            "The pane's shell didn't start the agent in time."
        };
        let message = format!("{what} Show the terminal to see why, then try again.");
        let event = chat.transcript.prepare(ChatEvent::StartFailed {
            message: message.clone(),
            unsent: launch.prompt,
            model: launch.model,
            effort: launch.effort,
        });
        let event = SeqEvent {
            seq: chat.transcript.last_seq() + 1,
            at: super::event::now_millis(),
            event,
        };
        chat.transcript.push(event.clone());
        chat.send_viewers(&ChatServerMessage::Events {
            events: vec![event],
        });
        Expiry::Failed(message)
    }

    /// Tells the host the last event held, after the commands sent before.
    /// Returns what the pane shows now, if that changed.
    pub fn accept(&self, pane: Uuid, conn: u64) -> Option<Shown> {
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.get_mut(&pane)?;
        let host = chat.host.as_ref().filter(|host| host.conn == conn)?;
        let _ = host.tx.send(ServerToHost::Accepted {
            last_seq: chat.transcript.last_seq(),
        });
        // One that reconnected only for this starts no agent.
        chat.retrying = false;
        chat.waiting = false;
        self.shown_change(chat)
    }

    /// What the pane shows now, if that changed.
    fn shown_change(&self, chat: &mut Chat) -> Option<Shown> {
        let shown = chat.shown(self.enabled());
        if chat.shown.as_ref() == Some(&shown) {
            return None;
        }
        chat.shown = Some(shown.clone());
        Some(shown)
    }

    /// Forwards the first answer. A failed send leaves the request pending.
    pub fn answer(
        &self,
        pane: Uuid,
        request_id: String,
        mut answer: Answer,
    ) -> Result<bool, String> {
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.get_mut(&pane).ok_or("this pane has no chat")?;
        let Some(pending) = chat
            .transcript
            .state()
            .pending
            .iter()
            .find(|event| request_id_of(event) == Some(&request_id))
        else {
            return Ok(false);
        };
        if chat.answered.contains(&request_id) {
            return Ok(false);
        }
        if let ChatEvent::Question { questions, .. } = &pending.event {
            if let ([question], Some(text)) = (questions.as_slice(), answer.text.take()) {
                answer.answers.entry(question.id.clone()).or_insert(text);
            }
            // Only Antigravity takes separate choices and write-ins.
            if chat.info.agent != AgentCli::Agy {
                for (id, mut labels) in answer.selections.take().into_iter().flatten() {
                    if let Some(other) = answer.answers.remove(&id).filter(|s| !s.is_empty()) {
                        labels.push(other);
                    }
                    answer.answers.insert(id, labels.join(", "));
                }
            }
        }
        if let ChatEvent::Permission { options, .. } = &pending.event {
            if !options
                .iter()
                .any(|option| Some(&option.id) == answer.option_id.as_ref())
            {
                return Err("choose one of the request's permission options".into());
            }
        }
        let host = chat.host.as_ref().ok_or("the chat's agent isn't running")?;
        host.tx
            .send(ServerToHost::Command {
                command: HostCommand::Answer {
                    request_id: request_id.clone(),
                    answer,
                },
                automated: false,
            })
            .map_err(|_| "the chat's agent isn't running")?;
        chat.answered.insert(request_id);
        Ok(true)
    }

    /// A snapshot, and the stream of what follows it.
    pub fn follow(
        &self,
        pane: Uuid,
        since: Option<(Uuid, u64)>,
    ) -> Option<(ChatSnapshot, broadcast::Receiver<Arc<str>>)> {
        let chats = self.chats.lock().unwrap();
        let chat = chats.get(&pane)?;
        let since = since
            .filter(|(id, _)| *id == chat.info.id)
            .map(|(_, seq)| seq);
        Some((
            chat.snapshot(since, self.enabled()),
            chat.viewers.subscribe(),
        ))
    }

    pub fn snapshot(&self, pane: Uuid, since: Option<u64>) -> Option<ChatSnapshot> {
        let chats = self.chats.lock().unwrap();
        let chat = chats.get(&pane)?;
        let mut snapshot = chat.snapshot(None, self.enabled());
        if let Some(since) = since {
            snapshot.events.retain(|event| event.seq > since);
        }
        Some(snapshot)
    }

    pub fn info(&self, pane: Uuid) -> Option<PaneChat> {
        self.chats
            .lock()
            .unwrap()
            .get(&pane)
            .map(|chat| chat.info.clone())
    }

    pub fn last_seq(&self, pane: Uuid) -> Option<u64> {
        let chats = self.chats.lock().unwrap();
        chats.get(&pane).map(|chat| chat.transcript.last_seq())
    }

    pub fn typed(&self, pane: Uuid) -> u64 {
        self.chats
            .lock()
            .unwrap()
            .get(&pane)
            .map_or(0, |chat| chat.typed)
    }

    /// Every loaded chat's context, for a control socket connecting.
    pub fn contexts(&self) -> Vec<PaneContext> {
        self.chats
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(pane, chat)| {
                Some(PaneContext {
                    pane_id: *pane,
                    chat_id: chat.info.id,
                    context: chat.transcript.state().context?,
                })
            })
            .collect()
    }

    /// The pane's context, if it changed since control sockets last got it.
    pub fn context_change(&self, pane: Uuid) -> Option<PaneContext> {
        self.chats
            .lock()
            .unwrap()
            .get_mut(&pane)?
            .context_change(pane)
    }

    pub fn waiting_turn(&self, pane: Uuid, seen: Option<u64>) -> Option<(u64, Option<String>)> {
        let chats = self.chats.lock().unwrap();
        let transcript = &chats.get(&pane)?.transcript;
        let state = transcript.state();
        let turn = state.last_turn.as_ref()?;
        if state.running || Some(turn.seq) == seen {
            return None;
        }
        let reply = transcript.last_reply();
        let body = match turn.reason {
            TurnEnd::UsageLimit | TurnEnd::Interrupted | TurnEnd::Superseded => return None,
            TurnEnd::Error | TurnEnd::Limit => {
                let failure = turn
                    .message
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("The turn failed");
                Some(match reply {
                    Some(text) if text != failure => format!("{failure}\n\n{text}"),
                    _ => failure.to_owned(),
                })
            }
            TurnEnd::Done => reply.map(str::to_owned).or_else(|| turn.message.clone()),
        };
        Some((turn.seq, crate::server::waiting_message(body)))
    }

    /// The state of the pane's chat, if loaded.
    pub fn state(&self, pane: Uuid) -> Option<ChatState> {
        self.chats
            .lock()
            .unwrap()
            .get(&pane)
            .map(|chat| chat.transcript.state().clone())
    }

    /// The host ended the chat on purpose: the pane no longer shows it.
    pub fn end(&self, pane: Uuid, conn: u64, keep: impl Fn(Uuid) -> bool) -> bool {
        let mut chats = self.chats.lock().unwrap();
        if chats
            .get(&pane)
            .and_then(|chat| chat.host.as_ref())
            .is_none_or(|host| host.conn != conn)
        {
            return false;
        }
        let chat = chats.remove(&pane).expect("host checked above");
        drop(chats);
        self.retire(chat, keep);
        true
    }

    /// The pane closed: its chat goes, and its file unless `keep`.
    pub fn pane_closed(&self, pane: Uuid, id: Option<Uuid>, keep: impl Fn(Uuid) -> bool) {
        self.launches.lock().unwrap().remove(&pane);
        let chat = self.chats.lock().unwrap().remove(&pane);
        if let Some(chat) = chat {
            self.retire(chat, keep);
        } else if let Some(id) = id.filter(|id| !keep(*id)) {
            self.forget(id);
        }
    }

    fn retire(&self, mut chat: Chat, keep: impl Fn(Uuid) -> bool) {
        chat.send_viewers(&ChatServerMessage::Snapshot { chat: None });
        if !keep(chat.info.id) {
            self.forget(chat.info.id);
        } else if let Some(save) = self.dir().and_then(|dir| chat.save(&dir, true)) {
            if let Err(error) = save.write() {
                tracing::warn!("cannot save {}: {error}", save.path.display());
            }
        }
    }

    /// Removes a chat's file.
    pub fn forget(&self, id: Uuid) {
        if let Some(dir) = self.dir() {
            let _ = std::fs::remove_file(chat_file(&dir, id));
        }
    }

    /// Keeps `launch` until its host links, returning its id, unless another
    /// is under way.
    pub fn set_launch(&self, pane: Uuid, launch: Launch) -> Option<Instant> {
        let mut launches = self.launches.lock().unwrap();
        if launches
            .get(&pane)
            .is_some_and(|attempt| Instant::now() < attempt.deadline())
        {
            return None;
        }
        let now = Instant::now();
        let attempt = Launching {
            launch,
            id: now,
            since: now,
            fetched: false,
        };
        launches.insert(pane, attempt);
        Some(now)
    }

    /// Gives the pane's launch to its host, once. It's kept until that links.
    pub fn take_launch(&self, pane: Uuid) -> Option<Launch> {
        let mut launches = self.launches.lock().unwrap();
        let now = Instant::now();
        let attempt = launches
            .get_mut(&pane)
            .filter(|attempt| !attempt.fetched && now < attempt.deadline())?;
        attempt.fetched = true;
        attempt.since = now;
        Some(attempt.launch.clone())
    }

    /// Launch `id` never reached the pane's shell.
    pub fn cancel_launch(&self, pane: Uuid, id: Instant) {
        let mut launches = self.launches.lock().unwrap();
        if launches.get(&pane).is_some_and(|attempt| attempt.id == id) {
            launches.remove(&pane);
        }
    }

    /// What to write since the last save.
    pub fn saves(&self) -> Vec<Save> {
        let Some(dir) = self.dir() else {
            return Vec::new();
        };
        self.chats
            .lock()
            .unwrap()
            .values_mut()
            .filter_map(|chat| chat.save(&dir, false))
            .collect()
    }

    fn retry_save(&self, id: Uuid) {
        if let Some(chat) = self
            .chats
            .lock()
            .unwrap()
            .values_mut()
            .find(|chat| chat.info.id == id)
        {
            chat.rewrite = true;
        }
    }

    pub fn save_all(&self) {
        for save in self.saves() {
            if let Err(error) = save.write() {
                tracing::warn!("cannot save {}: {error}", save.path.display());
                self.retry_save(save.id);
            }
        }
    }
}

impl Save {
    pub fn write(&self) -> std::io::Result<()> {
        if let Some(dir) = self.path.parent() {
            create_private_dir(dir)?;
        }
        if self.rewrite {
            let tmp = self.path.with_extension("tmp");
            let mut file = private_file(&tmp, true)?;
            file.write_all(self.text.as_bytes())?;
            // On disk before it replaces the file, which a crash would empty.
            file.sync_all()?;
            drop(file);
            return std::fs::rename(&tmp, &self.path);
        }
        if self.text.is_empty() {
            return Ok(());
        }
        let mut file = private_file(&self.path, false)?;
        file.write_all(self.text.as_bytes())
    }
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)
}

fn private_file(path: &Path, truncate: bool) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.create(true);
    if truncate {
        options.write(true).truncate(true);
    } else {
        options.append(true);
    }
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// Saves chats' new events every 2 s.
pub fn spawn_saver(state: crate::AppState) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tick.tick().await;
            let state = state.clone();
            let _ = tokio::task::spawn_blocking(move || {
                // Pane removal holds the write lock. A save cannot recreate
                // a file after removal or overwrite a closing task's final save.
                state.blocking_read().chats.save_all();
            })
            .await;
        }
    });
}

/// Reads a saved chat: its header and events, bounded as a transcript.
pub fn load(dir: &Path, expected: &PaneChat) -> Option<(PaneChat, Vec<SeqEvent>)> {
    // Lossy, so a line cut short in a character loses only itself.
    let bytes = std::fs::read(chat_file(dir, expected.id)).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines = text.lines().peekable();
    let chat = match serde_json::from_str::<Header>(lines.peek()?) {
        Ok(header) if header.chat.id == expected.id && header.chat.agent == expected.agent => {
            lines.next();
            header.chat
        }
        Ok(_) => return None,
        Err(_) => expected.clone(),
    };
    let mut transcript = super::transcript::Transcript::new(BUDGET);
    for line in lines {
        if let Ok(event) = serde_json::from_str::<SeqEvent>(line) {
            transcript.push(event);
        }
    }
    let events = transcript.since(0).cloned().collect();
    Some((chat, events))
}

/// Whether a saved chat's last turn ended on a usage limit, without
/// reading all its events.
pub fn ended_on_limit(path: &Path) -> bool {
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    let text = String::from_utf8_lossy(&bytes);
    text.lines()
        .rev()
        .find(|line| {
            line.contains(r#""type":"turn_ended""#) || line.contains(r#""type":"turn_started""#)
        })
        .and_then(|line| serde_json::from_str::<SeqEvent>(line).ok())
        .is_some_and(|event| {
            matches!(
                event.event,
                ChatEvent::TurnEnded {
                    reason: TurnEnd::UsageLimit,
                    ..
                }
            )
        })
}

fn prune(dir: &Path, age: Duration, keep: &HashSet<Uuid>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|elapsed| elapsed > age);
        let name = entry.file_name();
        let name = name.to_str().unwrap_or_default();
        let kept = name
            .strip_suffix(".jsonl")
            .and_then(|id| Uuid::parse_str(id).ok())
            .is_some_and(|id| keep.contains(&id));
        let ours = !kept && (name.ends_with(".jsonl") || name.ends_with(".tmp"));
        if old && ours {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::event::{PermissionOption, ResetKind};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("oodi-chats-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn at(seq: u64, event: ChatEvent) -> SeqEvent {
        SeqEvent { seq, at: 0, event }
    }

    fn info() -> PaneChat {
        PaneChat {
            id: Uuid::new_v4(),
            agent: AgentCli::Claude,
            session_id: None,
            limit: None,
        }
    }

    #[test]
    fn single_question_text_reaches_the_driver_by_id() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, info(), true, tx);
        let question = ChatEvent::Question {
            request_id: "r".into(),
            questions: vec![crate::chat::event::Question {
                id: "color".into(),
                header: None,
                question: "Which color?".into(),
                options: vec![],
                multi_select: false,
            }],
        };
        chats.host_events(pane, conn, vec![at(1, question)]);
        let reply = Answer {
            text: Some("Green".into()),
            ..Answer::default()
        };
        assert!(chats.answer(pane, "r".into(), reply).unwrap());
        let ServerToHost::Command {
            command: HostCommand::Answer { answer, .. },
            ..
        } = rx.try_recv().unwrap()
        else {
            panic!()
        };
        assert_eq!(answer.answers["color"], "Green");
    }

    #[test]
    fn host_events_set_the_panes_state_on_transitions() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (last, conn, replaced) = chats.attach(pane, info(), true, tx);
        assert_eq!((last, replaced), (0, None));
        let shown = |events| chats.host_events(pane, conn, events).unwrap().shown;
        assert_eq!(
            shown(vec![at(1, ChatEvent::TurnStarted)]).unwrap().state,
            AgentState::Working
        );
        let permission = ChatEvent::Permission {
            request_id: "r".into(),
            title: "Run ls".into(),
            detail: None,
            tool_call_id: None,
            options: vec![PermissionOption {
                id: "allow".into(),
                label: "Allow".into(),
                kind: crate::chat::event::OptionKind::AllowOnce,
            }],
        };
        let blocked = shown(vec![at(2, permission)]).unwrap();
        assert_eq!(blocked.state, AgentState::Blocked);
        assert_eq!(blocked.message.as_deref(), Some("Run ls"));
        // Repeats change nothing; old seqs are ignored.
        assert!(shown(vec![at(2, ChatEvent::TurnStarted)]).is_none());
        // The first answer wins.
        assert!(chats.answer(pane, "r".into(), Answer::default()).is_err());
        let answer = || Answer {
            option_id: Some("allow".into()),
            ..Answer::default()
        };
        assert!(chats.answer(pane, "r".into(), answer()).unwrap());
        assert!(!chats.answer(pane, "r".into(), answer()).unwrap());
        assert!(!chats.answer(pane, "other".into(), answer()).unwrap());
        assert!(matches!(
            rx.try_recv(),
            Ok(ServerToHost::Command {
                command: HostCommand::Answer { .. },
                ..
            })
        ));
        let done = ChatEvent::RequestDone {
            request_id: "r".into(),
            outcome: None,
        };
        assert_eq!(shown(vec![at(3, done)]).unwrap().state, AgentState::Working);
        let ended = shown(vec![at(
            4,
            ChatEvent::TurnEnded {
                reason: TurnEnd::Error,
                usage: None,
                message: Some("overloaded".into()),
                resets_at: None,
            },
        )])
        .unwrap();
        assert_eq!(ended.state, AgentState::Done);
        assert_eq!(ended.failure.as_deref(), Some("overloaded"));
        chats.send(pane, HostCommand::Interrupt, false).unwrap();
        assert!(matches!(
            rx.try_recv(),
            Ok(ServerToHost::Command {
                command: HostCommand::Interrupt,
                ..
            })
        ));
        // Another connection's events don't count; after a detach none do.
        assert!(chats.host_events(pane, conn + 1, vec![]).is_none());
        assert!(chats.detach(pane, conn));
        assert!(chats.send(pane, HostCommand::Interrupt, false).is_err());
    }

    #[test]
    fn background_work_waits_until_a_new_host_starts() {
        use crate::chat::event::{BackgroundKind, BackgroundTask};
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        let shell = |id: &str| BackgroundTask {
            id: id.into(),
            kind: BackgroundKind::Shell,
            description: "make".into(),
        };
        let done = ChatEvent::TurnEnded {
            reason: TurnEnd::Done,
            usage: None,
            message: None,
            resets_at: None,
        };
        let events = vec![
            at(1, ChatEvent::TurnStarted),
            at(
                2,
                ChatEvent::Background {
                    tasks: vec![shell("a"), shell("b")],
                },
            ),
            at(3, done.clone()),
        ];
        let shown = chats
            .host_events(pane, conn, events)
            .unwrap()
            .shown
            .unwrap();
        assert_eq!(shown.state, AgentState::Waiting);
        let status = shown.status(AgentCli::Claude);
        assert_eq!(status.background.as_deref(), Some("2 shells"));
        // A complete turn in one batch still has to wake the task runner.
        let batch = vec![at(4, ChatEvent::TurnStarted), at(5, done)];
        assert_eq!(
            chats.host_events(pane, conn, batch.clone()).unwrap().shown,
            Some(shown)
        );
        assert!(chats
            .host_events(pane, conn, batch)
            .unwrap()
            .shown
            .is_none());
        // The same host back after an upgrade still runs it.
        assert!(chats.detach(pane, conn));
        let (tx, _rx) = mpsc::unbounded_channel();
        chats.attach(pane, chat.clone(), false, tx);
        assert_eq!(chats.shown(pane).unwrap().1.state, AgentState::Waiting);
        // A new host (a resumed chat) runs a new agent.
        let (tx, _rx) = mpsc::unbounded_channel();
        chats.attach(pane, chat, true, tx);
        let (_, shown) = chats.shown(pane).unwrap();
        assert_eq!((shown.state, shown.background), (AgentState::Done, None));
        assert!(chats.state(pane).unwrap().background.is_empty());
    }

    #[test]
    fn context_changes_reach_control_sockets_once() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let (tx, _rx) = mpsc::unbounded_channel();
        let chat = info();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        let context = |seq, used| {
            let event = ChatEvent::Context {
                used,
                size: Some(1_000),
            };
            chats
                .host_events(pane, conn, vec![at(seq, event)])
                .unwrap()
                .context
        };
        let sent = context(1, 100).unwrap();
        assert_eq!((sent.pane_id, sent.chat_id), (pane, chat.id));
        assert_eq!(sent.context.used, 100);
        // Other events and an unchanged context send nothing.
        assert!(chats
            .host_events(pane, conn, vec![at(2, ChatEvent::TurnStarted)])
            .unwrap()
            .context
            .is_none());
        assert!(context(3, 100).is_none());
        assert_eq!(context(4, 200).unwrap().context.used, 200);
        assert!(chats.context_change(pane).is_none());
        // A connecting socket gets the latest.
        let all = chats.contexts();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].context.used, 200);
        // A chat read from its file is sent once loaded.
        let loaded = Uuid::new_v4();
        let event = ChatEvent::Context {
            used: 7,
            size: None,
        };
        chats.insert_loaded(loaded, info(), vec![at(1, event)]);
        assert_eq!(chats.context_change(loaded).unwrap().context.used, 7);
        assert!(chats.context_change(loaded).is_none());
    }

    #[test]
    fn prompts_count_as_typed_unless_automated() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, info(), true, tx);
        let prompt = || HostCommand::prompt("x");
        let message = |seq, automated| {
            at(
                seq,
                ChatEvent::UserMessage {
                    text: "x".into(),
                    images: 0,
                    queued: false,
                    now: false,
                    automated,
                },
            )
        };
        let user = |seq| message(seq, false);
        // The launch prompt.
        chats.host_events(pane, conn, vec![message(1, true)]);
        assert_eq!(chats.typed(pane), 0);
        chats.send(pane, prompt(), true).unwrap();
        chats.host_events(pane, conn, vec![message(2, true)]);
        assert_eq!(chats.typed(pane), 0);
        // Typed in the pane.
        chats.host_events(pane, conn, vec![user(3)]);
        assert_eq!(chats.typed(pane), 1);
        // Explicit messages are counted as soon as they're submitted.
        chats.send(pane, prompt(), false).unwrap();
        assert_eq!(chats.typed(pane), 2);
    }

    #[test]
    fn pruning_keeps_chats_panes_and_tasks_have() {
        let dir = TempDir::new();
        let (kept, old) = (Uuid::new_v4(), Uuid::new_v4());
        for id in [kept, old] {
            std::fs::write(chat_file(dir.0.as_path(), id), "{}\n").unwrap();
        }
        prune(&dir.0, Duration::ZERO, &HashSet::from([kept]));
        assert!(chat_file(dir.0.as_path(), kept).exists());
        assert!(!chat_file(dir.0.as_path(), old).exists());
    }

    #[test]
    fn saves_append_finals_and_load_back() {
        let dir = TempDir::new();
        let chats = Chats::default();
        *chats.dir.lock().unwrap() = Some(dir.0.clone());
        let pane = Uuid::new_v4();
        let chat = info();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        let delta = ChatEvent::AssistantDelta {
            id: "a".into(),
            text: "he".into(),
        };
        chats.host_events(
            pane,
            conn,
            vec![at(1, ChatEvent::TurnStarted), at(2, delta)],
        );
        for save in chats.saves() {
            save.write().unwrap();
        }
        let message = ChatEvent::AssistantMessage {
            id: "a".into(),
            text: "hello".into(),
        };
        chats.host_events(pane, conn, vec![at(3, message.clone())]);
        let saves = chats.saves();
        assert!(!saves[0].rewrite);
        for save in saves {
            save.write().unwrap();
        }
        let (loaded, events) = load(dir.0.as_path(), &chat).unwrap();
        assert_eq!(loaded, chat);
        let kinds: Vec<_> = events.iter().map(|e| (e.seq, e.event.clone())).collect();
        assert_eq!(kinds, [(1, ChatEvent::TurnStarted), (3, message.clone())]);
        // An append cut short in a character costs only its own line.
        let path = chat_file(dir.0.as_path(), chat.id);
        let whole = std::fs::read(&path).unwrap();
        let mut torn = whole.clone();
        torn.extend_from_slice(b"{\"seq\":4,\"text\":\"\xe2\x80");
        std::fs::write(&path, &torn).unwrap();
        assert_eq!(load(dir.0.as_path(), &chat).unwrap().1.len(), 2);
        std::fs::write(&path, &whole).unwrap();
        // Closing the pane removes it unless kept.
        chats.host_events(
            pane,
            conn,
            vec![at(
                4,
                ChatEvent::Error {
                    message: "last event".into(),
                },
            )],
        );
        chats.pane_closed(pane, Some(chat.id), |_| true);
        assert!(chat_file(dir.0.as_path(), chat.id).exists());
        assert_eq!(load(&dir.0, &chat).unwrap().1.last().unwrap().seq, 4);
        chats.insert_loaded(pane, chat.clone(), events);
        chats.pane_closed(pane, Some(chat.id), |_| false);
        assert!(!chat_file(dir.0.as_path(), chat.id).exists());
    }

    #[test]
    fn replay_into_a_missing_file_writes_the_header() {
        let dir = TempDir::new();
        let chats = Chats::default();
        *chats.dir.lock().unwrap() = Some(dir.0.clone());
        let pane = Uuid::new_v4();
        let chat = info();
        chats.insert_loaded(pane, chat.clone(), vec![]);
        let (tx, _) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        let event = at(1, ChatEvent::TurnStarted);
        chats.host_events(pane, conn, vec![event.clone()]);
        chats.save_all();
        let file = chat_file(&dir.0, chat.id);
        let text = std::fs::read_to_string(&file).unwrap();
        assert_eq!(
            serde_json::from_str::<Header>(text.lines().next().unwrap())
                .unwrap()
                .chat,
            chat
        );
        // Recover existing files written by an upgrade before the first save.
        std::fs::write(file, text.split_once('\n').unwrap().1).unwrap();
        assert_eq!(load(&dir.0, &chat).unwrap().1, [event]);
    }

    #[test]
    fn snapshots_continue_from_since_when_they_can() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        chats.host_events(
            pane,
            conn,
            (1..=3).map(|seq| at(seq, ChatEvent::TurnStarted)).collect(),
        );
        let (snapshot, _) = chats.follow(pane, Some((chat.id, 2))).unwrap();
        assert!(snapshot.partial && snapshot.live);
        assert_eq!(snapshot.events.len(), 1);
        let (snapshot, _) = chats.follow(pane, Some((Uuid::new_v4(), 2))).unwrap();
        assert!(!snapshot.partial);
        assert_eq!(snapshot.events.len(), 3);
    }

    #[test]
    fn context_resets_are_saved_and_replayed() {
        let dir = TempDir::new();
        let chats = Chats::default();
        *chats.dir.lock().unwrap() = Some(dir.0.clone());
        let pane = Uuid::new_v4();
        let chat = info();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        let reset = at(
            1,
            ChatEvent::ContextReset {
                kind: ResetKind::Cleared,
                trigger: Some("clear".into()),
            },
        );
        let json = serde_json::to_value(&reset).unwrap();
        assert_eq!(
            (&json["type"], &json["kind"], &json["trigger"]),
            (&"context_reset".into(), &"cleared".into(), &"clear".into())
        );
        chats.host_events(pane, conn, vec![reset.clone()]);
        chats.save_all();
        assert_eq!(load(&dir.0, &chat).unwrap().1, std::slice::from_ref(&reset));
        let (snapshot, _) = chats.follow(pane, None).unwrap();
        assert_eq!(snapshot.events, [reset]);
    }

    fn limited(seq: u64, resets_at: Option<u64>) -> SeqEvent {
        at(
            seq,
            ChatEvent::TurnEnded {
                reason: TurnEnd::UsageLimit,
                usage: None,
                message: Some("You've hit your 5-hour limit".into()),
                resets_at,
            },
        )
    }

    fn user(seq: u64) -> SeqEvent {
        at(
            seq,
            ChatEvent::UserMessage {
                text: "go on".into(),
                images: 0,
                queued: false,
                now: false,
                automated: false,
            },
        )
    }

    fn resume_sent(rx: &mut mpsc::UnboundedReceiver<ServerToHost>) -> bool {
        let mut sent = false;
        while let Ok(message) = rx.try_recv() {
            if let ServerToHost::Command {
                command: HostCommand::Prompt { text, .. },
                automated: true,
            } = message
            {
                assert_eq!(text, RESUME_PROMPT);
                sent = true;
            }
        }
        sent
    }

    /// A chat paused on turn 2, resetting at 1000.
    fn paused() -> (
        Chats,
        Uuid,
        Uuid,
        u64,
        mpsc::UnboundedReceiver<ServerToHost>,
    ) {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        let (tx, rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        chats.host_events(
            pane,
            conn,
            vec![at(1, ChatEvent::TurnStarted), limited(2, Some(1000))],
        );
        (chats, pane, chat.id, conn, rx)
    }

    #[test]
    fn a_usage_limit_pauses_until_a_minute_after_its_reset() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        let changes = chats
            .host_events(
                pane,
                conn,
                vec![at(1, ChatEvent::TurnStarted), limited(2, Some(1000))],
            )
            .unwrap();
        let shown = changes.shown.unwrap();
        assert_eq!(shown.state, AgentState::Waiting);
        assert!(shown.failure.is_none());
        assert!(shown
            .message
            .unwrap()
            .starts_with("Usage limit reached · resumes at "));
        let pause = chats.snapshot(pane, None).unwrap().pause.unwrap();
        assert_eq!((pause.seq, pause.resumes_at), (2, 1000 + RESUME_DELAY));
        // Not yet.
        let review = chats.review(1000, false);
        assert!(review.due.is_empty());
        assert_eq!(review.next, Some(RESUME_DELAY));
        assert!(review.look_up.is_empty());
        // Due: an automated prompt, which isn't typing.
        let now = 1000 + RESUME_DELAY;
        let due = Due {
            pane,
            chat: chat.id,
            seq: 2,
            live: true,
            manual: false,
        };
        assert_eq!(chats.review(now, false).due, [due]);
        assert_eq!(chats.deliver(&due, now), Ok(true));
        assert!(resume_sent(&mut rx));
        assert_eq!(chats.typed(pane), 0);
        // Sent once, then again after a backoff until the agent takes it.
        assert_eq!(chats.deliver(&due, now), Ok(false));
        let review = chats.review(now, false);
        assert!(review.due.is_empty());
        assert_eq!(review.next, Some(backoff(0)));
        // Not by itself while automation is paused.
        assert!(chats.review(now + backoff(0), true).due.is_empty());
        assert_eq!(chats.review(now + backoff(0), false).due, [due]);
        // The turn it starts ends the pause; hitting the limit again, with
        // no reset known, pauses again, retrying after 30 minutes unless
        // the plan limits say when.
        chats.host_events(pane, conn, vec![at(3, ChatEvent::TurnStarted)]);
        assert!(chats.snapshot(pane, None).unwrap().pause.is_none());
        chats.host_events(pane, conn, vec![limited(4, None)]);
        let review = chats.review(0, false);
        assert_eq!(review.look_up, [(pane, chat.id, 4, AgentCli::Claude)]);
        assert_eq!(review.next, Some(RETRY_AFTER));
        // Asked once.
        assert!(chats.review(0, false).look_up.is_empty());
        let saved = chats.lookup_done(pane, chat.id, 4, Some(500)).unwrap();
        assert_eq!(
            saved.limit,
            Some(LimitRecord {
                seq: 4,
                resets_at: Some(500),
                dont_resume: false,
            })
        );
        assert_eq!(
            chats.snapshot(pane, None).unwrap().pause,
            Some(ChatPause {
                seq: 4,
                resumes_at: 500 + RESUME_DELAY,
                resets_at: Some(500),
            })
        );
        // Resume now is for the pause the tab shows, and makes it due at
        // once.
        assert!(chats.resume_now(pane, 2, 0).is_err());
        assert_eq!(chats.resume_now(pane, 4, 0), Ok(None));
        let due = Due {
            seq: 4,
            manual: true,
            ..due
        };
        // The user asked, so also while automation is paused.
        assert_eq!(chats.review(0, true).due, [due]);
        // Don't resume cancels it, and the status stays waiting.
        assert!(chats.dont_resume(pane, 2).is_err());
        let saved = chats.dont_resume(pane, 4).unwrap();
        assert!(saved.limit.unwrap().dont_resume);
        assert!(chats.snapshot(pane, None).unwrap().pause.is_none());
        assert!(chats.review(10_000, false).due.is_empty());
        let (_, shown) = chats.shown(pane).unwrap();
        assert_eq!(
            (shown.state, shown.message.as_deref()),
            (AgentState::Waiting, Some(LIMIT_REACHED))
        );
        // Off, a usage limit is the failure it was.
        chats.host_events(
            pane,
            conn,
            vec![at(5, ChatEvent::TurnStarted), limited(6, None)],
        );
        chats.set_resume_after_limit(false);
        assert!(chats.snapshot(pane, None).unwrap().pause.is_none());
        let review = chats.review(10_000, false);
        assert!(review.due.is_empty());
        let (_, _, shown) = &review.shown[0];
        let shown = shown.as_ref().unwrap();
        assert_eq!(shown.state, AgentState::Done);
        assert_eq!(
            shown.failure.as_deref(),
            Some("You've hit your 5-hour limit")
        );
    }

    #[test]
    fn a_prompt_ends_the_pause_before_its_turn_starts() {
        let (chats, pane, _, _, mut rx) = paused();
        // Accepted from a user: no resume follows, even before the agent
        // starts the turn.
        chats
            .send(pane, HostCommand::prompt("go on"), false)
            .unwrap();
        assert!(chats.snapshot(pane, None).unwrap().pause.is_none());
        assert!(chats.review(10_000, false).due.is_empty());
        while rx.try_recv().is_ok() {}
        // Or oodi's own follow-up (a task's).
        let (chats, pane, _, _, _rx) = paused();
        chats
            .send(pane, HostCommand::prompt("go on"), true)
            .unwrap();
        assert!(chats.review(10_000, false).due.is_empty());
        assert_eq!(chats.typed(pane), 0);
        // Or replayed from the agent (typed in the pane).
        let (chats, pane, _, conn, _) = paused();
        chats.host_events(pane, conn, vec![user(3)]);
        assert!(chats.snapshot(pane, None).unwrap().pause.is_none());
        assert!(chats.review(10_000, false).due.is_empty());
    }

    #[test]
    fn a_pause_dismissed_after_it_was_due_sends_nothing() {
        let (chats, pane, chat, _, mut rx) = paused();
        let now = 2000;
        let due = chats.review(now, false).due[0];
        chats.dont_resume(pane, 2).unwrap();
        assert_eq!(chats.deliver(&due, now), Ok(false));
        assert!(!resume_sent(&mut rx));
        // Nor does one due for another chat or turn.
        let (chats, pane, _, _, mut rx) = paused();
        let due = chats.review(now, false).due[0];
        for due in [Due { chat, ..due }, Due { seq: 1, ..due }] {
            assert_eq!(chats.deliver(&due, now), Ok(false));
        }
        assert!(!resume_sent(&mut rx));
        // Nor one a user prompt beat.
        chats
            .send(pane, HostCommand::prompt("go on"), false)
            .unwrap();
        assert_eq!(chats.deliver(&due, now), Ok(false));
        assert!(!resume_sent(&mut rx));
    }

    #[test]
    fn a_looked_up_reset_survives_a_restart() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        chats.insert_loaded(pane, chat.clone(), vec![limited(2, None)]);
        let review = chats.review(0, false);
        assert_eq!(review.look_up, [(pane, chat.id, 2, AgentCli::Claude)]);
        let saved = chats.lookup_done(pane, chat.id, 2, Some(500)).unwrap();
        // Another chat's or an earlier turn's lookup changes nothing.
        assert!(chats
            .lookup_done(pane, Uuid::new_v4(), 2, Some(9))
            .is_none());
        assert!(chats.lookup_done(pane, chat.id, 1, Some(9)).is_none());
        let chats = Chats::default();
        chats.insert_loaded(pane, saved, vec![limited(2, None)]);
        assert_eq!(chats.review(0, false).next, Some(500 + RESUME_DELAY));
        // A record of another turn doesn't count.
        let chats = Chats::default();
        let other = PaneChat {
            limit: Some(LimitRecord {
                seq: 1,
                resets_at: Some(500),
                dont_resume: true,
            }),
            ..chat
        };
        chats.insert_loaded(pane, other, vec![limited(2, None)]);
        assert_eq!(chats.review(0, false).next, Some(RETRY_AFTER));
    }

    #[test]
    fn a_stale_reset_falls_back_to_the_looked_up_one() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        let ended = SeqEvent {
            at: 100_000,
            ..limited(2, Some(50))
        };
        chats.insert_loaded(pane, chat.clone(), vec![ended]);
        chats.review(0, false);
        chats.lookup_done(pane, chat.id, 2, Some(200));
        let pause = chats.snapshot(pane, None).unwrap().pause.unwrap();
        assert_eq!(pause.resets_at, Some(200));
    }

    #[test]
    fn a_fallback_waits_for_its_first_lookup() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        chats.host_events(pane, conn, vec![limited(2, None)]);
        let now = RETRY_AFTER;
        let review = chats.review(now, false);
        assert_eq!(review.look_up.len(), 1);
        assert!(review.due.is_empty());
        assert_eq!(review.next, Some(1));
        // Due once the lookup found nothing.
        assert!(chats.lookup_done(pane, chat.id, 2, None).is_none());
        assert_eq!(chats.review(now, false).due.len(), 1);
    }

    #[test]
    fn a_refused_launch_is_retried() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        chats.insert_loaded(pane, chat.clone(), vec![limited(2, Some(1000))]);
        let now = 2000;
        let due = chats.review(now, false).due[0];
        assert!(!due.live);
        assert!(chats.begin_launch(&due, now));
        // The launch failed: no second one until the backoff.
        assert!(!chats.begin_launch(&due, now));
        assert!(chats.review(now + 1, false).due.is_empty());
        let due = chats.review(now + backoff(0), false).due[0];
        assert!(chats.begin_launch(&due, now + backoff(0)));
        // This one's host attaches: the resume goes to it at once.
        let (tx, mut rx) = mpsc::unbounded_channel();
        chats.attach(pane, chat.clone(), true, tx);
        let now = now + backoff(0) + 1;
        let due = chats.review(now, false).due[0];
        assert!(due.live);
        assert_eq!(chats.deliver(&due, now), Ok(true));
        assert!(resume_sent(&mut rx));
    }

    #[test]
    fn a_resume_lost_with_its_host_is_sent_again() {
        let (chats, pane, chat, conn, mut rx) = paused();
        let now = 2000;
        let due = chats.review(now, false).due[0];
        assert_eq!(chats.deliver(&due, now), Ok(true));
        assert!(resume_sent(&mut rx));
        // The host went before the agent took it; a new one gets it once
        // the old had a moment to come back and replay what it took.
        assert!(chats.detach(pane, conn));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let info = chats.info(pane).unwrap();
        assert_eq!(info.id, chat);
        chats.attach(pane, info, true, tx);
        assert!(chats.review(now + 1, false).due.is_empty());
        let due = chats.review(now + REHOST_WAIT, false).due[0];
        assert_eq!(chats.deliver(&due, now + REHOST_WAIT), Ok(true));
        assert!(resume_sent(&mut rx));
    }

    #[test]
    fn a_paused_pane_waits_without_a_host() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let chat = info();
        let background = at(
            1,
            ChatEvent::Background {
                tasks: vec![super::super::event::BackgroundTask {
                    id: "a".into(),
                    kind: super::super::event::BackgroundKind::Shell,
                    description: "a".into(),
                }],
            },
        );
        chats.insert_loaded(pane, chat, vec![background, limited(2, Some(1000))]);
        // After a restart, before the reset: waiting, saying when it
        // resumes, despite the background work.
        let review = chats.review(500, false);
        let [(shown_pane, _, Some(shown))] = &review.shown[..] else {
            panic!("{:?}", review.shown.len())
        };
        assert_eq!(*shown_pane, pane);
        assert_eq!(shown.state, AgentState::Waiting);
        assert!(shown.message.as_ref().unwrap().contains("resumes at"));
        // Given once.
        assert!(chats.review(500, false).shown.is_empty());
        // Ended with the pause.
        chats.dont_resume(pane, 2).unwrap();
        let review = chats.review(500, false);
        assert!(matches!(&review.shown[..], [(_, _, None)]));
    }

    #[test]
    fn a_saved_chat_says_whether_it_ended_on_a_limit() {
        let dir = TempDir::new();
        let path = dir.0.join("chat.jsonl");
        let line = |event: ChatEvent| serde_json::to_string(&at(1, event)).unwrap();
        let limited = line(ChatEvent::TurnEnded {
            reason: TurnEnd::UsageLimit,
            usage: None,
            message: None,
            resets_at: Some(5),
        });
        let text = format!(
            "{limited}\n{}\n",
            line(ChatEvent::Error {
                message: "x".into()
            })
        );
        std::fs::write(&path, &text).unwrap();
        assert!(ended_on_limit(&path));
        std::fs::write(&path, format!("{text}{}\n", line(ChatEvent::TurnStarted))).unwrap();
        assert!(!ended_on_limit(&path));
    }

    fn failed(seq: u64, unsent: Option<&str>) -> SeqEvent {
        at(
            seq,
            ChatEvent::StartFailed {
                message: "too old".into(),
                unsent: unsent.map(str::to_owned),
                model: None,
                effort: None,
            },
        )
    }

    #[test]
    fn a_failed_start_keeps_a_usage_limit_pause_and_backs_off() {
        let (chats, pane, _, conn, _rx) = paused();
        let pause = chats.pause_of(pane).unwrap();
        assert!(chats.detach(pane, conn));
        let now = super::super::limit::now_seconds() + REHOST_WAIT + 1;
        let due = chats.review(now, false).due[0];
        assert!(!due.live);
        assert!(chats.begin_launch(&due, now));

        // The host it starts gets the resume at once, but its agent can't run.
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (last, conn, _) = chats.attach(pane, chats.info(pane).unwrap(), true, tx);
        assert_eq!(last, 2);
        let due = chats.review(now, false).due[0];
        assert!(chats.deliver(&due, now).unwrap());
        assert!(resume_sent(&mut rx));
        let changes = chats
            .host_events(pane, conn, vec![failed(3, None)])
            .unwrap();
        assert_eq!(changes.start_failure, Some(Some("too old".into())));
        assert!(chats.detach(pane, conn));

        let state = chats.state(pane).unwrap();
        assert_eq!(state.last_turn.unwrap().reason, TurnEnd::UsageLimit);
        assert_eq!(state.start_failure.unwrap().message, "too old");
        assert_eq!(chats.pause_of(pane), Some(pause));
        let (_, shown) = chats.shown(pane).unwrap();
        assert_eq!((shown.state, shown.failure), (AgentState::Waiting, None));
        // Tried again, though not every few seconds.
        let review = chats.review(now + REHOST_WAIT + 1, false);
        assert!(review.due.is_empty() && review.next.unwrap() > 60);
        assert_eq!(chats.review(now + 15 * 60, false).due.len(), 1);

        // An agent that starts takes the reason away and resumes.
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chats.info(pane).unwrap(), true, tx);
        assert_eq!(chats.start_failure(pane), None);
        let info = ChatEvent::SessionInfo {
            info: Default::default(),
        };
        let changes = chats.host_events(pane, conn, vec![at(4, info)]).unwrap();
        assert_eq!(changes.start_failure, Some(None));
        assert_eq!(chats.state(pane).unwrap().start_failure, None);
        let later = now + 60 * 60;
        let due = chats.review(later, false).due[0];
        assert!(chats.deliver(&due, later).unwrap());
        assert!(resume_sent(&mut rx));
    }

    #[test]
    fn a_prompt_waiting_for_the_agent_to_start_shows_as_working() {
        let chats = Chats::default();
        let pane = Uuid::new_v4();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, info(), true, tx);
        let state = || chats.shown(pane).unwrap().1.state;
        assert_eq!(state(), AgentState::Idle);
        let shown = chats.set_waiting(pane, conn, true).unwrap();
        assert_eq!(shown.state, AgentState::Working);
        assert_eq!(chats.set_waiting(pane, conn + 1, false), None);
        // No gap once its turn starts.
        chats.host_events(pane, conn, vec![at(1, ChatEvent::TurnStarted)]);
        assert_eq!(chats.set_waiting(pane, conn, false), None);
        assert_eq!(state(), AgentState::Working);
        // A failed start ends the wait.
        chats.set_waiting(pane, conn, true);
        chats.host_events(pane, conn, vec![failed(2, None)]);
        assert_eq!(state(), AgentState::Done);

        // A pause isn't hidden.
        let (chats, pane, _, conn, _rx) = paused();
        assert_eq!(chats.set_waiting(pane, conn, true), None);
        assert_eq!(chats.shown(pane).unwrap().1.state, AgentState::Waiting);
    }

    #[test]
    fn failed_starts_are_saved_with_what_wasnt_sent() {
        let dir = TempDir::new();
        let chats = Chats::default();
        *chats.dir.lock().unwrap() = Some(dir.0.clone());
        let pane = Uuid::new_v4();
        let chat = info();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), true, tx);
        chats.host_events(pane, conn, vec![failed(1, Some("hello"))]);
        let (_, shown) = chats.shown(pane).unwrap();
        assert_eq!(shown.failure.as_deref(), Some("too old"));
        let error = chats
            .send(pane, HostCommand::prompt("more"), false)
            .unwrap_err();
        assert!(error.contains("too old"), "{error}");
        // Its host reconnects only to know it was told, then takes nothing more.
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (_, conn, _) = chats.attach(pane, chat.clone(), false, tx);
        chats.set_waiting(pane, conn, true);
        chats.accept(pane, conn);
        let (_, shown) = chats.shown(pane).unwrap();
        assert_eq!(shown.failure.as_deref(), Some("too old"));
        assert!(chats
            .send(pane, HostCommand::prompt("more"), false)
            .is_err());
        assert!(matches!(
            rx.try_recv(),
            Ok(ServerToHost::Accepted { last_seq: 1 })
        ));
        assert!(rx.try_recv().is_err());
        chats.save_all();

        let restarted = Chats::default();
        let (saved, events) = load(&dir.0, &chat).unwrap();
        restarted.insert_loaded(pane, saved, events);
        let failure = restarted.start_failure(pane).unwrap();
        assert_eq!(failure.unsent.as_deref(), Some("hello"));
    }

    #[test]
    fn a_launch_no_host_took_is_said_in_a_chat_that_covers_its_pane() {
        let (chats, pane, chat, conn, _rx) = paused();
        chats.detach(pane, conn);
        let launch = Launch {
            chat: Some(chat),
            prompt: Some("hello".into()),
            ..Launch::default()
        };
        let started = chats.set_launch(pane, launch.clone()).unwrap();
        assert!(chats.set_launch(pane, launch.clone()).is_none());
        let expire = |id, after| chats.expire_launch(pane, id, Instant::now() + after);
        assert!(matches!(
            expire(started, Duration::ZERO),
            Expiry::Pending(_)
        ));
        assert!(matches!(expire(started, LAUNCH_TIMEOUT), Expiry::Failed(_)));
        let failure = chats.start_failure(pane).unwrap();
        assert_eq!((failure.seq, failure.unsent.as_deref()), (3, Some("hello")));
        assert!(chats.paused(pane));

        // So is one a host fetched, once, and never linked for.
        let started = chats.set_launch(pane, launch.clone()).unwrap();
        assert_eq!(chats.take_launch(pane), Some(launch.clone()));
        assert_eq!(chats.take_launch(pane), None);
        assert!(chats.set_launch(pane, launch.clone()).is_none());
        assert!(
            matches!(expire(started, LAUNCH_TIMEOUT * 2), Expiry::Failed(m) if m.contains("connect"))
        );
        let failure = chats.start_failure(pane).unwrap();
        assert_eq!((failure.seq, failure.unsent.as_deref()), (4, Some("hello")));
        // Linking late, it goes on from there, and its prompt is sent once.
        let (tx, _rx) = mpsc::unbounded_channel();
        let (last, conn, _) = chats.attach(pane, chats.info(pane).unwrap(), true, tx);
        assert_eq!(last, 4);
        let sent = ChatEvent::UserMessage {
            text: "hello".into(),
            images: 0,
            queued: false,
            now: false,
            automated: true,
        };
        chats.host_events(pane, conn, vec![at(5, sent)]).unwrap();
        assert_eq!(chats.state(pane).unwrap().start_failure, None);
        chats.detach(pane, conn);

        // A retry's own time counts, not the last one's.
        let first = chats.set_launch(pane, launch.clone()).unwrap();
        chats.launches.lock().unwrap().get_mut(&pane).unwrap().since -= LAUNCH_TIMEOUT;
        let second = chats.set_launch(pane, launch).unwrap();
        assert_eq!(expire(first, LAUNCH_TIMEOUT * 2), Expiry::Settled);
        assert!(chats.take_launch(pane).is_some());
        // One whose host links isn't given up.
        let (tx, _rx) = mpsc::unbounded_channel();
        chats.attach(pane, chats.info(pane).unwrap(), true, tx);
        assert_eq!(expire(second, LAUNCH_TIMEOUT * 2), Expiry::Settled);
        assert_eq!(chats.start_failure(pane), None);
    }
}
