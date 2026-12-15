//! `oodi backup`: one archive of a profile's saved state, as of one moment,
//! and `oodi restore` (`restore.rs`). `capture.rs` copies the state,
//! `archive.rs` writes it as a tar.gz, and `cli.rs` is the backup command, which
//! asks the running server for the archive or makes it itself while none runs.

mod archive;
mod capture;
pub mod cli;
pub mod restore;

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::{Path as UrlPath, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Extension, Router};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::auth::{Principal, NOT_ADMIN};
use crate::connect::Tunneled;
use crate::AppState;

pub use cli::{run, BackupArgs};
pub use restore::RestoreArgs;

/// Health warns a team about a last backup older than this.
pub const OLD: Duration = Duration::from_secs(2 * 24 * 60 * 60);
/// Names the backup in a reply, for `/api/server/backup/{id}/saved`.
const ID_HEADER: &str = "x-oodi-backup";
/// Backups sent and not yet reported saved, at most.
const MAX_SENT: usize = 16;
const CHUNK: usize = 64 * 1024;

/// The profile a backup is of.
#[derive(Clone, Debug)]
struct Source {
    state_file: PathBuf,
    profile: Option<String>,
}

impl Source {
    fn dir(&self) -> &Path {
        self.state_file.parent().unwrap_or(Path::new("."))
    }
}

/// Set on Ctrl-C or SIGTERM in `oodi backup` and `oodi restore`, never in a
/// server, so copying and writing stop and clean up.
static CANCELED: AtomicBool = AtomicBool::new(false);

/// The profile this server runs.
static SERVED: OnceLock<Source> = OnceLock::new();

/// Backups whose whole archive was sent, with their times.
static SENT: Mutex<Vec<(Uuid, u64)>> = Mutex::new(Vec::new());

/// Sets the profile this server backs up, and removes what an earlier
/// backup cut short left.
pub fn configure(state_file: &Path, profile: Option<String>) {
    let source = Source {
        state_file: state_file.to_owned(),
        profile,
    };
    capture::remove_abandoned(source.dir());
    let _ = SERVED.set(source);
}

/// `state.last-backup`.
#[derive(Serialize, Deserialize)]
struct Last {
    /// Unix seconds.
    at: u64,
}

fn private_dir(path: &Path) -> std::io::Result<()> {
    let builder = &mut std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(builder, 0o700);
    builder.create(path)
}

fn last_path(state_file: &Path) -> PathBuf {
    state_file.with_extension("last-backup")
}

fn last_of(state_file: &Path) -> Option<u64> {
    let bytes = std::fs::read(last_path(state_file)).ok()?;
    Some(serde_json::from_slice::<Last>(&bytes).ok()?.at)
}

/// When this server's last successful backup was made, in Unix seconds.
pub fn last() -> Option<u64> {
    last_of(&SERVED.get()?.state_file)
}

/// Records a backup made at `at`, unless a later one is. Others may at the
/// same time, also in other processes.
fn record(state_file: &Path, at: u64) -> Result<(), String> {
    let lock = state_file.with_extension("last-backup-lock");
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    // Held until closed; never unlinked, or two could hold it.
    let _held = options
        .open(&lock)
        .and_then(|file| file.lock().map(|()| file))
        .map_err(|e| format!("{}: {e}", lock.display()))?;
    if last_of(state_file).is_some_and(|last| last >= at) {
        return Ok(());
    }
    let json = serde_json::to_vec(&Last { at }).map_err(|e| e.to_string())?;
    crate::persistence::write_private(&last_path(state_file), &json)
}

/// `at` (Unix seconds) in the server's time zone.
pub fn local_time(at: u64) -> String {
    jiff::Timestamp::from_second(at as i64)
        .map(|t| {
            t.to_zoned(jiff::tz::TimeZone::system())
                .strftime("%Y-%m-%d %H:%M")
                .to_string()
        })
        .unwrap_or_default()
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/server/backup", post(api_backup))
        .route("/api/server/backup/{id}/saved", post(api_backup_saved))
}

/// A backup holds everyone's keys and sessions, so it's for admins and never
/// leaves through the relay.
fn refuse(principal: Option<&Principal>, relayed: bool) -> Option<Response> {
    if relayed {
        let error = "Backups aren't available over oodi connect. Run `oodi backup` on the server.";
        return Some((StatusCode::FORBIDDEN, error).into_response());
    }
    crate::auth::refuse_non_admin(principal)
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/server/backup",
    tag = "Server",
    operation_id = "back-up",
    summary = "Back up the saved state",
    description = "Sends one archive (tar.gz) of the profile's saved state, as `oodi backup` does. It isn't encrypted and holds credentials. A reply cut short isn't a backup: check that the archive decompresses to its end. Once it's stored, report the ID in the `X-Oodi-Backup` header to `POST /api/server/backup/{id}/saved`, so Health shows it.",
    responses(
        (status = 200, description = "The archive", body = crate::api::Binary, content_type = "application/gzip", headers(
            ("X-Oodi-Backup" = String, description = "The backup's ID")
        )),
        (status = 403, description = "In team mode, only admins may make a backup, and nobody over oodi connect", body = String, content_type = "text/plain"),
        (status = 409, description = "This server keeps no state, or couldn't read a file of it when it started", body = String, content_type = "text/plain"),
        (status = 500, description = "The state couldn't be copied, as on a full disk", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn api_backup(
    State(state): State<AppState>,
    principal: Option<Extension<Principal>>,
    tunneled: Option<Extension<Tunneled>>,
) -> Response {
    if let Some(refused) = refuse(principal.as_deref(), tunneled.is_some()) {
        return refused;
    }
    let Some(source) = SERVED.get() else {
        return (StatusCode::CONFLICT, "This server keeps no saved state.").into_response();
    };
    let access = capture::Access {
        team: crate::team::get().cloned(),
        principal: principal.map(|Extension(principal)| principal),
    };
    match capture::running(&state, source, access).await {
        Ok(captured) => {
            if let Some(team) = crate::team::get() {
                if let Err(error) = team.database().lock().unwrap().audit_backup() {
                    tracing::warn!("cannot record backup: {error}");
                    return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                }
            }
            send(captured)
        }
        Err(capture::Error::Unreadable(error)) => {
            (StatusCode::CONFLICT, format!("Can't back up: {error}.")).into_response()
        }
        Err(capture::Error::Refused) => (StatusCode::FORBIDDEN, NOT_ADMIN).into_response(),
        Err(capture::Error::Failed(error)) => {
            tracing::warn!("backup failed: {error}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("The backup failed: {error}"),
            )
                .into_response()
        }
    }
}

/// Streams the archive as it's compressed, holding no lock.
fn send(captured: capture::Captured) -> Response {
    let (tx, rx) = mpsc::channel::<std::io::Result<Bytes>>(8);
    let id = Uuid::new_v4();
    let at = captured.at;
    tokio::task::spawn_blocking(move || {
        let out = std::io::BufWriter::with_capacity(CHUNK, Chunks(tx.clone()));
        match archive::write(captured, out) {
            Ok(()) => {
                // Before the body ends, which `tx` going does.
                let mut sent = SENT.lock().unwrap();
                if sent.len() == MAX_SENT {
                    sent.remove(0);
                }
                sent.push((id, at));
            }
            Err(error) => {
                tracing::warn!("backup failed: {error}");
                let _ = tx.blocking_send(Err(std::io::Error::other(error)));
            }
        }
    });
    let chunks = futures_util::stream::unfold(rx, |mut rx| async move {
        let chunk = rx.recv().await?;
        Some((chunk, rx))
    });
    (
        [
            (header::CONTENT_TYPE, "application/gzip".to_owned()),
            (header::CACHE_CONTROL, "no-store".to_owned()),
            (
                header::HeaderName::from_static(ID_HEADER),
                id.hyphenated().to_string(),
            ),
        ],
        Body::from_stream(chunks),
    )
        .into_response()
}

/// Writes to the response's body; fails once the client is gone.
struct Chunks(mpsc::Sender<std::io::Result<Bytes>>);

impl std::io::Write for Chunks {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.0
            .blocking_send(Ok(Bytes::copy_from_slice(data)))
            .map_err(|_| std::io::Error::other("the client went away"))?;
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/server/backup/{id}/saved",
    tag = "Server",
    operation_id = "back-up-saved",
    summary = "Report a backup as saved",
    description = "Records that the archive with this ID was stored whole. Health shows the last one's time.",
    params(("id" = Uuid, Path, description = "The `X-Oodi-Backup` header of the archive")),
    responses(
        (status = 204, description = "Recorded"),
        (status = 403, description = "In team mode, only admins may make a backup, and nobody over oodi connect", body = String, content_type = "text/plain"),
        (status = 404, description = "The server sent no such backup to its end since it started", body = String, content_type = "text/plain"),
        (status = 500, description = "The time couldn't be saved", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn api_backup_saved(
    UrlPath(id): UrlPath<Uuid>,
    principal: Option<Extension<Principal>>,
    tunneled: Option<Extension<Tunneled>>,
) -> Response {
    if let Some(refused) = refuse(principal.as_deref(), tunneled.is_some()) {
        return refused;
    }
    let at = SENT
        .lock()
        .unwrap()
        .iter()
        .find(|(sent, _)| *sent == id)
        .map(|(_, at)| *at);
    let (Some(at), Some(source)) = (at, SERVED.get()) else {
        return (StatusCode::NOT_FOUND, "No such backup.").into_response();
    };
    let recorded = tokio::task::spawn_blocking(move || record(&source.state_file, at)).await;
    match recorded.unwrap_or_else(|e| Err(e.to_string())) {
        Ok(()) => {
            SENT.lock().unwrap().retain(|(sent, _)| *sent != id);
            StatusCode::NO_CONTENT.into_response()
        }
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error).into_response(),
    }
}

#[cfg(test)]
mod tests;
