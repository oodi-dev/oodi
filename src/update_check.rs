//! Opt-out reminder that a newer release exists. Never downloads or installs.

use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use tokio::time::Instant;

use crate::config::VERSION;
use crate::session::manager::SessionManager;
use crate::upgrade_status::is_newer;
use crate::ws::control::{NotificationLevel, ServerMessage};
use crate::AppState;

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/oodi-dev/oodi/releases/latest";
const RELEASES_URL: &str = "https://github.com/oodi-dev/oodi/releases/latest";
const STARTUP_DELAY: Duration = Duration::from_secs(60);
const CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const RETRY_INTERVAL: Duration = Duration::from_secs(60 * 60);
/// How often to look for a viewer when a toast could not be delivered.
const TICK: Duration = Duration::from_secs(5 * 60);
/// How old a fetched release may be before it is fetched again.
const STATUS_MAX_AGE: Duration = Duration::from_secs(10 * 60);

static RELOADED: Notify = Notify::const_new();

/// The last fetched release tag and when it was fetched.
static LATEST: Mutex<Option<(Instant, String)>> = Mutex::new(None);
/// Held while fetching, so concurrent requests share one fetch.
static FETCHING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Deserialize)]
struct Release {
    tag_name: String,
}

fn cached(max_age: Duration) -> Option<String> {
    LATEST
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(at, _)| at.elapsed() < max_age)
        .map(|(_, tag)| tag.clone())
}

async fn fetch_latest() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(format!("oodi/{VERSION}"))
        .build()
        .map_err(|e| e.to_string())?;
    let body = client
        .get(LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let release: Release = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    *LATEST.lock().unwrap() = Some((Instant::now(), release.tag_name.clone()));
    Ok(release.tag_name)
}

/// None if checks were disabled while waiting for another fetch.
async fn latest(
    state: &AppState,
    fetch: impl Future<Output = Result<String, String>>,
) -> Result<Option<String>, String> {
    let _fetching = FETCHING.lock().await;
    if !state.read().await.check_for_updates() {
        return Ok(None);
    }
    if let Some(tag) = cached(STATUS_MAX_AGE) {
        return Ok(Some(tag));
    }
    let tag = fetch.await?;
    broadcast(&*state.read().await);
    Ok(Some(tag))
}

fn status_of(tag: &str) -> UpdateStatus {
    let latest = tag.trim_start_matches('v').to_string();
    if is_newer(tag, VERSION) {
        UpdateStatus::Available {
            latest,
            url: RELEASES_URL.to_string(),
        }
    } else {
        UpdateStatus::Current { latest }
    }
}

/// What tabs are told: `None` until a release was fetched.
pub fn status(mgr: &SessionManager) -> Option<UpdateStatus> {
    if !mgr.check_for_updates() {
        return Some(UpdateStatus::Disabled);
    }
    cached(Duration::MAX).map(|tag| status_of(&tag))
}

/// Push the current status to every control socket (on fetch and config reload).
fn broadcast(mgr: &SessionManager) {
    let status = status(mgr);
    let _ = mgr
        .events()
        .send(serde_json::to_string(&ServerMessage::Update { status }).unwrap());
}

pub fn config_reloaded(mgr: &SessionManager) {
    broadcast(mgr);
    RELOADED.notify_one();
}

/// For `/api/update`: how the running version compares to the latest release.
#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum UpdateStatus {
    /// `check-for-updates` is off.
    Disabled,
    Current {
        latest: String,
    },
    Available {
        latest: String,
        url: String,
    },
    Error {
        message: String,
    },
}

/// `GET /api/update`: fetch the latest release unless a recent one is cached.
pub async fn api_status(State(state): State<AppState>) -> Json<UpdateStatus> {
    if !state.read().await.check_for_updates() {
        return Json(UpdateStatus::Disabled);
    }
    Json(match latest(&state, fetch_latest()).await {
        Ok(Some(tag)) => status_of(&tag),
        Ok(None) => UpdateStatus::Disabled,
        Err(error) => {
            tracing::warn!("update check failed: {error}");
            UpdateStatus::Error {
                message: "Could not check for updates".into(),
            }
        }
    })
}

async fn tick<F: Future<Output = bool>>(
    next_fetch: Instant,
    reloaded: &Notify,
    enabled: impl Fn() -> F,
    fetch: impl Future<Output = Result<Option<String>, String>>,
) -> Option<Instant> {
    tokio::time::sleep_until(next_fetch.min(Instant::now() + TICK)).await;
    // Keep the deadline while disabled. A reload can make it due immediately.
    while !enabled().await {
        reloaded.notified().await;
    }
    if Instant::now() < next_fetch {
        return Some(next_fetch);
    }
    match fetch.await {
        Ok(None) => None,
        Ok(Some(tag)) => {
            tracing::debug!("latest release is {tag}");
            Some(Instant::now() + CHECK_INTERVAL)
        }
        Err(e) => {
            tracing::debug!("update check failed: {e}");
            Some(Instant::now() + RETRY_INTERVAL)
        }
    }
}

pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        let mut next_fetch = Instant::now() + STARTUP_DELAY;
        let mut notified: Option<String> = None;
        loop {
            let Some(next) = tick(
                next_fetch,
                &RELOADED,
                || async { state.read().await.check_for_updates() },
                latest(&state, fetch_latest()),
            )
            .await
            else {
                // Disabled while queued. Keep the deadline and skip the toast.
                continue;
            };
            next_fetch = next;
            // Also fetched when About opens.
            let Some(tag) = cached(Duration::MAX) else {
                continue;
            };
            if notified.as_deref() == Some(&tag) || !is_newer(&tag, VERSION) {
                continue;
            }
            let message = ServerMessage::Toast {
                message: format!(
                    "oodi {} is available (running {VERSION}): {RELEASES_URL}",
                    tag.trim_start_matches('v')
                ),
                level: NotificationLevel::Info,
                persistent: true,
            };
            let json = serde_json::to_string(&message).unwrap();
            // Fails only when no browser is connected; retry on a later tick.
            if state.read().await.events().send(json).is_ok() {
                notified = Some(tag);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::task::Poll;
    use tokio::time::advance;

    #[tokio::test]
    async fn installing_config_wakes_the_update_checker() {
        use futures_util::FutureExt;

        let state = crate::tests::config_state();
        let _lock = crate::CONFIG_LOCK.lock().await;
        // Discard any permit left by another config test.
        let _ = RELOADED.notified().now_or_never();

        crate::install_config(&state, Default::default(), None, "Config reloaded").await;

        assert!(RELOADED.notified().now_or_never().is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn disabling_while_queued_skips_the_fetch_and_keeps_the_deadline() {
        let state = crate::tests::config_state();
        let reloaded = Notify::new();
        let busy = FETCHING.lock().await;
        let deadline = Instant::now() + STARTUP_DELAY;
        let mut check = std::pin::pin!(tick(
            deadline,
            &reloaded,
            || async { true },
            latest(&state, async { panic!("fetch while disabled") }),
        ));
        assert!(futures_util::poll!(&mut check).is_pending());
        advance(STARTUP_DELAY).await;
        assert!(futures_util::poll!(&mut check).is_pending());

        state
            .write()
            .await
            .set_file_config(crate::config::FileConfig {
                check_for_updates: false,
                ..Default::default()
            });
        drop(busy);
        assert_eq!(check.await, None);
    }

    #[tokio::test(start_paused = true)]
    async fn disabled_past_deadline_waits_for_enable() {
        let reloaded = Notify::new();
        let enabled = Cell::new(true);
        let reads = Cell::new(0);
        let fetched = Cell::new(false);
        let deadline = Instant::now() + STARTUP_DELAY;
        let mut check = std::pin::pin!(tick(
            deadline,
            &reloaded,
            || async {
                reads.set(reads.get() + 1);
                enabled.get()
            },
            async {
                fetched.set(true);
                Ok(Some("v1".into()))
            },
        ));

        assert!(futures_util::poll!(&mut check).is_pending());
        enabled.set(false);
        advance(STARTUP_DELAY).await;
        assert!(futures_util::poll!(&mut check).is_pending());
        assert_eq!(reads.get(), 1);
        advance(CHECK_INTERVAL).await;
        assert!(futures_util::poll!(&mut check).is_pending());
        assert_eq!(reads.get(), 1);
        assert!(!fetched.get());

        reloaded.notify_one();
        assert!(futures_util::poll!(&mut check).is_pending());
        assert!(!fetched.get());
        enabled.set(true);
        reloaded.notify_one();
        assert_eq!(
            futures_util::poll!(&mut check),
            Poll::Ready(Some(Instant::now() + CHECK_INTERVAL))
        );
        assert!(fetched.get());
    }

    #[tokio::test(start_paused = true)]
    async fn startup_retry_and_success_keep_their_intervals() {
        let reloaded = Notify::new();
        let first = Instant::now() + STARTUP_DELAY;
        let retry = tick(first, &reloaded, || async { true }, async {
            Err("offline".into())
        })
        .await
        .unwrap();
        assert_eq!(Instant::now(), first);
        assert_eq!(retry, first + RETRY_INTERVAL);

        let unchanged = tick(retry, &reloaded, || async { true }, async {
            panic!("early fetch")
        })
        .await
        .unwrap();
        assert_eq!(Instant::now(), first + TICK);
        assert_eq!(unchanged, retry);

        advance(RETRY_INTERVAL - TICK - STARTUP_DELAY).await;
        let next = tick(retry, &reloaded, || async { true }, async {
            Ok(Some("v1".into()))
        })
        .await
        .unwrap();
        assert_eq!(Instant::now(), retry);
        assert_eq!(next, retry + CHECK_INTERVAL);
    }
}
