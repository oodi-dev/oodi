//! Personal access tokens: how a member's own machines use the CLI, REST, and
//! MCP. Only as Bearer, never relayed, as `Principal::Token`: it acts as the
//! member, but can't manage members, invites, passkeys, or tokens. The store
//! keeps only a hash. Made and revoked in Settings → Account.

use axum::{
    extract::Path,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get},
    Extension, Json, Router,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use webauthn_rs::prelude::Uuid;

use super::users::{code_hash, Member};
use super::{b64, not_a_member, session, team, Team, MAX_LABEL, RECHECK};
use crate::auth::Principal;
use crate::connect::passkeys::Refusal;

/// What every token starts with, so secret scanners can find them.
const PREFIX: &str = "oodi_pat_";
/// Tokens per member, expired ones included.
const MAX_TOKENS: usize = 20;
const DAY: u64 = 24 * 60 * 60;
const DEFAULT_DAYS: u32 = 90;
const MAX_DAYS: u32 = 365;
/// How old a saved last use may get: not every request writes the store.
const USE_PRECISION: u64 = 60;

pub fn is_personal_token(token: &str) -> bool {
    token.starts_with(PREFIX)
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PersonalToken {
    pub id: Uuid,
    /// SHA-256 of the token, base64url.
    pub hash: String,
    pub label: String,
    /// Unix seconds.
    pub created: u64,
    pub expires: u64,
    pub last_used: Option<u64>,
}

impl Member {
    /// When their token `id` expires, while it lets them in.
    fn token_until(&self, id: Uuid, now: u64) -> Option<u64> {
        let token = self.tokens.iter().find(|t| t.id == id)?;
        (self.active() && token.expires > now).then_some(token.expires)
    }

    pub(super) fn token_works(&self, id: Uuid, now: u64) -> bool {
        self.token_until(id, now).is_some()
    }
}

/// One of your personal access tokens, without the token itself.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct AccountToken {
    pub id: Uuid,
    pub label: String,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub created: u64,
    /// Unix seconds. An expired token stays listed until it's removed.
    #[cfg_attr(test, ts(type = "number"))]
    pub expires: u64,
    /// Unix seconds, to about a minute.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub last_used: Option<u64>,
}

impl From<&PersonalToken> for AccountToken {
    fn from(token: &PersonalToken) -> Self {
        Self {
            id: token.id,
            label: token.label.clone(),
            created: token.created,
            expires: token.expires,
            last_used: token.last_used,
        }
    }
}

/// A new token, which can't be shown again.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct CreatedToken {
    /// The token, for `Authorization: Bearer`.
    pub token: String,
    pub info: AccountToken,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct NewToken {
    /// What it's for, at most 64 characters.
    pub label: String,
    /// Days until it expires, from 1 to 365; 90 if left out.
    #[serde(default)]
    pub days: Option<u32>,
}

impl Team {
    pub(crate) fn create_token(
        &self,
        member: Uuid,
        request: &NewToken,
    ) -> Result<CreatedToken, Refusal> {
        let label = request.label.trim();
        if label.is_empty() || label.chars().count() > MAX_LABEL {
            return Err(Refusal(
                StatusCode::BAD_REQUEST,
                format!("Give a name of at most {MAX_LABEL} characters."),
            ));
        }
        let days = request.days.unwrap_or(DEFAULT_DAYS);
        if !(1..=MAX_DAYS).contains(&days) {
            return Err(Refusal(
                StatusCode::BAD_REQUEST,
                format!("A token lasts from 1 to {MAX_DAYS} days."),
            ));
        }
        let mut secret = [0u8; 32];
        aws_lc_rs::rand::fill(&mut secret).map_err(|_| {
            Refusal(
                StatusCode::INTERNAL_SERVER_ERROR,
                "No system randomness.".into(),
            )
        })?;
        let token = format!("{PREFIX}{}", b64().encode(secret));
        let now = session::now();
        let entry = PersonalToken {
            id: Uuid::new_v4(),
            hash: code_hash(&token),
            label: label.to_owned(),
            created: now,
            expires: now + u64::from(days) * DAY,
            last_used: None,
        };
        let info = AccountToken::from(&entry);
        self.change(None, |store| {
            let member = store.member_mut(member).ok_or_else(not_a_member)?;
            if member.tokens.len() >= MAX_TOKENS {
                return Err(Refusal(
                    StatusCode::CONFLICT,
                    format!("You have {MAX_TOKENS} access tokens, the most there can be; revoke one first."),
                ));
            }
            member.tokens.push(entry);
            Ok(())
        })?;
        tracing::info!(%member, token = %info.id, "team: access token created");
        Ok(CreatedToken { token, info })
    }

    pub(crate) fn tokens(&self, member: Uuid) -> Result<Vec<AccountToken>, Refusal> {
        let store = self.store();
        let member = store.member(member).ok_or_else(not_a_member)?;
        Ok(member.tokens.iter().map(AccountToken::from).collect())
    }

    /// Removes one of `member`'s tokens, ending what it keeps open.
    pub(crate) fn revoke_token(&self, member: Uuid, token: Uuid) -> Result<(), Refusal> {
        self.change(None, |store| {
            let tokens = &mut store.member_mut(member).ok_or_else(not_a_member)?.tokens;
            let index = tokens
                .iter()
                .position(|t| t.id == token)
                .ok_or_else(|| Refusal(StatusCode::NOT_FOUND, "No such access token.".into()))?;
            tokens.remove(index);
            Ok(())
        })?;
        tracing::info!(%member, %token, "team: access token revoked");
        Ok(())
    }

    /// What `token` acts as, while it's neither revoked nor expired and its
    /// member is active. Records its use.
    pub fn token_principal(&self, token: &str) -> Option<Principal> {
        let hash = code_hash(token);
        let now = session::now();
        let mut store = self.store();
        let (owner, entry) = store
            .members
            .iter_mut()
            .filter(|m| m.active())
            .find_map(|m| {
                let entry = m.tokens.iter_mut().find(|t| {
                    t.expires > now
                        && crate::auth::constant_time_eq(t.hash.as_bytes(), hash.as_bytes())
                })?;
                Some((m.id, entry))
            })?;
        let id = entry.id;
        if entry
            .last_used
            .is_none_or(|at| now.abs_diff(at) >= USE_PRECISION)
        {
            entry.last_used = Some(now);
            if let Err(error) = self.save(&store) {
                tracing::warn!("team: saving an access token's last use: {error}");
            }
        }
        Some(Principal::Token { token: id, owner })
    }

    /// Resolves once `token` no longer acts as `owner`: at once when the
    /// store changes or it expires.
    pub(super) async fn token_ended(&self, token: Uuid, owner: Uuid) {
        let mut changed = self.changed.subscribe();
        loop {
            let now = session::now();
            let until = self
                .store()
                .member(owner)
                .and_then(|m| m.token_until(token, now));
            let Some(until) = until else {
                return;
            };
            let left = std::time::Duration::from_secs(until - now);
            tokio::select! {
                _ = changed.changed() => {}
                // Access can also end without a change (`Store::suspend_ended`).
                () = tokio::time::sleep(left.min(RECHECK)) => {}
            }
        }
    }
}

/// The member signed in with a browser. Not any token's: one could make
/// another that outlives it.
fn browser_member(principal: Option<&Principal>) -> Result<Uuid, Refusal> {
    match principal {
        Some(Principal::Member(id)) => Ok(*id),
        _ => Err(Refusal(
            StatusCode::FORBIDDEN,
            "Access tokens are managed in a browser, in Settings → Account.".into(),
        )),
    }
}

type P = Option<Extension<Principal>>;

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/team/account/tokens",
    tag = "Team",
    operation_id = "list-access-tokens",
    security(("member" = [])),
    summary = "List your personal access tokens",
    description = "Their names, expiry, and last use, never the tokens themselves. Only from a browser you are signed in with.",
    responses(
        (status = 200, description = "Your tokens", body = Vec<AccountToken>),
        (status = 403, description = "Not a member signed in with a browser", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn list_tokens(principal: P) -> Result<Json<Vec<AccountToken>>, Refusal> {
    let team = team()?;
    Ok(Json(team.tokens(browser_member(principal.as_deref())?)?))
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/account/tokens",
    tag = "Team",
    operation_id = "create-an-access-token",
    security(("member" = [])),
    summary = "Create a personal access token",
    description = "Makes a token for using the CLI, REST API, and MCP server as yourself from another machine, as `Authorization: Bearer`. It's only in this reply. It can't manage members, invites, passkeys, or access tokens, and doesn't work over oodi connect. At most 20 per member. Only from a browser you are signed in with.",
    request_body = NewToken,
    responses(
        (status = 201, description = "The token", body = CreatedToken),
        (status = 400, description = "No name, one too long, or an expiry out of range", body = String, content_type = "text/plain"),
        (status = 403, description = "Not a member signed in with a browser", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
        (status = 409, description = "You have 20 tokens, the most there can be", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn create_token(
    principal: P,
    Json(request): Json<NewToken>,
) -> Result<Response, Refusal> {
    let team = team()?;
    let created = team.create_token(browser_member(principal.as_deref())?, &request)?;
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(created),
    )
        .into_response())
}

#[cfg_attr(test, utoipa::path(
    delete,
    path = "/api/team/account/tokens/{token_id}",
    tag = "Team",
    operation_id = "revoke-an-access-token",
    security(("member" = [])),
    summary = "Revoke a personal access token",
    description = "It stops working at once, and what it keeps open closes. Only from a browser you are signed in with.",
    params(("token_id", description = "Token ID, from the list")),
    responses(
        (status = 204, description = "Revoked"),
        (status = 403, description = "Not a member signed in with a browser", body = String, content_type = "text/plain"),
        (status = 404, description = "No such token, or team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn revoke_token(
    principal: P,
    Path(token_id): Path<Uuid>,
) -> Result<StatusCode, Refusal> {
    let team = team()?;
    team.revoke_token(browser_member(principal.as_deref())?, token_id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router {
    Router::new()
        .route(
            "/api/team/account/tokens",
            get(list_tokens).post(create_token),
        )
        .route("/api/team/account/tokens/{token_id}", delete(revoke_token))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{protect, Auth};
    use crate::team::api::MemberChange;
    use crate::team::users::Role;
    use axum::body::Body;
    use axum::extract::ws::WebSocketUpgrade;
    use axum::http::Request;
    use futures_util::StreamExt;
    use std::sync::Arc;
    use std::time::Duration;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    use tower::ServiceExt;

    /// Less than `RECHECK`: what ends within it ended at once.
    const AT_ONCE: Duration = Duration::from_secs(3);

    struct Setup {
        dir: std::path::PathBuf,
        team: Arc<Team>,
        auth: Arc<Auth>,
        ada: Uuid,
        bob: Uuid,
    }

    impl Setup {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("oodi-tokens-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let access = "a".repeat(64);
            let team = Arc::new(
                Team::new("http://localhost:5173", &dir.join("state.json"), &access).unwrap(),
            );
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
    }

    impl Drop for Setup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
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
    fn tokens_are_stored_hashed_and_bounded() {
        let setup = Setup::new();
        let team = &setup.team;
        let created = team.create_token(setup.bob, &new("  Laptop ")).unwrap();
        assert!(is_personal_token(&created.token));
        assert_eq!(created.info.label, "Laptop");
        assert_eq!(created.info.expires, created.info.created + 90 * DAY);
        let saved = std::fs::read_to_string(setup.dir.join("state.users")).unwrap();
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
                format!("Some(Token {{ token: {id}, owner: {bob} }}) Some({bob})")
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
}
