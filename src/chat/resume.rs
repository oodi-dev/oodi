//! Resumes chats paused on a usage limit once it resets: a minute after the
//! reset, the agent gets `RESUME_PROMPT` as an automated prompt.

use std::time::Duration;

use super::store::{Due, Review};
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
/// next pass is needed.
async fn pass(state: &AppState) -> Option<u64> {
    let Review {
        shown,
        due,
        look_up,
        next,
    } = {
        let mgr = state.read().await;
        let held = mgr.automation.paused();
        mgr.chats.review(super::limit::now_seconds(), held)
    };
    if !shown.is_empty() {
        let mut mgr = state.write().await;
        let mut changed = false;
        // Read again under this lock: a host's events may have changed it
        // since the review.
        for (pane, _, _) in shown {
            match mgr.chats.shown(pane) {
                Some((agent, shown))
                    if mgr.chats.paused(pane) || mgr.chats.hosted_by(pane, None) =>
                {
                    mgr.set_host_status(pane, shown.status(agent), shown.failure);
                    changed = true;
                }
                // A hostless pause ended.
                _ if !mgr.chats.hosted_by(pane, None) => changed |= mgr.end_host(pane),
                _ => {}
            }
        }
        if changed {
            broadcast_state(&mgr);
        }
    }
    for (pane, chat, seq, agent) in look_up {
        let state = state.clone();
        tokio::spawn(async move {
            // As the pane's owner, whose logins its agent uses.
            let owner = state
                .read()
                .await
                .find_pane(pane)
                .and_then(|pane| pane.owner);
            let at = match crate::team::RunAs::member(owner).await {
                Ok(run_as) => crate::agent_limits::exhausted_reset(&state, agent, run_as).await,
                Err(error) => {
                    tracing::warn!("plan limits for pane {pane}: {error}");
                    None
                }
            };
            let mut mgr = state.write().await;
            // Saved with the pane, so a restart keeps it.
            if let Some(info) = mgr.chats.lookup_done(pane, chat, seq, at) {
                if let Some(pane) = mgr
                    .find_pane_mut(pane)
                    .filter(|pane| pane.chat.as_ref().is_some_and(|chat| chat.id == info.id))
                {
                    pane.chat = Some(info);
                    broadcast_state(&mgr);
                }
            }
        });
    }
    for due in due {
        resume(state, &due).await;
    }
    next
}

async fn resume(state: &AppState, due: &Due) {
    let now = super::limit::now_seconds();
    let pane = due.pane;
    if due.live {
        if let Err(error) = state.read().await.chats.deliver(due, now) {
            tracing::warn!("cannot resume the chat in pane {pane}: {error}");
        }
        return;
    }
    // Not in some other directory: its worktree may not be on this machine.
    let gone = crate::workspaces::control::of_pane(&*state.read().await, pane)
        .and_then(|ws| ws.worktree)
        .is_some_and(|worktree| !std::path::Path::new(&worktree).is_dir());
    if gone {
        return;
    }
    // The host is gone (oodi restarted): start one, and resume once it's
    // there. A failed start is retried after a backoff.
    if !state.read().await.chats.begin_launch(due, now) {
        return;
    }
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
