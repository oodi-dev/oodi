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
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use webauthn_rs::prelude::Uuid;

use super::users::{code_hash, Store};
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

/// A token's access since it was last let in anew. Each has its own ID, so
/// what an ended one had open stays ended when the token works again.
pub(super) struct Grant {
    id: u64,
    owner: Uuid,
}

/// Live grants, by token.
pub(super) type Grants = HashMap<Uuid, Grant>;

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
        let (owner, id) = store.members.iter().find_map(|m| {
            let token = m
                .tokens
                .iter()
                .find(|t| crate::auth::constant_time_eq(t.hash.as_bytes(), hash.as_bytes()))?;
            m.token_until(token.id, self.issuer(), now)?;
            Some((m.id, token.id))
        })?;
        let tokens = &mut store.member_mut(owner)?.tokens;
        let entry = tokens.iter_mut().find(|t| t.id == id)?;
        if entry
            .last_used
            .is_none_or(|at| now.abs_diff(at) >= USE_PRECISION)
        {
            entry.last_used = Some(now);
            if let Err(error) = self.save(&store) {
                tracing::warn!("team: saving an access token's last use: {error}");
            }
        }
        // Under the store lock, as whatever ends access calls `end_grants`.
        let mut grant = 0;
        self.grants.send_if_modified(|grants| {
            static NEXT: AtomicU64 = AtomicU64::new(1);
            grant = grants
                .entry(id)
                .or_insert_with(|| Grant {
                    id: NEXT.fetch_add(1, Ordering::Relaxed),
                    owner,
                })
                .id;
            false
        });
        Some(Principal::Token {
            token: id,
            owner,
            grant,
        })
    }

    /// Ends, for good, the grants of tokens that don't work in `store`, and
    /// wakes `grant_ended`, as when the others end may have changed. Called
    /// with each store that may take access away.
    pub(super) fn end_grants(&self, store: &Store) {
        let now = session::now();
        self.grants.send_modify(|grants| {
            grants.retain(|token, grant| {
                store
                    .member(grant.owner)
                    .is_some_and(|m| m.token_until(*token, self.issuer(), now).is_some())
            })
        });
    }

    /// How long `grant` lasts if nothing changes; `None` once it ended.
    fn grant_left(&self, token: Uuid, owner: Uuid, grant: u64) -> Option<Duration> {
        let store = self.store();
        if self.grants.borrow().get(&token)?.id != grant {
            return None;
        }
        let now = session::now();
        let until = store
            .member(owner)?
            .token_until(token, self.issuer(), now)?;
        Some(Duration::from_secs(until - now))
    }

    /// Resolves once `grant` ended, at once.
    pub(super) async fn grant_ended(&self, token: Uuid, owner: Uuid, grant: u64) {
        let mut grants = self.grants.subscribe();
        while let Some(left) = self.grant_left(token, owner, grant) {
            tokio::select! {
                _ = grants.changed() => {}
                // Capped, as the clock can be set and the machine sleep.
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
#[path = "token_tests.rs"]
mod tests;
