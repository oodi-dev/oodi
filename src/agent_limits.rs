//! Subscription limits, read from the agent CLIs without sending a prompt.
//!
//! Each read starts the CLI, so it does its own auth and oodi never touches a
//! credential. Readers share results per member and agent for `CACHE_FOR`, or
//! `LAUNCH_CACHE_FOR` before a task step starts. Refreshes get `REFRESH_WAIT`.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::ErrorKind;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::{extract::State, http::StatusCode, routing::get, Json, Router};
use serde::Serialize;
use serde_json::{json, Value};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::agent_launch;
use crate::agents::AgentCli;
use crate::team::RunAs;
use crate::AppState;

/// How old the limits may be that decide whether a task step starts.
const LAUNCH_CACHE_FOR: Duration = Duration::from_secs(290);
const CACHE_FOR: Duration = Duration::from_secs(50);
/// A failed read keeps the last limits this long, so a network blip doesn't hide them.
const KEEP_AFTER_FAILURE: Duration = Duration::from_secs(600);
/// How long a request waits for refreshes it started, so fast CLIs answer fresh.
const REFRESH_WAIT: Duration = Duration::from_secs(3);
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(15);
const EXIT_TIMEOUT: Duration = Duration::from_secs(2);
const SHELL_PATH_TIMEOUT: Duration = Duration::from_secs(10);
/// How often to ask the pane shell again while a CLI is on no known `PATH`.
const SHELL_PATH_RETRY: Duration = Duration::from_secs(600);
/// Shell startup can print anything, even on the line of an unterminated escape.
#[cfg(unix)]
const SHELL_PATH_MARKER: &str = "__oodi_path__";
/// Codex and Antigravity don't grade their windows; Claude's come graded.
const WARNING_PERCENT: f64 = 80.0;
const CODEX_DEFAULT_LIMIT: &str = "codex";
/// JSON-RPC invalid request: Codex's answer without a ChatGPT login.
const CODEX_NOT_SUBSCRIBED: i64 = -32600;

/// `--safe-mode` skips hooks, MCP servers, and plugins, keeping the login.
/// `--bare` wouldn't: it never reads OAuth credentials.
pub(crate) const CLAUDE_ARGS: &[&str] = &[
    "-p",
    "--safe-mode",
    "--no-session-persistence",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
];
pub(crate) const CODEX_ARGS: &[&str] = &["app-server"];
/// Answered locally, without a model turn.
const AGY_ARGS: &[&str] = &["-p", "/usage", "--output-format", "json"];
pub(crate) const AGY_PROGRAM: &str = AgentCli::Agy.program();
/// agy's exit status when there is no account quota, as with an API key.
const AGY_NO_QUOTA: i32 = 2;
/// Asks Grok's background service, without a model turn.
const GROK_ARGS: &[&str] = &["usage", "--json"];

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub enum LimitType {
    Session,
    Weekly,
    Model,
    Other,
}

fn window_type(minutes: Option<u64>) -> LimitType {
    match minutes {
        Some(300) => LimitType::Session,
        Some(10080) => LimitType::Weekly,
        _ => LimitType::Other,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub enum LimitSeverity {
    Normal,
    Warning,
    Critical,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct AgentLimit {
    pub r#type: LimitType,
    pub label: String,
    pub percent: f64,
    /// Unix seconds.
    pub resets_at: Option<f64>,
    pub severity: LimitSeverity,
    #[serde(skip)]
    pub(crate) allows_overage: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct AgentLimits {
    pub cli: AgentCli,
    pub agent: String,
    /// As the CLI reports it, e.g. `max` or `prolite`.
    pub plan: Option<String>,
    /// Unix seconds of the last successful read.
    pub updated_at: f64,
    pub limits: Vec<AgentLimit>,
    /// A read was due or under way when the reply was sent, so a poll soon may get newer limits.
    pub refreshing: bool,
}

/// `Ok(None)` means no limits apply, such as with an API key or no login.
type Read = Result<Option<AgentLimits>, String>;

#[derive(Default)]
struct Slot {
    limits: Option<AgentLimits>,
    read_at: Option<Instant>,
    /// When the last read, successful or not, ended.
    fetched_at: Option<Instant>,
    /// Log only changed errors across repeated polls.
    error: Option<String>,
}

impl Slot {
    fn due(&self, now: Instant, cache: Duration) -> bool {
        self.fetched_at
            .is_none_or(|at| now.duration_since(at) >= cache)
    }

    // A failed refresh can be cached beyond the last good reading's lifetime.
    fn cached(&self, now: Instant) -> Option<&AgentLimits> {
        if self.error.is_some() && now.duration_since(self.read_at?) >= KEEP_AFTER_FAILURE {
            return None;
        }
        self.limits.as_ref()
    }

    fn update(&mut self, read: Read, now: Instant) {
        self.fetched_at = Some(now);
        match read {
            Ok(limits) => {
                self.limits = limits;
                self.read_at = Some(now);
                self.error = None;
            }
            Err(error) => {
                if self.error.as_ref() != Some(&error) {
                    tracing::warn!("agent limits: {error}");
                    self.error = Some(error);
                }
            }
        }
    }
}

impl AgentCli {
    pub(crate) fn probe_program(self) -> OsString {
        match self {
            // Resolve agy on the selected PATH before checking its version.
            Self::Agy | Self::Opencode => self.program().into(),
            Self::Claude | Self::Codex | Self::Grok | Self::Copilot => {
                agent_launch::program(self, &|key| std::env::var_os(key))
            }
        }
    }

    fn limit_path_policy(self) -> AskShell {
        match self {
            Self::Claude | Self::Codex => AskShell::Retry,
            Self::Agy | Self::Grok | Self::Opencode | Self::Copilot => AskShell::Once,
        }
    }

    async fn read_limits(self, path: Option<OsString>, run_as: RunAs) -> Read {
        match self {
            Self::Claude => read_claude(path, &run_as).await,
            Self::Codex => read_codex(path, &run_as).await,
            Self::Agy => read_agy(path, &run_as).await,
            // OpenCode stats reports past use, not provider quotas.
            Self::Opencode => Ok(None),
            Self::Copilot => match copilot_request(path, &run_as, "account.getQuota").await? {
                Some(result) => parse_copilot(&result, now_seconds()),
                None => Ok(None),
            },
            Self::Grok => read_grok(path, &run_as).await,
        }
    }
}

/// One agent's limits, refreshed on its own, so a slow CLI holds up no other.
#[derive(Default)]
struct Reader {
    slot: std::sync::Mutex<Slot>,
    /// Held across a read, so concurrent tabs share it.
    reading: Mutex<()>,
}

impl Reader {
    fn slot(&self) -> std::sync::MutexGuard<'_, Slot> {
        self.slot.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Concurrent requests share one read: those behind it find it done.
    async fn refresh(&self, cache: Duration, read: impl std::future::Future<Output = Read>) {
        let _reading = self.reading.lock().await;
        if !self.slot().due(Instant::now(), cache) {
            return;
        }
        let read = read.await;
        self.slot().update(read, Instant::now());
    }

    /// Starts a read if one is due and none is under way, and calls `done`
    /// after it. Whether one is due or under way.
    fn read_in_background(
        &'static self,
        cache: Duration,
        done: impl FnOnce() + Send + 'static,
        read: impl std::future::Future<Output = Read> + Send + 'static,
    ) -> bool {
        let Ok(reading) = self.reading.try_lock() else {
            return self.slot().due(Instant::now(), cache);
        };
        if !self.slot().due(Instant::now(), cache) {
            return false;
        }
        tokio::spawn(async move {
            let read = read.await;
            self.slot().update(read, Instant::now());
            drop(reading);
            done();
        });
        true
    }
}

static LIMIT_AGENTS: LazyLock<Vec<AgentCli>> = LazyLock::new(|| {
    AgentCli::ALL
        .into_iter()
        .filter(|agent| agent.supports_plan_limits())
        .collect()
});

fn limit_index(agent: AgentCli) -> Option<usize> {
    LIMIT_AGENTS.iter().position(|&cli| cli == agent)
}

type Readers = [Reader];

/// Per member (`RunAs::key`), `None` for the server: each has their own logins.
static READERS: LazyLock<std::sync::Mutex<HashMap<Option<Uuid>, &'static Readers>>> =
    LazyLock::new(Default::default);
type SharedShellPath = Arc<Mutex<ShellPath>>;

/// Per member, as their shells' startup files differ, each locked on its
/// own, so one member's slow shell holds up no one else. Shared with the
/// Health tab, so it finds the CLIs where limits run them.
static SHELL_PATH: LazyLock<std::sync::Mutex<HashMap<Option<Uuid>, SharedShellPath>>> =
    LazyLock::new(Default::default);

/// The readers of `key`'s limits, made on first use. Members are few, so
/// they're kept for the server's lifetime.
fn readers(key: Option<Uuid>) -> &'static Readers {
    let mut readers = READERS.lock().unwrap_or_else(|e| e.into_inner());
    readers.entry(key).or_insert_with(|| {
        let readers: Vec<_> = LIMIT_AGENTS.iter().map(|_| Reader::default()).collect();
        readers.leak()
    })
}

/// `key`'s readers, if any were made.
fn existing_readers(key: Option<Uuid>) -> Option<&'static Readers> {
    let readers = READERS.lock().unwrap_or_else(|e| e.into_inner());
    readers.get(&key).copied()
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/agent-limits", get(limits))
}

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/agent-limits",
    tag = "Agents",
    operation_id = "agent-limits",
    summary = "Subscription limits",
    description = "How much of each subscription limit Claude Code, Codex, Antigravity, Grok Build, and GitHub Copilot accounts on the server have used, and when each resets. Agents using an API key, or not logged in, aren't listed. In team mode, a member gets the limits of their own logins, as the CLIs run in their home.",
    responses(
        (status = 200, description = "Each logged-in agent's limits", body = Vec<AgentLimits>),
        (status = 500, description = "The member's home can't be made", body = String),
    ),
))]
pub(crate) async fn limits(
    State(state): State<AppState>,
) -> Result<Json<Vec<AgentLimits>>, (StatusCode, String)> {
    let run_as = RunAs::actor()
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error))?;
    let readers = readers(run_as.key());
    if readers
        .iter()
        .any(|reader| reader.slot().due(Instant::now(), CACHE_FOR))
    {
        let shell = state.read().await.shell().to_owned();
        let finding = run_as.clone();
        let paths = async move { agent_paths(&shell, &finding).await };
        refresh_due(readers, CACHE_FOR, REFRESH_WAIT, paths, move |i, paths| {
            LIMIT_AGENTS[i].read_limits(paths[i].clone(), run_as.clone())
        })
        .await;
    }
    Ok(Json(reply(readers, Instant::now(), CACHE_FOR)))
}

/// When the agent's exhausted subscription limit resets (the latest, if
/// several are), in Unix seconds, for a chat paused on a usage limit its
/// agent gave no reset for, read as `run_as` (the pane's owner). Reads the
/// limits first if they're due.
pub(crate) async fn exhausted_reset(
    state: &AppState,
    agent: AgentCli,
    run_as: RunAs,
) -> Option<u64> {
    let i = limit_index(agent)?;
    let reader = &readers(run_as.key())[i];
    if reader.slot().due(Instant::now(), CACHE_FOR) {
        let shell = state.read().await.shell().to_owned();
        let paths = agent_paths(&shell, &run_as).await;
        reader
            .refresh(CACHE_FOR, agent.read_limits(paths[i].clone(), run_as))
            .await;
    }
    exhausted(reader.slot().cached(Instant::now())?, now_seconds())
}

/// As `exhausted_reset`, from the limits last read under `key`
/// (`RunAs::key_for`), without reading them: for the task runner, which holds launches
/// of an agent until then. `read_before_launch` keeps them recent.
pub(crate) fn last_exhausted(agent: AgentCli, key: Option<Uuid>) -> Option<u64> {
    let readers = existing_readers(key)?;
    exhausted(
        readers[limit_index(agent)?].slot().cached(Instant::now())?,
        now_seconds(),
    )
}

/// Reads the agent's limits as `run_as` in the background if they're too old
/// to start a task step on, then calls `done`. Whether the step should wait
/// for a read. Failed reads end too, so it never waits for long.
pub(crate) fn read_before_launch(
    state: &AppState,
    agent: AgentCli,
    run_as: RunAs,
    done: impl FnOnce() + Send + 'static,
) -> bool {
    // Unit tests run no real CLIs.
    if cfg!(test) {
        return false;
    }
    let Some(i) = limit_index(agent) else {
        return false;
    };
    let state = state.clone();
    let reader = &readers(run_as.key())[i];
    reader.read_in_background(LAUNCH_CACHE_FOR, done, async move {
        let shell = state.read().await.shell().to_owned();
        let paths = agent_paths(&shell, &run_as).await;
        agent.read_limits(paths[i].clone(), run_as).await
    })
}

/// Sets the limits last read as the server, for tests.
#[cfg(all(test, unix))]
pub(crate) fn set_last_read(agent: AgentCli, limits: Option<AgentLimits>) {
    readers(None)[limit_index(agent).unwrap()].slot().limits = limits;
}

/// The latest reset of the limits used up and not yet reset at `now`.
fn exhausted(limits: &AgentLimits, now: f64) -> Option<u64> {
    limits
        .limits
        .iter()
        .filter(|limit| limit.percent >= 100.0 && !limit.allows_overage)
        .filter_map(|limit| limit.resets_at)
        .filter(|at| *at > now)
        .map(|at| at.ceil() as u64)
        .max()
}

/// The limits each reader has, marked `refreshing` while a read is due or under way.
fn reply(readers: &[Reader], now: Instant, cache: Duration) -> Vec<AgentLimits> {
    readers
        .iter()
        .filter_map(|reader| {
            let slot = reader.slot();
            let mut limits = slot.cached(now)?.clone();
            limits.refreshing = slot.due(now, cache) || reader.reading.try_lock().is_err();
            Some(limits)
        })
        .collect()
}

/// Refreshes the readers that are due, in the background. A first read is
/// waited for; later ones, and finding the CLIs for them, get `wait`, then go
/// on behind the last limits.
async fn refresh_due<P, F, Fut>(
    readers: &'static [Reader],
    cache: Duration,
    wait: Duration,
    paths: impl std::future::Future<Output = P> + Send + 'static,
    read: F,
) where
    P: Send + 'static,
    F: Fn(usize, &P) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Read> + Send + 'static,
{
    let deadline = tokio::time::Instant::now() + wait;
    let now = Instant::now();
    let mut due = Vec::new();
    let mut first = Vec::new();
    for (i, reader) in readers.iter().enumerate() {
        let slot = reader.slot();
        if slot.due(now, cache) {
            due.push(i);
            if slot.fetched_at.is_none() {
                first.push(i);
            }
        }
    }
    if due.is_empty() {
        return;
    }
    let (send, started) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let paths = paths.await;
        let refreshes: Vec<_> = due
            .into_iter()
            .map(|i| (i, tokio::spawn(readers[i].refresh(cache, read(i, &paths)))))
            .collect();
        let _ = send.send(refreshes);
    });
    let waiting = {
        let first = first.clone();
        async move {
            let Ok(refreshes) = started.await else {
                return;
            };
            let (firsts, later): (Vec<_>, Vec<_>) =
                refreshes.into_iter().partition(|(i, _)| first.contains(i));
            let firsts = futures_util::future::join_all(firsts.into_iter().map(|(_, task)| task));
            let later = futures_util::future::join_all(later.into_iter().map(|(_, task)| task));
            let _ = tokio::join!(firsts, tokio::time::timeout_at(deadline, later));
        }
    };
    if first.is_empty() {
        let _ = tokio::time::timeout_at(deadline, waiting).await;
    } else {
        waiting.await;
    }
}

fn now_seconds() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

/// Keep paths in reader order. A missing agy or grok alone doesn't restart the shell.
async fn agent_paths(shell: &str, run_as: &RunAs) -> Vec<Option<OsString>> {
    let mut paths = vec![None; LIMIT_AGENTS.len()];
    for ask in [AskShell::Retry, AskShell::Once] {
        let (indices, programs): (Vec<_>, Vec<_>) = LIMIT_AGENTS
            .iter()
            .enumerate()
            .filter(|(_, agent)| agent.limit_path_policy() == ask)
            .map(|(i, agent)| (i, agent.probe_program()))
            .unzip();
        let found = probe_paths(shell, &programs, ask, run_as).await;
        for (i, path) in indices.into_iter().zip(found) {
            paths[i] = path;
        }
    }
    paths
}

/// When a program missing from both `PATH`s starts the shell.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum AskShell {
    /// Every `SHELL_PATH_RETRY`, for requests a person made.
    Retry,
    /// Only if it was never asked, for background polling.
    Once,
}

/// The `PATH` each program runs with as `run_as`, `None` for the server's
/// own; `run_as` then puts a member's directories first (`RunAs::apply`).
pub(crate) async fn programs_paths<const N: usize>(
    shell: &str,
    programs: [OsString; N],
    ask: AskShell,
    run_as: &RunAs,
) -> [Option<OsString>; N] {
    probe_paths(shell, &programs, ask, run_as)
        .await
        .try_into()
        .expect("one path per program")
}

pub(crate) async fn probe_paths(
    shell: &str,
    programs: &[OsString],
    ask: AskShell,
    run_as: &RunAs,
) -> Vec<Option<OsString>> {
    let server = run_as.search_path(None);
    let entry = SHELL_PATH
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(run_as.key())
        .or_default()
        .clone();
    let mut shell_path = entry.lock().await;
    let shell_path = shell_path
        .refresh(
            shell,
            programs,
            server.as_deref(),
            Instant::now(),
            ask,
            run_as,
        )
        .await;
    programs
        .iter()
        .map(|program| agent_path(program, server.as_deref(), shell_path))
        .collect()
}

/// `program` in `path`, as exec would find it (on Windows, with `.exe`,
/// `.cmd`, or `.bat` when it has no extension).
pub(crate) fn find_in(program: &OsStr, path: &OsStr) -> Option<std::path::PathBuf> {
    #[cfg(windows)]
    if Path::new(program).extension().is_none() {
        return agent_launch::windows_program(program.to_str()?, path);
    }
    std::env::split_paths(path)
        .map(|dir| dir.join(program))
        .find(|file| is_executable(file))
}

fn on_path(program: &OsStr, path: &OsStr) -> bool {
    find_in(program, path).is_some()
}

/// Whether exec would run it; its `PATH` search skips anything else.
#[cfg(unix)]
pub(crate) fn is_executable(file: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(file.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `path` is a valid C string for the duration of the call.
    file.is_file() && unsafe { libc::access(path.as_ptr(), libc::X_OK) } == 0
}

#[cfg(not(unix))]
pub(crate) fn is_executable(file: &Path) -> bool {
    file.is_file()
}

/// The `PATH` for a CLI the server's own can't find.
fn agent_path(program: &OsStr, server: Option<&OsStr>, shell: Option<&OsStr>) -> Option<OsString> {
    if server.is_some_and(|path| on_path(program, path)) {
        return None;
    }
    shell.map(Into::into)
}

/// The `PATH` panes get. A service's lacks what shell startup adds, like `~/.local/bin`.
#[derive(Default)]
struct ShellPath {
    value: Option<OsString>,
    asked_at: Option<Instant>,
}

impl ShellPath {
    /// Asks only while a program is on neither `PATH`, starting no shell when all are found.
    async fn refresh(
        &mut self,
        shell: &str,
        programs: &[OsString],
        server: Option<&OsStr>,
        now: Instant,
        ask: AskShell,
        run_as: &RunAs,
    ) -> Option<&OsStr> {
        let found = programs.iter().all(|program| {
            [server, self.value.as_deref()]
                .into_iter()
                .flatten()
                .any(|path| on_path(program, path))
        });
        let due = self
            .asked_at
            .is_none_or(|at| ask == AskShell::Retry && now.duration_since(at) >= SHELL_PATH_RETRY);
        if !found && due {
            self.asked_at = Some(now);
            match shell_path(shell, SHELL_PATH_TIMEOUT, run_as).await {
                Ok(path) => self.value = Some(path),
                Err(error) => tracing::warn!("no PATH from {shell}: {error}"),
            }
        }
        self.value.as_deref()
    }
}

#[cfg(unix)]
async fn shell_path(shell: &str, timeout: Duration, run_as: &RunAs) -> Result<OsString, String> {
    let mut command = Command::new(shell);
    // As a member's panes start it, reading their startup files.
    run_as.apply(command.as_std_mut(), None);
    command
        // Interactive but not login, as panes start it: the two read different files.
        .args([
            "-i",
            "-c",
            &format!("echo {SHELL_PATH_MARKER}; exec printenv PATH"),
        ])
        .env("TERM", "xterm-256color")
        .env("TERM_PROGRAM", "oodi")
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // SAFETY: only an async-signal-safe call. No controlling terminal, or an
    // interactive shell would take over the one the server runs in.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = command.spawn().map_err(|error| error.to_string())?;
    // `setsid` made it a group leader. Startup may wait on a child, which must die with it.
    let tree = crate::health::ProcessTree::new(&child);
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| "timed out".to_string())?
        .map_err(|error| error.to_string())?;
    if let Some(tree) = tree {
        tree.release();
    }
    parse_shell_path(&output.stdout).ok_or_else(|| "no PATH in its output".into())
}

#[cfg(not(unix))]
async fn shell_path(_shell: &str, _timeout: Duration, _run_as: &RunAs) -> Result<OsString, String> {
    Err("unsupported".into())
}

#[cfg(unix)]
fn parse_shell_path(output: &[u8]) -> Option<OsString> {
    use std::os::unix::ffi::OsStrExt;
    let mut lines = output.split(|byte| *byte == b'\n');
    lines.find(|line| line.ends_with(SHELL_PATH_MARKER.as_bytes()))?;
    let path = OsStr::from_bytes(lines.next()?);
    // Others would resolve against the CLI's working directory, the shared temp dir.
    let dirs: Vec<_> = std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .collect();
    if dirs.is_empty() {
        return None;
    }
    std::env::join_paths(dirs).ok()
}

async fn read_claude(path: Option<OsString>, run_as: &RunAs) -> Read {
    let reply = exchange(
        AgentCli::Claude.probe_program(),
        path,
        run_as,
        CLAUDE_ARGS,
        Requests::JsonLines(&[json!({
            "type": "control_request",
            "request_id": "usage",
            "request": { "subtype": "get_usage", "skip_behaviors": true },
        })]),
        READ_TIMEOUT,
        |mut message| {
            (message["type"] == "control_response" && message["response"]["request_id"] == "usage")
                .then(|| message["response"].take())
        },
    )
    .await?;
    if reply["subtype"] != "success" {
        return Err("Claude Code refused get_usage".into());
    }
    parse_claude(&reply["response"], now_seconds())
}

async fn read_codex(path: Option<OsString>, run_as: &RunAs) -> Read {
    let reply = exchange(
        AgentCli::Codex.probe_program(),
        path,
        run_as,
        CODEX_ARGS,
        Requests::JsonLines(&[
            json!({
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "oodi", "version": env!("CARGO_PKG_VERSION") } },
            }),
            json!({ "method": "initialized" }),
            json!({
                "id": 2,
                "method": "account/rateLimits/read",
                "params": { "excludeResetCreditDetails": true },
            }),
        ]),
        READ_TIMEOUT,
        |message| (message["id"] == 2).then_some(message),
    )
    .await?;
    parse_codex(&reply, now_seconds())
}

/// Answers `/usage` itself only from 1.1.11; older ones would send it as a prompt.
const AGY_MIN_VERSION: [u64; 3] = [1, 1, 11];
const AGY_VERSION_TIMEOUT: Duration = Duration::from_secs(5);

async fn read_agy(path: Option<OsString>, run_as: &RunAs) -> Read {
    let program = run_as
        .search_path(path.as_deref())
        .and_then(|search| find_in(OsStr::new(AGY_PROGRAM), &search))
        .ok_or_else(|| format!("{AGY_PROGRAM}: not found"))?;
    read_agy_at(&program, path, run_as, READ_TIMEOUT).await
}

/// Checks the version of the same executable first, so no read can start a
/// model turn.
async fn read_agy_at(
    program: &Path,
    path: Option<OsString>,
    run_as: &RunAs,
    timeout: Duration,
) -> Read {
    // With the `PATH` it reads with, which a shim may need.
    let probed = run_to_end(
        program,
        path.clone(),
        run_as,
        &["--version"],
        AGY_VERSION_TIMEOUT,
    )
    .await?;
    let output = String::from_utf8_lossy(&probed.stdout);
    let version = probed
        .status
        .success()
        .then(|| crate::system_info::version(&output))
        .flatten()
        .ok_or_else(|| format!("{AGY_PROGRAM}: no version, so /usage may not be safe"))?;
    if !version_at_least(version, AGY_MIN_VERSION) {
        return Err(format!(
            "{AGY_PROGRAM} {version} predates 1.1.11, which answers /usage without a model turn"
        ));
    }
    let output = run_to_end(program, path, run_as, AGY_ARGS, timeout).await?;
    if output.status.code() == Some(AGY_NO_QUOTA) {
        return Ok(None);
    }
    if !output.status.success() {
        return Err(format!("{AGY_PROGRAM} /usage failed: {}", output.status));
    }
    let reply = String::from_utf8_lossy(&output.stdout)
        .lines()
        .rev()
        .find_map(|line| serde_json::from_str::<Value>(line).ok())
        .ok_or_else(|| format!("{AGY_PROGRAM} /usage printed no JSON"))?;
    parse_agy(&reply, now_seconds())
}

async fn read_grok(path: Option<OsString>, run_as: &RunAs) -> Read {
    let name = AgentCli::Grok.probe_program();
    let program = run_as
        .search_path(path.as_deref())
        .and_then(|search| find_in(&name, &search))
        .ok_or("grok: not found")?;
    let output = run_to_end(&program, path, run_as, GROK_ARGS, READ_TIMEOUT).await?;
    let reply = serde_json::from_slice::<Value>(&output.stdout).ok();
    match reply {
        Some(reply) => parse_grok(&reply, now_seconds()),
        // Not signed in, or limits managed by a team, print no JSON.
        None if !output.status.success() => Ok(None),
        None => Err("grok usage printed no JSON".into()),
    }
}

/// One limit for the plan, as `grok usage --json` reports it.
fn parse_grok(reply: &Value, now: f64) -> Read {
    if reply["status"] != "ok" {
        return Err(format!(
            "grok usage: {}",
            reply["status"].as_str().unwrap_or("no status")
        ));
    }
    let Some(percent) = reply["usedPercent"].as_f64() else {
        return Ok(None);
    };
    let percent = percent.clamp(0.0, 100.0);
    let (label, kind) = match reply["period"].as_str() {
        Some("weekly") => ("Weekly".into(), LimitType::Weekly),
        Some(period) if !period.is_empty() => (capitalized(period), LimitType::Other),
        _ => ("Plan".into(), LimitType::Other),
    };
    Ok(Some(AgentLimits {
        cli: AgentCli::Grok,
        agent: "Grok".into(),
        plan: reply["plan"].as_str().map(str::to_owned),
        updated_at: now,
        limits: vec![AgentLimit {
            r#type: kind,
            allows_overage: false,
            label,
            percent,
            resets_at: reply["resetsAt"]
                .as_str()
                .and_then(|at| OffsetDateTime::parse(at, &Rfc3339).ok())
                .map(|at| at.unix_timestamp() as f64),
            severity: graded(percent),
        }],
        refreshing: false,
    }))
}

/// Whether a dotted version is `min` or newer; a missing part counts as 0.
pub(crate) fn version_at_least(version: &str, min: [u64; 3]) -> bool {
    let mut parts = version
        .split(['.', '-', '+'])
        .map(|part| part.parse::<u64>());
    let mut have = [0; 3];
    for slot in &mut have {
        match parts.next() {
            Some(Ok(part)) => *slot = part,
            Some(Err(_)) => return false,
            None => break,
        }
    }
    have >= min
}

/// Runs `program` to its exit as `run_as`, without input, keeping its
/// output. A timeout or cancellation kills its whole tree, since hooks and
/// wrappers can leave children behind.
pub(crate) async fn run_to_end(
    program: &Path,
    path: Option<OsString>,
    run_as: &RunAs,
    args: &[&str],
    timeout: Duration,
) -> Result<std::process::Output, String> {
    let name = program.display().to_string();
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(std::env::temp_dir())
        // No hook runs for `/usage`, but this is no pane's agent if one does.
        .env_remove("OODI_PANE_ID")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        // agy prints its help here.
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    run_as.apply(command.as_std_mut(), path.as_deref());
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let child = command
        .spawn()
        .map_err(|error| format!("{name}: {error}"))?;
    let tree = crate::health::ProcessTree::new(&child);
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| format!("{name}: timed out"))?
        .map_err(|error| format!("{name}: {error}"))?;
    if let Some(tree) = tree {
        tree.release();
    }
    Ok(output)
}

const COPILOT_ARGS: &[&str] = &["--headless", "--stdio", "--no-auto-update"];

/// Copilot SDK calls use Content-Length framing and the CLI's login.
pub(crate) async fn copilot_request(
    path: Option<OsString>,
    run_as: &RunAs,
    method: &str,
) -> Result<Option<Value>, String> {
    let mut reply = exchange(
        AgentCli::Copilot.probe_program(),
        path,
        run_as,
        COPILOT_ARGS,
        Requests::ContentLength(&[json!({"jsonrpc":"2.0","id":1,"method":method,"params":{}})]),
        READ_TIMEOUT,
        |message| (message["id"] == 1).then_some(message),
    )
    .await?;
    if reply["result"].is_object() {
        return Ok(Some(reply["result"].take()));
    }
    if reply["error"]["message"]
        .as_str()
        .is_some_and(|m| m.contains("Not authenticated"))
    {
        return Ok(None);
    }
    Err(format!("copilot {method} failed"))
}

fn parse_copilot(result: &Value, now: f64) -> Read {
    let snapshots = result["quotaSnapshots"]
        .as_object()
        .ok_or("Copilot returned no quota snapshots")?;
    let Some(row) = snapshots.get("premium_interactions") else {
        return Ok(None);
    };
    if row["isUnlimitedEntitlement"] == true
        || row["entitlementRequests"]
            .as_f64()
            .is_some_and(|n| n <= 0.0)
    {
        return Ok(None);
    }
    let percent = (100.0
        - row["remainingPercentage"]
            .as_f64()
            .ok_or("Copilot returned no remaining percentage")?)
    .clamp(0.0, 100.0);
    let resets_at = row["resetDate"]
        .as_str()
        .and_then(|at| {
            OffsetDateTime::parse(at, &Rfc3339)
                .or_else(|_| OffsetDateTime::parse(&format!("{at}T00:00:00Z"), &Rfc3339))
                .ok()
        })
        .map(|at| at.unix_timestamp() as f64);
    Ok(Some(AgentLimits {
        cli: AgentCli::Copilot,
        agent: "GitHub Copilot".into(),
        plan: None,
        updated_at: now,
        refreshing: false,
        limits: vec![AgentLimit {
            r#type: LimitType::Other,
            label: "Monthly".into(),
            percent,
            resets_at,
            severity: graded(percent),
            allows_overage: row["usageAllowedWithExhaustedQuota"] == true
                || row["overageAllowedWithExhaustedQuota"] == true,
        }],
    }))
}

async fn read_frame(reader: &mut (impl AsyncBufReadExt + Unpin)) -> Result<Value, String> {
    let mut length = None;
    loop {
        let mut line = String::new();
        if reader
            .read_line(&mut line)
            .await
            .map_err(|e| e.to_string())?
            == 0
        {
            return Err("exited without a reply".into());
        }
        if line.trim().is_empty() {
            break;
        }
        if let Some(n) = line.strip_prefix("Content-Length:") {
            length = n.trim().parse::<usize>().ok();
        }
    }
    let length = length
        .filter(|n| *n <= 8 * 1024 * 1024)
        .ok_or("invalid frame length")?;
    let mut bytes = vec![0; length];
    reader
        .read_exact(&mut bytes)
        .await
        .map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|_| "invalid JSON frame".into())
}

pub(crate) enum Requests<'a> {
    JsonLines(&'a [Value]),
    ContentLength(&'a [Value]),
}

/// Write requests and return the first accepted response.
pub(crate) async fn exchange(
    program: OsString,
    path: Option<OsString>,
    run_as: &RunAs,
    args: &[&str],
    requests: Requests<'_>,
    timeout: Duration,
    mut reply: impl FnMut(Value) -> Option<Value>,
) -> Result<Value, String> {
    let name = program.to_string_lossy().into_owned();
    let mut command = Command::new(program);
    command
        .args(args)
        // Outside any project, whose settings could apply.
        .current_dir(std::env::temp_dir())
        // Set when the server runs inside `oodi claude`; this is not that agent's usage.
        .env_remove("CLAUDE_CODE_ENABLE_TELEMETRY")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // Also where Unix looks for `program`.
    run_as.apply(command.as_std_mut(), path.as_deref());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .spawn()
        .map_err(|error| format!("{name}: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let talk = async {
        let (requests, framed) = match requests {
            Requests::JsonLines(messages) => (messages, false),
            Requests::ContentLength(messages) => (messages, true),
        };
        let mut input = String::new();
        for request in requests {
            if framed {
                let body = request.to_string();
                input.push_str(&format!("Content-Length: {}\r\n\r\n{body}", body.len()));
            } else {
                input.push_str(&request.to_string());
                input.push('\n');
            }
        }
        let written = async {
            stdin.write_all(input.as_bytes()).await?;
            stdin.flush().await
        };
        // A program that closed its stdin may still reply; EOF reports one that didn't.
        match written.await {
            Err(error) if error.kind() != ErrorKind::BrokenPipe => return Err(error.to_string()),
            _ => {}
        }
        let mut reader = BufReader::new(stdout);
        if framed {
            loop {
                if let Some(value) = reply(read_frame(&mut reader).await?) {
                    return Ok(value);
                }
            }
        }
        let mut lines = reader.lines();
        while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
            let Ok(message) = serde_json::from_str(&line) else {
                continue;
            };
            if let Some(value) = reply(message) {
                return Ok(value);
            }
        }
        Err("exited without a reply".to_string())
    };
    let result = tokio::time::timeout(timeout, talk)
        .await
        .unwrap_or_else(|_| Err("timed out".into()))
        .map_err(|error| format!("{name}: {error}"));
    // EOF ends the CLIs cleanly; dropping `child` kills one that doesn't stop.
    drop(stdin);
    let _ = tokio::time::timeout(EXIT_TIMEOUT, child.wait()).await;
    result
}

fn parse_claude(usage: &Value, now: f64) -> Read {
    if usage["rate_limits_available"] != true {
        return Ok(None);
    }
    // Null also while Claude Code's own usage fetch is failing.
    let rows = usage["rate_limits"]["limits"]
        .as_array()
        .ok_or("Claude Code reported no usage rows")?;
    let limits: Vec<_> = rows.iter().filter_map(claude_limit).collect();
    Ok((!limits.is_empty()).then(|| AgentLimits {
        cli: AgentCli::Claude,
        agent: "Claude Code".into(),
        plan: usage["subscription_type"].as_str().map(Into::into),
        updated_at: now,
        limits,
        refreshing: false,
    }))
}

/// Rows keep the server's order, so a new meter needs no change here.
fn claude_limit(row: &Value) -> Option<AgentLimit> {
    let scope = &row["scope"];
    let scope = scope["model"]["display_name"]
        .as_str()
        .or_else(|| scope["surface"]["display_name"].as_str());
    let kind = row["kind"].as_str()?;
    let base = match kind {
        "session" => "Current session".to_string(),
        "weekly_all" | "weekly_scoped" => "Current week".to_string(),
        kind => capitalized(&kind.replace('_', " ")),
    };
    Some(AgentLimit {
        r#type: match kind {
            _ if row["scope"]["model"].is_object() => LimitType::Model,
            "session" => LimitType::Session,
            "weekly_all" | "weekly_scoped" => LimitType::Weekly,
            _ => LimitType::Other,
        },
        allows_overage: false,
        label: match scope {
            Some(scope) => format!("{base} ({scope})"),
            None => base,
        },
        percent: row["percent"].as_f64()?.clamp(0.0, 100.0),
        resets_at: row["resets_at"]
            .as_str()
            .and_then(|at| OffsetDateTime::parse(at, &Rfc3339).ok())
            .map(|at| at.unix_timestamp() as f64),
        severity: match row["severity"].as_str() {
            Some("critical") => LimitSeverity::Critical,
            Some("warning") => LimitSeverity::Warning,
            _ => LimitSeverity::Normal,
        },
    })
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

fn parse_codex(reply: &Value, now: f64) -> Read {
    if !reply["error"].is_null() {
        return if reply["error"]["code"] == CODEX_NOT_SUBSCRIBED {
            Ok(None)
        } else {
            Err("Codex could not read rate limits".into())
        };
    }
    let result = &reply["result"];
    if !result.is_object() {
        return Err("Codex sent no rate limits".into());
    }
    let mut snapshots: Vec<(&String, &Value)> = result["rateLimitsByLimitId"]
        .as_object()
        .map(|buckets| buckets.iter().collect())
        .unwrap_or_default();
    snapshots.sort_by_key(|(id, _)| (id.as_str() != CODEX_DEFAULT_LIMIT, id.as_str()));
    let snapshots: Vec<&Value> = if snapshots.is_empty() {
        vec![&result["rateLimits"]]
    } else {
        snapshots
            .into_iter()
            .map(|(_, snapshot)| snapshot)
            .collect()
    };
    let plan = snapshots
        .iter()
        .find_map(|snapshot| snapshot["planType"].as_str())
        .filter(|plan| *plan != "unknown");
    let limits: Vec<_> = snapshots
        .iter()
        .flat_map(|snapshot| {
            [&snapshot["primary"], &snapshot["secondary"]]
                .into_iter()
                .filter_map(|window| codex_limit(snapshot, window))
        })
        .collect();
    Ok((!limits.is_empty()).then(|| AgentLimits {
        cli: AgentCli::Codex,
        agent: "Codex".into(),
        plan: plan.map(Into::into),
        updated_at: now,
        limits,
        refreshing: false,
    }))
}

/// Named by duration, since the weekly window can be `primary` or `secondary`.
fn codex_limit(snapshot: &Value, window: &Value) -> Option<AgentLimit> {
    let percent = window["usedPercent"].as_f64()?.clamp(0.0, 100.0);
    let base = window["windowDurationMins"]
        .as_u64()
        .map_or("Limit".to_string(), window_label);
    let name = snapshot["limitName"].as_str().or_else(|| {
        snapshot["limitId"]
            .as_str()
            .filter(|id| *id != CODEX_DEFAULT_LIMIT)
    });
    Some(AgentLimit {
        r#type: if name.is_some() {
            LimitType::Model
        } else {
            window_type(window["windowDurationMins"].as_u64())
        },
        allows_overage: false,
        label: match name {
            Some(name) => format!("{base} ({name})"),
            None => base,
        },
        percent,
        resets_at: window["resetsAt"].as_f64(),
        severity: graded(percent),
    })
}

fn graded(percent: f64) -> LimitSeverity {
    if percent >= 100.0 {
        LimitSeverity::Critical
    } else if percent >= WARNING_PERCENT {
        LimitSeverity::Warning
    } else {
        LimitSeverity::Normal
    }
}

/// Groups of models share each bucket, so buckets are named by window and group.
fn parse_agy(reply: &Value, now: f64) -> Read {
    let groups = reply["command"]["data"]["groups"]
        .as_array()
        .ok_or("Antigravity reported no usage groups")?;
    let limits: Vec<_> = groups
        .iter()
        .flat_map(|group| {
            let name = group["name"].as_str();
            group["buckets"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(move |bucket| agy_limit(name, bucket))
        })
        .collect();
    Ok((!limits.is_empty()).then(|| AgentLimits {
        cli: AgentCli::Agy,
        agent: "Antigravity".into(),
        plan: None,
        updated_at: now,
        limits,
        refreshing: false,
    }))
}

fn agy_limit(group: Option<&str>, bucket: &Value) -> Option<AgentLimit> {
    let window = bucket["window"].as_str();
    // Its JSON leaves out zero values, so a used-up bucket has no fraction.
    let remaining = match &bucket["remaining_fraction"] {
        Value::Null => 0.0,
        fraction => fraction.as_f64()?,
    };
    let percent = ((1.0 - remaining) * 100.0).clamp(0.0, 100.0);
    let minutes = window.and_then(agy_window_minutes);
    let base = match minutes {
        Some(minutes) => window_label(minutes),
        None => bucket["name"].as_str().or(window)?.to_string(),
    };
    Some(AgentLimit {
        r#type: window_type(minutes),
        allows_overage: false,
        label: match group {
            Some(group) => format!("{base} ({group})"),
            None => base,
        },
        percent,
        resets_at: bucket["reset_time"]
            .as_str()
            .and_then(|at| OffsetDateTime::parse(at, &Rfc3339).ok())
            .map(|at| at.unix_timestamp() as f64),
        severity: graded(percent),
    })
}

/// `weekly`, `daily`, or a count with `m`, `h`, `d`, or `w`, like `5h`.
fn agy_window_minutes(window: &str) -> Option<u64> {
    match window {
        "weekly" => return Some(7 * 24 * 60),
        "daily" => return Some(24 * 60),
        "hourly" => return Some(60),
        _ => {}
    }
    let unit = window.chars().last()?;
    let count: u64 = window[..window.len() - unit.len_utf8()].parse().ok()?;
    let minutes = match unit {
        'm' => 1,
        'h' => 60,
        'd' => 24 * 60,
        'w' => 7 * 24 * 60,
        _ => return None,
    };
    Some(count * minutes).filter(|m| *m > 0)
}

fn window_label(minutes: u64) -> String {
    const WEEK: u64 = 7 * 24 * 60;
    const DAY: u64 = 24 * 60;
    match minutes {
        WEEK => "Weekly".into(),
        minutes if minutes % DAY == 0 => format!("{}-day", minutes / DAY),
        minutes if minutes % 60 == 0 => format!("{}-hour", minutes / 60),
        minutes => format!("{minutes}-minute"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_000.0;

    #[test]
    fn the_latest_exhausted_limit_says_when_to_resume() {
        let limits = |limits| AgentLimits {
            cli: AgentCli::Claude,
            agent: "claude".into(),
            plan: None,
            updated_at: 0.0,
            limits,
            refreshing: false,
        };
        let now = 1000.0;
        assert_eq!(
            exhausted(
                &limits(vec![
                    limit(LimitType::Other, "Session", 100.0, Some(2000.5)),
                    limit(LimitType::Weekly, "Weekly", 100.0, Some(5000.0)),
                    limit(LimitType::Other, "Opus", 40.0, Some(9000.0)),
                    // Reset already.
                    limit(LimitType::Other, "Other", 100.0, Some(900.0)),
                ]),
                now
            ),
            Some(5000)
        );
        assert_eq!(
            exhausted(
                &limits(vec![limit(LimitType::Other, "Session", 99.0, Some(2000.0))]),
                now
            ),
            None
        );
    }

    fn limit(r#type: LimitType, label: &str, percent: f64, resets_at: Option<f64>) -> AgentLimit {
        AgentLimit {
            r#type,
            allows_overage: false,
            label: label.into(),
            percent,
            resets_at,
            severity: LimitSeverity::Normal,
        }
    }

    #[test]
    fn claude_rows_keep_the_server_order_and_scope() {
        let usage = json!({
            "subscription_type": "max",
            "rate_limits_available": true,
            "rate_limits": {
                "five_hour": { "utilization": 99 },
                "limits": [
                    { "kind": "session", "group": "session", "percent": 20, "severity": "normal",
                      "resets_at": "2026-11-04T10:30:00.149117+00:00", "scope": null },
                    { "kind": "weekly_all", "group": "weekly", "percent": 85.5, "severity": "warning",
                      "resets_at": "2026-11-09T14:00:00+00:00", "scope": null },
                    { "kind": "weekly_scoped", "group": "weekly", "percent": 100, "severity": "critical",
                      "resets_at": null, "scope": { "model": { "display_name": "Fable" }, "surface": null } },
                    { "kind": "weekly_scoped", "percent": 0, "severity": "new_grade",
                      "scope": { "model": null, "surface": { "display_name": "Cowork" } } },
                    { "kind": "monthly_all", "percent": 1, "severity": "normal" },
                    { "kind": "no_percent" },
                    { "percent": 3 },
                ],
            },
        });
        let parsed = parse_claude(&usage, NOW).unwrap().unwrap();
        assert_eq!(parsed.agent, "Claude Code");
        assert_eq!(parsed.plan.as_deref(), Some("max"));
        assert_eq!(parsed.updated_at, NOW);
        assert_eq!(
            parsed.limits,
            [
                limit(
                    LimitType::Session,
                    "Current session",
                    20.0,
                    Some(1_793_788_200.0)
                ),
                AgentLimit {
                    severity: LimitSeverity::Warning,
                    ..limit(
                        LimitType::Weekly,
                        "Current week",
                        85.5,
                        Some(1_794_232_800.0)
                    )
                },
                AgentLimit {
                    severity: LimitSeverity::Critical,
                    ..limit(LimitType::Model, "Current week (Fable)", 100.0, None)
                },
                limit(LimitType::Weekly, "Current week (Cowork)", 0.0, None),
                limit(LimitType::Other, "Monthly all", 1.0, None),
            ]
        );
    }

    #[test]
    fn claude_without_a_subscription_has_no_limits() {
        for usage in [
            json!({ "subscription_type": null, "rate_limits_available": false, "rate_limits": null }),
            json!({}),
            json!({ "rate_limits_available": true, "rate_limits": { "limits": [] } }),
        ] {
            assert_eq!(parse_claude(&usage, NOW), Ok(None));
        }
    }

    #[test]
    fn claude_failing_its_usage_fetch_is_a_failure() {
        let usage = json!({ "rate_limits_available": true, "rate_limits": { "limits": null } });
        assert!(parse_claude(&usage, NOW).is_err());
    }

    #[test]
    fn codex_names_windows_by_duration() {
        let reply = json!({ "id": 2, "result": { "rateLimits": {
            "limitId": "codex",
            "limitName": null,
            "primary": { "usedPercent": 8, "windowDurationMins": 10080, "resetsAt": 1_793_820_155 },
            "secondary": null,
            "planType": "prolite",
        } } });
        let parsed = parse_codex(&reply, NOW).unwrap().unwrap();
        assert_eq!(parsed.agent, "Codex");
        assert_eq!(parsed.plan.as_deref(), Some("prolite"));
        assert_eq!(
            parsed.limits,
            [limit(
                LimitType::Weekly,
                "Weekly",
                8.0,
                Some(1_793_820_155.0)
            )]
        );
    }

    #[test]
    fn codex_lists_the_default_bucket_first_and_grades_windows() {
        let reply = json!({ "result": {
            "rateLimits": { "primary": { "usedPercent": 1, "windowDurationMins": 1 } },
            "rateLimitsByLimitId": {
                "another": {
                    "limitId": "another",
                    "limitName": null,
                    "primary": { "usedPercent": 150, "windowDurationMins": 1440 },
                    "planType": "unknown",
                },
                "codex": {
                    "limitId": "codex",
                    "primary": { "usedPercent": 80, "windowDurationMins": 300, "resetsAt": null },
                    "secondary": { "usedPercent": 79.5, "windowDurationMins": 10080 },
                    "planType": "plus",
                },
                "spark": {
                    "limitId": "spark",
                    "limitName": "Spark",
                    "primary": { "usedPercent": 2, "windowDurationMins": null },
                    "secondary": { "usedPercent": 2, "windowDurationMins": 45 },
                },
            },
        } });
        let parsed = parse_codex(&reply, NOW).unwrap().unwrap();
        assert_eq!(parsed.plan.as_deref(), Some("plus"));
        assert_eq!(
            parsed.limits,
            [
                AgentLimit {
                    severity: LimitSeverity::Warning,
                    ..limit(LimitType::Session, "5-hour", 80.0, None)
                },
                limit(LimitType::Weekly, "Weekly", 79.5, None),
                AgentLimit {
                    severity: LimitSeverity::Critical,
                    ..limit(LimitType::Model, "1-day (another)", 100.0, None)
                },
                limit(LimitType::Model, "Limit (Spark)", 2.0, None),
                limit(LimitType::Model, "45-minute (Spark)", 2.0, None),
            ]
        );
    }

    #[test]
    fn codex_needs_a_chatgpt_login() {
        let reply =
            json!({ "error": { "code": -32600, "message": "chatgpt authentication required" } });
        assert_eq!(parse_codex(&reply, NOW), Ok(None));
        let no_windows =
            json!({ "result": { "rateLimits": { "primary": null, "secondary": null } } });
        assert_eq!(parse_codex(&no_windows, NOW), Ok(None));
    }

    #[test]
    fn codex_failures_are_not_an_absent_login() {
        assert!(parse_codex(&json!({ "error": { "code": -32603 } }), NOW).is_err());
        assert!(parse_codex(&json!({ "id": 2 }), NOW).is_err());
    }

    #[test]
    fn agy_names_buckets_by_window_and_group() {
        let reply = json!({ "status": "SUCCESS", "command": { "name": "usage", "data": { "groups": [
            { "name": "Gemini Models", "buckets": [
                { "id": "gemini-weekly", "name": "Weekly Limit Remaining", "window": "weekly",
                  "remaining_fraction": 0.75, "reset_time": "2026-11-09T14:00:00Z" },
                { "id": "gemini-5h", "name": "Five Hour Limit Remaining", "window": "5h",
                  "remaining_fraction": 0.125 },
            ] },
            { "name": "Gemini 4 Argon", "buckets": [
                { "name": "Argon Monthly Limit", "window": "monthly", "remaining_fraction": 0 },
                { "id": "argon-weekly", "name": "Used up", "window": "weekly" },
                { "name": "Not a number", "window": "weekly", "remaining_fraction": "x" },
            ] },
        ] } } });
        let parsed = parse_agy(&reply, NOW).unwrap().unwrap();
        assert_eq!(parsed.agent, "Antigravity");
        assert_eq!(
            parsed.limits,
            [
                limit(
                    LimitType::Weekly,
                    "Weekly (Gemini Models)",
                    25.0,
                    Some(1_794_232_800.0)
                ),
                AgentLimit {
                    severity: LimitSeverity::Warning,
                    ..limit(LimitType::Session, "5-hour (Gemini Models)", 87.5, None)
                },
                AgentLimit {
                    severity: LimitSeverity::Critical,
                    ..limit(
                        LimitType::Other,
                        "Argon Monthly Limit (Gemini 4 Argon)",
                        100.0,
                        None
                    )
                },
                AgentLimit {
                    severity: LimitSeverity::Critical,
                    ..limit(LimitType::Weekly, "Weekly (Gemini 4 Argon)", 100.0, None)
                },
            ]
        );
        assert!(parse_agy(&json!({ "status": "SUCCESS" }), NOW).is_err());
        let empty = json!({ "command": { "data": { "groups": [] } } });
        assert_eq!(parse_agy(&empty, NOW), Ok(None));
    }

    #[tokio::test]
    async fn copilot_reads_one_frame_at_a_time() {
        let mut frames =
            &b"Content-Length: 8\r\n\r\n{\"id\":1}Content-Length: 8\r\n\r\n{\"id\":2}"[..];
        assert_eq!(read_frame(&mut frames).await.unwrap()["id"], 1);
        assert_eq!(read_frame(&mut frames).await.unwrap()["id"], 2);
        assert!(read_frame(&mut frames).await.is_err());
        let mut large = &b"Content-Length: 999999999\r\n\r\n"[..];
        assert!(read_frame(&mut large).await.unwrap_err().contains("length"));
    }

    #[test]
    fn copilot_waits_only_for_a_hard_monthly_limit() {
        let mut data = json!({"quotaSnapshots":{"premium_interactions":{
            "remainingPercentage":0,
            "entitlementRequests":300,
            "resetDate":"2027-01-01"
        }}});
        let parse = |v: &Value| parse_copilot(v, 0.).unwrap().unwrap();
        assert_eq!(exhausted(&parse(&data), 0.), Some(1798761600));
        data["quotaSnapshots"]["premium_interactions"]["usageAllowedWithExhaustedQuota"] =
            true.into();
        assert_eq!(exhausted(&parse(&data), 0.), None);
        data["quotaSnapshots"]["premium_interactions"]["remainingPercentage"] = json!(62.5);
        assert_eq!(parse(&data).limits[0].percent, 37.5);
        data["quotaSnapshots"]["premium_interactions"]["isUnlimitedEntitlement"] = true.into();
        assert_eq!(parse_copilot(&data, 0.), Ok(None));
    }

    #[test]
    fn grok_reports_one_plan_limit() {
        let reply = json!({ "status": "ok", "plan": "Free", "period": null, "usedPercent": 2.0,
            "resetsAt": "2026-12-26T10:40:13Z", "payAsYouGo": { "mode": "disabled" },
            "partialFailure": null });
        let parsed = parse_grok(&reply, NOW).unwrap().unwrap();
        assert_eq!(parsed.agent, "Grok");
        assert_eq!(parsed.plan.as_deref(), Some("Free"));
        assert_eq!(
            parsed.limits,
            [limit(LimitType::Other, "Plan", 2.0, Some(1_798_281_613.0))]
        );
        let weekly = json!({ "status": "ok", "period": "weekly", "usedPercent": 91.5 });
        let parsed = parse_grok(&weekly, NOW).unwrap().unwrap();
        assert_eq!(parsed.limits[0].label, "Weekly");
        assert_eq!(parsed.limits[0].r#type, LimitType::Weekly);
        assert_eq!(parsed.limits[0].severity, LimitSeverity::Warning);
        assert_eq!(parse_grok(&json!({ "status": "ok" }), NOW), Ok(None));
        assert!(parse_grok(&json!({ "status": "error" }), NOW).is_err());
    }

    #[test]
    fn task_launches_reuse_reads_longer_than_usage() {
        let now = Instant::now();
        let mut slot = Slot::default();
        slot.update(Ok(None), now);
        assert!(slot.due(now + Duration::from_secs(60), CACHE_FOR));
        assert!(!slot.due(now + Duration::from_secs(280), LAUNCH_CACHE_FOR));
        assert!(slot.due(now + Duration::from_secs(300), LAUNCH_CACHE_FOR));
    }

    #[test]
    fn replies_follow_an_in_progress_refresh() {
        let start = Instant::now();
        let readers = [Reader::default()];
        readers[0].slot().update(
            Ok(Some(AgentLimits {
                cli: AgentCli::Codex,
                agent: "Codex".into(),
                plan: None,
                updated_at: NOW,
                limits: vec![],
                refreshing: false,
            })),
            start,
        );
        let now = start + Duration::from_secs(20);
        assert!(!reply(&readers, now, CACHE_FOR)[0].refreshing);
        let _reading = readers[0].reading.try_lock().unwrap();
        assert!(reply(&readers, now, CACHE_FOR)[0].refreshing);
    }

    #[test]
    fn failures_keep_recent_limits_until_they_expire() {
        let start = Instant::now();
        let limits = AgentLimits {
            cli: AgentCli::Codex,
            agent: "Codex".into(),
            plan: None,
            updated_at: NOW,
            limits: vec![limit(LimitType::Weekly, "Weekly", 1.0, None)],
            refreshing: false,
        };
        let readers = [Reader::default()];
        let update = |read, at| readers[0].slot().update(read, at);
        update(Err("offline".into()), start);
        assert!(reply(&readers, start, CACHE_FOR).is_empty());
        update(Ok(Some(limits.clone())), start);
        // A stale reading keeps its original sample time, even after a failed refresh.
        let stale = start + KEEP_AFTER_FAILURE - Duration::from_secs(1);
        let mut expected = json!([{
            "cli": "codex", "agent": "Codex", "plan": null, "updated_at": NOW, "refreshing": true,
            "limits": [{"type":"weekly","label": "Weekly", "percent": 1.0, "resets_at": null, "severity": "normal"}]
        }]);
        assert_eq!(json!(reply(&readers, stale, CACHE_FOR)), expected);
        update(Err("offline".into()), stale);
        expected[0]["refreshing"] = json!(false);
        assert_eq!(json!(reply(&readers, stale, CACHE_FOR)), expected);
        let expired = start + KEEP_AFTER_FAILURE;
        // A request can land after expiry but before the next CLI retry.
        assert!(readers[0].slot().cached(expired).is_none());
        update(Err("offline".into()), expired);
        assert!(reply(&readers, expired, CACHE_FOR).is_empty());
        // A logout takes effect at once.
        update(Ok(Some(limits)), start);
        update(Ok(None), start);
        assert!(reply(&readers, start, CACHE_FOR).is_empty());
        assert_eq!(readers[0].slot().error, None);
    }

    mod refresh {
        use super::*;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use tokio::sync::Notify;

        const WAIT: Duration = Duration::from_millis(100);

        fn named(agent: &str) -> AgentLimits {
            AgentLimits {
                cli: AgentCli::Codex,
                agent: agent.into(),
                plan: None,
                updated_at: NOW,
                limits: vec![],
                refreshing: false,
            }
        }

        /// Readers whose reads finish once their gate opens, counting reads made and run.
        struct Fake {
            readers: &'static [Reader; 3],
            gates: Arc<[Notify; 3]>,
            made: Arc<[AtomicUsize; 3]>,
            ran: Arc<[AtomicUsize; 3]>,
        }

        impl Fake {
            /// Reader 0 was never read; the others were, long ago.
            fn new() -> Self {
                let readers: &'static [Reader; 3] = Box::leak(Box::default());
                let long_ago = Instant::now().checked_sub(CACHE_FOR * 2).unwrap();
                for reader in &readers[1..] {
                    let mut slot = reader.slot();
                    slot.fetched_at = Some(long_ago);
                    slot.limits = Some(named("old"));
                }
                Fake {
                    readers,
                    gates: Arc::default(),
                    made: Arc::default(),
                    ran: Arc::default(),
                }
            }

            /// Reads of the `gated` readers wait for their gate.
            fn refresh(
                &self,
                wait: Duration,
                paths: impl std::future::Future<Output = ()> + Send + 'static,
                gated: &[usize],
            ) -> tokio::task::JoinHandle<()> {
                let (gates, made, ran) = (self.gates.clone(), self.made.clone(), self.ran.clone());
                let gated = gated.to_vec();
                tokio::spawn(refresh_due(
                    self.readers,
                    CACHE_FOR,
                    wait,
                    paths,
                    move |i, _: &()| {
                        made[i].fetch_add(1, Ordering::SeqCst);
                        let (gates, ran, gated) = (gates.clone(), ran.clone(), gated.contains(&i));
                        async move {
                            ran[i].fetch_add(1, Ordering::SeqCst);
                            if gated {
                                gates[i].notified().await;
                            }
                            Ok(Some(named("new")))
                        }
                    },
                ))
            }

            fn agent(&self, i: usize) -> Option<String> {
                self.readers[i]
                    .slot()
                    .limits
                    .as_ref()
                    .map(|l| l.agent.clone())
            }

            fn counts(counts: &[AtomicUsize; 3]) -> [usize; 3] {
                counts.each_ref().map(|n| n.load(Ordering::SeqCst))
            }
        }

        async fn finishes<T>(task: &mut tokio::task::JoinHandle<T>, within: Duration) -> bool {
            tokio::time::timeout(within, task).await.is_ok()
        }

        #[tokio::test]
        async fn first_reads_are_waited_for_and_later_ones_briefly() {
            tokio::time::timeout(Duration::from_secs(10), async {
                let fake = Fake::new();
                let mut request = fake.refresh(WAIT, async {}, &[0, 2]);
                // A slow first read holds the reply past the short wait.
                assert!(!finishes(&mut request, WAIT * 3).await);
                fake.gates[0].notify_one();
                assert!(finishes(&mut request, WAIT * 3).await);
                // A fast refresh answers fresh; a slow one goes on behind the last limits.
                assert_eq!(
                    [fake.agent(0), fake.agent(1), fake.agent(2)],
                    [Some("new".into()), Some("new".into()), Some("old".into())]
                );
                let shown = reply(fake.readers, Instant::now(), CACHE_FOR);
                assert_eq!(
                    shown.iter().map(|l| l.refreshing).collect::<Vec<_>>(),
                    [false, false, true]
                );
                // A request during the slow read waits for it instead of starting another.
                let mut again = fake.refresh(Duration::from_secs(60), async {}, &[]);
                while Fake::counts(&fake.made)[2] < 2 {
                    tokio::task::yield_now().await;
                }
                assert!(!finishes(&mut again, WAIT).await);
                fake.gates[2].notify_one();
                assert!(finishes(&mut again, WAIT * 10).await);
                assert_eq!(fake.agent(2), Some("new".into()));
                assert_eq!(Fake::counts(&fake.ran), [1, 1, 1]);
                assert!(reply(fake.readers, Instant::now(), CACHE_FOR)
                    .iter()
                    .all(|l| !l.refreshing));
            })
            .await
            .expect("refreshes hung");
        }

        #[tokio::test]
        async fn a_launch_starts_one_read_and_hears_when_it_ends() {
            tokio::time::timeout(Duration::from_secs(10), async {
                let reader: &'static Reader = Box::leak(Box::default());
                let (gate, done) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
                let ran = Arc::new(AtomicUsize::new(0));
                let start = |read: Read| {
                    let (gate, done, ran) = (gate.clone(), done.clone(), ran.clone());
                    reader.read_in_background(
                        LAUNCH_CACHE_FOR,
                        move || done.notify_one(),
                        async move {
                            ran.fetch_add(1, Ordering::SeqCst);
                            gate.notified().await;
                            read
                        },
                    )
                };
                assert!(start(Ok(Some(named("new")))));
                // Passes meanwhile wait for the same read.
                assert!(start(Ok(None)));
                gate.notify_one();
                done.notified().await;
                assert_eq!(ran.load(Ordering::SeqCst), 1);
                assert_eq!(reader.slot().limits, Some(named("new")));
                assert!(!start(Ok(None)));
                // A failed read ends the wait too.
                reader.slot().fetched_at = Instant::now().checked_sub(LAUNCH_CACHE_FOR);
                assert!(start(Err("offline".into())));
                gate.notify_one();
                done.notified().await;
                assert!(!start(Ok(None)));
                assert_eq!(ran.load(Ordering::SeqCst), 2);
            })
            .await
            .expect("the read hung");
        }

        #[tokio::test]
        async fn finding_the_clis_counts_toward_the_short_wait() {
            tokio::time::timeout(Duration::from_secs(10), async {
                let fake = Fake::new();
                // Read once, so every reader has limits.
                fake.refresh(WAIT, async {}, &[]).await.unwrap();
                for reader in fake.readers {
                    let mut slot = reader.slot();
                    slot.fetched_at = Instant::now().checked_sub(CACHE_FOR * 2);
                    slot.limits = Some(named("old"));
                }
                let paths = Arc::new(Notify::new());
                let found = paths.clone();
                let mut request = fake.refresh(WAIT, async move { found.notified().await }, &[]);
                assert!(finishes(&mut request, WAIT * 5).await);
                assert_eq!(Fake::counts(&fake.ran), [1, 1, 1]);
                // The refreshes go on once the CLIs are found.
                paths.notify_one();
                while (0..3).any(|i| fake.agent(i).as_deref() != Some("new")) {
                    tokio::task::yield_now().await;
                }
                assert_eq!(Fake::counts(&fake.ran), [2, 2, 2]);
            })
            .await
            .expect("refreshes hung");
        }

        #[tokio::test]
        async fn a_first_read_waits_for_the_clis_to_be_found() {
            tokio::time::timeout(Duration::from_secs(10), async {
                let fake = Fake::new();
                let paths = Arc::new(Notify::new());
                let found = paths.clone();
                let mut request = fake.refresh(WAIT, async move { found.notified().await }, &[]);
                assert!(!finishes(&mut request, WAIT * 3).await);
                paths.notify_one();
                assert!(finishes(&mut request, WAIT * 10).await);
                assert_eq!(fake.agent(0), Some("new".into()));
            })
            .await
            .expect("refreshes hung");
        }
    }

    #[test]
    fn agy_versions_are_compared_by_number() {
        for (version, ok) in [
            ("1.1.11", true),
            ("1.5.14", true),
            ("1.10.0", true),
            ("2.0", true),
            ("1.1.10", false),
            ("1.0.99", false),
            ("1", false),
            ("dev", false),
        ] {
            assert_eq!(version_at_least(version, AGY_MIN_VERSION), ok, "{version}");
        }
    }

    #[cfg(unix)]
    mod exchange {
        use super::*;
        use crate::health::tests::{
            assert_child_exits, cancel_once_child_started, once_child_started, spawns_child,
            test_script, CHILD_STARTED,
        };

        /// An agy that reports `version` and logs the arguments of other runs.
        fn fake_agy(version: &str, usage: &str) -> (std::path::PathBuf, std::path::PathBuf) {
            test_script(
                &format!(
                    "if [ \"$1\" = --version ]; then echo {version}; exit 0; fi\n\
                     echo \"$@\" >> \"$0.calls\"\n{usage}"
                ),
                0o755,
            )
        }

        #[tokio::test]
        async fn agy_reads_only_from_a_version_that_answers_usage_itself() {
            let reply = r#"{"command":{"data":{"groups":[{"name":"G","buckets":[{"window":"5h","remaining_fraction":0.5}]}]}}}"#;
            let (dir, path) = fake_agy("1.1.10", &format!("echo '{reply}'"));
            assert!(read_agy_at(&path, None, &RunAs::server(), READ_TIMEOUT)
                .await
                .is_err());
            // Never asked, so it can't have sent `/usage` as a prompt.
            assert!(!dir.join("tool.calls").exists());
            std::fs::remove_dir_all(&dir).unwrap();

            let (dir, path) = fake_agy("1.5.14", &format!("echo '{reply}'"));
            let limits = read_agy_at(&path, None, &RunAs::server(), READ_TIMEOUT)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(limits.limits[0].label, "5-hour (G)");
            assert_eq!(
                std::fs::read_to_string(dir.join("tool.calls"))
                    .unwrap()
                    .trim(),
                AGY_ARGS.join(" ")
            );
            std::fs::remove_dir_all(&dir).unwrap();

            // An API key has no account quota.
            let (dir, path) = fake_agy("1.5.14", "exit 2");
            assert_eq!(
                read_agy_at(&path, None, &RunAs::server(), READ_TIMEOUT).await,
                Ok(None)
            );
            std::fs::remove_dir_all(&dir).unwrap();

            // A shim answers its version only with the `PATH` it was found on.
            let (dir, path) = test_script(
                "case \":$PATH:\" in *:/oodi-shim:*) ;; *) exit 1;; esac\n\
                 if [ \"$1\" = --version ]; then echo 1.5.14; else exit 2; fi",
                0o755,
            );
            assert!(read_agy_at(&path, None, &RunAs::server(), READ_TIMEOUT)
                .await
                .is_err());
            let shim = Some(OsString::from("/oodi-shim:/usr/bin:/bin"));
            assert_eq!(
                read_agy_at(&path, shim, &RunAs::server(), READ_TIMEOUT).await,
                Ok(None)
            );
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[tokio::test(start_paused = true)]
        async fn agy_timeouts_and_cancellation_kill_its_children() {
            let (dir, path) = test_script(&spawns_child("wait"), 0o755);
            let server = RunAs::server();
            let run = run_to_end(&path, None, &server, &[], CHILD_STARTED);
            let timed_out = once_child_started(&dir, run).await;
            assert!(timed_out.unwrap_err().ends_with("timed out"));
            assert_child_exits(&dir).await;
            std::fs::remove_dir_all(&dir).unwrap();

            let (dir, path) = test_script(&spawns_child("wait"), 0o755);
            let server = RunAs::server();
            let run = run_to_end(&path, None, &server, &[], Duration::from_secs(30));
            cancel_once_child_started(&dir, run).await;
            assert_child_exits(&dir).await;
            std::fs::remove_dir_all(&dir).unwrap();
        }

        async fn run(script: &str, timeout: Duration) -> Result<Value, String> {
            let args = ["-c", script];
            super::super::exchange(
                "sh".into(),
                None,
                &RunAs::server(),
                &args,
                Requests::JsonLines(&[json!({ "ping": 1 }), json!({ "ping": 2 })]),
                timeout,
                |message| (message["reply"] == true).then_some(message),
            )
            .await
        }

        #[tokio::test]
        async fn members_run_clis_in_their_home_with_their_own_limits() {
            let (ada, bob) = (Uuid::new_v4(), Uuid::new_v4());
            let as_bob = RunAs::at(bob, "/homes/bob".into());
            let reply = super::super::exchange(
                "sh".into(),
                None,
                &as_bob,
                &[
                    "-c",
                    r#"read a; echo "{\"reply\":true,\"home\":\"$HOME\"}""#,
                ],
                Requests::JsonLines(&[json!({ "ping": 1 })]),
                Duration::from_secs(10),
                |message| (message["reply"] == true).then_some(message),
            )
            .await
            .unwrap();
            assert_eq!(reply["home"], "/homes/bob");
            let output = run_to_end(
                Path::new("/bin/sh"),
                None,
                &as_bob,
                &["-c", "echo $HOME"],
                Duration::from_secs(10),
            )
            .await
            .unwrap();
            assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "/homes/bob");
            // Each member, and the server, reads and keeps limits of their own.
            assert!(!std::ptr::eq(readers(Some(ada)), readers(Some(bob))));
            assert!(std::ptr::eq(readers(Some(ada)), readers(Some(ada))));
            assert!(!std::ptr::eq(readers(None), readers(Some(ada))));
            assert!(last_exhausted(AgentCli::Claude, Some(Uuid::new_v4())).is_none());
            // Bob's used-up limit holds only Bob.
            let resets_at = now_seconds().ceil() + 600.0;
            readers(as_bob.key())[limit_index(AgentCli::Codex).unwrap()]
                .slot()
                .limits = Some(AgentLimits {
                cli: AgentCli::Codex,
                agent: "Codex".into(),
                plan: None,
                updated_at: NOW,
                limits: vec![limit(LimitType::Weekly, "Weekly", 100.0, Some(resets_at))],
                refreshing: false,
            });
            assert_eq!(
                last_exhausted(AgentCli::Codex, Some(bob)),
                Some(resets_at as u64)
            );
            assert!(last_exhausted(AgentCli::Codex, Some(ada)).is_none());
        }

        #[tokio::test]
        async fn skips_other_output_and_returns_the_reply() {
            let reply = run(
                r#"read a; read b; echo noise; echo '{"reply":false}'; echo "{\"reply\":true,\"got\":$b}""#,
                Duration::from_secs(10),
            )
            .await
            .unwrap();
            assert_eq!(reply["got"]["ping"], 2);
        }

        #[tokio::test]
        async fn fails_when_the_program_exits_or_hangs() {
            let exited = run("exit 0", Duration::from_secs(10)).await.unwrap_err();
            assert!(exited.contains("without a reply"), "{exited}");
            let started = Instant::now();
            let hung = run("while :; do sleep 1; done", Duration::from_millis(50))
                .await
                .unwrap_err();
            assert!(hung.contains("timed out"), "{hung}");
            // A bound only for failures: the program never ends.
            assert!(started.elapsed() < Duration::from_secs(30));
        }

        // More than a pipe holds, so the write always outlives the program.
        async fn run_unread(script: &str) -> Result<Value, String> {
            super::super::exchange(
                "sh".into(),
                None,
                &RunAs::server(),
                &["-c", script],
                Requests::JsonLines(&[json!("x".repeat(1 << 20))]),
                Duration::from_secs(10),
                |message| (message["reply"] == true).then_some(message),
            )
            .await
        }

        #[tokio::test]
        async fn reads_the_output_of_a_program_that_ignores_its_input() {
            let reply = run_unread(r#"echo '{"reply":true}'"#).await.unwrap();
            assert_eq!(reply["reply"], true);
            let exited = run_unread("exit 0").await.unwrap_err();
            assert!(exited.contains("without a reply"), "{exited}");
        }

        #[tokio::test]
        async fn fails_when_the_program_is_missing() {
            let error = super::super::exchange(
                "oodi-no-such-agent".into(),
                None,
                &RunAs::server(),
                &[],
                Requests::JsonLines(&[]),
                Duration::from_secs(5),
                Some,
            )
            .await
            .unwrap_err();
            assert!(error.contains("oodi-no-such-agent"), "{error}");
        }

        #[tokio::test]
        async fn finds_the_program_on_the_given_path() {
            let dir = std::env::temp_dir().join(format!("oodi-limits-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            // A link, since running a just-written script can fail with ETXTBSY.
            let sh = crate::vscode::find_on_path("sh").unwrap();
            std::os::unix::fs::symlink(sh, dir.join("oodi-test-agent")).unwrap();
            let reply = super::super::exchange(
                "oodi-test-agent".into(),
                Some(dir.clone().into()),
                &RunAs::server(),
                &["-c", r#"echo '{"reply":true}'"#],
                Requests::JsonLines(&[]),
                Duration::from_secs(10),
                Some,
            )
            .await;
            std::fs::remove_dir_all(dir).unwrap();
            assert_eq!(reply.unwrap()["reply"], true);
        }

        #[tokio::test]
        async fn asks_the_shell_for_its_path() {
            let path = shell_path("sh", Duration::from_secs(10), &RunAs::server())
                .await
                .unwrap();
            assert!(!path.is_empty());
            assert!(shell_path(
                "oodi-no-such-shell",
                Duration::from_secs(10),
                &RunAs::server()
            )
            .await
            .is_err());
        }

        #[test]
        fn parses_the_path_after_startup_noise() {
            assert_eq!(
                parse_shell_path(b"welcome\n\x1b[6 q__oodi_path__\n/a/b:/c\n"),
                Some("/a/b:/c".into())
            );
            for path in [".:/a/b:/c", ":/a/b:/c", "/a/b::rel:/c:"] {
                let output = format!("__oodi_path__\n{path}\n");
                assert_eq!(
                    parse_shell_path(output.as_bytes()),
                    Some("/a/b:/c".into()),
                    "{path}"
                );
            }
            for output in [
                &b"/a/b:/c\n"[..],
                b"__oodi_path__\n",
                b"__oodi_path__\n\n",
                b"__oodi_path__\nnot a path\n",
                b"__oodi_path__\n.:rel:\n",
            ] {
                assert_eq!(parse_shell_path(output), None);
            }
        }

        #[tokio::test(start_paused = true)]
        async fn shell_path_timeouts_kill_descendants() {
            for end in ["wait", "exit 0"] {
                let (dir, shell) = test_script(&spawns_child(end), 0o755);
                let server = RunAs::server();
                let asked = shell_path(shell.to_str().unwrap(), CHILD_STARTED, &server);
                assert!(once_child_started(&dir, asked).await.is_err());
                assert_child_exits(&dir).await;
                std::fs::remove_dir_all(&dir).unwrap();
            }
        }

        #[tokio::test]
        async fn cancelling_shell_path_kills_descendants() {
            let (dir, shell) = test_script(&spawns_child("wait"), 0o755);
            let server = RunAs::server();
            let asked = shell_path(shell.to_str().unwrap(), Duration::from_secs(30), &server);
            cancel_once_child_started(&dir, asked).await;
            assert_child_exits(&dir).await;
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[tokio::test]
        async fn shell_path_leaves_background_jobs_of_a_shell_that_answered() {
            let (dir, shell) = test_script(
                &format!(
                    "/bin/sleep 60 >/dev/null 2>&1 &\necho $! > \"$0.child\"\n\
                     echo {SHELL_PATH_MARKER}\necho /a/b"
                ),
                0o755,
            );
            let path = shell_path(
                shell.to_str().unwrap(),
                Duration::from_secs(30),
                &RunAs::server(),
            )
            .await;
            assert_eq!(path.unwrap(), "/a/b");
            let pid: libc::pid_t = std::fs::read_to_string(dir.join("tool.child"))
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            // SAFETY: signal 0 only checks; SIGKILL goes to the test's own child.
            unsafe {
                assert_eq!(libc::kill(pid, 0), 0, "the job should still run");
                libc::kill(pid, libc::SIGKILL);
            }
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[test]
        fn only_a_cli_the_server_cannot_find_gets_the_shell_path() {
            let sh = OsStr::new("sh");
            let server = std::env::var_os("PATH").unwrap();
            let shell = OsStr::new("/shell/bin");
            assert_eq!(agent_path(sh, Some(&server), Some(shell)), None);
            assert_eq!(
                agent_path(OsStr::new("oodi-no-such-agent"), Some(&server), Some(shell)),
                Some(shell.into())
            );
            assert_eq!(agent_path(sh, None, Some(shell)), Some(shell.into()));
            assert_eq!(
                agent_path(OsStr::new("oodi-no-such-agent"), Some(&server), None),
                None
            );
        }

        #[test]
        fn a_file_it_cannot_execute_is_not_on_the_path() {
            use std::os::unix::fs::PermissionsExt;
            let dir = std::env::temp_dir().join(format!("oodi-limits-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(dir.join("folder")).unwrap();
            let file = dir.join("file");
            std::fs::write(&file, "").unwrap();
            let set_mode = |mode| {
                std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode)).unwrap();
            };
            let path = dir.as_os_str();
            let shell = OsStr::new("/shell/bin");

            set_mode(0o644);
            assert!(!on_path(OsStr::new("file"), path));
            assert_eq!(
                agent_path(OsStr::new("file"), Some(path), Some(shell)),
                Some(shell.into())
            );
            set_mode(0o755);
            assert!(on_path(OsStr::new("file"), path));
            assert_eq!(
                agent_path(OsStr::new("file"), Some(path), Some(shell)),
                None
            );
            assert!(!on_path(OsStr::new("folder"), path));
            std::fs::remove_dir_all(dir).unwrap();
        }

        #[tokio::test]
        async fn a_slow_shell_holds_up_only_its_own_member() {
            // Ada's shell starts, then hangs; others need no shell.
            let (dir, shell) = test_script("touch \"$0.started\"; sleep 30", 0o755);
            let ada = RunAs::at(Uuid::new_v4(), dir.join("ada"));
            let started = dir.join("tool.started");
            let shell_name = shell.to_str().unwrap().to_owned();
            let hung = tokio::spawn(async move {
                programs_paths(
                    &shell_name,
                    [OsString::from("oodi-no-such-cli")],
                    AskShell::Retry,
                    &ada,
                )
                .await
            });
            let deadline = Instant::now() + Duration::from_secs(10);
            while !started.exists() {
                assert!(Instant::now() < deadline, "the shell never started");
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let bob = RunAs::at(Uuid::new_v4(), dir.join("bob"));
            for run_as in [bob, RunAs::server()] {
                let found = tokio::time::timeout(
                    Duration::from_secs(5),
                    programs_paths("sh", [OsString::from("sh")], AskShell::Retry, &run_as),
                )
                .await;
                assert!(found.is_ok(), "{:?} waited for Ada's shell", run_as.key());
            }
            hung.abort();
            let _ = hung.await;
            std::fs::remove_dir_all(dir).unwrap();
        }

        #[tokio::test]
        async fn asks_the_shell_once_until_the_retry_is_due() {
            let start = Instant::now();
            let empty = OsStr::new("/oodi-no-such-dir");
            let mut path = ShellPath::default();
            let programs = [OsString::from("claude")];
            // A shell that can't start leaves nothing, and isn't run again before the retry.
            path.refresh(
                "oodi-no-such-shell",
                &programs,
                Some(empty),
                start,
                AskShell::Retry,
                &RunAs::server(),
            )
            .await;
            let asked = path.asked_at;
            assert_eq!(asked, Some(start));
            path.refresh(
                "sh",
                &programs,
                Some(empty),
                start + Duration::from_secs(1),
                AskShell::Retry,
                &RunAs::server(),
            )
            .await;
            assert_eq!(path.asked_at, asked);
            assert_eq!(path.value, None);
            let later = start + SHELL_PATH_RETRY;
            // Background polling never asks again.
            let mut once = ShellPath {
                asked_at: asked,
                ..ShellPath::default()
            };
            once.refresh(
                "sh",
                &programs,
                Some(empty),
                later,
                AskShell::Once,
                &RunAs::server(),
            )
            .await;
            assert_eq!(once.asked_at, asked);
            assert!(path
                .refresh(
                    "sh",
                    &programs,
                    Some(empty),
                    later,
                    AskShell::Retry,
                    &RunAs::server()
                )
                .await
                .is_some());
            assert_eq!(path.asked_at, Some(later));
        }
    }
}
