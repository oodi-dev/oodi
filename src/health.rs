//! `GET /api/health`: which optional programs the server found, and whether they work.
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use std::future::Future;
use std::pin::Pin;

use axum::body::Body;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{extract::State, Json};
use futures_util::future::join_all;
use futures_util::stream::{FuturesUnordered, StreamExt};
use serde::Serialize;

use crate::config::{Editor, LanguageServerConfig, VscodeServer};
use crate::forge::Forge;
use crate::system_info::{shell_version, version};
use crate::team::RunAs;
use crate::AppState;

/// `code --version` starts Electron, and agents start Node.
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct HealthReport {
    pub groups: Vec<HealthGroup>,
    /// The server's `PATH`, where programs are looked up.
    pub path: Vec<String>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct HealthGroup {
    pub title: String,
    pub checks: Vec<HealthCheck>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct HealthCheck {
    pub name: String,
    pub status: HealthStatus,
    /// A version, or a word such as "Not found".
    pub value: String,
    pub path: Option<String>,
    pub purpose: String,
    /// What is wrong, or what happens without it.
    pub note: Option<String>,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub enum HealthStatus {
    Ok,
    /// Optional and absent; nothing is broken.
    Missing,
    /// A feature won't work as it should.
    Warning,
    /// Something oodi is configured to use can't run.
    Error,
}

/// What looking for a program found.
#[derive(Default)]
pub(crate) struct Probe {
    path: Option<PathBuf>,
    /// `stdout` of a successful version command.
    pub(crate) output: Option<String>,
    /// Why the program couldn't start, as opposed to failing once started.
    pub(crate) launch_error: Option<std::io::Error>,
}

/// Kills a probe and its descendants when dropped, unless released. `kill_on_drop` only
/// reaches the probe, and CLI wrappers often wait on a child.
#[cfg(unix)]
pub(crate) struct ProcessTree(libc::pid_t);

#[cfg(unix)]
impl ProcessTree {
    /// The child must lead its own process group.
    pub(crate) fn new(child: &tokio::process::Child) -> Option<Self> {
        child.id().map(|pid| Self(pid as libc::pid_t))
    }

    pub(crate) fn release(self) {
        std::mem::forget(self);
    }
}

#[cfg(unix)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        // SAFETY: killpg has no memory-safety preconditions.
        unsafe { libc::killpg(self.0, libc::SIGKILL) };
    }
}

#[cfg(windows)]
pub(crate) struct ProcessTree(windows_sys::Win32::Foundation::HANDLE);

// SAFETY: a job handle can be used from any thread.
#[cfg(windows)]
unsafe impl Send for ProcessTree {}

#[cfg(windows)]
impl ProcessTree {
    pub(crate) fn new(child: &tokio::process::Child) -> Option<Self> {
        use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW};
        let process = child.raw_handle()?;
        // SAFETY: null attributes and name are allowed, and `process` is the live child's.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let tree = Self(job);
            (AssignProcessToJobObject(job, process as _) != 0).then_some(tree)
        }
    }

    pub(crate) fn release(self) {
        // SAFETY: the handle is owned, and `forget` keeps `drop` from closing it again.
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
        std::mem::forget(self);
    }
}

#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        // SAFETY: the handle is owned and open.
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1);
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

/// `name` on `PATH`, or a path as is.
fn locate(name: &str) -> Option<PathBuf> {
    let path = Path::new(name);
    if path.components().count() > 1 {
        return path.is_file().then(|| path.to_path_buf());
    }
    #[cfg(windows)]
    {
        let name = name.strip_suffix(".exe").unwrap_or(name);
        crate::agent_launch::windows_program(name, &std::env::var_os("PATH")?)
    }
    #[cfg(not(windows))]
    crate::vscode::find_on_path(name)
}

/// `stdout` if `path` succeeds in time. Dropping this kills the program's whole tree.
async fn run(
    path: &Path,
    args: &[&str],
    timeout: Duration,
    run_as: &RunAs,
    search_path: Option<&OsStr>,
) -> std::io::Result<Option<String>> {
    let mut command = tokio::process::Command::new(path);
    run_as.apply(command.as_std_mut(), search_path);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // Outside any project, whose version manager settings could apply. A missing directory
    // would look like a launch failure.
    let dir = std::env::temp_dir();
    if dir.is_dir() {
        command.current_dir(dir);
    }
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let child = command.spawn()?;
    let tree = ProcessTree::new(&child);
    let Ok(Ok(output)) = tokio::time::timeout(timeout, child.wait_with_output()).await else {
        return Ok(None);
    };
    if let Some(tree) = tree {
        tree.release();
    }
    Ok(output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned()))
}

pub(crate) async fn probe(path: Option<PathBuf>, args: &[&str], timeout: Duration) -> Probe {
    probe_with(path, args, timeout, &RunAs::server(), None).await
}

/// Runs as `run_as`; `search_path` replaces the program's `PATH`.
async fn probe_with(
    path: Option<PathBuf>,
    args: &[&str],
    timeout: Duration,
    run_as: &RunAs,
    search_path: Option<&OsStr>,
) -> Probe {
    let Some(path) = path else {
        return Probe::default();
    };
    let (output, launch_error) = match run(&path, args, timeout, run_as, search_path).await {
        Ok(output) => (output, None),
        Err(error) => (None, Some(error)),
    };
    Probe {
        path: Some(path),
        output,
        launch_error,
    }
}

async fn version_of(path: Option<PathBuf>) -> Probe {
    probe(path, &["--version"], PROBE_TIMEOUT).await
}

/// Found and run as plan limits run it, as `run_as`: with the pane shell's
/// `PATH` if the server's lacks it.
async fn agent_version(name: &str, search_path: Option<OsString>, run_as: &RunAs) -> Probe {
    if search_path.is_none() && run_as.home().is_none() {
        return version_of(locate(name)).await;
    }
    let path = run_as
        .search_path(search_path.as_deref())
        .and_then(|search| crate::agent_limits::find_in(OsStr::new(name), &search));
    probe_with(
        path,
        &["--version"],
        PROBE_TIMEOUT,
        run_as,
        search_path.as_deref(),
    )
    .await
}

/// Found as forge status runs it: as the server.
async fn forge_cli_version(shell: &str, forge: crate::forge::Forge) -> Probe {
    let program = forge.program();
    let server = RunAs::server();
    let [path] = crate::agent_limits::programs_paths(
        shell,
        [OsString::from(program)],
        crate::agent_limits::AskShell::Retry,
        &server,
    )
    .await;
    agent_version(program, path, &server).await
}

fn check(name: &str, purpose: &str, status: HealthStatus, value: impl Into<String>) -> HealthCheck {
    HealthCheck {
        name: name.into(),
        status,
        value: value.into(),
        path: None,
        purpose: purpose.into(),
        note: None,
    }
}

impl HealthCheck {
    fn note(mut self, note: impl Into<String>) -> Self {
        self.note = Some(note.into());
        self
    }
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// A program that should report a version. `missing` is its status and note when absent.
fn program(
    name: &str,
    purpose: &str,
    probe: Probe,
    missing: (HealthStatus, Option<String>),
) -> HealthCheck {
    let Some(path) = probe.path else {
        return HealthCheck {
            note: missing.1,
            ..check(name, purpose, missing.0, "Not found")
        };
    };
    let version = probe.output.as_deref().and_then(version);
    let mut result = check(
        name,
        purpose,
        if version.is_some() {
            HealthStatus::Ok
        } else {
            HealthStatus::Warning
        },
        version.unwrap_or("Found"),
    );
    result.path = Some(display(&path));
    if version.is_none() {
        result.note = Some("Found, but it didn't report a version, so it may not run.".into());
    }
    result
}

/// A program with no version command worth running.
fn present(
    name: &str,
    purpose: &str,
    path: Option<PathBuf>,
    missing: Option<String>,
) -> HealthCheck {
    match path {
        Some(path) => HealthCheck {
            path: Some(display(&path)),
            ..check(name, purpose, HealthStatus::Ok, "Found")
        },
        None => HealthCheck {
            note: missing,
            ..check(name, purpose, HealthStatus::Missing, "Not found")
        },
    }
}

/// Absent is an error only for the configured editor.
fn optional_editor(configured: bool, name: &str) -> (HealthStatus, Option<String>) {
    if configured {
        (
            HealthStatus::Error,
            Some(format!("The editor setting needs {name}.")),
        )
    } else {
        (HealthStatus::Missing, None)
    }
}

fn neovim(probe: Probe, configured: bool, started_usable: bool) -> HealthCheck {
    let purpose = "The built-in Neovim surface.";
    let suitable = probe
        .output
        .as_deref()
        .map(crate::ws::nvim::supported_version);
    let mut result = program(
        "Neovim",
        purpose,
        probe,
        optional_editor(configured, "Neovim"),
    );
    let (major, minor) = crate::ws::nvim::MIN_VERSION;
    match suitable {
        Some(false) => {
            result.status = if configured {
                HealthStatus::Error
            } else {
                HealthStatus::Warning
            };
            result.note = Some(format!("Needs Neovim {major}.{minor} or newer."));
        }
        // `nvim::available` is checked once.
        Some(true) if !started_usable => {
            result.status = HealthStatus::Warning;
            result.note = Some("Installed after oodi started. Restart oodi to use it.".into());
        }
        _ => {}
    }
    result
}

/// A surface whose server needs Unix.
fn unix_only(mut result: HealthCheck) -> HealthCheck {
    if cfg!(windows) {
        result.status = HealthStatus::Missing;
        result.value = "Unsupported".into();
        result.note = Some("Not available on Windows yet.".into());
    }
    result
}

fn ripgrep(probe: Probe, grep: bool) -> HealthCheck {
    let missing = if grep {
        (
            HealthStatus::Missing,
            Some("Content search falls back to grep, which is slower.".into()),
        )
    } else {
        (
            HealthStatus::Warning,
            Some("Content search needs ripgrep or grep.".into()),
        )
    };
    program(
        "ripgrep",
        "Content search in the file browser.",
        probe,
        missing,
    )
}

fn fd(probe: Probe) -> HealthCheck {
    let missing = if cfg!(windows) {
        (HealthStatus::Warning, Some("File search needs fd.".into()))
    } else {
        (
            HealthStatus::Missing,
            Some("File search falls back to find, which ignores .gitignore.".into()),
        )
    };
    program("fd", "File search in the file browser.", probe, missing)
}

fn config_check(file: Option<&str>, error: Option<&str>) -> HealthCheck {
    let purpose = "Settings, keybindings, and themes.";
    let mut result = match error {
        Some(error) => check("Config file", purpose, HealthStatus::Error, "Invalid").note(error),
        None if file.is_some_and(|file| Path::new(file).is_file()) => {
            check("Config file", purpose, HealthStatus::Ok, "Loaded")
        }
        None => check("Config file", purpose, HealthStatus::Ok, "Using defaults"),
    };
    result.path = file.map(str::to_string);
    result
}

/// Whether saved tasks, workspaces, and epics loaded, and any damaged files
/// set aside that are still there.
fn state_check(report: &crate::saved_state::Report) -> HealthCheck {
    let result = |status, value| {
        check(
            "Saved tasks",
            "Tasks, workspaces, and epics, as loaded when oodi started.",
            status,
            value,
        )
    };
    let kept: Vec<_> = report
        .kept
        .iter()
        .filter(|file| file.exists())
        .map(|file| display(file))
        .collect();
    let mut notes = report.errors.clone();
    if !kept.is_empty() {
        notes.push(format!(
            "Damaged files kept: {}. While they're there, oodi doesn't prune old chats or \
             records that may belong to them. To restore one, stop oodi and put a repaired copy \
             back under its old name. Then, or if you don't need it, delete the kept file.",
            kept.join(", ")
        ));
    }
    match (report.errors.is_empty(), kept.is_empty()) {
        (true, true) => result(HealthStatus::Ok, "Loaded"),
        (true, false) => result(HealthStatus::Warning, "Damaged files kept").note(notes.join(" ")),
        (false, _) => result(HealthStatus::Error, "Not loaded").note(notes.join(" ")),
    }
}

/// Free space below this is low: saving writes whole files, and agents fill
/// disks with builds.
const LOW_SPACE: u64 = 1 << 30;

/// Whether tasks, workspaces, and epics can be saved in `dir`, as of the last
/// save, and whether `free` bytes on its disk are enough.
fn saving_check(
    saving: &crate::saved_state::Saving,
    dir: Option<&Path>,
    free: Option<u64>,
) -> HealthCheck {
    let result = |status, value: String| {
        let check = check(
            "Saving",
            "Saving tasks, workspaces, and epics, and free space on that disk.",
            status,
            value,
        );
        HealthCheck {
            path: dir.map(display),
            ..check
        }
    };
    if dir.is_none() {
        return result(HealthStatus::Warning, "Off".into()).note(
            "oodi found no state directory, so nothing is kept when it stops, and it \
                 refuses new or changed tasks, workspaces, and epics. Set HOME or \
                 XDG_STATE_HOME, then restart it.",
        );
    }
    let space = free.map(|free| {
        let (gib, mib) = (free as f64 / (1u64 << 30) as f64, free >> 20);
        if free < 1 << 30 {
            format!("{mib} MiB free")
        } else {
            format!("{gib:.0} GiB free")
        }
    });
    let low = free.is_some_and(|free| free < LOW_SPACE);
    let mut notes: Vec<String> = saving
        .failures
        .iter()
        .map(|failure| {
            format!(
                "Last error, {}: {}. Failing since {}.",
                local_time(failure.at),
                failure.error,
                local_time(failure.since)
            )
        })
        .collect();
    if !saving.failures.is_empty() {
        notes.push(
            "Until saving works, your changes to them are refused. Changes oodi makes itself, as \
             tasks go on, are kept in memory and lost if it stops. It keeps retrying."
                .into(),
        );
    }
    notes.extend(saving.off.iter().map(|why| {
        format!("Saving some of them is off until you fix the file and restart oodi: {why}.")
    }));
    if low {
        notes.push("The disk is almost full. Free some space, or saving will fail.".into());
    }
    let (status, value) = if !saving.failures.is_empty() {
        (HealthStatus::Error, Some("Failing"))
    } else if !saving.off.is_empty() {
        (HealthStatus::Error, Some("Off"))
    } else if low {
        (HealthStatus::Warning, None)
    } else {
        (HealthStatus::Ok, Some("Working"))
    };
    let value = value.map(str::to_string).into_iter().chain(space);
    let result = result(status, value.collect::<Vec<_>>().join(", "));
    if notes.is_empty() {
        result
    } else {
        result.note(notes.join(" "))
    }
}

/// `seconds` since the Unix epoch, as the server's clock shows it.
fn local_time(seconds: u64) -> String {
    jiff::Timestamp::from_second(seconds as i64)
        .map(|time| {
            time.to_zoned_datetime(jiff::tz::TimeZone::system())
                .strftime("%Y-%m-%d %H:%M:%S %Z")
                .to_string()
        })
        .unwrap_or_default()
}

/// When the last backup was made. In team mode, an admin should make one daily.
fn backup_check(last: Option<u64>, team: bool, now: u64) -> HealthCheck {
    let purpose = "The last copy of oodi's saved state made with `oodi backup`.";
    let value = last.map_or_else(|| "Never".into(), crate::backup::local_time);
    let old = last.is_none_or(|at| now.saturating_sub(at) > crate::backup::OLD.as_secs());
    let status = match last {
        _ if team && old => HealthStatus::Warning,
        Some(_) => HealthStatus::Ok,
        None => HealthStatus::Missing,
    };
    let result = check("Backup", purpose, status, value);
    match (team && old, last) {
        (true, None) => result.note(
            "Nothing protects the team's tasks, epics, and accounts if this disk fails. An \
             admin should schedule `oodi backup` daily.",
        ),
        (true, Some(_)) => result.note(
            "The last backup is more than two days old. If one is scheduled, check why it \
             stopped.",
        ),
        _ => result,
    }
}

async fn shell_check(shell: String) -> HealthCheck {
    let purpose = "What new panes run.";
    let argv = crate::shell::argv(&shell);
    let path = argv.first().and_then(|program| locate(program));
    let Some(path) = path else {
        return check("Default shell", purpose, HealthStatus::Error, "Not found")
            .note(format!("New panes can't start {shell}."));
    };
    let (value, launch_error) = shell_version(&shell, PROBE_TIMEOUT).await;
    let result = match launch_error {
        Some(error) => check("Default shell", purpose, HealthStatus::Error, "Can't run")
            .note(format!("New panes can't start {shell}: {error}.")),
        // Not every shell takes `--version`, so failing it says nothing.
        None => check("Default shell", purpose, HealthStatus::Ok, value),
    };
    HealthCheck {
        path: Some(display(&path)),
        ..result
    }
}

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/health",
    tag = "Server",
    operation_id = "health",
    summary = "Check optional programs",
    responses(
        (status = 200, description = "Which optional programs the server found and whether they run. In team mode, agents and Git are found and run in the member's home.", body = HealthReport),
        (status = 500, description = "The member's home can't be made", body = String),
    ),
))]
pub async fn handle(
    State(state): State<AppState>,
) -> Result<Json<HealthReport>, (StatusCode, String)> {
    let plan = plan(&state, member().await?).await;
    let groups = join_all(plan.groups.into_iter().map(|(title, checks)| async move {
        let checks = join_all(checks.into_iter().map(|c| c.check)).await;
        HealthGroup { title, checks }
    }))
    .await;
    Ok(Json(HealthReport {
        groups,
        path: plan.path,
    }))
}

/// Whom the checks run as: the member asking, in their home.
async fn member() -> Result<RunAs, (StatusCode, String)> {
    RunAs::actor()
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error))
}

/// `GET /api/health/stream`: the checks, then each result as it finishes, as
/// newline-delimited JSON. Dropping the response kills the probes.
pub async fn stream(State(state): State<AppState>) -> Response {
    let run_as = match member().await {
        Ok(run_as) => run_as,
        Err(error) => return error.into_response(),
    };
    let plan = plan(&state, run_as).await;
    let start = HealthEvent::Plan {
        groups: plan
            .groups
            .iter()
            .map(|(title, checks)| HealthGroupPlan {
                title: title.clone(),
                checks: checks.iter().map(|c| c.name.clone()).collect(),
            })
            .collect(),
        path: plan.path,
    };
    let pending: FuturesUnordered<_> = plan
        .groups
        .into_iter()
        .enumerate()
        .flat_map(|(group, (_, checks))| {
            checks
                .into_iter()
                .enumerate()
                .map(move |(index, c)| async move {
                    HealthEvent::Check {
                        group,
                        index,
                        check: c.check.await,
                    }
                })
        })
        .collect();
    let events = futures_util::stream::once(async { start }).chain(pending);
    let body = events.map(|event| {
        let mut line = serde_json::to_string(&event).expect("health events serialize");
        line.push('\n');
        Ok::<_, std::convert::Infallible>(line)
    });
    (
        [
            (header::CONTENT_TYPE, "application/x-ndjson"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from_stream(body),
    )
        .into_response()
}

/// What `/api/health/stream` sends.
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum HealthEvent {
    /// First: every check, in order, before any has finished.
    Plan {
        groups: Vec<HealthGroupPlan>,
        path: Vec<String>,
    },
    /// The check at `index` in group `group`.
    Check {
        group: usize,
        index: usize,
        check: HealthCheck,
    },
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct HealthGroupPlan {
    pub title: String,
    /// Check names.
    pub checks: Vec<String>,
}

/// A check not yet run, named so clients can list it while it runs.
struct Planned {
    name: String,
    check: Pin<Box<dyn Future<Output = HealthCheck> + Send>>,
}

/// `check` gets the name to report.
fn planned<F>(name: impl Into<String>, check: impl FnOnce(String) -> F) -> Planned
where
    F: Future<Output = HealthCheck> + Send + 'static,
{
    let name = name.into();
    Planned {
        check: Box::pin(check(name.clone())),
        name,
    }
}

/// A forge's CLI, for its pull requests on panes and tasks.
fn forge_cli(name: &str, forge: Forge, shell: String) -> Planned {
    planned(name, move |name| async move {
        let mut purpose = format!(
            "{} and CI status on panes in {} repos, and tasks' {}s there.",
            match forge {
                Forge::Gitlab => "Merge request",
                Forge::Github | Forge::Gitea => "Pull request",
            },
            forge.name(),
            forge.change(),
        );
        // Members see their own agents, but forge status uses the server's login.
        if crate::team::get().is_some() {
            purpose.push_str(
                " Checked as the server: forge status uses whatever login the server's own \
                 account has (a service account), not yours.",
            );
        }
        program(
            &name,
            &purpose,
            forge_cli_version(&shell, forge).await,
            (HealthStatus::Missing, None),
        )
    })
}

struct Plan {
    groups: Vec<(String, Vec<Planned>)>,
    path: Vec<String>,
}

/// Found and run as plan limits run it: with the pane shell's `PATH` if the server's lacks it.
async fn agent_check(
    name: String,
    agent: crate::agents::AgentCli,
    shell: String,
    run_as: RunAs,
) -> HealthCheck {
    let program_name = agent.program();
    let purpose = if !agent.supports_plan_limits() {
        format!("Chats, tasks, workspaces, and usage through oodi {program_name}.")
    } else if agent.supports_telemetry() {
        format!("Chats, tasks, workspaces, plan limits and usage through oodi {program_name}.")
    } else {
        "Plan limits on the Usage page.".into()
    };
    let [path] = crate::agent_limits::programs_paths(
        &shell,
        [OsString::from(program_name)],
        crate::agent_limits::AskShell::Retry,
        &run_as,
    )
    .await;
    let result = program(
        &name,
        &purpose,
        agent_version(program_name, path, &run_as).await,
        (HealthStatus::Missing, None),
    );
    supported(agent, result)
}

/// Warns about an agent too old for chats.
fn supported(agent: crate::agents::AgentCli, mut result: HealthCheck) -> HealthCheck {
    if result.status == HealthStatus::Ok && agent.supports_chat() {
        if let Some(min) = crate::chat::drivers::needs_newer(agent, &result.value) {
            result.status = HealthStatus::Warning;
            result.note = Some(format!("Too old for chats, which need {min} or newer."));
        }
    }
    result
}

/// One of the native editor's language servers, found as it finds them.
async fn language_server(
    name: String,
    server: LanguageServerConfig,
    purpose: String,
    shell: String,
) -> HealthCheck {
    let path = crate::native_editor::lsp::process::locate(&server, &shell)
        .await
        .map(|(path, _)| path);
    let missing =
        (!server.fallbacks.is_empty()).then(|| format!("Looked for {}.", server.program_names()));
    present(&name, &purpose, path, missing)
}

/// The language servers some language uses: name, config, and purpose.
fn language_servers() -> Vec<(String, LanguageServerConfig, String)> {
    let config = crate::native_editor::lsp::config::current();
    config
        .servers
        .iter()
        .filter_map(|(name, server)| {
            let languages: Vec<&str> = config
                .languages
                .iter()
                .filter(|l| l.language_servers.contains(name))
                .map(|l| l.name.as_str())
                .collect();
            (!languages.is_empty() && !server.command.is_empty()).then(|| {
                let mut purpose = format!("The native editor's {}.", languages.join(", "));
                if name == "typescript-language-server" && !config.typescript_7.is_empty() {
                    purpose.push_str(" Workspaces with TypeScript 7 run its own server instead.");
                }
                (name.clone(), server.clone(), purpose)
            })
        })
        .collect()
}

/// Every check, named, none started.
/// Agents and Git are found and run as `run_as`, the member asking.
async fn plan(state: &AppState, run_as: RunAs) -> Plan {
    let (shell, editor, vscode_kind, config_error, config_file, state_report, saving, state_dir) = {
        let state = state.read().await;
        let config = state.config();
        (
            state.shell().to_string(),
            config.editor,
            config.vscode.server,
            config.config_error.clone(),
            crate::config::config_path().map(|path| display(&path)),
            state.state_report().clone(),
            state.saving(),
            state
                .epics
                .root()
                .and_then(|dir| dir.parent().map(Path::to_path_buf)),
        )
    };
    let vscode_name = match vscode_kind {
        VscodeServer::Code => "VS Code",
        VscodeServer::OpenvscodeServer => "openvscode-server",
    };

    let git_as = run_as.clone();
    let mut tools = vec![
        planned("Git", |name| async move {
            program(
                &name,
                "Git mode, worktrees, and the branch names on sessions.",
                agent_version("git", None, &git_as).await,
                (
                    HealthStatus::Warning,
                    Some("Git mode and worktrees won't work.".into()),
                ),
            )
        }),
        forge_cli("GitHub CLI", Forge::Github, shell.clone()),
        forge_cli("GitLab CLI", Forge::Gitlab, shell.clone()),
        forge_cli("Gitea CLI", Forge::Gitea, shell.clone()),
        planned("Tailscale", |name| async move {
            let path = crate::tailscale::PROGRAMS
                .iter()
                .find_map(|name| locate(name));
            program(
                &name,
                "The --tailscale option, for reaching oodi from your tailnet.",
                probe(path, &["version"], PROBE_TIMEOUT).await,
                (HealthStatus::Missing, None),
            )
        }),
    ];
    if cfg!(unix) {
        tools.push(planned("Multipass", |name| async move {
            program(
                &name,
                "Sandboxed sessions, in a Multipass VM.",
                version_of(crate::multipass::program()).await,
                (HealthStatus::Missing, None),
            )
        }));
        tools.push(planned("lsof", |name| async move {
            present(
                &name,
                "Finding a pane's foreground Neovim to open files in.",
                locate("lsof"),
                None,
            )
        }));
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        tools.push(planned(opener, |name| async move {
            present(
                &name,
                "Opening binary files from the file browser.",
                locate(opener),
                Some("Binary files won't open on the server's desktop.".into()),
            )
        }));
    }

    let agents = crate::agents::AgentCli::ALL
        .into_iter()
        .filter(|agent| agent.supports_tasks() || agent.supports_plan_limits())
        .map(|agent| {
            planned(agent.label(), |name| {
                agent_check(name, agent, shell.clone(), run_as.clone())
            })
        })
        .collect();

    // Not run: some start serving instead of printing a version.
    let servers = language_servers()
        .into_iter()
        .map(|(name, server, purpose)| {
            let shell = shell.clone();
            planned(name, move |name| {
                language_server(name, server, purpose, shell)
            })
        })
        .collect();

    let mut groups = vec![
        (
            "Server".to_string(),
            vec![
                planned("Config file", |_| async move {
                    config_check(config_file.as_deref(), config_error.as_deref())
                }),
                planned("Saved tasks", |_| async move { state_check(&state_report) }),
                planned("Saving", |_| async move {
                    let dir = state_dir.clone();
                    let free = tokio::task::spawn_blocking(move || {
                        crate::persistence::free_space(&dir?).ok()
                    });
                    saving_check(&saving, state_dir.as_deref(), free.await.ok().flatten())
                }),
                planned("Backup", |_| async move {
                    backup_check(
                        crate::backup::last(),
                        crate::team::get().is_some(),
                        crate::tasks::now(),
                    )
                }),
                planned("Default shell", |_| shell_check(shell.clone())),
            ],
        ),
        (
            "Surfaces".to_string(),
            vec![
                planned("Neovim", |_| async move {
                    neovim(
                        version_of(locate("nvim")).await,
                        editor == Editor::Neovim,
                        crate::ws::nvim::available(),
                    )
                }),
                planned(vscode_name, |name| async move {
                    unix_only(program(
                        &name,
                        "The built-in VS Code surface.",
                        version_of(crate::vscode::program(vscode_kind)).await,
                        optional_editor(editor == Editor::Vscode, &name),
                    ))
                }),
                planned("Chrome or Chromium", |name| async move {
                    unix_only(program(
                        &name,
                        "The built-in browser surface.",
                        version_of(crate::browser::program()).await,
                        (HealthStatus::Missing, None),
                    ))
                }),
            ],
        ),
        ("Agents".to_string(), agents),
        (
            "Search".to_string(),
            vec![
                planned("ripgrep", |_| async move {
                    ripgrep(version_of(locate("rg")).await, locate("grep").is_some())
                }),
                planned("fd", |_| async move {
                    fd(version_of(locate("fd").or_else(|| locate("fdfind"))).await)
                }),
                planned("fzf", |name| async move {
                    program(
                        &name,
                        "What oodi fzf runs when a menu won't do; also for your shell and Neovim plugins.",
                        version_of(crate::fzf::real_fzf()).await,
                        (
                            HealthStatus::Missing,
                            Some("oodi fzf can only show its menu.".into()),
                        ),
                    )
                }),
            ],
        ),
        ("Tools".to_string(), tools),
        ("Language servers".to_string(), servers),
    ];
    // Team mode turns them off; don't even run them for a version.
    if crate::surfaces::Off::server().any() {
        groups.retain(|(title, _)| title != "Surfaces");
    }
    Plan {
        groups,
        path: run_as
            .search_path(None)
            .map(|path| {
                std::env::split_paths(&path)
                    .map(|dir| display(&dir))
                    .collect()
            })
            .unwrap_or_default(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn found(output: Option<&str>) -> Probe {
        Probe {
            path: Some(PathBuf::from("/bin/tool")),
            output: output.map(str::to_string),
            launch_error: None,
        }
    }

    #[test]
    fn programs_report_their_versions() {
        let missing = (HealthStatus::Missing, None);
        let result = program("x", "", found(Some("ripgrep 14.1.1\n")), missing);
        assert_eq!(result.status, HealthStatus::Ok);
        assert_eq!(result.value, "14.1.1");
        assert_eq!(result.path.as_deref(), Some("/bin/tool"));
    }

    #[test]
    fn a_program_that_fails_to_run_warns() {
        let result = program("x", "", found(None), (HealthStatus::Missing, None));
        assert_eq!(result.status, HealthStatus::Warning);
        assert!(result.note.is_some());
    }

    #[test]
    fn neovim_needs_a_supported_version() {
        let old = || found(Some("NVIM v0.11.4\nBuild type: Release"));
        assert_eq!(neovim(old(), false, false).status, HealthStatus::Warning);
        assert_eq!(neovim(old(), true, false).status, HealthStatus::Error);

        let new = || found(Some("NVIM v0.13.0-dev-123+gabc\n"));
        let result = neovim(new(), true, true);
        assert_eq!(result.status, HealthStatus::Ok);
        assert_eq!(result.value, "0.13.0");
        // Checked once at startup, so the surface isn't offered yet.
        let result = neovim(new(), false, false);
        assert_eq!(result.status, HealthStatus::Warning);
        assert!(result.note.unwrap().contains("Restart"));
    }

    #[test]
    fn only_the_configured_editor_is_an_error_when_absent() {
        let absent = neovim(Probe::default(), false, false);
        assert_eq!(absent.status, HealthStatus::Missing);
        assert_eq!(absent.value, "Not found");
        let absent = neovim(Probe::default(), true, false);
        assert_eq!(absent.status, HealthStatus::Error);
    }

    #[test]
    fn search_fallbacks_are_not_problems() {
        let result = ripgrep(Probe::default(), true);
        assert_eq!(result.status, HealthStatus::Missing);
        assert!(result.note.unwrap().contains("grep"));
        assert_eq!(
            ripgrep(Probe::default(), false).status,
            HealthStatus::Warning
        );
    }

    #[test]
    fn damaged_files_are_reported_until_they_go() {
        let file = std::env::temp_dir().join(format!("oodi-kept-{}", uuid::Uuid::new_v4()));
        std::fs::write(&file, "").unwrap();
        let mut report = crate::saved_state::Report {
            errors: vec!["tasks.json is damaged.".into()],
            kept: vec![file.clone()],
        };
        assert_eq!(state_check(&report).status, HealthStatus::Error);
        // At the next start.
        report.errors.clear();
        let result = state_check(&report);
        assert_eq!(result.status, HealthStatus::Warning);
        assert!(result.note.unwrap().contains(&display(&file)));
        std::fs::remove_file(&file).unwrap();
        assert_eq!(state_check(&report).status, HealthStatus::Ok);
    }

    #[test]
    fn saving_shows_failures_and_low_space() {
        use crate::saved_state::{Failure, Saving};
        let dir = Some(Path::new("/state"));
        let plenty = Some(50 << 30);
        let ok = saving_check(&Saving::default(), dir, plenty);
        assert_eq!(ok.status, HealthStatus::Ok);
        assert_eq!(ok.value, "Working, 50 GiB free");
        assert_eq!(ok.note, None);

        let low = saving_check(&Saving::default(), dir, Some(300 << 20));
        assert_eq!(low.status, HealthStatus::Warning);
        assert_eq!(low.value, "300 MiB free");

        let failing = Saving {
            failures: vec![Failure {
                error: "/state/tasks.json: No space left on device".into(),
                since: 1_765_800_000,
                at: 1_765_800_060,
            }],
            off: Vec::new(),
        };
        let failed = saving_check(&failing, dir, Some(0));
        assert_eq!(failed.status, HealthStatus::Error);
        assert_eq!(failed.value, "Failing, 0 MiB free");
        let note = failed.note.unwrap();
        for part in [
            "No space left on device",
            &local_time(1_765_800_000),
            &local_time(1_765_800_060),
            "almost full",
        ] {
            assert!(note.contains(part), "{note}");
        }

        let off = Saving {
            off: vec!["oodi can't read /state/tasks.json when it started".into()],
            failures: Vec::new(),
        };
        let off = saving_check(&off, dir, plenty);
        assert_eq!(off.status, HealthStatus::Error);
        assert!(off.note.unwrap().contains("/state/tasks.json"));
        assert_eq!(
            saving_check(&Saving::default(), None, None).status,
            HealthStatus::Warning
        );
    }

    #[test]
    fn teams_are_warned_without_a_recent_backup() {
        let day = 24 * 60 * 60;
        let now = 100 * day;
        let status = |last, team| backup_check(last, team, now).status;
        assert_eq!(status(None, false), HealthStatus::Missing);
        assert_eq!(status(Some(day), false), HealthStatus::Ok);
        assert_eq!(status(None, true), HealthStatus::Warning);
        assert_eq!(status(Some(now - 3 * day), true), HealthStatus::Warning);
        assert_eq!(status(Some(now - day), true), HealthStatus::Ok);
        // The clock was set back.
        assert_eq!(status(Some(now + day), true), HealthStatus::Ok);
        assert!(backup_check(None, true, now).note.is_some());
        assert!(backup_check(None, false, now).note.is_none());
    }

    #[test]
    fn config_errors_are_reported() {
        let result = config_check(Some("/nonexistent/config.toml"), Some("bad key"));
        assert_eq!(result.status, HealthStatus::Error);
        assert_eq!(result.note.as_deref(), Some("bad key"));
        let result = config_check(Some("/nonexistent/config.toml"), None);
        assert_eq!(result.status, HealthStatus::Ok);
        assert_eq!(result.value, "Using defaults");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn probes_run_programs_and_give_up_on_hung_ones() {
        let mut dirs = Vec::new();
        let mut script = |body: &str| {
            let (dir, path) = test_script(body, 0o755);
            dirs.push(dir);
            Some(path)
        };
        let timeout = Duration::from_secs(30);

        let ok = probe(script("echo tool 1.2.3"), &["--version"], timeout).await;
        assert_eq!(ok.output.as_deref(), Some("tool 1.2.3\n"));
        let failed = probe(script("echo 1.2.3; exit 1"), &[], timeout).await;
        assert!(failed.path.is_some() && failed.output.is_none());
        let hung = probe(script("exec sleep 60"), &[], Duration::from_millis(50)).await;
        assert!(hung.path.is_some() && hung.output.is_none());
        assert!(probe(None, &[], timeout).await.path.is_none());
        for dir in dirs {
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn timeouts_kill_descendants() {
        // `cmd` waits on `ping`, which holds its redirected output open until it exits.
        let name = format!("oodi-health-{}.txt", uuid::Uuid::new_v4());
        let command = format!("ping -n 60 127.0.0.1 > {name}");
        let hung = probe(
            Some("cmd".into()),
            &["/c", &command],
            Duration::from_secs(2),
        )
        .await;
        assert!(hung.output.is_none() && hung.launch_error.is_none());
        let file = std::env::temp_dir().join(name);
        assert!(file.exists());
        for _ in 0..200 {
            if std::fs::remove_file(&file).is_ok() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("ping outlived its probe");
    }

    #[cfg(unix)]
    pub(crate) fn test_script(body: &str, mode: u32) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("oodi-health-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tool");
        write_script(&path, &format!("#!/bin/sh\n{body}"), mode);
        (dir, path)
    }

    /// Writes a program a test runs. Written by a child: a write fd here
    /// could leak into a concurrent test's fork and make running the script
    /// fail with ETXTBSY.
    #[cfg(unix)]
    pub(crate) fn write_script(path: &Path, contents: &str, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        let written = std::process::Command::new("/bin/sh")
            .args(["-c", "printf '%s\\n' \"$2\" > \"$1\"", "sh"])
            .arg(path)
            .arg(contents)
            .status()
            .unwrap();
        assert!(written.success());
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    /// Polls `done` on a blocking thread until it holds, or for a minute, a
    /// bound only for failures. A blocking task also holds a paused clock still.
    #[cfg(unix)]
    async fn poll_blocking(done: impl Fn() -> bool + Send + 'static) -> bool {
        tokio::task::spawn_blocking(move || {
            let start = std::time::Instant::now();
            while !done() {
                if start.elapsed() > Duration::from_secs(60) {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            true
        })
        .await
        .unwrap()
    }

    /// The pid of the child `spawns_child` started, once it has.
    #[cfg(unix)]
    pub(crate) async fn child_started(dir: &Path) -> libc::pid_t {
        let file = dir.join("tool.child");
        let polled = file.clone();
        assert!(
            poll_blocking(move || polled.exists()).await,
            "the script never started its child"
        );
        std::fs::read_to_string(file)
            .unwrap()
            .trim()
            .parse()
            .unwrap()
    }

    /// Runs `run`, whose timeout is on a paused clock, holding the clock
    /// still until the script's child started, so the timeout fires after
    /// that however slowly the script starts.
    #[cfg(unix)]
    pub(crate) async fn once_child_started<T>(dir: &Path, run: impl Future<Output = T>) -> T {
        tokio::join!(run, child_started(dir)).0
    }

    /// Drops `run` once the script's child started.
    #[cfg(unix)]
    pub(crate) async fn cancel_once_child_started<T>(dir: &Path, run: impl Future<Output = T>) {
        tokio::select! {
            _ = run => panic!("finished before its child started"),
            _ = child_started(dir) => {}
        }
    }

    /// Waits for the process whose pid `spawns_child` recorded to exit.
    #[cfg(unix)]
    pub(crate) async fn assert_child_exits(dir: &Path) {
        let pid = child_started(dir).await;
        // SAFETY: signal 0 only checks that the process exists.
        if !poll_blocking(move || unsafe { libc::kill(pid, 0) } != 0).await {
            // SAFETY: as above; this pid is the test's own stray child.
            unsafe { libc::kill(pid, libc::SIGKILL) };
            panic!("child {pid} outlived its probe");
        }
    }

    /// Starts a child without `exec` and records its pid, whole, once it runs.
    /// The child outlives `assert_child_exits`' wait by far, so only a kill ends
    /// it in time.
    #[cfg(unix)]
    pub(crate) fn spawns_child(end: &str) -> String {
        format!("/bin/sleep 3600 &\necho $! > \"$0.pid\" && mv \"$0.pid\" \"$0.child\"\n{end}")
    }

    /// A timeout for runs on a paused clock: through `once_child_started`,
    /// it fires once the script's child started.
    #[cfg(unix)]
    pub(crate) const CHILD_STARTED: Duration = Duration::from_secs(2);

    #[cfg(unix)]
    #[tokio::test(start_paused = true)]
    async fn timeouts_kill_descendants() {
        for end in ["wait", "exit 0"] {
            // After `exit 0` the child still holds `stdout`, so the probe times out too.
            let (dir, path) = test_script(&spawns_child(end), 0o755);
            let hung = once_child_started(&dir, probe(Some(path), &[], CHILD_STARTED)).await;
            assert!(hung.output.is_none() && hung.launch_error.is_none());
            assert_child_exits(&dir).await;
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_a_probe_kills_descendants() {
        let (dir, path) = test_script(&spawns_child("wait"), 0o755);
        let probed = probe(Some(path), &[], Duration::from_secs(30));
        cancel_once_child_started(&dir, probed).await;
        assert_child_exits(&dir).await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn agents_run_with_the_path_they_were_found_on() {
        let (dir, _) = test_script("echo \"tool $PATH\"", 0o755);
        let found = agent_version("tool", Some(dir.clone().into()), &RunAs::server()).await;
        assert_eq!(found.path, Some(dir.join("tool")));
        assert_eq!(found.output, Some(format!("tool {}\n", dir.display())));
        let missing = agent_version(
            "oodi-no-such-agent",
            Some(dir.clone().into()),
            &RunAs::server(),
        )
        .await;
        assert!(missing.path.is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn agents_too_old_for_chats_get_a_warning() {
        use crate::agents::AgentCli;
        for agent in AgentCli::ALL {
            let min = crate::chat::drivers::min_version(agent)
                .map(|n| n.to_string())
                .join(".");
            let found =
                |version: &str| supported(agent, check("Agent", "", HealthStatus::Ok, version));
            let old = found("0.0.1");
            assert_eq!(old.status, HealthStatus::Warning);
            assert!(old.note.unwrap().contains(&min));
            let current = found(&min);
            assert_eq!(current.status, HealthStatus::Ok);
            assert_eq!(current.note, None);
        }
        let missing = check("Agent", "", HealthStatus::Missing, "Not found");
        assert_eq!(supported(AgentCli::Claude, missing).note, None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_unlaunchable_shell_is_an_error() {
        let (dir, path) = test_script("exit 0", 0o644);
        let result = shell_check(display(&path)).await;
        assert_eq!(result.status, HealthStatus::Error);
        assert_eq!(result.value, "Can't run");
        assert!(result.note.unwrap().contains("ermission denied"));
        assert_eq!(result.path, Some(display(&path)));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_shell_without_a_version_command_is_fine() {
        let (dir, path) = test_script("echo 'illegal option --version'; exit 2", 0o755);
        let result = shell_check(display(&path)).await;
        assert_eq!(result.status, HealthStatus::Ok);
        assert_eq!(result.value, "tool");
        assert_eq!(result.note, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
