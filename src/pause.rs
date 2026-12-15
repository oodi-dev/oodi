//! Automation paused after `oodi restore`: nothing oodi does by itself (task
//! steps, merges, planners, compactions, resuming chats) runs until someone
//! resumes it. `state.paused` beside the state file says so, and only a
//! restore writes it, so a server starts paused and, once resumed, stays so.

use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::auth::Principal;
use crate::team::Team;
use crate::ws::control::ServerMessage;
use crate::AppState;

const REFUSED: &str = "Automation is paused, as this server was restored from a backup. Check \
its tasks first, then choose Resume in the banner or run `oodi automation resume`";
const REFUSED_TEAM: &str = "Automation is paused, as this server was restored from a backup. An \
admin can resume it in the banner or with `oodi automation resume`";

/// A restore after which automation waits.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug, Default)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct AutomationPause {
    /// When the backup was restored, in Unix seconds.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub restored_at: Option<u64>,
    /// When the backup was made.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub backup_at: Option<u64>,
}

pub fn path(state_file: &Path) -> PathBuf {
    state_file.with_extension("paused")
}

pub fn write(state_file: &Path, pause: &AutomationPause) -> Result<(), String> {
    let json = serde_json::to_vec(pause).map_err(|e| e.to_string())?;
    crate::persistence::write_private(&path(state_file), &json)
}

#[derive(Default)]
pub struct Automation {
    file: Option<PathBuf>,
    blocked: std::sync::OnceLock<String>,
    pause: watch::Sender<Option<AutomationPause>>,
}

impl Automation {
    /// Paused while `state.paused` is there, whatever it holds, and if that
    /// can't be told. A directory is a profile of that name.
    pub fn load(state_file: &Path) -> Self {
        let file = path(state_file);
        let pause = match std::fs::read(&file) {
            Ok(bytes) => Some(serde_json::from_slice(&bytes).unwrap_or_default()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) if file.is_dir() => None,
            Err(error) => {
                tracing::warn!("{}: {error}", file.display());
                Some(AutomationPause::default())
            }
        };
        Self {
            file: Some(file),
            blocked: Default::default(),
            pause: watch::Sender::new(pause),
        }
    }

    pub fn pause(&self) -> Option<AutomationPause> {
        *self.pause.borrow()
    }

    /// A failed import cannot be resumed in this process.
    pub fn block(&self, reason: &str) {
        let _ = self.blocked.set(format!(
            "Automation is blocked until restart because oodi can't save changes ({reason})"
        ));
    }

    pub fn blocked(&self) -> bool {
        self.blocked.get().is_some()
    }

    pub fn paused(&self) -> bool {
        self.blocked() || self.pause.borrow().is_some()
    }

    /// Refuses what would start work, with the reason, while paused.
    pub fn check(&self) -> Result<(), String> {
        if let Some(reason) = self.blocked.get() {
            return Err(reason.clone());
        }
        if !self.paused() {
            return Ok(());
        }
        Err(match crate::team::get() {
            Some(_) => REFUSED_TEAM,
            None => REFUSED,
        }
        .into())
    }

    /// Resolves once automation isn't paused.
    pub async fn resumed(&self) {
        if self.blocked() {
            return std::future::pending().await;
        }
        // The sender lives as long as `self`.
        let _ = self.pause.subscribe().wait_for(Option::is_none).await;
    }

    /// Ends the pause for good; it stays if the file does.
    fn resume(
        &self,
        db: Option<&std::sync::Mutex<crate::database::Database>>,
    ) -> Result<(), String> {
        if let Some(db) = db {
            db.lock()
                .unwrap()
                .resume(|| self.unlink())
                .map_err(|e| e.to_string())?;
        } else {
            self.unlink()?;
        }
        self.pause.send_replace(None);
        Ok(())
    }

    pub fn recover_pause(&self) {
        if !self.paused() {
            self.pause.send_replace(Some(AutomationPause::default()));
        }
    }

    fn unlink(&self) -> Result<(), String> {
        if let Some(reason) = self.blocked.get() {
            return Err(reason.clone());
        }
        if let Some(file) = &self.file {
            match std::fs::remove_file(file) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(format!(
                        "Automation stays paused, as oodi can't remove {}: {error}",
                        file.display()
                    ));
                }
                _ => crate::persistence::sync_parent(file),
            }
        }
        Ok(())
    }
}

#[derive(Debug, PartialEq)]
pub enum ResumeError {
    /// Who asked isn't an admin, or stopped being one.
    Refused,
    Failed(String),
}

/// Resumes automation and tells every tab. In team mode `principal` must be an
/// admin, also once the lock is had.
pub async fn resume(
    state: &AppState,
    team: Option<&Team>,
    principal: Option<&Principal>,
) -> Result<(), ResumeError> {
    let mut mgr = state.write().await;
    let resume = || match mgr.automation.paused() {
        true => {
            let shared = mgr.epics.database();
            mgr.automation
                .resume(team.map(Team::database).or(shared.as_deref()))
                .map(|()| true)
        }
        false => Ok(false),
    };
    let resumed = match team {
        Some(team) => team
            .still_admin(&mgr, principal, resume)
            .ok_or(ResumeError::Refused)?,
        None => resume(),
    };
    if !resumed.map_err(ResumeError::Failed)? {
        return Ok(());
    }
    tracing::info!("automation resumed");
    let config = Box::new(mgr.refresh_config().clone());
    let message = serde_json::to_string(&ServerMessage::Config { config }).unwrap();
    let _ = mgr.events().send(message);
    // Chats whose limit was reset meanwhile.
    mgr.chats.waker().notify_one();
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub(crate) struct AutomationStatus {
    /// Set while paused after a restore.
    paused: Option<AutomationPause>,
    /// Why automation cannot run until restart.
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked: Option<String>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/server/automation", get(api_automation))
        .route("/api/server/automation/resume", post(api_resume))
}

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/server/automation",
    tag = "Server",
    operation_id = "automation",
    summary = "Check whether automation is paused",
    description = "After `oodi restore`, tasks, merges, planners, compactions, and chats waiting on a usage limit do nothing until someone resumes them.",
    responses(
        (status = 200, description = "Whether it's paused", body = AutomationStatus),
    ),
))]
pub(crate) async fn api_automation(State(state): State<AppState>) -> Json<AutomationStatus> {
    let mgr = state.read().await;
    Json(AutomationStatus {
        paused: mgr.automation.pause(),
        blocked: mgr.automation.blocked.get().cloned(),
    })
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/server/automation/resume",
    tag = "Server",
    operation_id = "resume-automation",
    summary = "Resume automation",
    description = "Ends the pause after `oodi restore`. Unfinished tasks go on at once: they may push and merge.",
    responses(
        (status = 204, description = "Automation runs"),
        (status = 403, description = "In team mode, only admins may resume it", body = String, content_type = "text/plain"),
        (status = 500, description = "The pause couldn't be removed or automation is blocked until restart", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn api_resume(
    State(state): State<AppState>,
    principal: Option<Extension<Principal>>,
) -> Response {
    if let Some(refused) = crate::auth::refuse_non_admin(principal.as_deref()) {
        return refused;
    }
    let team = crate::team::get().map(|team| &**team);
    match resume(&state, team, principal.as_deref()).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(ResumeError::Refused) => {
            (StatusCode::FORBIDDEN, crate::auth::NOT_ADMIN).into_response()
        }
        Err(ResumeError::Failed(error)) => {
            (StatusCode::INTERNAL_SERVER_ERROR, error).into_response()
        }
    }
}

#[derive(clap::Subcommand, Clone, Debug)]
pub enum AutomationCommand {
    /// Say whether automation is paused (the default).
    Status,
    /// Resume it: unfinished tasks go on at once, and may push and merge. In
    /// team mode only admins may.
    Resume,
}

pub async fn run(profile: Option<&str>, command: Option<&AutomationCommand>) -> i32 {
    match automation(profile, command).await {
        Ok(text) => {
            println!("{text}");
            0
        }
        Err(error) => {
            eprintln!("oodi: {error}");
            1
        }
    }
}

async fn automation(
    profile: Option<&str>,
    command: Option<&AutomationCommand>,
) -> Result<String, String> {
    use reqwest::Method;
    let timeout = Duration::from_secs(10);
    let request =
        async |method, path| crate::api_client::request(profile, method, path, None, timeout).await;
    if let Some(AutomationCommand::Resume) = command {
        request(Method::POST, "/api/server/automation/resume").await?;
        return Ok("Automation runs.".into());
    }
    let reply = request(Method::GET, "/api/server/automation").await?;
    let status: AutomationStatus = serde_json::from_str(&reply).map_err(|e| e.to_string())?;
    if let Some(reason) = status.blocked {
        return Ok(reason);
    }
    Ok(match status.paused {
        None => "Automation runs.".into(),
        Some(pause) => {
            let backup = pause
                .backup_at
                .map(|at| format!(" made {}", crate::backup::local_time(at)))
                .unwrap_or_default();
            format!(
                "Automation is paused since a restore from a backup{backup}. Check the tasks, \
                 then run `oodi automation resume`."
            )
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epics::Scratch;

    #[tokio::test]
    async fn a_pause_lasts_until_resumed() {
        let dir = Scratch::new();
        let state_file = dir.path().join("state.json");
        assert!(Automation::load(&state_file).check().is_ok());
        let pause = AutomationPause {
            restored_at: Some(2),
            backup_at: Some(1),
        };
        write(&state_file, &pause).unwrap();
        // As after a restart or an upgrade.
        for _ in 0..2 {
            let automation = Automation::load(&state_file);
            assert_eq!(automation.pause(), Some(pause));
            assert!(automation.check().unwrap_err().contains("paused"));
        }
        let automation = Automation::load(&state_file);
        let waiting = automation.resumed();
        tokio::pin!(waiting);
        assert!(futures_util::poll!(&mut waiting).is_pending());
        automation.resume(None).unwrap();
        waiting.await;
        assert!(!Automation::load(&state_file).paused());
    }

    #[cfg(unix)]
    #[test]
    fn a_pause_that_cannot_be_read_or_removed_stays() {
        let dir = Scratch::new();
        let state_file = dir.path().join("state.json");
        std::fs::write(path(&state_file), "damaged").unwrap();
        assert!(Automation::load(&state_file).paused());
        std::fs::remove_file(path(&state_file)).unwrap();
        std::os::unix::fs::symlink("state.paused", path(&state_file)).unwrap();
        let automation = Automation::load(&state_file);
        assert!(automation.paused());
        std::fs::remove_file(path(&state_file)).unwrap();
        std::fs::create_dir(path(&state_file)).unwrap();
        assert!(automation.resume(None).is_err());
        assert!(automation.paused());
        // At a start, it's a profile's.
        assert!(!Automation::load(&state_file).paused());
    }

    fn paused(dir: &Scratch) -> AppState {
        let (exit_tx, _) = tokio::sync::mpsc::unbounded_channel();
        let (meta_tx, _) = tokio::sync::mpsc::unbounded_channel();
        let mut manager = crate::session::manager::SessionManager::new(
            "/bin/sh".into(),
            crate::config::FileConfig::default(),
            exit_tx,
            meta_tx,
            8004,
            None,
        );
        let state_file = dir.path().join("state.json");
        write(&state_file, &AutomationPause::default()).unwrap();
        manager.set_automation(Automation::load(&state_file));
        std::sync::Arc::new(tokio::sync::RwLock::new(manager))
    }

    #[test]
    fn audit_legacy_restore_uses_the_time_in_the_pause_file() {
        let dir = Scratch::new();
        let file = dir.path().join("state.json");
        let restored_at = crate::tasks::now() - 3600;
        write(
            &file,
            &AutomationPause {
                restored_at: Some(restored_at),
                backup_at: None,
            },
        )
        .unwrap();
        let team = Team::new("http://localhost:5173", &file, "test").unwrap();
        let mut db = team.database().lock().unwrap();
        let automation = Automation::load(&file);
        assert!(db.paused(automation.pause()).unwrap());
        let page = db.audit_page(&Default::default()).unwrap();
        assert_eq!(page.entries[0].action, "restore");
        assert_eq!(page.entries[0].time, restored_at);
    }

    #[tokio::test]
    async fn personal_resume_clears_the_restored_team_guard() {
        let dir = Scratch::new();
        let state = paused(&dir);
        let file = dir.path().join("state.json");
        let open = || Team::new("http://localhost:5173", &file, "test").unwrap();
        drop(open());
        crate::database::end_access(dir.path(), crate::tasks::now()).unwrap();
        crate::saved_state::load(dir.path()).restore(&mut *state.write().await, dir.path());
        super::resume(&state, None, None).await.unwrap();
        assert!(!path(&file).exists());
        let team = open();
        let mut db = team.database().lock().unwrap();
        assert!(!db.paused(None).unwrap());
        assert_eq!(
            db.audit_page(&Default::default()).unwrap().entries[0].action,
            "automation.resumed"
        );
    }

    /// An admin demoted, or whose pane closed, while the request waits.
    #[tokio::test]
    async fn a_lost_role_refuses_a_resume_underway() {
        use crate::team::users::Role;
        let dir = Scratch::new();
        let state = paused(&dir);
        let state_file = dir.path().join("state.json");
        let team = Team::new("http://localhost:5173", &state_file, &"t".repeat(32)).unwrap();
        let (ada, _) = team.add_test_member(Role::Admin);
        let pane = uuid::Uuid::new_v4();
        let gone = Principal::Pane { pane, owner: ada };
        let refused = Err(ResumeError::Refused);
        assert_eq!(super::resume(&state, Some(&team), None).await, refused);
        let member = Principal::Member(ada);
        for principal in [gone, member] {
            let waits = state.read().await;
            let mut resume = std::pin::pin!(super::resume(&state, Some(&team), Some(&principal)));
            assert!(futures_util::poll!(&mut resume).is_pending());
            if principal == member {
                team.set_test_role(ada, Role::Member);
            }
            drop(waits);
            assert_eq!(resume.await, refused);
            assert!(state.read().await.automation.paused());
            assert!(path(&state_file).exists());
        }
        team.set_test_role(ada, Role::Admin);
        let resumed = super::resume(&state, Some(&team), Some(&member)).await;
        assert_eq!(resumed, Ok(()));
        assert!(!path(&state_file).exists());
    }

    #[tokio::test]
    async fn nothing_that_starts_agents_runs_while_paused() {
        let dir = Scratch::new();
        let state = paused(&dir);
        let refused = || async {
            let epic = serde_json::json!({ "title": "Ship", "repo": "/x", "planner": true });
            let task = serde_json::json!({
                "title": "Task", "repo": "/x", "implementer": { "cli": "claude" },
            });
            let caller = Default::default();
            let epic = serde_json::from_value(epic).unwrap();
            let promoted = serde_json::from_value(task).unwrap();
            [
                crate::epics::planner::start(&state, 1, None, None, None)
                    .await
                    .err(),
                crate::epics::planner::adopt(&state, 1, 1).await.err(),
                crate::epics::control::start_all(&state, 1, None)
                    .await
                    .err(),
                crate::epics::compact::start(&state, 1, None).await.err(),
                crate::tasks::promote(&state, 1, promoted).await.err(),
                crate::epics::control::create(&state, caller, epic)
                    .await
                    .err()
                    .map(|error| format!("{error:?}")),
            ]
            .map(Option::unwrap_or_default)
        };
        for error in refused().await {
            assert!(error.contains("Automation is paused"), "{error}");
        }
        super::resume(&state, None, None).await.unwrap();
        for error in refused().await {
            assert!(!error.contains("Automation is paused"), "{error}");
        }
    }
}
