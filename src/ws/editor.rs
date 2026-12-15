//! `/ws/editor`: a tab's connection to the native editor's buffers.

use axum::extract::ws::{Message, WebSocket};
use axum::extract::WebSocketUpgrade;
use axum::response::IntoResponse;
use futures_util::{SinkExt, StreamExt};

use crate::native_editor::{hub, EditorClientMessage};

pub async fn handle(
    ws: WebSocketUpgrade,
    principal: Option<axum::Extension<crate::auth::Principal>>,
) -> impl IntoResponse {
    let principal = principal.map(|axum::Extension(p)| p);
    // Pushes carry whole pastes; files are capped at 16 MiB.
    ws.max_message_size(64 * 1024 * 1024)
        .on_upgrade(move |socket| async move {
            Box::pin(handle_socket(socket, principal)).await;
        })
}

async fn handle_socket(socket: WebSocket, principal: Option<crate::auth::Principal>) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (id, mut rx) = hub().connect();
    let keepalive = super::keepalive::Keepalive::new();

    // Boxed, as moving such big futures around overflows the stack.
    let writer = Box::pin(async {
        let mut ping = super::keepalive::ticker();
        // Ends when the hub drops this socket (lagging) or the tab goes away.
        loop {
            let frame = tokio::select! {
                msg = rx.recv() => match msg {
                    Some(msg) => Message::Text(msg.into()),
                    None => break,
                },
                _ = ping.tick() => {
                    if keepalive.expired() {
                        break;
                    }
                    super::keepalive::ping()
                }
            };
            let sent = tokio::time::timeout(std::time::Duration::from_secs(10), ws_tx.send(frame));
            if !matches!(sent.await, Ok(Ok(()))) {
                break;
            }
        }
        // Closing flushes the sink, which a dead peer never drains.
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), ws_tx.close()).await;
    });
    let reader = Box::pin(async {
        while let Some(Ok(msg)) = ws_rx.next().await {
            keepalive.seen();
            let Message::Text(text) = msg else { continue };
            match serde_json::from_str::<EditorClientMessage>(&text) {
                // In order, so a push lands before a later save.
                // Saves and workspace edits can take seconds.
                Ok(msg) => {
                    keepalive
                        .busy(hub().handle(id, msg), || hub().pong(id))
                        .await
                }
                Err(e) => tracing::debug!("invalid editor message: {e}"),
            }
        }
    });
    let talk = async {
        tokio::select! {
            () = writer => {}
            () = reader => {}
        }
    };
    crate::team::while_valid(principal, talk).await;
    hub().disconnect(id);
}
