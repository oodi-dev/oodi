//! Resumes chats paused on a usage limit once it resets: a minute after the
//! reset, the agent gets `RESUME_PROMPT` as an automated prompt.

use std::time::Duration;

use uuid::Uuid;

use super::store::Review;
use crate::ws::control::broadcast_state;
use crate::AppState;

/// The longest the resumer sleeps without being woken.
const TICK: Duration = Duration::from_secs(60);

pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        load_paused(&state).await;
        let wake = state.read().await.chats.waker();
        loop {
            let next = pass(&state).await;
            let sleep = next.map_or(TICK, |secs| Duration::from_secs(secs.max(1)).min(TICK));
            tokio::select! {
                _ = wake.notified() => {}
                _ = tokio::time::sleep(sleep) => {}
            }
        }
    });
}

/// One pass: statuses, lookups, and due resumes. Returns seconds until the
/// next pause is due.
async fn pass(state: &AppState) -> Option<u64> {
    let Review {
        shown,
        due,
        look_up,
        next,
    } = state.read().await.chats.review(super::limit::now_seconds());
    if !shown.is_empty() {
        let mut mgr = state.write().await;
        for (pane, agent, shown) in shown {
            if mgr.chats.hosted_by(pane, None) {
                mgr.set_host_status(pane, shown.status(agent), shown.failure);
            }
        }
        broadcast_state(&mgr);
    }
    for (pane, seq, agent) in look_up {
        let state = state.clone();
        tokio::spawn(async move {
            if let Some(at) = crate::agent_limits::exhausted_reset(&state, agent).await {
                state.read().await.chats.set_limit_reset(pane, seq, at);
            }
        });
    }
    for (pane, live) in due {
        resume(state, pane, live).await;
    }
    next
}

async fn resume(state: &AppState, pane: Uuid, live: bool) {
    if live {
        if let Err(error) = state.read().await.chats.resume_paused(pane) {
            tracing::warn!("cannot resume the chat in pane {pane}: {error}");
        }
        return;
    }
    // The host is gone (oodi restarted): start one, and resume once it's
    // there.
    if let Err(error) = super::sockets::resume(state, pane).await {
        tracing::warn!("cannot restart the paused chat in pane {pane}: {error}");
    }
}

/// Loads, at startup, the saved chats of panes whose last turn ended on a
/// usage limit, so they resume without a browser opening them.
async fn load_paused(state: &AppState) {
    let (dir, chats) = {
        let mgr = state.read().await;
        let chats: Vec<_> = mgr
            .sessions
            .iter()
            .flat_map(|session| &session.windows)
            .flat_map(|window| &window.panes)
            .filter_map(|pane| Some((pane.id, pane.chat.clone()?)))
            .collect();
        (mgr.chats.dir(), chats)
    };
    let Some(dir) = dir else { return };
    for (pane, chat) in chats {
        let path = super::store::chat_file(&dir, chat.id);
        let paused = tokio::task::spawn_blocking(move || super::store::ended_on_limit(&path))
            .await
            .unwrap_or(false);
        if paused {
            super::sockets::load(state, pane, &chat).await;
        }
    }
    state.read().await.chats.waker().notify_one();
}
