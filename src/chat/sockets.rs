//! `/ws/panes/{pane_id}/agent-host`, a host's socket, and `/ws/chat/{pane_id}`,
//! a browser's, plus starting hosts in panes.

use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Path, Query, State, WebSocketUpgrade};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::{broadcast, mpsc};
use uuid::Uuid;

use super::event::{AgentCli, HostCommand, HostMessage, HostSettings, ServerToHost};
use super::store::{ChatServerMessage, Expiry, Launch, PaneChat, Shown};
use crate::ws::compression::Encoding;
use crate::ws::control::broadcast_state;
use crate::ws::control::ServerMessage;
use crate::ws::keepalive::{self, Keepalive};
use crate::AppState;

/// A host's frames: batches of events.
const MAX_HOST_MESSAGE: usize = 16 * 1024 * 1024;
/// A browser's: a prompt with its images.
pub(super) const MAX_CLIENT_MESSAGE: usize = 48 * 1024 * 1024;
const MAX_PROMPT: usize = 256 * 1024;
const MAX_IMAGES: usize = 4;
/// Base64 bytes of one image.
const MAX_IMAGE: usize = 10 * 1024 * 1024;
const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a host may be gone (an upgrade, a dropped socket) before its
/// agent counts as ended.
pub const HOST_GRACE: Duration = Duration::from_secs(3);

pub async fn host(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Path(pane_id): Path<Uuid>,
    principal: Option<axum::Extension<crate::auth::Principal>>,
) -> Response {
    let principal = principal.map(|axum::Extension(p)| p);
    if state.read().await.find_pane(pane_id).is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    ws.max_message_size(MAX_HOST_MESSAGE)
        .on_upgrade(move |socket| async move {
            Box::pin(host_socket(state, pane_id, socket, principal)).await;
        })
}

async fn host_socket(
    state: AppState,
    pane_id: Uuid,
    socket: WebSocket,
    principal: Option<crate::auth::Principal>,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let hello = async {
        while let Some(Ok(message)) = ws_rx.next().await {
            if let Message::Text(text) = message {
                return serde_json::from_str::<HostMessage>(&text).ok();
            }
        }
        None
    };
    let hello = tokio::time::timeout(HELLO_TIMEOUT, hello);
    let Some(Ok(Some(HostMessage::Hello {
        chat_id,
        agent,
        session_id,
        last_seq: host_seq,
        waiting,
    }))) = crate::team::while_valid(principal, hello).await
    else {
        return;
    };
    let mut info = PaneChat {
        id: chat_id,
        agent,
        session_id: session_id.filter(|id| valid_session(id)),
        limit: None,
    };
    let restore = {
        let mgr = state.read().await;
        let Some(restore) = can_attach(&mgr, pane_id, &info) else {
            return;
        };
        // A canceled pause stays canceled.
        info.limit = mgr
            .find_pane(pane_id)
            .and_then(|pane| pane.chat.as_ref())
            .filter(|chat| chat.id == info.id)
            .and_then(|chat| chat.limit);
        restore
    };
    let loaded = if restore {
        read_saved(&state, pane_id, &info).await
    } else {
        None
    };
    let (tx, mut commands) = mpsc::unbounded_channel();
    let (last_seq, conn, settings, interrupted) = {
        let mut mgr = state.write().await;
        let Some(restore) = can_attach(&mgr, pane_id, &info) else {
            return;
        };
        let previous = mgr
            .find_pane(pane_id)
            .and_then(|pane| pane.chat.as_ref())
            .map(|chat| chat.id);
        if let Some((saved, events)) = loaded.filter(|_| restore) {
            mgr.chats.insert_loaded(pane_id, saved, events);
            if let Some(context) = mgr.chats.context_change(pane_id) {
                send_context(&mgr, context);
            }
        }
        let (last_seq, conn, replaced) = mgr.chats.attach(pane_id, info.clone(), host_seq == 0, tx);
        mgr.chats.set_waiting(pane_id, conn, waiting);
        if let Some(old) = replaced
            .or(previous)
            .filter(|old| *old != info.id && !mgr.tasks.keeps_chat(*old))
        {
            mgr.chats.forget(old);
        }
        if let Some((agent, shown)) = mgr.chats.shown(pane_id) {
            mgr.set_host_status(pane_id, shown.status(agent), shown.failure);
        }
        let merged = mgr.chats.info(pane_id);
        if let Some(chat) = &merged {
            mgr.tasks.record_chat(pane_id, chat);
        }
        if let Some(pane) = mgr.find_pane_mut(pane_id) {
            pane.chat = merged;
        }
        broadcast_state(&mgr);
        let config = &mgr.file_config().chat;
        // Settings' unsaved overrides count, as the resolved config has them.
        let resolved = mgr.config();
        // A task's agent asks as tasks say.
        let permissions = match mgr.tasks.step_of_pane(pane_id) {
            Some((task, _)) => task.permissions,
            // A compaction runs unattended, as tasks' agents do.
            None if mgr.epics.compacting_pane(pane_id).is_some() => {
                mgr.file_config().tasks.permissions
            }
            None => resolved.chat_permissions,
        };
        // A resumed chat goes on in the mode it was last in.
        let permissions = mgr
            .chats
            .state(pane_id)
            .and_then(|chat| chat.info.mode)
            .and_then(|mode| crate::chat::drivers::permissions_of(agent, &mode))
            .unwrap_or(permissions);
        let settings = HostSettings {
            permissions,
            extra_args: config.args(agent).to_vec(),
            prompt_suggestions: resolved.chat_prompt_suggestions,
        };
        let interrupted = host_seq == 0
            && mgr
                .chats
                .state(pane_id)
                .is_some_and(|chat| chat.running || !chat.pending.is_empty());
        (last_seq, conn, settings, interrupted)
    };
    let welcome = ServerToHost::Welcome {
        last_seq,
        interrupted,
        settings: Some(settings),
    };
    if send_json(&mut ws_tx, &welcome).await.is_err() {
        detached(&state, pane_id, conn).await;
        return;
    }
    let mut tasks = state.read().await.tasks.changes();
    let mut told = None;
    if tell_step(&state, pane_id, &mut told, &mut ws_tx)
        .await
        .is_err()
    {
        detached(&state, pane_id, conn).await;
        return;
    }
    let keepalive = Keepalive::new();
    let mut ping = keepalive::ticker();
    let mut bye = None;
    // Boxed, as moving such big futures around overflows the stack.
    let talk = Box::pin(async {
        loop {
            tokio::select! {
                message = ws_rx.next() => {
                    let Some(Ok(message)) = message else { break };
                    keepalive.seen();
                    let Message::Text(text) = message else { continue };
                    match serde_json::from_str::<HostMessage>(&text) {
                        Ok(HostMessage::Events { events }) => host_events(&state, pane_id, conn, events).await,
                        Ok(HostMessage::Waiting { waiting }) => {
                            let mut mgr = state.write().await;
                            if let Some(shown) = mgr.chats.set_waiting(pane_id, conn, waiting) {
                                set_shown(&mut mgr, pane_id, shown);
                                broadcast_state(&mgr);
                            }
                        }
                        Ok(HostMessage::Finish) => {
                            let mut mgr = state.write().await;
                            if let Some(shown) = mgr.chats.accept(pane_id, conn) {
                                set_shown(&mut mgr, pane_id, shown);
                                broadcast_state(&mgr);
                            }
                        }
                        Ok(HostMessage::Bye { tui }) => {
                            bye = Some(tui);
                            break;
                        }
                        Ok(HostMessage::Hello { .. }) => {}
                        Err(error) => tracing::debug!("invalid agent-host message: {error}"),
                    }
                }
                command = commands.recv() => {
                    let Some(command) = command else { break };
                    // A new step's prompt goes after its number.
                    if tell_step(&state, pane_id, &mut told, &mut ws_tx).await.is_err() {
                        break;
                    }
                    if send_json(&mut ws_tx, &command).await.is_err() {
                        break;
                    }
                }
                Ok(()) = tasks.changed() => {
                    if tell_step(&state, pane_id, &mut told, &mut ws_tx).await.is_err() {
                        break;
                    }
                }
                _ = ping.tick() => {
                    if keepalive.expired() || ws_tx.send(keepalive::ping()).await.is_err() {
                        break;
                    }
                }
            }
        }
    });
    crate::team::while_valid(principal, talk).await;
    let _ = tokio::time::timeout(Duration::from_secs(2), ws_tx.close()).await;
    match bye {
        Some(tui) => ended(&state, pane_id, conn, tui).await,
        None => detached(&state, pane_id, conn).await,
    }
}

/// Tells the host the task step its pane runs, unless `told` says it knows.
async fn tell_step<S>(
    state: &AppState,
    pane_id: Uuid,
    told: &mut Option<Option<usize>>,
    sink: &mut S,
) -> Result<(), ()>
where
    S: futures_util::Sink<Message> + Unpin,
{
    let step = state.read().await.tasks.unreported_step(pane_id);
    if *told != Some(step) {
        send_json(sink, &ServerToHost::TaskStep { step }).await?;
        *told = Some(step);
    }
    Ok(())
}

async fn send_json<S>(sink: &mut S, value: &impl serde::Serialize) -> Result<(), ()>
where
    S: futures_util::Sink<Message> + Unpin,
{
    let text = serde_json::to_string(value).map_err(|_| ())?;
    let sent = tokio::time::timeout(
        Duration::from_secs(10),
        sink.send(Message::Text(text.into())),
    );
    match sent.await {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

/// Agents' session ids are UUIDs or similar; anything else isn't kept.
pub(super) fn valid_session(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// Transcript IDs from a host are untrusted, including on guest sockets.
/// Only the pane or its interrupted task step can authorize loading history.
fn can_attach(
    mgr: &crate::session::manager::SessionManager,
    pane_id: Uuid,
    info: &PaneChat,
) -> Option<bool> {
    let pane = mgr.find_pane(pane_id)?;
    let in_other_pane = mgr
        .sessions
        .iter()
        .flat_map(|session| &session.windows)
        .flat_map(|window| &window.panes)
        .any(|pane| {
            pane.id != pane_id && pane.chat.as_ref().is_some_and(|chat| chat.id == info.id)
        });
    if in_other_pane {
        return None;
    }
    let step = mgr.tasks.step_of_pane(pane_id);
    let authorized = pane
        .chat
        .as_ref()
        .filter(|chat| chat.id == info.id)
        .or_else(|| {
            let (task, index) = step.as_ref()?;
            let step = &task.steps[*index];
            step.chat
                .as_ref()
                .filter(|chat| step.restarted && chat.id == info.id)
        });
    if let Some(chat) = authorized {
        return (chat.agent == info.agent).then_some(true);
    }
    let exists = mgr.chats.dir().is_some_and(|dir| {
        super::store::chat_file(&dir, info.id)
            .try_exists()
            .unwrap_or(true)
    });
    (!mgr.chats.live(pane_id) && !mgr.tasks.references_chat(info.id) && !exists).then_some(false)
}

async fn host_events(
    state: &AppState,
    pane_id: Uuid,
    conn: u64,
    events: Vec<super::event::SeqEvent>,
) {
    let changes = {
        let mgr = state.read().await;
        let mut changes = mgr.chats.host_events(pane_id, conn, events);
        if let Some(context) = changes.as_mut().and_then(|c| c.context.take()) {
            send_context(&mgr, context);
        }
        changes
    };
    let Some(changes) = changes else { return };
    if changes.shown.is_none()
        && changes.session_id.is_none()
        && changes.permissions.is_empty()
        && changes.start_failure.is_none()
    {
        return;
    }
    let mut mgr = state.write().await;
    if !mgr.chats.hosted_by(pane_id, Some(conn)) {
        return;
    }
    if let Some(shown) = changes.shown {
        set_shown(&mut mgr, pane_id, shown);
    }
    if let Some(failure) = changes.start_failure {
        set_start_failure(&mgr, pane_id, failure);
    }
    if let Some(session_id) = changes.session_id {
        if let Some(chat) = mgr.find_pane_mut(pane_id).and_then(|p| p.chat.as_mut()) {
            chat.session_id = session_id.filter(|id| valid_session(id));
            let chat = chat.clone();
            mgr.tasks.record_chat(pane_id, &chat);
        }
    }
    broadcast_state(&mgr);
    alert_permissions(&mut mgr, pane_id, &changes.permissions);
}

/// Alerts for a Codex chat's permission requests, whose hook
/// (`PermissionRequest`) also runs for calls Codex reviews by itself.
fn alert_permissions(
    mgr: &mut crate::session::manager::SessionManager,
    pane_id: Uuid,
    requests: &[String],
) {
    if requests.is_empty() || !codex_chat(mgr, pane_id) {
        return;
    }
    // Its status (blocked) tells the runner.
    if mgr.tasks.handles_agent_alerts(pane_id) {
        tracing::info!(pane_id = %pane_id, "chat permission left to the task runner");
        return;
    }
    for request_id in requests {
        tracing::info!(pane_id = %pane_id, request_id = %request_id, "chat permission alert delivered");
        // Generic: a request's title can quote a command.
        let alert = crate::session::PaneAlert {
            neutral: false,
            level: crate::ws::control::NotificationLevel::Attention,
            title: Some("Permission needed".into()),
            body: Some("Codex is waiting for your approval.".into()),
        };
        crate::server::alert_pane(mgr, pane_id, "PermissionRequest".into(), alert, None, true);
    }
}

/// The pane shows a Codex chat, whose permission alerts come from its host.
pub(crate) fn codex_chat(mgr: &crate::session::manager::SessionManager, pane_id: Uuid) -> bool {
    mgr.find_pane(pane_id)
        .and_then(|pane| pane.chat.as_ref())
        .is_some_and(|chat| chat.agent == AgentCli::Codex)
}

/// Tells control sockets the context of a chat they don't follow.
fn send_context(mgr: &crate::session::manager::SessionManager, context: super::store::PaneContext) {
    let message = ServerMessage::ChatContexts {
        contexts: vec![context],
        replace: false,
    };
    let _ = mgr.events().send(serde_json::to_string(&message).unwrap());
}

fn set_shown(mgr: &mut crate::session::manager::SessionManager, pane_id: Uuid, shown: Shown) {
    let Some(agent) = mgr.chats.info(pane_id).map(|chat| chat.agent) else {
        return;
    };
    mgr.set_host_status(pane_id, shown.status(agent), shown.failure);
}

/// Shows why the pane's chat's agent couldn't start, or that it did, on the
/// workspace it was started for.
fn set_start_failure(
    mgr: &crate::session::manager::SessionManager,
    pane_id: Uuid,
    failure: Option<String>,
) {
    let Some(chat) = mgr.chats.info(pane_id).map(|chat| chat.id) else {
        return;
    };
    let ours = |ws: &crate::workspaces::Workspace| {
        ws.agent
            .as_ref()
            .is_some_and(|a| a.pane_id == Some(pane_id) && a.chat_id == Some(chat))
    };
    for ws in mgr.workspaces.list().into_iter().filter(ours) {
        mgr.workspaces.update(ws.id, |ws| {
            if ours(ws) {
                if let Some(agent) = &mut ws.agent {
                    agent.error = failure.clone();
                }
            }
        });
    }
}

/// The host closed without saying bye: its agent ends unless it comes back
/// soon, as it does after an upgrade.
async fn detached(state: &AppState, pane_id: Uuid, conn: u64) {
    if !state.read().await.chats.detach(pane_id, conn) {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(HOST_GRACE).await;
        let mut mgr = state.write().await;
        // A paused chat keeps waiting for its reset, which starts a host.
        if mgr.chats.paused(pane_id) {
            mgr.chats.waker().notify_one();
            return;
        }
        if !mgr.chats.hosted_by(pane_id, None) && mgr.end_host(pane_id) {
            broadcast_state(&mgr);
        }
    });
}

/// The host ended the chat (stop, or continuing in the TUI).
async fn ended(state: &AppState, pane_id: Uuid, conn: u64, tui: bool) {
    let mut mgr = state.write().await;
    if !mgr.chats.end(pane_id, conn, |id| mgr.tasks.keeps_chat(id)) {
        return;
    }
    if let Some(pane) = mgr.find_pane_mut(pane_id) {
        pane.chat = None;
    }
    // The TUI's own hooks and screen take over.
    if tui {
        mgr.reset_agent(pane_id);
    } else {
        mgr.end_host(pane_id);
    }
    broadcast_state(&mgr);
}

/// Reads the pane's saved chat `info` into memory, unless it is there.
pub(crate) async fn load(state: &AppState, pane_id: Uuid, info: &PaneChat) {
    let Some((saved, events)) = read_saved(state, pane_id, info).await else {
        return;
    };
    let mgr = state.read().await;
    if mgr
        .find_pane(pane_id)
        .and_then(|pane| pane.chat.as_ref())
        .is_some_and(|chat| chat.id == info.id)
    {
        mgr.chats.insert_loaded(pane_id, saved, events);
        if let Some(context) = mgr.chats.context_change(pane_id) {
            send_context(&mgr, context);
        }
    }
}

async fn read_saved(
    state: &AppState,
    pane_id: Uuid,
    info: &PaneChat,
) -> Option<(PaneChat, Vec<super::event::SeqEvent>)> {
    let dir = {
        let mgr = state.read().await;
        if mgr.chats.loaded(pane_id, info.id) {
            return None;
        }
        mgr.chats.dir()
    };
    let dir = dir?;
    let expected = info.clone();
    let loaded = tokio::task::spawn_blocking(move || super::store::load(&dir, &expected))
        .await
        .ok()
        .flatten();
    let (saved, events) = loaded.unwrap_or_else(|| (info.clone(), Vec::new()));
    let info = PaneChat {
        session_id: info.session_id.clone().or(saved.session_id),
        ..info.clone()
    };
    Some((info, events))
}

#[derive(Deserialize)]
pub struct FollowQuery {
    deflate: Option<String>,
    /// The chat the browser has, and its last event.
    chat: Option<Uuid>,
    since: Option<u64>,
}

/// Browser to server.
#[derive(Deserialize, Debug)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMessage {
    /// Starts a host for a chat whose agent isn't running.
    Resume,
    /// Ends the usage-limit pause on turn `seq` now.
    ResumeNow {
        seq: u64,
    },
    /// Cancels the usage-limit pause on turn `seq`.
    DontResume {
        seq: u64,
    },
    /// Ends the chat and closes its pane; a failure's error names `request_id`.
    Close {
        #[serde(default)]
        request_id: Option<String>,
    },
    Ping,
    #[serde(untagged)]
    Command(HostCommand),
}

pub async fn browser(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Path(pane_id): Path<Uuid>,
    Query(query): Query<FollowQuery>,
    tunneled: Option<axum::Extension<crate::connect::Tunneled>>,
    principal: Option<axum::Extension<crate::auth::Principal>>,
) -> Response {
    let principal = principal.map(|axum::Extension(p)| p);
    if state.read().await.find_pane(pane_id).is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let encoding = Encoding::new(query.deflate.as_deref(), tunneled.is_some());
    let since = query.chat.zip(query.since);
    ws.max_message_size(MAX_CLIENT_MESSAGE)
        .max_frame_size(MAX_CLIENT_MESSAGE)
        .on_upgrade(move |socket| async move {
            let socket = browser_socket(state, pane_id, since, socket, encoding);
            crate::team::while_valid(principal, socket).await;
        })
}

/// The pane's chat, loaded from its file if need be, and what follows it.
async fn follow(
    state: &AppState,
    pane_id: Uuid,
    since: Option<(Uuid, u64)>,
) -> (
    ChatServerMessage,
    Option<broadcast::Receiver<std::sync::Arc<str>>>,
) {
    let info = state
        .read()
        .await
        .find_pane(pane_id)
        .and_then(|pane| pane.chat.clone());
    let Some(info) = info else {
        return (ChatServerMessage::Snapshot { chat: None }, None);
    };
    load(state, pane_id, &info).await;
    match state.read().await.chats.follow(pane_id, since) {
        Some((snapshot, rx)) => (
            ChatServerMessage::Snapshot {
                chat: Some(Box::new(snapshot)),
            },
            Some(rx),
        ),
        None => (ChatServerMessage::Snapshot { chat: None }, None),
    }
}

async fn send_browser(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    encoding: Encoding,
    message: ChatServerMessage,
) -> Result<(), ()> {
    let text = if matches!(message, ChatServerMessage::Snapshot { .. }) {
        tokio::task::spawn_blocking(move || serde_json::to_string(&message))
            .await
            .map_err(|_| ())?
    } else {
        serde_json::to_string(&message)
    }
    .map_err(|_| ())?;
    let frame = encoding.json(text).await;
    tokio::time::timeout(Duration::from_secs(10), sink.send(frame))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

async fn browser_socket(
    state: AppState,
    pane_id: Uuid,
    since: Option<(Uuid, u64)>,
    socket: WebSocket,
    encoding: Encoding,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (snapshot, mut rx) = follow(&state, pane_id, since).await;
    if send_browser(&mut ws_tx, encoding, snapshot).await.is_err() {
        return;
    }
    let keepalive = Keepalive::new();
    let mut ping = keepalive::ticker();
    let (replies_tx, mut replies) = mpsc::unbounded_channel::<ChatServerMessage>();
    loop {
        tokio::select! {
            frame = async {
                match rx.as_mut() {
                    Some(rx) => rx.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                let message = match frame {
                    Ok(text) => encoding.json(text.to_string()).await,
                    // Lagged, or the chat was replaced: start over.
                    Err(_) => {
                        let (snapshot, next) = follow(&state, pane_id, None).await;
                        rx = next;
                        if send_browser(&mut ws_tx, encoding, snapshot).await.is_err() {
                            break;
                        }
                        continue;
                    }
                };
                let sent = tokio::time::timeout(Duration::from_secs(10), ws_tx.send(message));
                if !matches!(sent.await, Ok(Ok(()))) {
                    break;
                }
            }
            reply = replies.recv() => {
                let Some(reply) = reply else { break };
                if send_browser(&mut ws_tx, encoding, reply).await.is_err() {
                    break;
                }
            }
            message = ws_rx.next() => {
                let Some(Ok(message)) = message else { break };
                keepalive.seen();
                let Message::Text(text) = message else { continue };
                let message = match serde_json::from_str::<ClientMessage>(&text) {
                    Ok(message) => message,
                    Err(error) => {
                        let _ = replies_tx.send(ChatServerMessage::Error { message: format!("invalid message: {error}"), request_id: None });
                        continue;
                    }
                };
                if let Some(reply) = client_message(&state, pane_id, message).await {
                    let _ = replies_tx.send(reply);
                }
            }
            _ = ping.tick() => {
                if keepalive.expired() || ws_tx.send(keepalive::ping()).await.is_err() {
                    break;
                }
            }
        }
    }
    let _ = tokio::time::timeout(Duration::from_secs(2), ws_tx.close()).await;
}

async fn client_message(
    state: &AppState,
    pane_id: Uuid,
    message: ClientMessage,
) -> Option<ChatServerMessage> {
    let error = |message: String| {
        Some(ChatServerMessage::Error {
            message,
            request_id: None,
        })
    };
    let command = match message {
        ClientMessage::Ping => return Some(ChatServerMessage::Pong),
        ClientMessage::Resume => {
            return resume(state, pane_id).await.err().and_then(error);
        }
        ClientMessage::ResumeNow { seq } => {
            let due =
                state
                    .read()
                    .await
                    .chats
                    .resume_now(pane_id, seq, super::limit::now_seconds());
            return match due {
                Err(message) => error(message),
                Ok(None) => None,
                // Its host is gone: start one, and say if that fails.
                Ok(Some(_)) => resume(state, pane_id).await.err().and_then(error),
            };
        }
        ClientMessage::DontResume { seq } => {
            let mut mgr = state.write().await;
            let chat = match mgr.chats.dont_resume(pane_id, seq) {
                Ok(chat) => chat,
                Err(message) => return error(message),
            };
            if let Some(pane) = mgr.find_pane_mut(pane_id) {
                pane.chat = Some(chat);
            }
            broadcast_state(&mgr);
            return None;
        }
        ClientMessage::Close { request_id } => {
            return close(state, pane_id)
                .await
                .err()
                .map(|message| ChatServerMessage::Error {
                    message,
                    request_id,
                });
        }
        ClientMessage::Command(command) => command,
    };
    if let Err(message) = check_command(&command) {
        return error(message);
    }
    let mgr = state.read().await;
    // The task prompts its agents as chats.
    if matches!(command, HostCommand::ContinueInTui) && mgr.tasks.agent_pane(pane_id) {
        return error("A task's agent stays a chat until the task ends.".into());
    }
    if let HostCommand::Answer { request_id, answer } = command {
        return match mgr.chats.answer(pane_id, request_id.clone(), answer) {
            Ok(true) => None,
            Ok(false) => Some(ChatServerMessage::RequestDone { request_id }),
            Err(message) => error(message),
        };
    }
    mgr.chats
        .send(pane_id, command, false)
        .err()
        .and_then(error)
}

/// Ends the pane's chat and closes the pane, refusing a pane that can't close
/// before the chat ends.
pub async fn close(state: &AppState, pane_id: Uuid) -> Result<(), String> {
    let stopping = {
        let mgr = state.read().await;
        mgr.pane_closable(pane_id)
            .map_err(|e| format!("The pane can't close: {e}"))?;
        crate::tasks::stop_chat(&mgr, pane_id)
    };
    if stopping {
        crate::tasks::wait_for_chats_to_stop(state, &[pane_id]).await;
    }
    // The layout may have changed while the host stopped.
    let mut mgr = state.write().await;
    mgr.kill_pane_by_id(pane_id)
        .map_err(|e| format!("The chat ended, but its pane couldn't close: {e}"))?;
    crate::ws::control::broadcast_state(&mgr);
    Ok(())
}

/// Refuses commands too big to pass on.
pub fn check_command(command: &HostCommand) -> Result<(), String> {
    match command {
        HostCommand::Prompt { text, images, .. } => {
            if text.len() > MAX_PROMPT {
                return Err("the message exceeds 256 KiB".into());
            }
            if images.len() > MAX_IMAGES {
                return Err(format!("at most {MAX_IMAGES} images per message"));
            }
            for image in images {
                if image.data.len() > MAX_IMAGE {
                    return Err("an image exceeds 7 MiB".into());
                }
                if !matches!(
                    image.mime.as_str(),
                    "image/png" | "image/jpeg" | "image/gif" | "image/webp"
                ) {
                    return Err("images must be PNG, JPEG, GIF, or WebP".into());
                }
            }
            if text.trim().is_empty() && images.is_empty() {
                return Err("the message is empty".into());
            }
        }
        HostCommand::Answer { answer, .. } => {
            let size = answer.text.as_ref().map_or(0, String::len)
                + answer
                    .answers
                    .iter()
                    .map(|(k, v)| k.len() + v.len())
                    .sum::<usize>()
                + answer
                    .selections
                    .iter()
                    .flatten()
                    .map(|(id, labels)| {
                        id.len() + labels.iter().map(|s| s.len() + 2).sum::<usize>()
                    })
                    .sum::<usize>();
            if size > MAX_PROMPT {
                return Err("the answer exceeds 256 KiB".into());
            }
        }
        HostCommand::SetModel { model: name }
        | HostCommand::SetMode { mode: name }
        | HostCommand::SetEffort { effort: name }
            if name.is_empty() || name.len() > 128 || name.chars().any(char::is_control) =>
        {
            return Err("invalid name".into());
        }
        _ => {}
    }
    Ok(())
}

/// Starts a host for the pane's chat, resuming its agent's session. After a
/// failed start, it starts as that one would have, with what wasn't sent.
pub async fn resume(state: &AppState, pane_id: Uuid) -> Result<(), String> {
    let saved = state
        .read()
        .await
        .find_pane(pane_id)
        .and_then(|pane| pane.chat.clone());
    if let Some(chat) = saved {
        load(state, pane_id, &chat).await;
    }
    let launch = {
        let mgr = state.read().await;
        let pane = mgr.find_pane(pane_id).ok_or("the pane is gone")?;
        let chat = pane.chat.clone().ok_or("this pane has no chat")?;
        if mgr.chats.live(pane_id) {
            return Err("the chat's agent is already running".into());
        }
        let failed = mgr.chats.start_failure(pane_id);
        let (prompt, model, effort) =
            failed.map_or((None, None, None), |f| (f.unsent, f.model, f.effort));
        Launch {
            agent: chat.agent,
            model,
            effort,
            resume: chat.session_id.clone(),
            chat: Some(chat.id),
            prompt,
            add_dirs: crate::epics::context::agent_dirs(&mgr, pane_id),
        }
    };
    start(state, pane_id, launch).await
}

/// Types `oodi agent-host` into the pane's shell, which asks for `launch`,
/// so the agent gets the user's environment.
pub async fn start(state: &AppState, pane_id: Uuid, launch: Launch) -> Result<(), String> {
    let (command, launched) = {
        let mgr = state.read().await;
        let pane = mgr.find_pane(pane_id).ok_or("the pane is gone")?;
        if let (Some(shell), Some(foreground)) = (pane.pty.shell_pid(), pane.pty.foreground_pgrp())
        {
            if crate::process::group(shell as crate::process::Pid) != Some(foreground) {
                return Err("the pane runs another program; end it first".into());
            }
        }
        if pane.pty.input_tx.draft() {
            return Err("the shell may hold a draft; clear it before resuming the chat".into());
        }
        let launched = mgr
            .chats
            .set_launch(pane_id, launch)
            .ok_or("a chat is already starting in this pane")?;
        // Leading space: kept out of shell history.
        let command = format!(" {} agent-host", pane.pty.shell_bin());
        (command, launched)
    };
    if let Err(error) = crate::automation::send_keys(
        state,
        pane_id,
        &command,
        &["Enter"],
        Some((
            crate::config::DEFAULT_PTY_COLS,
            crate::config::DEFAULT_PTY_ROWS,
        )),
    )
    .await
    {
        state.read().await.chats.cancel_launch(pane_id, launched);
        return Err(error.to_string());
    }
    // A chat already over its terminal hides why its shell runs no host.
    let state = state.clone();
    tokio::spawn(async move {
        let mut deadline = launched + super::store::LAUNCH_TIMEOUT;
        loop {
            tokio::time::sleep_until(deadline.into()).await;
            let mgr = state.read().await;
            match mgr
                .chats
                .expire_launch(pane_id, launched, std::time::Instant::now())
            {
                Expiry::Pending(until) => deadline = until,
                Expiry::Failed(message) => {
                    set_start_failure(&mgr, pane_id, Some(message));
                    return;
                }
                Expiry::Settled => return,
            }
        }
    });
    Ok(())
}

#[derive(Deserialize)]
pub struct LaunchQuery {
    #[serde(default)]
    default_agent: bool,
}

/// A host asks how to start (`oodi agent-host` without `--agent`).
pub async fn api_launch(
    State(state): State<AppState>,
    Path(pane_id): Path<Uuid>,
    Query(query): Query<LaunchQuery>,
) -> Response {
    let mut mgr = state.write().await;
    if query.default_agent && mgr.find_pane(pane_id).is_some() {
        return axum::Json(mgr.file_config().chat.default_agent).into_response();
    }
    if mgr.shutting_down {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    match mgr.chats.take_launch(pane_id) {
        Some(launch) => {
            if let Some(chat) = launch.chat {
                crate::workspaces::control::clear_pending_launch(&mut mgr, pane_id, Some(chat));
            }
            drop(mgr);
            axum::Json(launch).into_response()
        }
        None => (StatusCode::NOT_FOUND, "no chat is starting in this pane").into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_saved_chat_can_only_attach_to_its_pane() {
        let mut mgr = crate::tasks::tests::manager();
        let original = mgr.create_session(None).await;
        let other = mgr.create_session(None).await;
        let pane = |id| mgr.snapshot_by_id(id).unwrap().windows[0].panes[0].id;
        let (original, other) = (pane(original), pane(other));
        let info = PaneChat {
            id: Uuid::new_v4(),
            agent: crate::tasks::AgentCli::Claude,
            session_id: None,
            limit: None,
        };
        mgr.find_pane_mut(original).unwrap().chat = Some(info.clone());
        assert_eq!(can_attach(&mgr, original, &info), Some(true));
        assert_eq!(can_attach(&mgr, other, &info), None);
        assert_eq!(
            can_attach(
                &mgr,
                other,
                &PaneChat {
                    id: Uuid::new_v4(),
                    ..info
                }
            ),
            Some(false)
        );
    }

    #[test]
    fn browser_messages_parse_commands_and_their_own() {
        let parse = |text: &str| serde_json::from_str::<ClientMessage>(text).unwrap();
        assert!(matches!(
            parse(r#"{"type":"resume"}"#),
            ClientMessage::Resume
        ));
        assert!(matches!(
            parse(r#"{"type":"answer","request_id":"r","option_id":"allow"}"#),
            ClientMessage::Command(HostCommand::Answer { .. })
        ));
        assert!(matches!(
            parse(r#"{"type":"close"}"#),
            ClientMessage::Close { request_id: None }
        ));
        assert!(matches!(
            parse(r#"{"type":"close","request_id":"7"}"#),
            ClientMessage::Close { request_id: Some(id) } if id == "7"
        ));
        assert!(serde_json::from_str::<ClientMessage>(r#"{"type":"nope"}"#).is_err());
    }

    #[test]
    fn commands_are_bounded() {
        let prompt = |text: String, images| HostCommand::Prompt {
            text,
            images,
            delivery: Default::default(),
        };
        assert!(check_command(&prompt("hi".into(), vec![])).is_ok());
        assert!(check_command(&prompt(" ".into(), vec![])).is_err());
        assert!(check_command(&prompt("x".repeat(MAX_PROMPT + 1), vec![])).is_err());
        let oversized = HostCommand::Answer {
            request_id: "r".into(),
            answer: super::super::event::Answer {
                selections: Some([("q".into(), vec!["x".repeat(MAX_PROMPT)])].into()),
                ..Default::default()
            },
        };
        assert!(check_command(&oversized).is_err());
        let image = |mime: &str| super::super::event::ChatImage {
            mime: mime.into(),
            data: "AA==".into(),
        };
        assert!(check_command(&prompt("x".into(), vec![image("image/png")])).is_ok());
        assert!(check_command(&prompt("x".into(), vec![image("text/html")])).is_err());
        assert!(check_command(&HostCommand::SetModel {
            model: "a\x1bb".into()
        })
        .is_err());
        assert!(valid_session("0e3f-1_a.b") && !valid_session("a b") && !valid_session(""));
    }
}

#[cfg(test)]
pub(super) mod link_tests {
    use super::super::event::{ChatEvent, SeqEvent};
    use super::super::host::{link, LinkIn, LinkOut};
    use super::*;
    use crate::session::manager::SessionManager;
    use crate::session::AgentState;
    use std::sync::Arc;

    pub(in crate::chat) async fn server() -> (AppState, String, Uuid) {
        let (exit_tx, _) = mpsc::unbounded_channel();
        let (meta_tx, _) = mpsc::unbounded_channel();
        let mut manager = SessionManager::new(
            "/bin/sh".into(),
            crate::config::FileConfig::default(),
            exit_tx,
            meta_tx,
            8004,
            None,
        );
        let session = manager.create_session(None).await;
        let pane = manager.snapshot_by_id(session).unwrap().windows[0].panes[0].id;
        let state: AppState = Arc::new(tokio::sync::RwLock::new(manager));
        let app = crate::server::create_app(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (state, url, pane)
    }

    fn at(seq: u64, event: ChatEvent) -> SeqEvent {
        SeqEvent { seq, at: 0, event }
    }

    async fn next_any(rx: &mut mpsc::UnboundedReceiver<LinkIn>) -> LinkIn {
        tokio::time::timeout(Duration::from_secs(10), rx.recv())
            .await
            .expect("link message")
            .expect("link open")
    }

    /// The next message but for the task steps, sent to every host.
    async fn next(rx: &mut mpsc::UnboundedReceiver<LinkIn>) -> LinkIn {
        loop {
            match next_any(rx).await {
                LinkIn::TaskStep(_) => {}
                message => return message,
            }
        }
    }

    pub(in crate::chat) async fn until(state: &AppState, check: impl Fn(&SessionManager) -> bool) {
        for _ in 0..200 {
            if check(&*state.read().await) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("condition never held");
    }

    #[tokio::test]
    async fn hosts_drive_the_pane_reconnect_and_resend() {
        let (state, url, pane) = server().await;
        let chat_id = Uuid::new_v4();
        let (_hello_tx, hello_rx) = tokio::sync::watch::channel(HostMessage::Hello {
            chat_id,
            agent: crate::tasks::AgentCli::Codex,
            session_id: Some("thread-1".into()),
            last_seq: 0,
            waiting: false,
        });
        let (in_tx, mut from_link) = mpsc::unbounded_channel();
        let (to_link, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(link(url, "token".into(), pane, hello_rx, in_tx, out_rx));
        let LinkIn::Welcome {
            last_seq,
            settings,
            replay,
            ..
        } = next(&mut from_link).await
        else {
            panic!("no welcome")
        };
        replay.send(Vec::new()).unwrap();
        assert_eq!(last_seq, 0);
        let settings = settings.unwrap();
        assert_eq!(
            settings.permissions,
            crate::chat::drivers::Permissions::Auto
        );
        assert!(settings.prompt_suggestions);
        // Settings' unsaved overrides apply to hosts welcomed after them.
        state
            .write()
            .await
            .apply_config_override(&crate::config::ConfigUpdate {
                chat_prompt_suggestions: Some(false),
                chat_permissions: Some(crate::chat::drivers::Permissions::AcceptEdits),
                ..Default::default()
            })
            .unwrap();
        {
            let mgr = state.read().await;
            let chat = mgr.find_pane(pane).unwrap().chat.clone().unwrap();
            assert_eq!(chat.id, chat_id);
            assert_eq!(chat.session_id.as_deref(), Some("thread-1"));
            assert_eq!(mgr.agent_status(pane).unwrap().state, AgentState::Idle);
        }

        let permission = ChatEvent::Permission {
            request_id: "1".into(),
            title: "Run ls".into(),
            detail: None,
            tool_call_id: None,
            options: vec![],
        };
        to_link
            .send(LinkOut::Events(vec![
                at(
                    1,
                    ChatEvent::SessionInfo {
                        info: crate::chat::event::SessionInfo {
                            mode: Some("ask".into()),
                            ..Default::default()
                        },
                    },
                ),
                at(2, ChatEvent::TurnStarted),
                at(3, permission),
            ]))
            .unwrap();
        until(&state, |mgr| {
            mgr.agent_status(pane)
                .is_some_and(|s| s.state == AgentState::Blocked)
        })
        .await;
        // Hooks the agent still runs don't override its host.
        assert_eq!(mgr_authority(&state, pane).await, serde_json::json!("host"));

        // send_prompt goes to the host as a message, whatever the screen.
        crate::automation::send_prompt(&state, pane, "go on", false, Duration::from_secs(5))
            .await
            .unwrap();
        let LinkIn::Command {
            command: HostCommand::Prompt { text, .. },
            automated: false,
        } = next(&mut from_link).await
        else {
            panic!("no prompt")
        };
        assert_eq!(text, "go on");

        // Another connection takes over, so this one drops and reconnects,
        // learning where the server's copy ends.
        let (other, _keep) = mpsc::unbounded_channel();
        state.read().await.chats.attach(
            pane,
            PaneChat {
                id: chat_id,
                agent: crate::tasks::AgentCli::Codex,
                session_id: None,
                limit: None,
            },
            true,
            other,
        );
        let LinkIn::Welcome {
            last_seq,
            replay,
            settings,
            ..
        } = next(&mut from_link).await
        else {
            panic!("no second welcome")
        };
        assert_eq!(last_seq, 3);
        let settings = settings.unwrap();
        // A host taking over goes on in the mode the chat was last in.
        assert_eq!(settings.permissions, crate::chat::drivers::Permissions::Ask);
        assert!(!settings.prompt_suggestions);
        let done = ChatEvent::TurnEnded {
            reason: crate::chat::event::TurnEnd::Done,
            usage: None,
            message: None,
            resets_at: None,
        };
        to_link.send(LinkOut::Events(vec![at(5, done)])).unwrap();
        replay
            .send(vec![at(
                4,
                ChatEvent::AssistantMessage {
                    id: "reply".into(),
                    text: "Buffered while disconnected".into(),
                },
            )])
            .unwrap();
        until(&state, |mgr| {
            mgr.agent_status(pane)
                .is_some_and(|s| s.state == AgentState::Done)
        })
        .await;
        let read = crate::chat::api::read(&state, pane, Some(1)).await.unwrap();
        assert_eq!(read.last_seq, 5);
        assert_eq!(
            read.events
                .iter()
                .map(|event| event.seq)
                .collect::<Vec<_>>(),
            [2, 3, 4, 5]
        );

        // Bye ends the chat in the pane.
        let (sent, bye) = tokio::sync::oneshot::channel();
        to_link.send(LinkOut::Bye(false, sent)).unwrap();
        bye.await.unwrap();
        until(&state, |mgr| {
            mgr.find_pane(pane).unwrap().chat.is_none() && mgr.agent_status(pane).is_none()
        })
        .await;
    }

    #[tokio::test]
    async fn waiting_for_a_prompt_says_the_agent_couldnt_start() {
        let (state, _url, pane) = server().await;
        let info = PaneChat {
            id: Uuid::new_v4(),
            agent: AgentCli::Claude,
            session_id: None,
            limit: None,
        };
        let (tx, mut commands) = mpsc::unbounded_channel();
        let conn = {
            let mut mgr = state.write().await;
            let (_, conn, _) = mgr.chats.attach(pane, info.clone(), true, tx);
            mgr.find_pane_mut(pane).unwrap().chat = Some(info);
            let (_, shown) = mgr.chats.shown(pane).unwrap();
            set_shown(&mut mgr, pane, shown);
            conn
        };
        let sending = tokio::spawn({
            let state = state.clone();
            async move {
                let wait = Duration::from_secs(10);
                crate::automation::send_prompt(&state, pane, "hello", true, wait).await
            }
        });
        // Its host takes the prompt while its agent starts, which then fails.
        assert!(matches!(
            commands.recv().await,
            Some(ServerToHost::Command { .. })
        ));
        {
            let mut mgr = state.write().await;
            let shown = mgr.chats.set_waiting(pane, conn, true).unwrap();
            set_shown(&mut mgr, pane, shown);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        let failed = ChatEvent::StartFailed {
            message: "Claude Code 2.1.200 is too old.".into(),
            unsent: Some("hello".into()),
            model: None,
            effort: None,
        };
        host_events(&state, pane, conn, vec![at(1, failed)]).await;
        let error = sending.await.unwrap().err().unwrap().to_string();
        assert!(error.contains("2.1.200 is too old"), "{error}");
    }

    #[tokio::test]
    async fn codex_permission_alerts_come_from_pending_requests() {
        use axum::body::Body;
        use axum::http::{header, Request};
        use tower::ServiceExt;

        let (state, _url, pane) = server().await;
        let app = crate::server::create_app(state.clone());
        let mut events = state.read().await.events().subscribe();
        let attach = |agent| {
            let state = state.clone();
            async move {
                let mut mgr = state.write().await;
                let info = PaneChat {
                    id: Uuid::new_v4(),
                    agent,
                    session_id: None,
                    limit: None,
                };
                let (tx, _) = mpsc::unbounded_channel();
                let (_, conn, _) = mgr.chats.attach(pane, info.clone(), true, tx);
                mgr.find_pane_mut(pane).unwrap().chat = Some(info);
                conn
            }
        };
        let hook = async |body: serde_json::Value| {
            let response = app
                .clone()
                .oneshot(
                    Request::post(format!("/api/panes/{pane}/notify"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::NO_CONTENT);
        };
        let mut alerts = || {
            let mut alerts = Vec::new();
            while let Ok(event) = events.try_recv() {
                let event: serde_json::Value = serde_json::from_str(&event).unwrap();
                if event["type"] == "pane_notification" {
                    alerts.push((
                        event["title"].as_str().unwrap_or("").to_owned(),
                        event["body"].as_str().unwrap_or("").to_owned(),
                    ));
                }
            }
            alerts
        };
        let permission = |id: &str| ChatEvent::Permission {
            request_id: id.into(),
            title: "Run curl -H 'Authorization: Bearer secret'".into(),
            detail: Some("secret".into()),
            tool_call_id: None,
            options: vec![],
        };
        let done = |id: &str| ChatEvent::RequestDone {
            request_id: id.into(),
            outcome: None,
        };
        let bash = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "s",
            "tool_name": "Bash",
            "tool_input": {"command": "curl -H 'Authorization: Bearer secret'"},
        });
        let prompt = serde_json::json!({
            "hook_event_name": "Notification",
            "session_id": "s",
            "notification_type": "permission_prompt",
        });

        let conn = attach(crate::tasks::AgentCli::Codex).await;
        host_events(&state, pane, conn, vec![at(1, ChatEvent::TurnStarted)]).await;
        // Codex reviewed the call itself: only the hook ran.
        hook(bash.clone()).await;
        hook(prompt.clone()).await;
        assert_eq!(alerts(), []);

        // A request that waits for the user alerts once, without its command.
        host_events(&state, pane, conn, vec![at(2, permission("7"))]).await;
        hook(bash.clone()).await;
        let sent = alerts();
        assert_eq!(sent.len(), 1);
        assert!(!sent[0].0.contains("secret") && !sent[0].1.contains("secret"));
        assert!(state.read().await.find_pane(pane).unwrap().unread.is_some());
        // Resent after a reconnect, or repeated by the agent.
        host_events(&state, pane, conn, vec![at(2, permission("7"))]).await;
        host_events(&state, pane, conn, vec![at(3, permission("7"))]).await;
        assert_eq!(alerts(), []);
        // Answered within the batch that asked.
        host_events(
            &state,
            pane,
            conn,
            vec![at(4, done("7")), at(5, permission("8")), at(6, done("8"))],
        )
        .await;
        assert_eq!(alerts(), []);
        // Questions and completion still alert through hooks.
        hook(serde_json::json!({"hook_event_name": "Stop", "session_id": "s"})).await;
        assert_eq!(alerts().len(), 1);

        // A task's agent: its runner alerts.
        let task = crate::tasks::create(&*state.read().await, crate::tasks::tests::spec()).unwrap();
        state.read().await.tasks.update(task, |task| {
            task.phase = crate::tasks::Phase::Running;
            task.implementer_pane = Some(pane);
        });
        host_events(&state, pane, conn, vec![at(7, permission("9"))]).await;
        assert_eq!(alerts(), []);
        state
            .read()
            .await
            .tasks
            .update(task, |task| task.phase = crate::tasks::Phase::Done);

        // Other agents keep their hooks' alerts.
        let conn = attach(crate::tasks::AgentCli::Claude).await;
        host_events(&state, pane, conn, vec![at(1, permission("1"))]).await;
        assert_eq!(alerts(), []);
        hook(bash).await;
        assert_eq!(alerts().len(), 1);
    }

    #[tokio::test]
    async fn closing_a_chat_pane_refuses_the_last_pane_before_ending_the_chat() {
        let (state, url, pane) = server().await;
        let (_hello_tx, hello_rx) = tokio::sync::watch::channel(HostMessage::Hello {
            chat_id: Uuid::new_v4(),
            agent: crate::tasks::AgentCli::Claude,
            session_id: None,
            last_seq: 0,
            waiting: false,
        });
        let (in_tx, mut from_link) = mpsc::unbounded_channel();
        let (to_link, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(link(url, "token".into(), pane, hello_rx, in_tx, out_rx));
        let LinkIn::Welcome { replay, .. } = next(&mut from_link).await else {
            panic!("no welcome")
        };
        replay.send(Vec::new()).unwrap();
        until(&state, |mgr| mgr.chats.live(pane)).await;

        // The server's last pane: the chat keeps running.
        let error = close(&state, pane).await.unwrap_err();
        assert!(error.contains("last pane"), "{error}");
        // A browser's close gets its error by request id.
        let reply = client_message(
            &state,
            pane,
            ClientMessage::Close {
                request_id: Some("7".into()),
            },
        )
        .await;
        assert!(
            matches!(&reply, Some(ChatServerMessage::Error { message, request_id: Some(id) })
                if id == "7" && message.contains("last pane")),
            "{reply:?}"
        );
        assert!(state.read().await.chats.live(pane));
        assert!(from_link.try_recv().is_err(), "no stop was sent");

        // With another window, the host is told to stop, then the pane goes.
        let session = state.read().await.sessions[0].id;
        state.write().await.create_window(session).await;
        let closing = tokio::spawn({
            let state = state.clone();
            async move { close(&state, pane).await }
        });
        let LinkIn::Command {
            command: HostCommand::Stop,
            ..
        } = next(&mut from_link).await
        else {
            panic!("no stop")
        };
        let (sent, bye) = tokio::sync::oneshot::channel();
        to_link.send(LinkOut::Bye(false, sent)).unwrap();
        bye.await.unwrap();
        closing.await.unwrap().unwrap();
        assert!(state.read().await.find_pane(pane).is_none());
    }

    #[tokio::test]
    async fn a_host_gone_past_its_grace_ends_the_agent() {
        let (state, url, pane) = server().await;
        let (_hello_tx, hello_rx) = tokio::sync::watch::channel(HostMessage::Hello {
            chat_id: Uuid::new_v4(),
            agent: crate::tasks::AgentCli::Claude,
            session_id: None,
            last_seq: 0,
            waiting: false,
        });
        let (in_tx, mut from_link) = mpsc::unbounded_channel();
        let (to_link, out_rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(link(url, "token".into(), pane, hello_rx, in_tx, out_rx));
        let LinkIn::Welcome { replay, .. } = next(&mut from_link).await else {
            panic!("no welcome")
        };
        replay.send(Vec::new()).unwrap();
        to_link
            .send(LinkOut::Events(vec![at(1, ChatEvent::TurnStarted)]))
            .unwrap();
        until(&state, |mgr| {
            mgr.agent_status(pane)
                .is_some_and(|s| s.state == AgentState::Working)
        })
        .await;
        drop(to_link);
        task.await.unwrap();
        tokio::time::sleep(HOST_GRACE + Duration::from_millis(500)).await;
        let mgr = state.read().await;
        assert!(mgr.agent_status(pane).is_none());
        // Kept, so it can be resumed.
        assert!(mgr.find_pane(pane).unwrap().chat.is_some());
    }

    async fn mgr_authority(state: &AppState, pane: Uuid) -> serde_json::Value {
        state.read().await.agent_diagnostics(pane)["authority"].clone()
    }

    #[tokio::test]
    async fn hosts_learn_the_task_step_they_run() {
        use crate::tasks::{Phase, Report, ReportKind, Step, StepKind};
        let (state, url, pane) = server().await;
        let chat_id = Uuid::new_v4();
        let (_hello_tx, hello_rx) = tokio::sync::watch::channel(HostMessage::Hello {
            chat_id,
            agent: crate::tasks::AgentCli::Agy,
            session_id: None,
            last_seq: 0,
            waiting: false,
        });
        let (in_tx, mut from_link) = mpsc::unbounded_channel();
        let (_to_link, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(link(url, "token".into(), pane, hello_rx, in_tx, out_rx));
        let LinkIn::Welcome { replay, .. } = next(&mut from_link).await else {
            panic!("no welcome")
        };
        replay.send(Vec::new()).unwrap();
        // An ordinary chat.
        assert!(matches!(
            next_any(&mut from_link).await,
            LinkIn::TaskStep(None)
        ));

        let task = {
            let mgr = state.read().await;
            crate::tasks::create(&mgr, crate::tasks::tests::spec()).unwrap()
        };
        let start = |task: &mut crate::tasks::Task| {
            let mut step = Step::new(StepKind::Implement, None, task.implementer.clone());
            step.pane_id = Some(pane);
            step.launched = true;
            task.implementer_pane = Some(pane);
            task.phase = Phase::Running;
            task.steps.push(step);
        };
        state.read().await.tasks.update(task, start);
        assert!(matches!(
            next_any(&mut from_link).await,
            LinkIn::TaskStep(Some(1))
        ));
        state.read().await.tasks.update(task, |task| {
            task.steps[0].report = Some(Report {
                kind: ReportKind::Done,
                summary: "Done".into(),
                findings: None,
                by_user: false,
            });
        });
        assert!(matches!(
            next_any(&mut from_link).await,
            LinkIn::TaskStep(None)
        ));
        // A follow-up's step is known before its prompt, which launches it.
        {
            let mgr = state.read().await;
            mgr.tasks.update(task, |task| {
                let agent = task.implementer.clone();
                task.steps
                    .push(Step::new(StepKind::SelfReview, Some(0), agent));
            });
            mgr.chats
                .send(pane, HostCommand::prompt("Fix it"), true)
                .unwrap();
        }
        assert!(matches!(
            next_any(&mut from_link).await,
            LinkIn::TaskStep(Some(2))
        ));
        assert!(matches!(
            next_any(&mut from_link).await,
            LinkIn::Command {
                automated: true,
                ..
            }
        ));

        // A dropped link forgets the step until the server names it again.
        let (other, _keep) = mpsc::unbounded_channel();
        let info = PaneChat {
            id: chat_id,
            agent: crate::tasks::AgentCli::Agy,
            session_id: None,
            limit: None,
        };
        state.read().await.chats.attach(pane, info, true, other);
        assert!(matches!(
            next_any(&mut from_link).await,
            LinkIn::TaskStep(None)
        ));
        let LinkIn::Welcome { replay, .. } = next_any(&mut from_link).await else {
            panic!("no second welcome")
        };
        replay.send(Vec::new()).unwrap();
        assert!(matches!(
            next_any(&mut from_link).await,
            LinkIn::TaskStep(Some(2))
        ));
    }
}
