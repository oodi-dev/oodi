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
    pause: watch::Sender<Option<AutomationPause>>,
}

impl Automation {
    /// Paused while `state.paused` is there, whatever it holds, and if that
    /// can't be told.
    pub fn load(state_file: &Path) -> Self {
        let file = path(state_file);
        let pause = match std::fs::read(&file) {
            Ok(bytes) => Some(serde_json::from_slice(&bytes).unwrap_or_default()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => {
                tracing::warn!("{}: {error}", file.display());
                Some(AutomationPause::default())
            }
        };
        Self {
            file: Some(file),
            pause: watch::Sender::new(pause),
        }
    }

    pub fn pause(&self) -> Option<AutomationPause> {
        *self.pause.borrow()
    }

    pub fn paused(&self) -> bool {
        self.pause.borrow().is_some()
    }

    /// Refuses what would start work, with the reason, while paused.
    pub fn check(&self) -> Result<(), String> {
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
        // The sender lives as long as `self`.
        let _ = self.pause.subscribe().wait_for(Option::is_none).await;
    }

    /// Ends the pause for good; it stays if the file does.
    fn resume(&self) -> Result<(), String> {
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
        self.pause.send_replace(None);
        Ok(())
    }
}

/// Resumes automation and tells every tab.
pub async fn resume(state: &AppState) -> Result<(), String> {
    let mut mgr = state.write().await;
    if !mgr.automation.paused() {
        return Ok(());
    }
    mgr.automation.resume()?;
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
    /// Set while automation is paused.
    paused: Option<AutomationPause>,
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
    Json(AutomationStatus {
        paused: state.read().await.automation.pause(),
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
        (status = 500, description = "The pause couldn't be removed from disk, so it stays", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn api_resume(
    State(state): State<AppState>,
    principal: Option<Extension<Principal>>,
) -> Response {
    if let Some(refused) = crate::auth::refuse_non_admin(principal.as_deref()) {
        return refused;
    }
    match resume(&state).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error).into_response(),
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
        automation.resume().unwrap();
        waiting.await;
        assert!(!Automation::load(&state_file).paused());
    }

    #[test]
    fn a_pause_that_cannot_be_read_or_removed_stays() {
        let dir = Scratch::new();
        let state_file = dir.path().join("state.json");
        std::fs::write(path(&state_file), "damaged").unwrap();
        assert!(Automation::load(&state_file).paused());
        std::fs::remove_file(path(&state_file)).unwrap();
        std::fs::create_dir(path(&state_file)).unwrap();
        let automation = Automation::load(&state_file);
        assert!(automation.paused());
        assert!(automation.resume().is_err());
        assert!(automation.paused());
    }

    #[tokio::test]
    async fn nothing_that_starts_agents_runs_while_paused() {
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
        let dir = Scratch::new();
        let state_file = dir.path().join("state.json");
        write(&state_file, &AutomationPause::default()).unwrap();
        manager.set_automation(Automation::load(&state_file));
        let state: AppState = std::sync::Arc::new(tokio::sync::RwLock::new(manager));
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
        resume(&state).await.unwrap();
        for error in refused().await {
            assert!(!error.contains("Automation is paused"), "{error}");
        }
    }
}
