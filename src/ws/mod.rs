pub mod compression;
pub mod control;
pub mod editor;
pub mod files;
pub mod forward;
pub mod keepalive;
pub mod nvim;
pub mod pane_io;
pub mod processes;
pub mod sysstat;

use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};

/// Closes a socket whose last message must arrive, reading until the client
/// closes too: dropping it with unread messages resets the connection, which
/// can lose what was sent.
pub async fn close_drained(mut tx: SplitSink<WebSocket, Message>, mut rx: SplitStream<WebSocket>) {
    let _ = tokio::time::timeout(Duration::from_secs(5), async {
        if tx.send(Message::Close(None)).await.is_ok() {
            while let Some(Ok(_)) = rx.next().await {}
        }
    })
    .await;
}

#[cfg(test)]
mod tests {
    use axum::extract::ws::WebSocketUpgrade;
    use tokio_tungstenite::tungstenite::Message as Sent;

    use super::*;

    #[tokio::test]
    async fn a_refusal_arrives_despite_unread_messages() {
        let handle = |ws: WebSocketUpgrade| async {
            ws.on_upgrade(|socket| async {
                let (mut tx, rx) = socket.split();
                tx.send(Message::Text("why".into())).await.unwrap();
                close_drained(tx, rx).await;
            })
        };
        let app = axum::Router::new().route("/", axum::routing::get(handle));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        for _ in 0..20 {
            client
                .send(Sent::Binary(vec![0; 1024].into()))
                .await
                .unwrap();
        }
        assert_eq!(client.next().await.unwrap().unwrap(), Sent::text("why"));
        assert!(matches!(client.next().await, Some(Ok(Sent::Close(_)))));
        assert!(client.next().await.is_none(), "closed without a reset");
    }
}
