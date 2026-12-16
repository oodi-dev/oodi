//! What personal access tokens reach, and that it ends with them.

use super::*;
use crate::auth::{protect, Auth};
use crate::team::api::MemberChange;
use crate::team::users::Role;
use crate::team::{acting, TEST_TEAM};
use axum::body::Body;
use axum::extract::ws::WebSocketUpgrade;
use axum::http::Request;
use axum::routing::post;
use futures_util::StreamExt;
use std::sync::Arc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tower::ServiceExt;

/// Less than `RECHECK`: what ends within it ended at once.
const AT_ONCE: Duration = Duration::from_secs(3);

struct Setup {
    team: Arc<Team>,
    auth: Arc<Auth>,
    ada: Uuid,
    bob: Uuid,
    dir: crate::epics::Scratch,
}

impl Setup {
    fn new() -> Self {
        let dir = crate::epics::Scratch::new();
        let access = "a".repeat(64);
        let team =
            Arc::new(Team::new("http://localhost:5173", &dir.join("state.json"), &access).unwrap());
        let (ada, _) = team.add_test_member(Role::Admin);
        let (bob, _) = team.add_test_member(Role::Member);
        let auth = Arc::new(Auth::new(access, "127.0.0.1", 8004, &[]).unwrap());
        auth.set_team(team.clone()).unwrap();
        auth.set_relayed_origin("http://localhost:5173").unwrap();
        Self {
            dir,
            team,
            auth,
            ada,
            bob,
        }
    }

    fn create(&self, member: Uuid) -> (String, Uuid) {
        let created = self.team.create_token(member, &new("Laptop")).unwrap();
        (created.token, created.info.id)
    }

    fn disable(&self, disabled: bool) {
        let change = MemberChange {
            role: None,
            disabled: Some(disabled),
        };
        self.team.change_member(self.bob, &change, None).unwrap();
    }

    fn expire(&self, token: Uuid, at: u64) {
        let mut store = self.team.store.lock().unwrap();
        let tokens = &mut store.member_mut(self.bob).unwrap().tokens;
        tokens.iter_mut().find(|t| t.id == token).unwrap().expires = at;
    }

    fn app(&self) -> Router {
        Router::new()
            .route(
                "/api/whoami",
                get(|p: Option<Extension<Principal>>| async move {
                    format!("{:?} {:?}", p.map(|p| p.0), crate::team::actor())
                }),
            )
            .route("/api/wait", get(std::future::pending::<&'static str>))
            .route(
                "/api/stream",
                get(|| async {
                    let ticks = futures_util::stream::unfold((), |()| async {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        Some((Ok::<_, std::convert::Infallible>("tick\n"), ()))
                    });
                    Body::from_stream(ticks)
                }),
            )
            .layer(axum::middleware::from_fn_with_state(
                self.auth.clone(),
                protect,
            ))
    }

    /// A server of every route in this team, with a pane of Bob's: its
    /// state, address, and pane.
    async fn serve(&self) -> (crate::AppState, std::net::SocketAddr, Uuid) {
        let (exits, _) = tokio::sync::mpsc::unbounded_channel();
        let (meta, _) = tokio::sync::mpsc::unbounded_channel();
        let mut mgr = crate::session::manager::SessionManager::new(
            if cfg!(windows) { "cmd.exe" } else { "/bin/sh" }.into(),
            crate::config::FileConfig::default(),
            exits,
            meta,
            8044,
            None,
        );
        let session = acting(Some(self.bob), mgr.create_session(None)).await;
        let pane = mgr.snapshot_by_id(session).unwrap().windows[0].panes[0].id;
        let state: crate::AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        TEST_TEAM.set(Some(Box::leak(Box::new(self.team.clone()))));
        let app = crate::server::create_app(state.clone()).merge(crate::team::routes());
        (state, self.listen(app).await, pane)
    }

    /// Serves `app` behind this team's `protect`.
    async fn listen(&self, app: Router) -> std::net::SocketAddr {
        let app = app.layer(axum::middleware::from_fn_with_state(
            self.auth.clone(),
            protect,
        ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await });
        address
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        TEST_TEAM.set(None);
        // What it serves keeps the team until the runtime ends.
        if let Ok(mut db) = self.team.database().lock() {
            db.close();
        }
    }
}

fn new(label: &str) -> NewToken {
    NewToken {
        label: label.into(),
        days: None,
    }
}

fn request(path: &str, authorization: &str) -> Request<Body> {
    Request::builder()
        .uri(path)
        .header("host", "localhost:5173")
        .header("authorization", authorization)
        .body(Body::empty())
        .unwrap()
}

async fn send(app: &Router, request: Request<Body>) -> (StatusCode, String) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, String::from_utf8_lossy(&body).into_owned())
}

#[test]
fn failed_revocation_keeps_the_token_until_a_successful_retry() {
    let setup = Setup::new();
    let (token, id) = setup.create(setup.bob);
    let writer = crate::database::block(&setup.dir);
    assert_eq!(
        setup.team.revoke_token(setup.bob, id).unwrap_err().0,
        StatusCode::INTERNAL_SERVER_ERROR
    );
    assert!(setup.team.token_principal(&token).is_some());
    drop(writer);
    let reload = || Team::new("http://localhost:5173", &setup.dir.join("state.json"), "t").unwrap();
    assert!(reload().token_principal(&token).is_some());
    setup.team.revoke_token(setup.bob, id).unwrap();
    assert!(reload().token_principal(&token).is_none());
}

#[test]
fn tokens_are_stored_hashed_and_bounded() {
    let setup = Setup::new();
    let team = &setup.team;
    let created = team.create_token(setup.bob, &new("  Laptop ")).unwrap();
    assert!(is_personal_token(&created.token));
    assert_eq!(created.info.label, "Laptop");
    assert_eq!(created.info.expires, created.info.created + 90 * DAY);
    let db = rusqlite::Connection::open(setup.dir.join(crate::database::NAME)).unwrap();
    let saved: String = db
        .query_row("SELECT record FROM personal_tokens", [], |r| r.get(0))
        .unwrap();
    assert!(saved.contains(&code_hash(&created.token)));
    assert!(!saved.contains(&created.token));
    for (label, days) in [
        (" ", None),
        (&*"x".repeat(MAX_LABEL + 1), None),
        ("x", Some(0)),
        ("x", Some(366)),
    ] {
        let request = NewToken {
            label: label.into(),
            days,
        };
        let refused = team.create_token(setup.bob, &request).err().unwrap();
        assert_eq!(refused.0, StatusCode::BAD_REQUEST, "{label} {days:?}");
    }
    for _ in 1..MAX_TOKENS {
        setup.create(setup.bob);
    }
    let refused = team.create_token(setup.bob, &new("One more")).err();
    assert_eq!(refused.unwrap().0, StatusCode::CONFLICT);
    // Someone else's isn't theirs to revoke.
    let refused = team.revoke_token(setup.ada, created.info.id).err();
    assert_eq!(refused.unwrap().0, StatusCode::NOT_FOUND);
    team.revoke_token(setup.bob, created.info.id).unwrap();
    setup.create(setup.bob);
}

#[tokio::test]
async fn tokens_act_as_their_member_only_as_bearer_and_not_relayed() {
    let setup = Setup::new();
    let (token, id) = setup.create(setup.bob);
    let bob = setup.bob;
    let app = setup.app();
    let bearer = format!("Bearer {token}");
    assert_eq!(
        send(&app, request("/api/whoami", &bearer)).await,
        (
            StatusCode::OK,
            format!(
                "Some(Token {{ token: {id}, owner: {bob}, grant: {} }}) Some({bob})",
                grant_of(&setup.team.token_principal(&token).unwrap())
            )
        )
    );
    assert!(setup.team.tokens(bob).unwrap()[0].last_used.is_some());
    let basic = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("bob:{token}"))
    );
    let relayed = crate::connect::app(app.clone());
    for (app, authorization, reason) in [
        (&app, basic.as_str(), "Sign in"),
        (&app, &*format!("Bearer {PREFIX}guess"), "revoked"),
        (&app, &*format!("Bearer {}", code_hash(&token)), "Sign in"),
        (&relayed, bearer.as_str(), "oodi connect"),
    ] {
        let (status, body) = send(app, request("/api/whoami", authorization)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{authorization}");
        assert!(body.contains(reason), "{body}");
    }
    // Nor in the URL or a cookie.
    let cookie = Request::builder()
        .uri(format!("/api/whoami?token={token}"))
        .header("host", "localhost:5173")
        .header("cookie", format!("{}={token}", crate::team::MEMBER_COOKIE))
        .body(Body::empty())
        .unwrap();
    assert_eq!(send(&app, cookie).await.0, StatusCode::UNAUTHORIZED);
}

/// Each way to end a token refuses its next request, and ends a long
/// poll and a stream it has open.
#[tokio::test]
async fn ended_tokens_stop_at_once() {
    type End = fn(&Setup, Uuid);
    let ends: [(&str, End); 4] = [
        ("revoked", |setup, token| {
            setup.team.revoke_token(setup.bob, token).unwrap()
        }),
        ("disabled", |setup, _| setup.disable(true)),
        ("suspended", |setup, _| {
            let mut store = setup.team.store.lock().unwrap();
            store.suspend(setup.bob);
            setup.team.cut_ended(&store, None);
        }),
        ("removed", |setup, _| {
            setup
                .team
                .change(None, |store| {
                    store.remove(setup.bob);
                    Ok(())
                })
                .unwrap()
        }),
    ];
    for (how, end) in ends {
        let setup = Setup::new();
        let (token, id) = setup.create(setup.bob);
        let bearer = format!("Bearer {token}");
        let app = setup.app();
        let response = app
            .clone()
            .oneshot(request("/api/stream", &bearer))
            .await
            .unwrap();
        let mut body = response.into_body().into_data_stream();
        assert!(body.next().await.is_some());
        let wait = tokio::spawn(app.clone().oneshot(request("/api/wait", &bearer)));
        tokio::task::yield_now().await;
        end(&setup, id);
        let drained = async { while body.next().await.is_some() {} };
        assert!(
            tokio::time::timeout(AT_ONCE, drained).await.is_ok(),
            "the stream outlived a {how} token"
        );
        let waited = tokio::time::timeout(AT_ONCE, wait).await;
        let waited = waited.unwrap_or_else(|_| panic!("the poll outlived a {how} token"));
        assert_eq!(waited.unwrap().unwrap().status(), StatusCode::UNAUTHORIZED);
        let (status, _) = send(&app, request("/api/whoami", &bearer)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{how}");
    }
}

#[tokio::test]
async fn disabling_pauses_tokens_and_expiry_ends_them() {
    let setup = Setup::new();
    let (token, id) = setup.create(setup.bob);
    let bearer = format!("Bearer {token}");
    let app = setup.app();
    let status = || async { send(&app, request("/api/whoami", &bearer)).await.0 };
    setup.disable(true);
    assert_eq!(status().await, StatusCode::UNAUTHORIZED);
    setup.disable(false);
    assert_eq!(status().await, StatusCode::OK);
    setup.expire(id, session::now() + 2);
    let wait = send(&app, request("/api/wait", &bearer));
    let (waited, _) = tokio::time::timeout(AT_ONCE + Duration::from_secs(1), wait)
        .await
        .expect("the poll outlived an expired token");
    assert_eq!(waited, StatusCode::UNAUTHORIZED);
    assert_eq!(status().await, StatusCode::UNAUTHORIZED);
    // Still listed, to say why it stopped working.
    assert_eq!(setup.team.tokens(setup.bob).unwrap().len(), 1);
}

/// Outside `while_valid`'s reach in `protect`, sockets end in their
/// handlers.
#[tokio::test]
async fn revoking_closes_web_sockets() {
    let setup = Setup::new();
    let (token, id) = setup.create(setup.bob);
    let team = setup.team.clone();
    let app = Router::new()
        .route(
            "/ws/idle",
            get(
                move |principal: Extension<Principal>, ws: WebSocketUpgrade| async move {
                    ws.on_upgrade(move |socket| async move {
                        team.while_valid(Some(principal.0), async move {
                            let _socket = socket;
                            std::future::pending::<()>().await;
                        })
                        .await;
                    })
                },
            ),
        )
        .layer(axum::middleware::from_fn_with_state(
            setup.auth.clone(),
            protect,
        ));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await });
    let mut request = format!("ws://{address}/ws/idle")
        .into_client_request()
        .unwrap();
    let headers = request.headers_mut();
    headers.insert("host", "localhost:5173".parse().unwrap());
    headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
    let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    let open = tokio::time::timeout(Duration::from_millis(200), socket.next()).await;
    assert!(open.is_err(), "closed early: {open:?}");
    setup.team.revoke_token(setup.bob, id).unwrap();
    let closed = async { while let Some(Ok(_)) = socket.next().await {} };
    assert!(tokio::time::timeout(AT_ONCE, closed).await.is_ok());
}

/// An admin's token is an admin's, but manages nobody's way in.
#[test]
fn tokens_manage_no_access() {
    let setup = Setup::new();
    let team = &setup.team;
    let (_, id) = setup.create(setup.ada);
    let token = Principal::Token {
        token: id,
        owner: setup.ada,
        grant: 0,
    };
    assert!(team.is_admin(&token));
    for refused in [
        team.admin(Some(&token)).map(drop),
        crate::team::api::passkey_member(Some(&token)).map(drop),
        browser_member(Some(&token)).map(drop),
        // A pane's token could otherwise make one that outlives it.
        browser_member(Some(&Principal::Pane {
            pane: Uuid::new_v4(),
            owner: setup.ada,
        }))
        .map(drop),
        browser_member(Some(&Principal::Admin)).map(drop),
    ] {
        assert_eq!(refused.unwrap_err().0, StatusCode::FORBIDDEN);
    }
    assert_eq!(
        browser_member(Some(&Principal::Member(setup.ada))).unwrap(),
        setup.ada
    );
    team.revoke_token(setup.ada, id).unwrap();
    assert!(!team.is_admin(&token), "a revoked token kept its role");
    assert!(team.unchanged_for_admin(Some(&token), || ()).is_none());
}

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect(address: std::net::SocketAddr, path: &str, token: &str) -> Socket {
    let mut request = format!("ws://{address}{path}")
        .into_client_request()
        .unwrap();
    let headers = request.headers_mut();
    headers.insert("host", "localhost:5173".parse().unwrap());
    headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
    tokio_tungstenite::connect_async(request).await.unwrap().0
}

/// What the socket still says, once it closes at once.
async fn rest(mut socket: Socket) -> String {
    let drained = async {
        let mut said = String::new();
        while let Some(Ok(message)) = socket.next().await {
            said += message.to_text().unwrap_or_default();
        }
        said
    };
    tokio::time::timeout(AT_ONCE, drained)
        .await
        .expect("the socket outlived its token")
}

async fn until(mut holds: impl AsyncFnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !holds().await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "condition never held"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn grant_of(principal: &Principal) -> u64 {
    match principal {
        Principal::Token { grant, .. } => *grant,
        other => panic!("{other:?}"),
    }
}

/// Access lost and given back before anything open could notice still ends it.
#[tokio::test]
async fn access_given_back_revives_nothing() {
    let setup = Setup::new();
    let (token, _) = setup.create(setup.bob);
    let bearer = format!("Bearer {token}");
    let app = setup.app();
    let before = setup.team.token_principal(&token);
    let response = app.clone().oneshot(request("/api/stream", &bearer)).await;
    let mut body = response.unwrap().into_body().into_data_stream();
    assert!(body.next().await.unwrap().is_ok());
    setup.disable(true);
    setup.disable(false);
    let ended = async {
        loop {
            match body.next().await {
                Some(Ok(_)) => {}
                end => return end,
            }
        }
    };
    let end = tokio::time::timeout(AT_ONCE, ended).await.unwrap();
    // Not a normal end, which would pass it off as whole.
    assert!(end.is_some_and(|end| end.is_err()));
    // Nor what was let in, but hadn't started waiting.
    let never = setup.team.while_valid(before, async { panic!("it ran") });
    assert!(never.await.is_none());
    let (status, _) = send(&app, request("/api/whoami", &bearer)).await;
    assert_eq!(status, StatusCode::OK);
    let again = setup.team.token_principal(&token);
    assert_ne!(grant_of(&before.unwrap()), grant_of(&again.unwrap()));
}

/// A pane's other viewer gets its size back.
#[tokio::test]
async fn a_revoked_pane_socket_gives_up_the_size() {
    let setup = Setup::new();
    let (state, address, pane) = setup.serve().await;
    let (token, id) = setup.create(setup.bob);
    let (others, _) = setup.create(setup.ada);
    let size = async || state.write().await.find_pty_mut(pane).unwrap().size();
    let path = |cols, rows| format!("/ws/pane/{pane}?cols={cols}&rows={rows}");
    let first = connect(address, &path(100, 30), &token).await;
    until(async || size().await == (100, 30)).await;
    let mut second = connect(address, &path(90, 25), &others).await;
    // Attached once it's told who drives the size.
    let told = second.next().await.unwrap().unwrap();
    assert!(told.to_text().unwrap().contains(r#""owner":false"#));
    assert_eq!(size().await, (100, 30));
    setup.team.revoke_token(setup.bob, id).unwrap();
    rest(first).await;
    until(async || size().await == (90, 25)).await;
}

/// What the other sockets hold is let go as if they had closed.
#[tokio::test]
async fn revoked_sockets_clean_up() {
    use futures_util::SinkExt;
    let setup = Setup::new();
    let (state, address, pane) = setup.serve().await;
    let (token, id) = setup.create(setup.bob);
    let file = setup.dir.canonicalize().unwrap().join("edited.txt");
    std::fs::write(&file, "x").unwrap();
    let control = connect(address, "/ws/control", &token).await;
    let mut host = connect(address, &format!("/ws/panes/{pane}/agent-host"), &token).await;
    let mut editor = connect(address, "/ws/editor", &token).await;
    let text =
        |value: serde_json::Value| tokio_tungstenite::tungstenite::Message::text(value.to_string());
    let hello = serde_json::json!({
        "type": "hello", "chat_id": Uuid::new_v4(), "agent": "claude", "last_seq": 0,
    });
    host.send(text(hello)).await.unwrap();
    let open = serde_json::json!({ "type": "open", "req": 1, "path": file, "resume": null });
    editor.send(text(open)).await.unwrap();
    // The hub tells each new socket what is open.
    let edited = async || {
        let hub = crate::native_editor::hub();
        let (socket, mut told) = hub.connect();
        let open = told.recv().await.unwrap();
        hub.disconnect(socket);
        open.contains("edited.txt")
            && open.contains(setup.dir.file_name().unwrap().to_str().unwrap())
    };
    until(async || {
        let mgr = state.read().await;
        mgr.client_count() == 1 && mgr.chats.live(pane) && edited().await
    })
    .await;
    setup.team.revoke_token(setup.bob, id).unwrap();
    for socket in [control, host, editor] {
        rest(socket).await;
    }
    until(async || {
        let mgr = state.read().await;
        mgr.client_count() == 0 && !mgr.chats.live(pane) && !edited().await
    })
    .await;
}

/// Requests on a files socket go on apart from it, but not past its token.
#[tokio::test]
async fn a_revoked_files_socket_answers_nothing_more() {
    use futures_util::SinkExt;
    let setup = Setup::new();
    let (state, address, _) = setup.serve().await;
    let (token, id) = setup.create(setup.bob);
    let repo = setup.dir.join("repo");
    for args in [
        &["init", "-q", "-b", "main", repo.to_str().unwrap()][..],
        &[
            "-C",
            repo.to_str().unwrap(),
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.com",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "x",
        ],
    ] {
        let ran = std::process::Command::new("git").args(args).status();
        assert!(ran.unwrap().success());
    }
    let session = state.read().await.pane_infos()[0].session_id;
    // As Git lists it.
    let listed = crate::pane_git::real_path(&repo);
    let mut socket = connect(address, "/ws/files", &token).await;
    // It takes as long as the manager is busy.
    let busy = state.write().await;
    let open = serde_json::json!({
        "id": "late",
        "type": "git_worktree",
        "payload": {
            "root": repo,
            "session_id": session,
            "op": { "kind": "open", "path": listed },
        },
    });
    let message = tokio_tungstenite::tungstenite::Message::text(open.to_string());
    socket.send(message).await.unwrap();
    let early = tokio::time::timeout(Duration::from_millis(500), socket.next()).await;
    assert!(early.is_err(), "answered early: {early:?}");
    setup.team.revoke_token(setup.bob, id).unwrap();
    assert_eq!(rest(socket).await, "");
    drop(busy);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(state.read().await.pane_infos().len(), 1);
}

/// An MCP session runs its tools apart from the requests that call them.
#[cfg(unix)]
#[tokio::test]
async fn a_revoked_mcp_call_submits_nothing() {
    use crate::session::{AgentState, AgentStatus};
    let setup = Setup::new();
    let (state, address, pane) = setup.serve().await;
    let (token, id) = setup.create(setup.bob);
    let lock = {
        let mut mgr = state.write().await;
        let idle = AgentStatus {
            state: AgentState::Idle,
            agent: Some("claude".into()),
            ..AgentStatus::default()
        };
        let entry = mgr.find_pane_mut(pane).unwrap();
        entry.pty.ensure_spawned(80, 24).unwrap();
        let lock = entry.prompt.clone();
        mgr.set_agent_status(pane, idle);
        lock
    };
    let client = reqwest::Client::new();
    let post = move |session: Option<&str>, body: serde_json::Value| {
        let mut request = client
            .post(format!("http://{address}/mcp"))
            .header("host", "localhost:5173")
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .bearer_auth(&token)
            .body(body.to_string());
        if let Some(session) = session {
            request = request.header("mcp-session-id", session);
        }
        request.send()
    };
    let hello = serde_json::json!({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "test", "version": "0" },
        },
    });
    let hello = post(None, hello).await.unwrap();
    let session = hello.headers()["mcp-session-id"]
        .to_str()
        .unwrap()
        .to_owned();
    let ready = serde_json::json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    assert!(post(Some(&session), ready)
        .await
        .unwrap()
        .status()
        .is_success());

    // Another prompt's turn, which this one waits for.
    let turn = lock.turn.clone().write_owned().await;
    let holders = Arc::strong_count(&lock.turn);
    let call = serde_json::json!({
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": {
            "name": "send_prompt",
            "arguments": { "pane_id": pane, "prompt": "echo REVO''KED", "wait": false },
        },
    });
    let called = tokio::spawn(async move { post(Some(&session), call).await?.text().await });
    until(async || Arc::strong_count(&lock.turn) > holders).await;
    setup.team.revoke_token(setup.bob, id).unwrap();
    let answer = tokio::time::timeout(AT_ONCE, called).await;
    drop(answer.expect("the reply outlived its token"));
    until(async || Arc::strong_count(&lock.turn) == holders).await;
    drop(turn);

    let wait = Duration::from_secs(10);
    let sent = crate::automation::send_prompt(&state, pane, "echo AF''TER", false, wait).await;
    assert!(sent.is_ok());
    let mut screen = String::new();
    until(async || {
        screen = crate::automation::capture_pane(&state, pane, 100, None)
            .await
            .ok()
            .unwrap();
        screen.contains("AFTER")
    })
    .await;
    assert!(!screen.contains("REVO"), "{screen}");
}

/// A backup cut off by its token is no backup, even if nothing was missing
/// but the end.
#[tokio::test]
async fn a_revoked_backup_fails_and_leaves_no_file() {
    use std::io::Write;
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), Default::default());
    gzip.write_all(&[7; 4096]).unwrap();
    let whole = gzip.finish().unwrap();
    for sent in [whole.len() / 2, whole.len()] {
        let setup = Setup::new();
        let (token, id) = setup.create(setup.ada);
        let part = axum::body::Bytes::copy_from_slice(&whole[..sent]);
        let backup = post(async move || {
            let part = futures_util::stream::iter([Ok::<_, std::io::Error>(part)]);
            let body = Body::from_stream(part.chain(futures_util::stream::pending()));
            ([("x-oodi-backup", Uuid::new_v4().to_string())], body)
        });
        let app = Router::new().route("/api/server/backup", backup);
        let url = format!("http://localhost:{}", setup.listen(app).await.port());
        setup.auth.allow(&url).unwrap();
        let out = setup.dir.join("out");
        std::fs::create_dir(&out).unwrap();
        let file = out.join("backup.tar.gz");
        let download = tokio::spawn({
            let file = file.clone();
            async move { crate::backup::cli::download(&url, &token, Some(file)).await }
        });
        // What came is in a file of another name.
        until(async || {
            let mut files = std::fs::read_dir(&out).unwrap();
            files
                .next()
                // Not the entry's own, which Windows updates only on close.
                .is_some_and(|f| f.unwrap().path().metadata().unwrap().len() == sent as u64)
        })
        .await;
        setup.team.revoke_token(setup.ada, id).unwrap();
        let done = tokio::time::timeout(AT_ONCE, download).await;
        let done = done.expect("the backup outlived its token").unwrap();
        assert!(
            done.as_ref().is_err_and(|e| e.contains("whole backup")),
            "{done:?}"
        );
        assert_ne!(crate::backup::cli::status(done), 0);
        assert_eq!(std::fs::read_dir(&out).unwrap().count(), 0);
    }
}

/// How members sign in is none of a token's business.
#[tokio::test]
async fn tokens_see_no_passkeys() {
    let setup = Setup::new();
    let (_, address, _) = setup.serve().await;
    let (token, _) = setup.create(setup.bob);
    let account = format!("http://{address}/api/team/account");
    let client = reqwest::Client::new();
    let change = client
        .post(&account)
        .header("content-type", "application/json")
        .body(r#"{"name":"Robert"}"#);
    for request in [client.get(&account), change] {
        let request = request.header("host", "localhost:5173").bearer_auth(&token);
        let reply = request.send().await.unwrap().text().await.unwrap();
        let reply: serde_json::Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["id"], setup.bob.to_string());
        assert_eq!(reply["passkeys"], serde_json::json!([]));
    }
    let enrolled = setup.team.account(setup.bob, &Default::default());
    assert_eq!(enrolled.ok().unwrap().passkeys.len(), 1);
}
