//! Connections that signing out can cut. Each one, direct (`Listener`) or
//! relayed (`connect::serve`), carries a `Connection` in its requests'
//! extensions, and its I/O fails once that is cut, so WebSockets upgraded
//! from it end too: a session that ended can't keep a terminal it opened.

use std::convert::Infallible;
use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use axum::extract::{connect_info::ConnectInfo, Request};
use axum::response::Response;
use axum::Router;
use tokio_util::sync::{CancellationToken, WaitForCancellationFutureOwned};

/// One connection. Shared by its I/O and the requests it carries, so it
/// lives as long as the connection, including WebSockets upgraded from it.
pub struct Live {
    cut: CancellationToken,
    /// Cancelled once the connection is gone.
    ended: CancellationToken,
}

impl Live {
    pub fn cut(&self) {
        self.cut.cancel();
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        self.ended.cancel();
    }
}

/// The connection a request arrived on.
#[derive(Clone)]
pub struct Connection(pub Arc<Live>);

impl Connection {
    pub fn new() -> Self {
        Self(Arc::new(Live {
            cut: CancellationToken::new(),
            ended: CancellationToken::new(),
        }))
    }

    /// A key for maps of tracked connections.
    pub fn key(&self) -> usize {
        Arc::as_ptr(&self.0) as usize
    }

    #[cfg(test)]
    pub fn is_cut(&self) -> bool {
        self.0.cut.is_cancelled()
    }
}

/// I/O that fails once its connection is cut.
pub struct Cuttable<T> {
    io: T,
    connection: Connection,
    cut: Pin<Box<WaitForCancellationFutureOwned>>,
}

pub fn cuttable<T>(io: T, connection: &Connection) -> Cuttable<T> {
    Cuttable {
        io,
        cut: Box::pin(connection.0.cut.clone().cancelled_owned()),
        connection: connection.clone(),
    }
}

impl<T> Cuttable<T> {
    fn check(&mut self, cx: &mut Context<'_>) -> std::io::Result<()> {
        match self.cut.as_mut().poll(cx) {
            Poll::Ready(()) => Err(std::io::Error::new(
                std::io::ErrorKind::ConnectionAborted,
                "signed out",
            )),
            Poll::Pending => Ok(()),
        }
    }
}

impl<T: tokio::io::AsyncRead + Unpin> tokio::io::AsyncRead for Cuttable<T> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        if let Err(error) = this.check(cx) {
            return Poll::Ready(Err(error));
        }
        Pin::new(&mut this.io).poll_read(cx, buf)
    }
}

impl<T: tokio::io::AsyncWrite + Unpin> tokio::io::AsyncWrite for Cuttable<T> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        let this = self.get_mut();
        if let Err(error) = this.check(cx) {
            return Poll::Ready(Err(error));
        }
        Pin::new(&mut this.io).poll_write(cx, buf)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        if let Err(error) = this.check(cx) {
            return Poll::Ready(Err(error));
        }
        Pin::new(&mut this.io).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.get_mut().io).poll_shutdown(cx)
    }
}

/// Shuts a direct connection's socket down as soon as it's cut. Its I/O
/// fails once polled, but a socket nothing reads (one that only sends, as
/// `/ws/sysstat` does) would otherwise stay open until it next writes, and
/// some proxies then pass on neither its end nor its reset.
fn shut_down_when_cut(stream: &tokio::net::TcpStream, connection: &Connection) {
    #[cfg(unix)]
    {
        use std::os::fd::{AsFd, AsRawFd};
        // A duplicate, so the number can't name another socket by then; held
        // only until the connection ends, so it doesn't keep it open.
        let Ok(fd) = stream.as_fd().try_clone_to_owned() else {
            return;
        };
        let cut = connection.0.cut.clone();
        let ended = connection.0.ended.clone();
        tokio::spawn(async move {
            tokio::select! {
                () = cut.cancelled() => {
                    // SAFETY: `fd` is an open socket this task owns.
                    unsafe { libc::shutdown(fd.as_raw_fd(), libc::SHUT_RDWR) };
                }
                () = ended.cancelled() => {}
            }
        });
    }
    #[cfg(not(unix))]
    let _ = (stream, connection);
}

/// The server's TCP listener, whose connections can be cut.
pub struct Listener(pub tokio::net::TcpListener);

impl axum::serve::Listener for Listener {
    type Io = Cuttable<tokio::net::TcpStream>;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        let (stream, addr) = axum::serve::Listener::accept(&mut self.0).await;
        let connection = Connection::new();
        shut_down_when_cut(&stream, &connection);
        (cuttable(stream, &connection), addr)
    }

    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        self.0.local_addr()
    }
}

/// Serves each of `Listener`'s connections with `Router`, its requests
/// carrying the `Connection` and the peer's `ConnectInfo<SocketAddr>`.
#[derive(Clone)]
pub struct Service(pub Router);

impl<'a> tower::Service<axum::serve::IncomingStream<'a, Listener>> for Service {
    type Response = WithConnection;
    type Error = Infallible;
    type Future = std::future::Ready<Result<WithConnection, Infallible>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, stream: axum::serve::IncomingStream<'a, Listener>) -> Self::Future {
        std::future::ready(Ok(WithConnection {
            app: self.0.clone(),
            addr: *stream.remote_addr(),
            connection: stream.io().connection.clone(),
        }))
    }
}

#[derive(Clone)]
pub struct WithConnection {
    app: Router,
    addr: SocketAddr,
    connection: Connection,
}

impl tower::Service<Request> for WithConnection {
    type Response = Response;
    type Error = Infallible;
    type Future = <Router as tower::Service<Request>>::Future;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, mut request: Request) -> Self::Future {
        request.extensions_mut().insert(ConnectInfo(self.addr));
        request.extensions_mut().insert(self.connection.clone());
        tower::Service::call(&mut self.app, request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A terminal's socket waits in a read; cutting its connection must end it.
    #[tokio::test]
    async fn cutting_a_connection_fails_its_pending_io() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (near, mut far) = tokio::io::duplex(64);
        let connection = Connection::new();
        let mut io = cuttable(near, &connection);
        far.write_all(b"before").await.unwrap();
        let mut buf = [0; 6];
        io.read_exact(&mut buf).await.unwrap();
        let reader = tokio::spawn(async move {
            let mut buf = [0; 1];
            let read = io.read(&mut buf).await;
            (read, io)
        });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        connection.0.cut();
        assert!(connection.is_cut());
        let (read, mut io) = tokio::time::timeout(std::time::Duration::from_secs(1), reader)
            .await
            .expect("the pending read wasn't woken")
            .unwrap();
        assert_eq!(
            read.unwrap_err().kind(),
            std::io::ErrorKind::ConnectionAborted
        );
        assert!(io.write_all(b"after").await.is_err());
        drop(far);
    }

    /// Direct connections carry their `Connection` and peer address, and
    /// cutting one ends a request in flight on it.
    #[tokio::test]
    async fn direct_connections_can_be_cut() {
        use axum::routing::get;
        use axum::Extension;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Connection>();
        let app = Router::new().route(
            "/",
            get(
                move |Extension(connection): Extension<Connection>,
                      ConnectInfo(addr): ConnectInfo<SocketAddr>| {
                    let tx = tx.clone();
                    async move {
                        assert!(addr.ip().is_loopback());
                        tx.send(connection).unwrap();
                        std::future::pending::<()>().await;
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(Listener(listener), Service(app)).await });
        let request = tokio::spawn(reqwest::get(format!("http://{address}/")));
        let connection = rx.recv().await.unwrap();
        connection.0.cut();
        let result = tokio::time::timeout(std::time::Duration::from_secs(5), request)
            .await
            .expect("the cut connection stayed open")
            .unwrap();
        assert!(result.is_err());
    }

    /// A cut connection's socket is shut down at once, even while nothing
    /// reads or writes it.
    #[tokio::test]
    async fn cutting_shuts_an_idle_socket_down() {
        use axum::extract::ws::WebSocketUpgrade;
        use axum::routing::get;
        use axum::Extension;
        use futures_util::StreamExt;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Connection>();
        let app = Router::new().route(
            "/ws",
            get(
                move |ws: WebSocketUpgrade, Extension(connection): Extension<Connection>| {
                    tx.send(connection).unwrap();
                    async move {
                        ws.on_upgrade(|socket| async move {
                            let _socket = socket;
                            std::future::pending::<()>().await;
                        })
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(Listener(listener), Service(app)).await });
        let (mut socket, _) = tokio_tungstenite::connect_async(format!("ws://{address}/ws"))
            .await
            .unwrap();
        rx.recv().await.unwrap().0.cut();
        let ended = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while let Some(Ok(_)) = socket.next().await {}
        })
        .await;
        assert!(ended.is_ok(), "the socket stayed open");
    }

    /// A WebSocket that only sends, as `/ws/sysstat` does, ends too.
    #[tokio::test]
    async fn cutting_ends_a_sending_websocket() {
        use axum::extract::ws::{Message, WebSocketUpgrade};
        use axum::routing::get;
        use axum::Extension;
        use futures_util::StreamExt;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Connection>();
        let app = Router::new().route(
            "/ws",
            get(
                move |ws: WebSocketUpgrade, Extension(connection): Extension<Connection>| {
                    tx.send(connection).unwrap();
                    async move {
                        ws.on_upgrade(|mut socket| async move {
                            loop {
                                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                                if socket.send(Message::Text("tick".into())).await.is_err() {
                                    break;
                                }
                            }
                        })
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(Listener(listener), Service(app)).await });
        let (mut socket, _) = tokio_tungstenite::connect_async(format!("ws://{address}/ws"))
            .await
            .unwrap();
        socket.next().await.unwrap().unwrap();
        rx.recv().await.unwrap().0.cut();
        let ended = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while let Some(Ok(_)) = socket.next().await {}
        })
        .await;
        assert!(ended.is_ok(), "the socket stayed open");
    }
}
