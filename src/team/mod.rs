//! Team mode (`[team] url`): each member signs in as themselves with a
//! passkey at the team's URL. The users store (`users.rs`) holds members,
//! roles, passkeys, and invites; sign-in is discoverable, so the
//! authenticator picks the credential and its user handle names the member.
//! With `[sso]`, they sign in through an identity provider too (`sso.rs`).
//!
//! Members share one Unix account: identities keep outsiders out and say who
//! did what, not walls between members. The access token no longer signs
//! browsers in (`auth::protect_team`), except to set up the first admin
//! (`bootstrap_*`) while no admin can sign in.

pub mod api;
pub mod homes;
pub mod photos;
pub mod removal;
mod run_as;
pub mod sso;
pub mod sso_checks;
#[cfg(test)]
mod sso_tests;
pub mod tokens;
pub mod users;

pub use run_as::RunAs;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use axum::{
    extract::DefaultBodyLimit,
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use webauthn_rs::prelude::*;

use crate::auth::Principal;
use crate::connect::passkeys::{escape, page_with, Refusal};
use crate::connect::session::{self, Keys};
use crate::connection::{Connection, Live};
use crate::sign_in_limit::Client;
use users::{Member, MemberPasskey, Role, SessionMethod, SignInMethod, Store};

/// The member session cookie. `__Host-`, so `Secure`: browsers accept that on
/// HTTPS and on `http://localhost`, the only team URLs allowed.
pub const MEMBER_COOKIE: &str = "__Host-oodi_member";
const CEREMONY_TTL: u64 = 2 * 60;
const BODY_LIMIT: usize = 64 * 1024;
const MAX_NAME: usize = 100;
const SETUP_CODE_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_SETUP_CODES: usize = 16;
const MAX_EMAIL: usize = 254;
const MAX_LABEL: usize = 64;
/// Passkeys per member.
const MAX_PASSKEYS: usize = 10;
/// How often what pane and personal tokens keep open rechecks them.
const RECHECK: Duration = Duration::from_secs(5);
/// How long a pane token's work may finish once its pane is gone.
const REVOKE_GRACE: Duration = Duration::from_secs(1);

static URL: OnceLock<String> = OnceLock::new();
static TEAM: OnceLock<Arc<Team>> = OnceLock::new();
#[cfg(test)]
thread_local! {
    /// A test's own team: its runtime has one thread.
    static TEST_TEAM: std::cell::Cell<Option<&'static Arc<Team>>> =
        const { std::cell::Cell::new(None) };
}

/// Turns team mode on for this process, from `[team] url` at startup.
pub fn set_url(url: &str) {
    let _ = URL.set(url.to_owned());
}

/// The team's URL (an origin) in team mode.
pub fn url() -> Option<&'static str> {
    URL.get().map(String::as_str)
}

pub fn get() -> Option<&'static Arc<Team>> {
    #[cfg(test)]
    if let Some(team) = TEST_TEAM.get() {
        return Some(team);
    }
    TEAM.get()
}

tokio::task_local! {
    /// The member a request or command acts as, who owns the panes it makes.
    static ACTOR: Option<Uuid>;
}

/// Runs `work` as `owner`: panes it creates are theirs (`actor`).
pub async fn acting<F: std::future::Future>(owner: Option<Uuid>, work: F) -> F::Output {
    // Boxed: wrapped around whole sockets, which would overflow the stack.
    ACTOR.scope(owner, Box::pin(work)).await
}

/// Refuses work for a member removed meanwhile, as removal hands over only
/// what's already there. Call under the manager's lock, as removal holds it.
pub fn check_owner(owner: Option<Uuid>) -> Result<(), String> {
    match get() {
        Some(team) => team.check_owner(owner),
        None => Ok(()),
    }
}

/// The member the current request or command acts as, if any; none for the
/// access token, guests, and oodi's own work (startup, the task runner).
pub fn actor() -> Option<Uuid> {
    ACTOR.try_with(|owner| *owner).ok().flatten()
}

/// Runs `work` until it ends or, for a pane token, its pane closes or its
/// owner is disabled or suspended, or a personal token ends; `None` then. For
/// what outlives its request's check: WebSockets, MCP tools, and streamed or
/// long-polled replies. It drops `work`, so cleanup goes after it.
pub async fn while_valid<F: std::future::Future>(
    principal: Option<Principal>,
    work: F,
) -> Option<F::Output> {
    match get() {
        Some(team) => team.while_valid(principal, Box::pin(work)).await,
        None => Some(work.await),
    }
}

/// The token a shell of `pane` gets in place of the access token: in team
/// mode, a pane token for an owned pane. Unowned panes keep the access token.
pub fn shell_token_for(pane: Uuid, owner: Option<Uuid>) -> Option<String> {
    owner?;
    get().map(|team| team.keys.pane_token(pane))
}

/// Loads the users store and sign-in keys; team mode needs a state file.
pub fn init(
    saved: Option<&crate::saved_state::Loaded>,
    state_file: Option<&Path>,
    token: &str,
    sso: Option<crate::config::SsoConfig>,
) -> Result<Option<Arc<Team>>, String> {
    let Some(url) = url() else {
        return Ok(None);
    };
    let state_file = state_file.ok_or("team mode needs a state directory for its users store")?;
    let mut team = Team::open(
        url,
        state_file,
        token,
        saved.ok_or("missing team database")?.database()?,
    )?;
    let provider = sso
        .map(|sso| sso::Provider::new(sso, team.origin()))
        .transpose()?;
    team.use_sso(provider)?;
    let team = Arc::new(team);
    let _ = TEAM.set(team.clone());
    Ok(Some(team))
}

pub struct Team {
    /// The team URL's origin, which passkeys and sign-in pages are bound to.
    origin: String,
    host: String,
    webauthn: Webauthn,
    token: String,
    db: Arc<Mutex<crate::database::Database>>,
    /// Where members' photos are.
    photos: PathBuf,
    /// Each member's latest sign-in with a photo to fetch.
    photo_turns: Mutex<HashMap<Uuid, u64>>,
    /// Written under this lock, so concurrent sign-ins can't roll a counter back.
    store: Mutex<Store>,
    keys: Keys,
    /// The identity provider members sign in through (`[sso]`).
    sso: Option<sso::Provider>,
    /// Ceremonies already finished, until they expire.
    used: Mutex<HashMap<String, u64>>,
    /// Unauthenticated ceremony starts, per client.
    starts: crate::sign_in_limit::StartLimit,
    /// Single-use setup codes (`oodi team-setup`), which stand in for the
    /// token where it can't be used: at a relayed team URL.
    setup_codes: Mutex<Vec<(String, Instant)>>,
    /// Members the provider gave no answer about, and why.
    check_failures: Mutex<HashMap<Uuid, sso_checks::Failed>>,
    /// Connections members opened, to cut once what signed them in ends.
    /// Weak, so finished connections drop out.
    connections: Mutex<HashMap<usize, (Holder, std::sync::Weak<Live>)>>,
    /// What personal tokens have open ends with their grant (`tokens`).
    grants: tokio::sync::watch::Sender<tokens::Grants>,
    /// Runs between a request's sign-in check and its registration.
    #[cfg(test)]
    between: Mutex<Option<Box<dyn Fn() + Send>>>,
    /// Runs once after `members_message` reads the directory.
    #[cfg(test)]
    after_snapshot: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    /// Sessions, to find a pane token's pane and owner.
    state: OnceLock<crate::AppState>,
    /// Control sockets' broadcast, for `ServerMessage::Members`.
    events: OnceLock<tokio::sync::broadcast::Sender<String>>,
    /// The members when tabs were last told of a change.
    announced: Mutex<Vec<Announced>>,
}

/// What tabs learn has changed about a member: the directory's fields, and
/// what `GET /api/team/me` adds.
type Announced = (MemberName, Option<String>, Role);

/// A member's id, display name, and photo: what every tab gets, to name pane
/// owners and draw avatars.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct MemberName {
    pub id: Uuid,
    pub name: String,
    /// The version of their photo, at `/api/team/members/{id}/avatar`; `null`
    /// without one.
    pub photo: Option<String>,
}

impl From<&Member> for MemberName {
    fn from(member: &Member) -> Self {
        Self {
            id: member.id,
            name: member.name.clone(),
            photo: member.photo.clone(),
        }
    }
}

/// Who a tracked connection acts for.
#[derive(Clone, Copy)]
struct Holder {
    member: Uuid,
    /// The member session it signed in with; `None` for credentials that
    /// last as long as the member (pane tokens).
    session: Option<[u8; 16]>,
}

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
}

/// What sealed ceremony state is for.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Purpose {
    SignIn,
    Bootstrap,
    Join,
    AddPasskey,
    Sso,
    Link,
}

/// What a passkey sign-in leads to.
enum PasskeySignIn {
    SignedIn {
        member: Uuid,
        cookie: String,
    },
    /// With SSO, for anyone but an admin: the sealed step to link their
    /// account at the provider (`sso::Link`).
    Link(String),
}

/// Sign-in state the browser hands back, sealed (`Keys::seal`).
#[derive(Serialize, Deserialize)]
struct SignIn {
    id: String,
    expires: u64,
    state: DiscoverableAuthentication,
}

/// A new member's enrollment (the first admin's, or an invited member's),
/// sealed likewise.
#[derive(Serialize, Deserialize)]
struct Enrollment {
    id: String,
    expires: u64,
    member: Uuid,
    name: String,
    email: Option<String>,
    /// The setup code it started with, spent when it finishes.
    setup: Option<String>,
    /// The invite's code hash, spent when it finishes.
    #[serde(default)]
    invite: Option<String>,
    state: PasskeyRegistration,
}

/// Another passkey for a signed-in member, sealed likewise.
#[derive(Serialize, Deserialize)]
struct NewPasskey {
    id: String,
    expires: u64,
    member: Uuid,
    state: PasskeyRegistration,
}

/// Who a request is from, for `GET /api/team/me`.
#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct TeamMe {
    /// `null` for the access token.
    #[cfg_attr(test, ts(type = "string | null"))]
    pub id: Option<Uuid>,
    pub name: String,
    pub email: Option<String>,
    pub role: Role,
    /// The identity provider members sign in through, if any.
    pub sso: Option<String>,
}

impl Team {
    #[cfg(test)]
    pub(crate) fn new(url: &str, state_file: &Path, token: &str) -> Result<Self, String> {
        let dir = state_file.parent().unwrap();
        let loaded = crate::saved_state::Files::read(dir)?.load(dir, true)?;
        Self::open(url, state_file, token, loaded.database()?)
    }

    fn open(
        url: &str,
        state_file: &Path,
        token: &str,
        db: Arc<Mutex<crate::database::Database>>,
    ) -> Result<Self, String> {
        let origin = Url::parse(url).map_err(|e| e.to_string())?;
        let host = origin
            .host_str()
            .ok_or("[team] url has no host")?
            .to_owned();
        let webauthn = WebauthnBuilder::new(&host, &origin)
            .and_then(|builder| builder.rp_name("oodi").build())
            .map_err(|e| format!("passkeys for {host}: {e}"))?;
        let existing = db.lock().unwrap().members();
        let changed = existing.as_ref().is_none_or(|s| s.rp_id != host);
        let mut store = existing.unwrap_or_else(|| Store::empty(&host));
        store.bind(&host);
        if changed {
            crate::saved_state::save_members(&db, &store)?;
        }
        let photos = photos::dir(state_file);
        photos::prune(&photos, &store);
        let announced = Mutex::new(Self::announced_of(&store));
        let mut salt = [0u8; 16];
        aws_lc_rs::rand::fill(&mut salt).map_err(|_| "no system randomness".to_owned())?;
        // Its own label, so no connect session or ceremony is valid here.
        let keys = Keys::load(state_file, &format!("team:{host}"), salt)?;
        Ok(Self {
            origin: origin.origin().ascii_serialization(),
            host,
            webauthn,
            token: token.to_owned(),
            db,
            photos,
            photo_turns: Mutex::default(),
            store: Mutex::new(store),
            keys,
            sso: None,
            used: Mutex::default(),
            starts: Default::default(),
            setup_codes: Mutex::default(),
            check_failures: Mutex::default(),
            connections: Mutex::default(),
            grants: Default::default(),
            #[cfg(test)]
            between: Mutex::default(),
            #[cfg(test)]
            after_snapshot: Mutex::default(),
            state: OnceLock::new(),
            events: OnceLock::new(),
            announced,
        })
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// The store, locked, with access that ended by now taken away
    /// (`Store::suspend_ended`): whatever asks who may do what goes through
    /// here. Connections are left to `cut_expired`, as this request may be on
    /// one, such as a new sign-in's.
    fn store(&self) -> MutexGuard<'_, Store> {
        let mut store = self.store.lock().unwrap();
        self.suspend_ended(&mut store, session::now());
        store
    }

    /// The session ID a request's cookie signs. Member cookies sign a
    /// session ID where connect's sign a credential digest.
    fn session_id(&self, headers: &HeaderMap) -> Option<[u8; 16]> {
        let cookie = session::cookie_from(headers, MEMBER_COOKIE)?;
        Some(self.keys.verify(cookie, session::now())?.credential)
    }

    /// The enabled member whose live session a request's cookie names.
    pub fn session(&self, headers: &HeaderMap) -> Option<Uuid> {
        self.signed_in(headers).map(|(member, _)| member)
    }

    /// `session`, with the session's ID.
    fn signed_in(&self, headers: &HeaderMap) -> Option<(Uuid, [u8; 16])> {
        let id = self.session_id(headers)?;
        let store = self.store();
        store.signed_in(&id, session::now()).map(|m| (m.id, id))
    }

    /// Resolves a request's member session, registering the connection it
    /// came on, so ending the session cuts it with any terminal it opened.
    pub fn sign_in_request(
        &self,
        headers: &HeaderMap,
        connection: Option<&Connection>,
    ) -> Option<Uuid> {
        let session = self.session_id(headers)?;
        // Checked and registered under the store lock, which revocations
        // hold while they cut: none can fall between the two.
        let store = self.store();
        let member = store.signed_in(&session, session::now())?.id;
        #[cfg(test)]
        if let Some(between) = self.between.lock().unwrap().as_ref() {
            between();
        }
        if let Some(connection) = connection {
            self.track(member, Some(session), connection);
        }
        Some(member)
    }

    /// Registers a connection acting for `member`: cut once the member is
    /// disabled, suspended, or removed, or `session` (if any) ends. The latest
    /// request on a connection decides, as proxies reuse them. Callers that
    /// checked the store hold its lock (lock order: store, then connections).
    pub fn track(&self, member: Uuid, session: Option<[u8; 16]>, connection: &Connection) {
        let mut connections = self.connections.lock().unwrap();
        connections.retain(|_, (_, live)| live.strong_count() > 0);
        connections.insert(
            connection.key(),
            (Holder { member, session }, Arc::downgrade(&connection.0)),
        );
    }

    /// Cuts tracked connections whose member or session `store` no longer
    /// signs in, but `keep`: the connection asking, which carries only its
    /// own reply (HTTP/1.1 runs one request at a time). It closes once that
    /// reply is sent (`Connection::close_after_reply`). What personal tokens
    /// keep open ends too (`end_grants`).
    fn cut_ended(&self, store: &Store, keep: Option<&Connection>) -> usize {
        self.end_grants(store);
        let now = session::now();
        let keep = keep.map(Connection::key);
        let mut connections = self.connections.lock().unwrap();
        let mut cut = 0;
        connections.retain(|key, (holder, live)| {
            let Some(live) = live.upgrade() else {
                return false;
            };
            let valid = match &holder.session {
                Some(id) => store
                    .signed_in(id, now)
                    .is_some_and(|m| m.id == holder.member),
                None => store.member(holder.member).is_some_and(Member::active),
            };
            if valid {
                return true;
            }
            if Some(*key) == keep {
                live.close_after_reply();
            } else {
                live.cut();
                cut += 1;
            }
            false
        });
        if cut > 0 {
            tracing::info!("team: closed {cut} connection(s) of ended sessions");
        }
        cut
    }

    /// Cuts connections whose sessions expired; run periodically.
    fn cut_expired(&self) {
        let store = self.store();
        self.cut_ended(&store, None);
    }

    /// Changes the store through `change`, all or nothing: it's saved, or
    /// left as it was. Refused if it would leave no enabled admin who can
    /// sign in (`keeps_admin`). Then cuts connections whose sessions it
    /// ended, but `keep`.
    fn change<T>(
        &self,
        keep: Option<&Connection>,
        change: impl FnOnce(&mut Store) -> Result<T, Refusal>,
    ) -> Result<T, Refusal> {
        let mut store = self.store();
        let mut next = store.clone();
        let value = change(&mut next)?;
        self.prepare_change(&store, &mut next)?;
        self.save(&next)
            .map_err(|error| Refusal(StatusCode::INTERNAL_SERVER_ERROR, error))?;
        *store = next;
        self.cut_ended(&store, keep);
        Ok(value)
    }

    fn prepare_change(&self, store: &Store, next: &mut Store) -> Result<(), Refusal> {
        next.drop_orphaned_invites();
        if let Some(issuer) = self.issuer() {
            next.settle_sso(issuer);
        }
        self.keeps_admin(store, next)?;
        // After that check, or an admin couldn't sign out everywhere.
        next.suspend_ended(self.issuer(), session::now());
        Ok(())
    }

    /// Refuses a change that leaves no enabled admin with a passkey, or
    /// none who can sign in at all, if there was one before.
    fn keeps_admin(&self, before: &Store, after: &Store) -> Result<(), Refusal> {
        let issuer = self.issuer();
        let refuse = |message: &str| Err(Refusal(StatusCode::CONFLICT, message.into()));
        if before.has_admin() && !after.has_admin() {
            return refuse("At least one enabled admin with a passkey must remain.");
        }
        if before.has_any_admin(issuer) && !after.has_any_admin(issuer) {
            return refuse("At least one enabled admin must remain.");
        }
        Ok(())
    }

    /// Ends the request's session, if it has one; other browsers stay
    /// signed in.
    fn sign_out(&self, headers: &HeaderMap, keep: Option<&Connection>) -> Result<(), Refusal> {
        let Some(id) = self.session_id(headers) else {
            return Ok(());
        };
        let mut store = self.store();
        let mut next = store.clone();
        if next.end_session(&id) {
            next.suspend_ended(self.issuer(), session::now());
            // Unsaved, it would come back after a restart: keep it, and fail.
            self.save(&next)
                .map_err(|error| Refusal(StatusCode::INTERNAL_SERVER_ERROR, error))?;
            *store = next;
            self.cut_ended(&store, keep);
        }
        Ok(())
    }

    /// `new_session` for a passkey sign-in, by credential ID.
    fn new_passkey_session(
        &self,
        store: &mut Store,
        member: Uuid,
        passkey: &str,
        now: u64,
    ) -> Result<String, Refusal> {
        let method = SessionMethod::Passkey(passkey.to_owned());
        let lifetime = session::SESSION_LIFETIME.as_secs();
        self.new_session(store, member, method, now, lifetime)
    }

    /// Saves the staged store with its new session. Discard it on failure.
    fn new_session(
        &self,
        store: &mut Store,
        member: Uuid,
        method: SessionMethod,
        now: u64,
        lifetime: u64,
    ) -> Result<String, Refusal> {
        let id = store
            .start_session(member, method, now, lifetime)
            .ok_or_else(|| {
                Refusal(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Couldn't start a session.".into(),
                )
            })?;
        self.save(store)
            .map_err(|error| Refusal(StatusCode::INTERNAL_SERVER_ERROR, error))?;
        Ok(self.keys.sign(id, now))
    }

    /// `check_owner` for this team.
    pub fn check_owner(&self, owner: Option<Uuid>) -> Result<(), String> {
        match owner {
            Some(id) if self.store().member(id).is_none() => {
                Err("Its owner was removed from the team".into())
            }
            _ => Ok(()),
        }
    }

    /// A member's home, and what its Git identity is made from.
    pub fn home_profile(&self, member: Uuid) -> Option<(PathBuf, homes::Profile)> {
        let store = self.store();
        let member = store.member(member)?;
        Some((
            homes::home_of(&member.handle)?,
            homes::Profile {
                name: member.name.clone(),
                email: member.email.clone(),
            },
        ))
    }

    /// The home new work for `member` runs in: an error for a member who is
    /// gone, disabled, suspended, or has no valid handle, so it never runs as
    /// the server.
    pub fn work_home(&self, member: Uuid) -> Result<(PathBuf, homes::Profile), String> {
        let store = self.store();
        let member = store.member(member).ok_or("that member no longer exists")?;
        if member.disabled {
            return Err(format!("{} is disabled", member.name));
        }
        if member.suspended {
            return Err(format!(
                "{} is suspended until they sign in through the identity provider again",
                member.name
            ));
        }
        let home = homes::home_of(&member.handle)
            .ok_or_else(|| format!("{} has no valid home", member.name))?;
        Ok((
            home,
            homes::Profile {
                name: member.name.clone(),
                email: member.email.clone(),
            },
        ))
    }

    /// Lets pane tokens find their panes, and member name changes reach tabs.
    pub fn set_state(
        &self,
        state: crate::AppState,
        events: tokio::sync::broadcast::Sender<String>,
    ) {
        let _ = self.state.set(state);
        let _ = self.events.set(events);
    }

    /// Every member, as tabs know them.
    pub fn directory(&self) -> Vec<MemberName> {
        Self::directory_of(&self.store())
    }

    fn directory_of(store: &Store) -> Vec<MemberName> {
        store.members.iter().map(MemberName::from).collect()
    }

    fn announced_of(store: &Store) -> Vec<Announced> {
        Self::directory_of(store)
            .into_iter()
            .zip(&store.members)
            .map(|(name, m)| (name, m.email.clone(), m.role))
            .collect()
    }

    /// `ServerMessage::Members` with the directory, for a socket that
    /// connects. Read-only: `announced` changes only under the store lock,
    /// in `save`, so a snapshot can't roll it back.
    pub fn members_message(&self) -> String {
        let members = self.directory();
        #[cfg(test)]
        if let Some(hook) = self.after_snapshot.lock().unwrap().take() {
            hook();
        }
        serde_json::to_string(&crate::ws::control::ServerMessage::Members { members }).unwrap()
    }

    /// Broadcasts the directory once a name, photo, email, or role differs
    /// from what tabs were told, and returns whether one did. The message
    /// holds no emails or roles; on it, each tab asks `/api/team/me` about its
    /// own member. Runs under the store lock, so broadcasts follow the
    /// store's order.
    fn announce(&self, store: &Store) -> bool {
        let current = Self::announced_of(store);
        let mut announced = self.announced.lock().unwrap();
        if *announced == current {
            return false;
        }
        *announced = current;
        if let Some(events) = self.events.get() {
            let members = Self::directory_of(store);
            let message = crate::ws::control::ServerMessage::Members { members };
            let _ = events.send(serde_json::to_string(&message).unwrap());
        }
        true
    }

    /// What a pane token acts as: its pane's owner, while the pane exists
    /// and its owner is an active member.
    pub async fn pane_principal(&self, token: &str) -> Option<Principal> {
        let pane = self.keys.verify_pane_token(token)?;
        let owner = self.state.get()?.read().await.find_pane(pane)?.owner?;
        self.pane_holds(pane, owner)
            .await
            .then_some(Principal::Pane { pane, owner })
    }

    /// `while_valid` for this team.
    pub async fn while_valid<F: std::future::Future>(
        &self,
        principal: Option<Principal>,
        work: F,
    ) -> Option<F::Output> {
        let mut work = Box::pin(work);
        if let Some(Principal::Token {
            token,
            owner,
            grant,
        }) = principal
        {
            return tokio::select! {
                // First, so nothing runs on once it ended.
                biased;
                () = self.grant_ended(token, owner, grant) => None,
                output = work => Some(output),
            };
        }
        let watch = async {
            match principal {
                Some(Principal::Pane { pane, owner }) => self.pane_revoked(pane, owner).await,
                _ => std::future::pending().await,
            }
        };
        tokio::select! {
            // Work that's done wins, as when it closed its own pane.
            biased;
            output = &mut work => return Some(output),
            () = watch => {}
        }
        // A moment to finish what it was doing when its pane closed.
        tokio::time::timeout(REVOKE_GRACE, work).await.ok()
    }

    /// Whether `pane` exists and is still `owner`'s, an active member.
    async fn pane_holds(&self, pane: Uuid, owner: Uuid) -> bool {
        let Some(state) = self.state.get() else {
            return false;
        };
        let owned = state
            .read()
            .await
            .find_pane(pane)
            .is_some_and(|p| p.owner == Some(owner));
        owned && self.enabled(owner)
    }

    pub(crate) fn enabled(&self, owner: Uuid) -> bool {
        self.store().member(owner).is_some_and(Member::active)
    }

    /// Resolves once a pane token for `pane` no longer acts as `owner`:
    /// checked on each state broadcast (panes closing) and every few
    /// seconds (members disabled or suspended).
    pub(crate) async fn pane_revoked(&self, pane: Uuid, owner: Uuid) {
        let Some(state) = self.state.get() else {
            return;
        };
        let mut events = state.read().await.events().subscribe();
        let mut tick = tokio::time::interval(RECHECK);
        loop {
            if !self.pane_holds(pane, owner).await {
                return;
            }
            tokio::select! {
                event = events.recv() => {
                    if matches!(event, Err(tokio::sync::broadcast::error::RecvError::Closed)) {
                        return;
                    }
                }
                _ = tick.tick() => {}
            }
        }
    }

    /// Whether `principal` may administer the server.
    pub fn is_admin(&self, principal: &Principal) -> bool {
        Self::is_admin_in(&self.store(), principal)
    }

    fn is_admin_in(store: &Store, principal: &Principal) -> bool {
        match principal {
            Principal::Admin => true,
            Principal::Member(id) | Principal::Pane { owner: id, .. } => store
                .member(*id)
                .is_some_and(|m| m.role == Role::Admin && m.active()),
            Principal::Token { token, owner, .. } => store.member(*owner).is_some_and(|m| {
                m.role == Role::Admin && m.token_until(*token, None, session::now()).is_some()
            }),
            Principal::Guest(_) => false,
        }
    }

    fn me(&self, principal: &Principal) -> Option<TeamMe> {
        match principal {
            Principal::Admin => Some(TeamMe {
                id: None,
                name: "Access token".into(),
                email: None,
                role: Role::Admin,
                sso: self.provider_name(),
            }),
            Principal::Member(id)
            | Principal::Pane { owner: id, .. }
            | Principal::Token { owner: id, .. } => {
                let store = self.store();
                let member = store.member(*id)?;
                Some(TeamMe {
                    id: Some(member.id),
                    name: member.name.clone(),
                    email: member.email.clone(),
                    role: member.role,
                    sso: self.provider_name(),
                })
            }
            Principal::Guest(_) => None,
        }
    }

    pub fn needs_bootstrap(&self) -> bool {
        self.store().needs_bootstrap()
    }

    pub(crate) fn database(&self) -> &Mutex<crate::database::Database> {
        &self.db
    }

    /// Saves `store`, which is about to become the store, and tells tabs
    /// when what they know of the members changed. Photos no member has any
    /// more are deleted.
    fn save(&self, store: &Store) -> Result<(), String> {
        crate::saved_state::save_members(&self.db, store)?;
        self.saved(store);
        Ok(())
    }

    fn saved(&self, store: &Store) {
        if self.announce(store) {
            photos::prune(&self.photos, store);
        }
    }

    /// `unchanged_for_admin` for what waited for the manager's lock: a pane's
    /// principal must also still be its pane's.
    pub(crate) fn still_admin<R>(
        &self,
        mgr: &crate::session::manager::SessionManager,
        principal: Option<&Principal>,
        f: impl FnOnce() -> R,
    ) -> Option<R> {
        if let Some(Principal::Pane { pane, owner }) = principal {
            mgr.find_pane(*pane)
                .filter(|pane| pane.owner == Some(*owner))?;
        }
        self.unchanged_for_admin(principal, f)
    }

    /// Runs `f` if `principal` is an admin, while neither the users store,
    /// their role in it, nor the photos change.
    pub(crate) fn unchanged_for_admin<R>(
        &self,
        principal: Option<&Principal>,
        f: impl FnOnce() -> R,
    ) -> Option<R> {
        let store = self.store();
        Self::is_admin_in(&store, principal?).then(f)
    }

    /// Bounds unauthenticated ceremony starts.
    fn admit(&self, client: Client) -> Result<(), Refusal> {
        if self.starts.admit(client) {
            Ok(())
        } else {
            Err(Refusal::too_many())
        }
    }

    /// Marks a sealed ceremony finished; false if it already was.
    fn spend(&self, id: String, expires: u64) -> bool {
        let now = session::now();
        let mut used = self.used.lock().unwrap();
        used.retain(|_, expires| *expires > now);
        used.insert(id, expires).is_none()
    }

    /// Seals ceremony state for the browser to hand back, bound to its
    /// purpose, so one ceremony's state can't finish another.
    fn seal_for<T: Serialize>(&self, purpose: Purpose, state: &T) -> String {
        self.keys.seal(
            &serde_json::to_vec(&serde_json::json!({ "purpose": purpose, "state": state }))
                .unwrap(),
        )
    }

    /// Opens state `seal_for` sealed for `purpose`; `None` for another's.
    fn open_for<T: for<'de> Deserialize<'de>>(&self, purpose: Purpose, sealed: &str) -> Option<T> {
        #[derive(Deserialize)]
        struct Sealed {
            purpose: Purpose,
            state: serde_json::Value,
        }
        let sealed: Sealed = self
            .keys
            .open(sealed)
            .and_then(|plain| serde_json::from_slice(&plain).ok())?;
        (sealed.purpose == purpose)
            .then(|| serde_json::from_value(sealed.state).ok())
            .flatten()
    }

    fn login_start(&self, client: Client) -> Result<(String, serde_json::Value), Refusal> {
        self.admit(client)?;
        let (options, state) = self
            .webauthn
            .start_discoverable_authentication()
            .map_err(Refusal::from)?;
        let sealed = self.seal_for(
            Purpose::SignIn,
            &SignIn {
                id: session::random_id(),
                expires: session::now() + CEREMONY_TTL,
                state,
            },
        );
        // webauthn-rs asks for conditional mediation (autofill); the page
        // asks from a button instead.
        let mut options = serde_json::to_value(options).unwrap();
        if let Some(options) = options.as_object_mut() {
            options.remove("mediation");
        }
        Ok((sealed, options))
    }

    /// Signs a member in with their passkey. With SSO, only an admin: it
    /// leads others to linking their account at the provider.
    fn login_finish(
        &self,
        sealed: &str,
        credential: &PublicKeyCredential,
    ) -> Result<PasskeySignIn, Refusal> {
        let expired = || Refusal::unauthorized("This sign-in expired. Try again.");
        let ceremony: SignIn = self.open_for(Purpose::SignIn, sealed).ok_or_else(expired)?;
        if ceremony.expires <= session::now() {
            return Err(expired());
        }
        let (member, credential_id) = self
            .webauthn
            .identify_discoverable_authentication(credential)
            .map_err(Refusal::from)?;
        let attempt = || {
            let credential_id = b64().encode(credential_id);
            let passkey = {
                let store = self.store();
                let member = store.member(member).ok_or_else(unknown_passkey)?;
                if member.disabled {
                    return Err(Refusal(
                        StatusCode::FORBIDDEN,
                        "This member is disabled. Ask an admin.".into(),
                    ));
                }
                if member.suspended {
                    return Err(self.suspended());
                }
                let passkey = member
                    .passkeys()
                    .find(|p| p.id == credential_id)
                    .ok_or_else(unknown_passkey)?;
                passkey.passkey.clone()
            };
            let result = self
                .webauthn
                .finish_discoverable_authentication_v2(credential, ceremony.state, &passkey)
                .map_err(Refusal::from)?;
            if !self.spend(ceremony.id, ceremony.expires) {
                return Err(expired());
            }
            self.record_passkey_sign_in(member, &credential_id, |passkey| {
                passkey.update_credential(&result);
            })
        };
        attempt().inspect_err(|_| self.failed_sign_in(member, "passkey"))
    }

    fn failed_sign_in(&self, id: Uuid, method: &'static str) {
        if let Err(e) = self.db.lock().unwrap().failed_sign_in(id, method) {
            tracing::warn!("cannot record failed sign-in: {e}");
        }
    }

    fn record_passkey_sign_in(
        &self,
        member: Uuid,
        credential_id: &str,
        update: impl FnOnce(&mut Passkey),
    ) -> Result<PasskeySignIn, Refusal> {
        let now = session::now();
        let mut store = self.store();
        let mut next = store.clone();
        let entry = next
            .member_mut(member)
            .filter(|m| m.active())
            .ok_or_else(unknown_passkey)?;
        let links = self.sso.is_some() && entry.role != Role::Admin;
        if !links {
            entry.last_sign_in = Some(now);
        }
        let passkey = entry
            .passkeys_mut()
            .find(|p| p.id == credential_id)
            .ok_or_else(unknown_passkey)?;
        update(&mut passkey.passkey);
        passkey.last_used = Some(now);
        if links {
            self.save(&next)
                .map_err(|error| Refusal(StatusCode::INTERNAL_SERVER_ERROR, error))?;
            *store = next;
            let link = sso::Link::by_passkey(member, credential_id);
            return Ok(PasskeySignIn::Link(self.seal_for(Purpose::Link, &link)));
        }
        let cookie = self.new_passkey_session(&mut next, member, credential_id, now)?;
        *store = next;
        drop(store);
        tracing::info!(%member, "team: signed in");
        Ok(PasskeySignIn::SignedIn { member, cookie })
    }

    /// A setup link for the first admin, to open at the team URL. Only the
    /// token (locally) gets one, and only while no admin can sign in.
    pub fn issue_setup_link(&self) -> Result<String, Refusal> {
        if !self.needs_bootstrap() {
            return Err(already_set_up());
        }
        let code = session::random_id();
        let mut codes = self.setup_codes.lock().unwrap();
        codes.retain(|(_, issued)| issued.elapsed() < SETUP_CODE_TTL);
        if codes.len() >= MAX_SETUP_CODES {
            codes.remove(0);
        }
        codes.push((code.clone(), Instant::now()));
        Ok(format!("{}/connect/login#setup={code}", self.origin))
    }

    /// Whether `code` is a pending setup code; spent if `redeem`.
    fn setup_code(&self, code: &str, redeem: bool) -> bool {
        let mut codes = self.setup_codes.lock().unwrap();
        codes.retain(|(_, issued)| issued.elapsed() < SETUP_CODE_TTL);
        let Some(index) = codes.iter().position(|(valid, _)| {
            crate::auth::constant_time_eq(valid.as_bytes(), code.as_bytes())
        }) else {
            return false;
        };
        if redeem {
            codes.swap_remove(index);
        }
        true
    }

    /// Starts the first admin's enrollment, for the token or a setup code.
    /// The code is checked here and spent when enrollment finishes, so a
    /// failed attempt can start again.
    fn bootstrap_start(
        &self,
        request: BootstrapStart,
        relayed: bool,
        client: Client,
    ) -> Result<(String, serde_json::Value), Refusal> {
        self.admit(client)?;
        match (&request.setup, request.token.is_empty()) {
            (Some(code), _) => {
                if !self.setup_code(code, false) {
                    return Err(Refusal::unauthorized(
                        "This setup link was used or has expired. Run `oodi team-setup` for a new one.",
                    ));
                }
            }
            // With SSO, the sign-in page has no setup form but a link's.
            (None, _) if self.sso.is_some() => {
                return Err(Refusal(
                    StatusCode::FORBIDDEN,
                    "Use a setup link: run `oodi team-setup` on the server.".into(),
                ))
            }
            // The token never works over a relay.
            (None, _) if relayed => {
                return Err(Refusal(
                    StatusCode::FORBIDDEN,
                    "Use a setup link here: run `oodi team-setup` on the server.".into(),
                ))
            }
            (None, _) => {
                if !crate::auth::constant_time_eq(request.token.as_bytes(), self.token.as_bytes()) {
                    return Err(Refusal::unauthorized("The access token is incorrect."));
                }
            }
        }
        if !self.needs_bootstrap() {
            return Err(already_set_up());
        }
        let (name, email) = profile(&request.name, &request.email, false)?;
        let member = Uuid::new_v4();
        let (options, state) = self
            .webauthn
            .start_passkey_registration(member, email.as_deref().unwrap_or(&name), &name, None)
            .map_err(Refusal::from)?;
        let sealed = self.seal_for(
            Purpose::Bootstrap,
            &Enrollment {
                id: session::random_id(),
                expires: session::now() + CEREMONY_TTL,
                member,
                name,
                email,
                setup: request.setup,
                invite: None,
                state,
            },
        );
        Ok((sealed, discoverable(options)))
    }

    fn bootstrap_finish(
        &self,
        sealed: &str,
        credential: &RegisterPublicKeyCredential,
        label: String,
    ) -> Result<(Uuid, String), Refusal> {
        let expired = || Refusal::unauthorized("This enrollment expired. Try again.");
        let enrollment: Enrollment = self
            .open_for(Purpose::Bootstrap, sealed)
            .ok_or_else(expired)?;
        if enrollment.expires <= session::now() {
            return Err(expired());
        }
        let passkey = self
            .webauthn
            .finish_passkey_registration(credential, &enrollment.state)
            .map_err(Refusal::from)?;
        if !self.spend(enrollment.id, enrollment.expires) {
            return Err(expired());
        }
        if enrollment
            .setup
            .as_ref()
            .is_some_and(|code| !self.setup_code(code, true))
        {
            return Err(Refusal::unauthorized(
                "This setup link was used or has expired. Run `oodi team-setup` for a new one.",
            ));
        }
        let id = b64().encode(passkey.cred_id());
        let now = session::now();
        let cookie = {
            let mut store = self.store();
            // Another browser may have finished first.
            if !store.needs_bootstrap() {
                return Err(already_set_up());
            }
            if store.enrolled(&id) {
                return Err(Refusal::unauthorized("This passkey is already enrolled."));
            }
            let mut next = store.clone();
            next.add(Member {
                handle: String::new(),
                id: enrollment.member,
                name: enrollment.name.clone(),
                email: enrollment.email,
                role: Role::Admin,
                created: now,
                invited_by: None,
                last_sign_in: Some(now),
                photo: None,
                disabled: false,
                suspended: false,
                sign_in: vec![SignInMethod::Passkey(MemberPasskey {
                    id: id.clone(),
                    label,
                    created: now,
                    last_used: Some(now),
                    passkey: passkey.clone(),
                })],
                sessions: Vec::new(),
                tokens: Vec::new(),
            });
            let cookie = self.new_passkey_session(&mut next, enrollment.member, &id, now)?;
            *store = next;
            cookie
        };
        tracing::info!(name = enrollment.name, "team: first admin enrolled");
        Ok((enrollment.member, cookie))
    }

    /// Starts an invited member's enrollment. The invite is checked here and
    /// spent when enrollment finishes, so a dismissed prompt can retry.
    fn join_start(
        &self,
        request: JoinStart,
        client: Client,
    ) -> Result<(String, serde_json::Value), Refusal> {
        self.admit(client)?;
        self.takes_invites()?;
        // The join page sends a blank profile first. Check the invite before profile validation.
        let invite = self
            .store()
            .pending_invite(&request.code, session::now())
            .map(|invite| invite.code_hash.clone())
            .ok_or_else(invite_gone)?;
        let (name, email) = profile(&request.name, &request.email, true)?;
        let member = Uuid::new_v4();
        let (options, state) = self
            .webauthn
            .start_passkey_registration(member, email.as_deref().unwrap_or(&name), &name, None)
            .map_err(Refusal::from)?;
        let sealed = self.seal_for(
            Purpose::Join,
            &Enrollment {
                id: session::random_id(),
                expires: session::now() + CEREMONY_TTL,
                member,
                name,
                email,
                setup: None,
                invite: Some(invite),
                state,
            },
        );
        Ok((sealed, discoverable(options)))
    }

    /// Adds the invited member, spending the invite, and signs them in.
    fn join_finish(
        &self,
        sealed: &str,
        credential: &RegisterPublicKeyCredential,
        label: String,
    ) -> Result<(Uuid, String), Refusal> {
        let expired = || Refusal::unauthorized("This enrollment expired. Try again.");
        let enrollment: Enrollment = self.open_for(Purpose::Join, sealed).ok_or_else(expired)?;
        if enrollment.expires <= session::now() {
            return Err(expired());
        }
        let invite = enrollment.invite.ok_or_else(expired)?;
        let passkey = self
            .webauthn
            .finish_passkey_registration(credential, &enrollment.state)
            .map_err(Refusal::from)?;
        if !self.spend(enrollment.id, enrollment.expires) {
            return Err(expired());
        }
        let id = b64().encode(passkey.cred_id());
        let now = session::now();
        let mut store = self.store();
        if store.enrolled(&id) {
            return Err(Refusal::unauthorized("This passkey is already enrolled."));
        }
        let mut next = store.clone();
        let invite = next.take_invite(&invite, now).ok_or_else(invite_gone)?;
        next.add(Member {
            handle: String::new(),
            id: enrollment.member,
            name: enrollment.name.clone(),
            email: enrollment.email,
            role: invite.role,
            created: now,
            invited_by: invite.created_by,
            last_sign_in: Some(now),
            photo: None,
            disabled: false,
            suspended: false,
            sign_in: vec![SignInMethod::Passkey(MemberPasskey {
                id: id.clone(),
                label,
                created: now,
                last_used: Some(now),
                passkey,
            })],
            sessions: Vec::new(),
            tokens: Vec::new(),
        });
        // Saved with the session, or not at all: the invite stays usable.
        let cookie = self.new_passkey_session(&mut next, enrollment.member, &id, now)?;
        *store = next;
        drop(store);
        tracing::info!(name = enrollment.name, role = ?invite.role, "team: member joined");
        Ok((enrollment.member, cookie))
    }

    /// Starts adding a passkey for a signed-in member.
    fn passkey_start(&self, member: Uuid) -> Result<(String, serde_json::Value), Refusal> {
        let (name, user, existing) = {
            let store = self.store();
            let member = store.member(member).ok_or_else(not_a_member)?;
            self.may_add_passkey(member)?;
            if member.passkeys().count() >= MAX_PASSKEYS {
                return Err(Refusal(
                    StatusCode::CONFLICT,
                    format!("A member has at most {MAX_PASSKEYS} passkeys; remove one first."),
                ));
            }
            let existing: Vec<CredentialID> = member
                .passkeys()
                .map(|p| p.passkey.cred_id().clone())
                .collect();
            (
                member.name.clone(),
                member.email.clone().unwrap_or_else(|| member.name.clone()),
                existing,
            )
        };
        let (options, state) = self
            .webauthn
            .start_passkey_registration(member, &user, &name, Some(existing))
            .map_err(Refusal::from)?;
        let sealed = self.seal_for(
            Purpose::AddPasskey,
            &NewPasskey {
                id: session::random_id(),
                expires: session::now() + CEREMONY_TTL,
                member,
                state,
            },
        );
        Ok((sealed, discoverable(options)))
    }

    fn passkey_finish(
        &self,
        member: Uuid,
        sealed: &str,
        credential: &RegisterPublicKeyCredential,
        label: String,
    ) -> Result<(), Refusal> {
        let expired = || Refusal::unauthorized("This enrollment expired. Try again.");
        let ceremony: NewPasskey = self
            .open_for(Purpose::AddPasskey, sealed)
            .ok_or_else(expired)?;
        if ceremony.expires <= session::now() || ceremony.member != member {
            return Err(expired());
        }
        let passkey = self
            .webauthn
            .finish_passkey_registration(credential, &ceremony.state)
            .map_err(Refusal::from)?;
        if !self.spend(ceremony.id, ceremony.expires) {
            return Err(expired());
        }
        let id = b64().encode(passkey.cred_id());
        let now = session::now();
        self.change(None, |store| {
            if store.enrolled(&id) {
                return Err(Refusal(
                    StatusCode::CONFLICT,
                    "This passkey is already enrolled.".into(),
                ));
            }
            let member = store.member_mut(member).ok_or_else(not_a_member)?;
            self.may_add_passkey(member)?;
            if member.passkeys().count() >= MAX_PASSKEYS {
                return Err(Refusal(
                    StatusCode::CONFLICT,
                    format!("A member has at most {MAX_PASSKEYS} passkeys; remove one first."),
                ));
            }
            member.sign_in.push(SignInMethod::Passkey(MemberPasskey {
                id,
                label,
                created: now,
                last_used: None,
                passkey,
            }));
            Ok(())
        })
    }

    /// The page an invite link opens.
    fn join_page(&self) -> Response {
        let origin = escape(&self.origin);
        let host = escape(&self.host);
        if let Some(provider) = &self.sso {
            return page_with(
                "Join",
                &format!(" data-origin=\"{origin}\""),
                &format!(
                    "<h1>Join oodi on {host}</h1>\
                     <p>This team doesn't use invites. Sign in with your company account.</p>\
                     <p><a class=\"button\" href=\"{origin}/sso/start\">Sign in with {}</a></p>",
                    provider.name()
                ),
            );
        }
        page_with(
            "Join",
            &format!(
                " data-origin=\"{origin}\" data-join-start=\"/team/join/start\" \
                 data-join-finish=\"/team/join/finish\""
            ),
            &format!(
                "<h1>Join oodi on {host}</h1>\
                 <form id=\"join\" hidden>\
                 <p>Enter your name and email, then create a passkey \
                 to sign in with on this device.</p>\
                 <label>Your name<input name=\"display-name\" autocomplete=\"name\" \
                 maxlength=\"{MAX_NAME}\" required></label>\
                 <label>Email<input name=\"email\" type=\"email\" \
                 autocomplete=\"email\" maxlength=\"{MAX_EMAIL}\" required></label>\
                 <button type=\"submit\">Create your passkey</button></form>"
            ),
        )
    }

    /// The sign-in page: the first admin's setup until one can sign in, or
    /// with SSO, the provider's button first. `failure` is why a sign-in
    /// through the provider didn't work.
    pub fn login_page(&self, failure: Option<sso::Failure>) -> Response {
        let origin = escape(&self.origin);
        let host = escape(&self.host);
        let endpoints = format!(
            " data-origin=\"{origin}\" data-session=\"/team/session\" \
             data-login-start=\"/team/login/start\" data-login-finish=\"/team/login/finish\" \
             data-bootstrap-start=\"/team/bootstrap/start\" \
             data-bootstrap-finish=\"/team/bootstrap/finish\" data-link=\"/team/link\""
        );
        let bootstrap = |hidden: &str, intro: &str| {
            format!(
                "<section id=\"setup\"{hidden}>\
                    <h1>Set up oodi team mode for {host}</h1>\
                     <p>{intro}</p>\
                     <form id=\"bootstrap\">\
                     <label>Access token<input name=\"token\" type=\"password\" \
                     autocomplete=\"current-password\" required></label>\
                     <label>Your name<input name=\"display-name\" autocomplete=\"name\" \
                     maxlength=\"{MAX_NAME}\" required></label>\
                     <label>Email (optional)<input name=\"email\" type=\"email\" \
                     autocomplete=\"email\" maxlength=\"{MAX_EMAIL}\"></label>\
                     <button type=\"submit\">Create the admin's passkey</button></form></section>"
            )
        };
        if let Some(provider) = &self.sso {
            let failure = failure.map_or_else(String::new, |failure| {
                format!("<p role=\"alert\">{}</p>", escape(failure.message()))
            });
            // A setup link (`oodi team-setup`) reveals the setup form.
            let setup = if self.needs_bootstrap() {
                bootstrap(
                    " hidden",
                    "Name an admin and create their passkey, which signs in \
                     without your identity provider.",
                )
            } else {
                String::new()
            };
            let name = provider.name();
            let [members, admins] = {
                let store = self.store();
                [Role::Member, Role::Admin].map(|role| store.awaits_links(provider.issuer(), role))
            };
            // Starting with the provider would make them a second account.
            let passkeys = match (members, admins) {
                (true, true) => format!(
                    "Joined with a passkey before? Use it first to link your {name} \
                     account, so you keep your tasks and home. Admins sign in with it, \
                     then link in Settings → Account."
                ),
                (true, false) => format!(
                    "Joined with a passkey before? Use it first to link your {name} \
                     account, so you keep your tasks and home."
                ),
                (false, true) => format!(
                    "Already an admin here? Sign in with your passkey first, then link \
                     your {name} account in Settings → Account, so you keep your tasks \
                     and home."
                ),
                (false, false) => {
                    format!("Passkeys are for admins, for when {name} can't be reached.")
                }
            };
            return page_with(
                "Sign in",
                &endpoints,
                &format!(
                    "<section id=\"sign-in\"><h1>Sign in to oodi on {host}</h1>{failure}\
                     <div id=\"ways\"><p>Use your company account.</p>\
                     <p><a id=\"sso\" class=\"button\" href=\"/sso/start\">Sign in with {name}</a></p>\
                     <p>{passkeys}</p>\
                     <p><button id=\"login\" disabled class=\"secondary\" type=\"button\">\
                     Sign in with a passkey</button></p></div>\
                     <p id=\"signed-in\" hidden>You're still signed in. \
                     <a href=\"/\">Continue to oodi</a></p></section>\
                     <section id=\"link\" hidden><h1>Link your {name} account</h1>\
                     <p>You now sign in to {host} with {name} instead of a passkey. Link \
                     your account once to keep your tasks and home.</p>\
                     <p><button id=\"link-start\" type=\"button\">Continue with {name}</button></p>\
                     </section>{setup}"
                ),
            );
        }
        if self.needs_bootstrap() {
            let intro = "No admin can sign in yet. Enter the access token from the server \
                 (the file <code>oodi</code> names when it starts), or open a setup \
                 link from <code>oodi team-setup</code>, then name the first admin and \
                 create their passkey. After this, the token no longer signs browsers \
                 in.";
            return page_with("Set up team mode", &endpoints, &bootstrap("", intro));
        }
        page_with(
            "Sign in",
            &endpoints,
            &format!(
                "<h1>Sign in to oodi on {host}</h1>\
                 <p>Use your passkey for this team.</p>\
                 <button id=\"login\" disabled type=\"button\">Sign in with a passkey</button>"
            ),
        )
    }
}

#[cfg(test)]
impl Team {
    pub(crate) fn set_test_disabled(&self, id: Uuid, disabled: bool) {
        let mut store = self.store.lock().unwrap();
        store
            .members
            .iter_mut()
            .find(|m| m.id == id)
            .unwrap()
            .disabled = disabled;
    }

    pub(crate) fn set_test_role(&self, id: Uuid, role: Role) {
        self.store.lock().unwrap().member_mut(id).unwrap().role = role;
    }

    pub(crate) fn set_test_handle(&self, id: Uuid, handle: &str) {
        let mut store = self.store.lock().unwrap();
        store.member_mut(id).unwrap().handle = handle.to_owned();
    }

    pub(crate) fn test_pane_token(&self, pane: Uuid) -> String {
        self.keys.pane_token(pane)
    }

    /// Adds a member with a passkey and returns its session cookie's value.
    pub(crate) fn add_test_member(&self, role: Role) -> (Uuid, String) {
        let id = Uuid::new_v4();
        let credential = id.as_bytes();
        self.store.lock().unwrap().add(Member {
            handle: String::new(),
            id,
            name: "Test".into(),
            email: None,
            role,
            created: 0,
            invited_by: None,
            last_sign_in: None,
            photo: None,
            disabled: false,
            suspended: false,
            sign_in: vec![SignInMethod::Passkey(MemberPasskey {
                id: b64().encode(credential),
                label: "Seeded".into(),
                created: 0,
                last_used: None,
                passkey: users::passkey_from_p256(credential, &[1; 32], &[2; 32]).unwrap(),
            })],
            sessions: Vec::new(),
            tokens: Vec::new(),
        });
        let mut store = self.store.lock().unwrap();
        let cookie = self
            .new_passkey_session(&mut store, id, &b64().encode(credential), session::now())
            .unwrap();
        (id, cookie)
    }
}

fn unknown_passkey() -> Refusal {
    Refusal::unauthorized("This passkey isn't enrolled for a member here.")
}

/// A member's name and email, trimmed and checked.
fn profile(
    name: &str,
    email: &str,
    email_required: bool,
) -> Result<(String, Option<String>), Refusal> {
    let name = name.trim().to_owned();
    let email = Some(email.trim().to_owned()).filter(|e| !e.is_empty());
    if name.is_empty() || name.chars().count() > MAX_NAME {
        return Err(Refusal(
            StatusCode::BAD_REQUEST,
            format!("Give a name of at most {MAX_NAME} characters."),
        ));
    }
    if email_required && email.is_none() {
        return Err(Refusal(
            StatusCode::BAD_REQUEST,
            "Give an email address.".into(),
        ));
    }
    if email
        .as_ref()
        .is_some_and(|e| e.len() > MAX_EMAIL || !e.contains('@'))
    {
        return Err(Refusal(
            StatusCode::BAD_REQUEST,
            "That email address isn't valid.".into(),
        ));
    }
    Ok((name, email))
}

/// Registration options that ask for a discoverable credential, which
/// sign-in finds without naming it.
fn discoverable(options: CreationChallengeResponse) -> serde_json::Value {
    let mut options = serde_json::to_value(options).unwrap();
    if let Some(selection) = options
        .pointer_mut("/publicKey/authenticatorSelection")
        .and_then(serde_json::Value::as_object_mut)
    {
        selection.insert("residentKey".into(), "required".into());
        selection.insert("requireResidentKey".into(), true.into());
    }
    options
}

fn invite_gone() -> Refusal {
    Refusal::unauthorized(
        "This invite was used, revoked, or has expired. Ask an admin for a new one.",
    )
}

fn not_a_member() -> Refusal {
    Refusal(
        StatusCode::FORBIDDEN,
        "Only a signed-in team member can do this.".into(),
    )
}

fn already_set_up() -> Refusal {
    Refusal(
        StatusCode::CONFLICT,
        "Team mode is already set up. Sign in with your passkey.".into(),
    )
}

/// Paths a browser reaches before signing in, in team mode.
pub fn public_route(method: &Method, path: &str) -> bool {
    match *method {
        Method::GET => matches!(
            path,
            "/connect/login"
                | "/connect/signin.js"
                | "/team/session"
                | "/team/join"
                | "/sso/start"
                | "/sso/callback"
        ),
        Method::POST => matches!(
            path,
            "/team/logout"
                | "/team/login/start"
                | "/team/login/finish"
                | "/team/link"
                | "/team/bootstrap/start"
                | "/team/bootstrap/finish"
                | "/team/join/start"
                | "/team/join/finish"
        ),
        _ => false,
    }
}

fn team() -> Result<&'static Arc<Team>, Refusal> {
    get().ok_or_else(|| Refusal(StatusCode::NOT_FOUND, "Team mode is off.".into()))
}

fn signed_in(cookie: String) -> Response {
    (
        StatusCode::NO_CONTENT,
        [
            (
                header::SET_COOKIE,
                HeaderValue::from_str(&session::named_cookie(MEMBER_COOKIE, &cookie)).unwrap(),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
    )
        .into_response()
}

#[derive(Deserialize)]
struct BootstrapStart {
    #[serde(default)]
    token: String,
    /// A setup code, instead of the token.
    #[serde(default)]
    setup: Option<String>,
    name: String,
    #[serde(default)]
    email: String,
}

#[derive(Deserialize)]
struct BootstrapFinish {
    ceremony: String,
    credential: RegisterPublicKeyCredential,
}

#[derive(Deserialize)]
struct JoinStart {
    code: String,
    name: String,
    #[serde(default)]
    email: String,
}

#[derive(Deserialize)]
struct LoginFinish {
    ceremony: String,
    credential: PublicKeyCredential,
}

/// Makes a signed-in member's home on their first sign-in, before the
/// reply, so the panes they open next start in it.
async fn make_home(member: Uuid) {
    let Some((home, profile)) = get().and_then(|team| team.home_profile(member)) else {
        return;
    };
    let made = tokio::task::spawn_blocking(move || homes::ensure(&home, &profile)).await;
    if let Ok(Err(error)) = made {
        tracing::warn!(%member, "team: {error}");
    }
}

pub fn routes() -> Router {
    let ceremonies = Router::new()
        .route(
            "/team/login/start",
            post(|client: Client| async move {
                let (ceremony, options) = team()?.login_start(client)?;
                Ok::<_, Refusal>(Json(
                    serde_json::json!({ "ceremony": ceremony, "options": options }),
                ))
            }),
        )
        .route(
            "/team/login/finish",
            post(|Json(body): Json<LoginFinish>| async move {
                let signed = team()?.login_finish(&body.ceremony, &body.credential)?;
                Ok::<_, Refusal>(match signed {
                    PasskeySignIn::SignedIn { member, cookie } => {
                        make_home(member).await;
                        signed_in(cookie)
                    }
                    PasskeySignIn::Link(link) => (
                        [(header::CACHE_CONTROL, "no-store")],
                        Json(serde_json::json!({ "link": link })),
                    )
                        .into_response(),
                })
            }),
        )
        .route("/team/link", post(sso::start_link))
        .route(
            "/team/bootstrap/start",
            post(
                |tunneled: Option<Extension<crate::connect::Tunneled>>,
                 client: Client,
                 Json(body): Json<BootstrapStart>| async move {
                    let (ceremony, options) =
                        team()?.bootstrap_start(body, tunneled.is_some(), client)?;
                    Ok::<_, Refusal>(Json(
                        serde_json::json!({ "ceremony": ceremony, "options": options }),
                    ))
                },
            ),
        )
        .route(
            "/team/join/start",
            post(|client: Client, Json(body): Json<JoinStart>| async move {
                let (ceremony, options) = team()?.join_start(body, client)?;
                Ok::<_, Refusal>(Json(
                    serde_json::json!({ "ceremony": ceremony, "options": options }),
                ))
            }),
        )
        .route(
            "/team/join/finish",
            post(
                |headers: HeaderMap, Json(body): Json<BootstrapFinish>| async move {
                    let label = crate::connect::passkeys::device_label(&headers);
                    let (member, cookie) =
                        team()?.join_finish(&body.ceremony, &body.credential, label)?;
                    make_home(member).await;
                    Ok::<_, Refusal>(signed_in(cookie))
                },
            ),
        )
        .route(
            "/team/bootstrap/finish",
            post(
                |headers: HeaderMap, Json(body): Json<BootstrapFinish>| async move {
                    let label = crate::connect::passkeys::device_label(&headers);
                    let (member, cookie) =
                        team()?.bootstrap_finish(&body.ceremony, &body.credential, label)?;
                    make_home(member).await;
                    Ok::<_, Refusal>(signed_in(cookie))
                },
            ),
        )
        .layer(DefaultBodyLimit::max(BODY_LIMIT));
    Router::new()
        .route(
            "/team/join",
            axum::routing::get(|| async { Ok::<_, Refusal>(team()?.join_page()) }),
        )
        .route(
            "/team/session",
            axum::routing::get(|headers: HeaderMap| async move {
                if get().and_then(|team| team.session(&headers)).is_some() {
                    StatusCode::NO_CONTENT
                } else {
                    StatusCode::UNAUTHORIZED
                }
            }),
        )
        .route(
            "/team/logout",
            post(
                |headers: HeaderMap, connection: Option<Extension<Connection>>| async move {
                    // Revoked first: a cleared cookie alone could be replayed.
                    team()?.sign_out(&headers, connection.as_deref())?;
                    Ok::<_, Refusal>((
                        StatusCode::NO_CONTENT,
                        [
                            (
                                header::SET_COOKIE,
                                session::clear_named_cookie(MEMBER_COOKIE),
                            ),
                            (header::CACHE_CONTROL, "no-store".to_owned()),
                        ],
                    ))
                },
            ),
        )
        .route(
            "/api/team/setup",
            post(|principal: Option<Extension<Principal>>| async move {
                // The token's holder only: the link stands in for it.
                if principal.as_deref() != Some(&Principal::Admin) {
                    return Err(Refusal(
                        StatusCode::FORBIDDEN,
                        "Only the access token can make a setup link.".into(),
                    ));
                }
                let url = team()?.issue_setup_link()?;
                Ok::<_, Refusal>(Json(serde_json::json!({
                    "url": url,
                    "expires_in": SETUP_CODE_TTL.as_secs(),
                })))
            }),
        )
        .route(
            "/api/team/me",
            axum::routing::get(|principal: Option<Extension<Principal>>| async move {
                let me = principal.and_then(|Extension(p)| team().ok()?.me(&p));
                match me {
                    Some(me) => Json(me).into_response(),
                    None => StatusCode::NOT_FOUND.into_response(),
                }
            }),
        )
        .merge(ceremonies)
        .merge(api::routes())
        .merge(tokens::routes())
        .merge(sso::routes())
}

/// Cuts members' connections whose sessions expired, every minute, and asks
/// the identity provider about its members.
pub fn spawn_maintenance(team: Arc<Team>) {
    if team.sso.is_some() {
        tokio::spawn(sso_checks::run(team.clone()));
    }
    let log = team.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            let log = log.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if let Err(e) = log.db.lock().unwrap().prune_audit() {
                    tracing::warn!("cannot prune audit log: {e}");
                }
            })
            .await;
        }
    });
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tick.tick().await;
            team.cut_expired();
        }
    });
}

/// `oodi team-setup`: print a one-time link that sets up the first admin at
/// the team URL, for when the token can't be used there (oodi connect).
pub async fn setup_cli(profile: Option<&str>) -> i32 {
    let response = crate::api_client::request(
        profile,
        reqwest::Method::POST,
        "/api/team/setup",
        None,
        Duration::from_secs(5),
    )
    .await
    .and_then(|body| serde_json::from_str::<serde_json::Value>(&body).map_err(|e| e.to_string()));
    match response {
        Ok(body) => {
            println!("{}", body["url"].as_str().unwrap_or_default());
            eprintln!(
                "Open it within {} minutes to name the first admin and create their passkey. \
                 It works once; anyone with it becomes this team's admin.",
                body["expires_in"].as_u64().unwrap_or(0) / 60
            );
            0
        }
        Err(error) => {
            eprintln!("oodi: {error}");
            1
        }
    }
}

/// `oodi team-seed`: adds members with passkeys an authenticator already
/// holds, before the server starts (browser tests' virtual authenticators).
#[derive(clap::Args, Clone, Debug)]
pub struct SeedArgs {
    /// The team URL the passkeys are bound to.
    #[arg(long)]
    url: String,
}

#[derive(Deserialize)]
struct SeedMember {
    id: Uuid,
    name: String,
    #[serde(default)]
    email: Option<String>,
    role: Role,
    /// base64url, as are the P-256 public key's coordinates.
    credential_id: String,
    x: String,
    y: String,
}

/// Reads members as JSON from stdin.
pub fn seed_cli(args: &SeedArgs, profile: Option<&str>) -> i32 {
    let run = || -> Result<(), String> {
        let origin = crate::config::parse_team_url(&args.url)?;
        let host = Url::parse(&origin)
            .map_err(|e| e.to_string())?
            .host_str()
            .unwrap_or_default()
            .to_owned();
        let state_file = crate::persistence::state_path(profile)?.ok_or("no state directory")?;
        let seeds: Vec<SeedMember> =
            serde_json::from_reader(std::io::stdin()).map_err(|e| e.to_string())?;
        let _lock = crate::persistence::ProfileLock::acquire(&state_file)?;
        let dir = state_file.parent().unwrap();
        let files = crate::saved_state::Files::read(dir)?;
        files.check()?;
        let db = files.load(dir, true)?.database()?;
        let mut store = db
            .lock()
            .unwrap()
            .members()
            .unwrap_or_else(|| Store::empty(&host));
        store.bind(&host);
        let decode = |text: &str| b64().decode(text).map_err(|e| e.to_string());
        let now = session::now();
        for seed in seeds {
            let credential_id = decode(&seed.credential_id)?;
            let passkey =
                users::passkey_from_p256(&credential_id, &decode(&seed.x)?, &decode(&seed.y)?)?;
            store.add(Member {
                handle: String::new(),
                id: seed.id,
                name: seed.name,
                email: seed.email,
                role: seed.role,
                created: now,
                invited_by: None,
                last_sign_in: None,
                photo: None,
                disabled: false,
                suspended: false,
                sign_in: vec![SignInMethod::Passkey(MemberPasskey {
                    id: seed.credential_id,
                    label: "Seeded".into(),
                    created: now,
                    last_used: None,
                    passkey,
                })],
                sessions: Vec::new(),
                tokens: Vec::new(),
            });
        }
        crate::saved_state::save_members(&db, &store)
    };
    match run() {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("oodi: {error}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn team(dir: &Path) -> Team {
        Team::new(
            "http://localhost:5173",
            &dir.join("state.json"),
            "t".repeat(32).as_str(),
        )
        .unwrap()
    }

    fn temp() -> crate::epics::Scratch {
        crate::epics::Scratch::new()
    }

    #[cfg(unix)]
    #[test]
    fn work_runs_only_as_a_member_who_can_still_sign_in() {
        let dir = temp();
        let team = team(&dir);
        let (id, _) = team.add_test_member(Role::Member);
        let (home, _) = team.work_home(id).unwrap();
        assert!(home.ends_with("test"), "{}", home.display());
        // Never the server in their place.
        assert!(team.work_home(Uuid::new_v4()).is_err());
        team.set_test_disabled(id, true);
        assert!(team.work_home(id).unwrap_err().contains("disabled"));
    }

    #[test]
    fn bootstrap_takes_the_token_and_a_name() {
        let dir = temp();
        let team = team(&dir);
        let start = |token: &str, name: &str, email: &str| {
            team.bootstrap_start(
                BootstrapStart {
                    token: token.into(),
                    setup: None,
                    name: name.into(),
                    email: email.into(),
                },
                false,
                Client::Unknown,
            )
        };
        assert_eq!(
            start("wrong", "Ada", "").err().unwrap().0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            start(&"t".repeat(32), " ", "").err().unwrap().0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            start(&"t".repeat(32), "Ada", "not an address")
                .err()
                .unwrap()
                .0,
            StatusCode::BAD_REQUEST
        );
        let (sealed, options) = start(&"t".repeat(32), "Ada", "ada@example.com").unwrap();
        let selection = &options["publicKey"]["authenticatorSelection"];
        assert_eq!(selection["residentKey"], "required");
        assert_eq!(selection["userVerification"], "required");
        assert_eq!(options["publicKey"]["rp"]["id"], "localhost");
        let enrollment: Enrollment = team.open_for(Purpose::Bootstrap, &sealed).unwrap();
        assert_eq!(enrollment.name, "Ada");
        assert_eq!(enrollment.email.as_deref(), Some("ada@example.com"));
        // Sealed for this process: another can't open it.
        let other = Team::new("http://localhost:5173", &dir.join("state.json"), "t").unwrap();
        assert!(other
            .open_for::<serde_json::Value>(Purpose::Bootstrap, &sealed)
            .is_none());
    }

    /// A credential that parses; finishing refuses before checking it.
    pub(crate) fn unchecked_credential() -> RegisterPublicKeyCredential {
        serde_json::from_value(serde_json::json!({
            "id": "AA",
            "rawId": "AA",
            "type": "public-key",
            "response": { "attestationObject": "AA", "clientDataJSON": "AA" },
            "extensions": {},
        }))
        .unwrap()
    }

    #[test]
    fn blank_profile_checks_the_invite_without_spending_it() {
        let dir = temp();
        let team = team(&dir);
        let code = team
            .store()
            .invite(Role::Member, None, session::now())
            .unwrap();
        let check = |code: &str| {
            team.join_start(
                JoinStart {
                    code: code.into(),
                    name: String::new(),
                    email: String::new(),
                },
                Client::Unknown,
            )
            .unwrap_err()
            .0
        };
        assert_eq!(check(&code), StatusCode::BAD_REQUEST);
        assert!(team.store().pending_invite(&code, session::now()).is_some());
        assert_eq!(check("bogus"), StatusCode::UNAUTHORIZED);
    }

    /// An invite's enrollment can't finish as the first admin's, which
    /// would make an admin of a member's invite, nor the reverse.
    #[test]
    fn ceremonies_finish_only_as_what_they_started() {
        let dir = temp();
        let team = team(&dir);
        let code = team
            .store
            .lock()
            .unwrap()
            .invite(Role::Member, None, session::now())
            .unwrap();
        let (join, _) = team
            .join_start(
                JoinStart {
                    code,
                    name: "Cy".into(),
                    email: "cy@example.com".into(),
                },
                Client::Unknown,
            )
            .unwrap();
        let (bootstrap, _) = team
            .bootstrap_start(
                BootstrapStart {
                    token: "t".repeat(32),
                    setup: None,
                    name: "Ada".into(),
                    email: String::new(),
                },
                false,
                Client::Unknown,
            )
            .unwrap();
        let credential = unchecked_credential();
        let expired = "This enrollment expired. Try again.";
        let refused = team
            .bootstrap_finish(&join, &credential, "Key".into())
            .err()
            .unwrap();
        assert_eq!(
            (refused.0, refused.1.as_str()),
            (StatusCode::UNAUTHORIZED, expired)
        );
        let refused = team
            .join_finish(&bootstrap, &credential, "Key".into())
            .err()
            .unwrap();
        assert_eq!(
            (refused.0, refused.1.as_str()),
            (StatusCode::UNAUTHORIZED, expired)
        );
        assert!(team.open_for::<SignIn>(Purpose::SignIn, &join).is_none());
        assert!(team.open_for::<Enrollment>(Purpose::Join, &join).is_some());
        // Each reaches its own credential check, which the dummy fails.
        let checked = team
            .bootstrap_finish(&bootstrap, &credential, "Key".into())
            .err()
            .unwrap();
        assert_eq!(checked.1, "The passkey wasn't accepted.");
    }

    #[test]
    fn setup_links_stand_in_for_the_token_over_a_relay() {
        let dir = temp();
        let team = team(&dir);
        let start = |token: &str, setup: Option<&str>, relayed| {
            team.bootstrap_start(
                BootstrapStart {
                    token: token.into(),
                    setup: setup.map(str::to_owned),
                    name: "Ada".into(),
                    email: String::new(),
                },
                relayed,
                Client::Unknown,
            )
            .map(|(sealed, _)| sealed)
        };
        let token = "t".repeat(32);
        // The token, but never relayed.
        assert!(start(&token, None, false).is_ok());
        assert_eq!(
            start(&token, None, true).err().unwrap().0,
            StatusCode::FORBIDDEN
        );
        let link = team.issue_setup_link().unwrap();
        let code = link
            .strip_prefix("http://localhost:5173/connect/login#setup=")
            .unwrap();
        assert!(start("", Some("guess"), true).is_err());
        // Starting doesn't spend it, so a failed attempt can start again.
        let sealed = start("", Some(code), true).unwrap();
        assert!(start("", Some(code), true).is_ok());
        let enrollment: Enrollment = team.open_for(Purpose::Bootstrap, &sealed).unwrap();
        assert_eq!(enrollment.setup.as_deref(), Some(code));
        assert!(team.setup_code(code, true));
        assert!(start("", Some(code), true).is_err(), "a spent code worked");
    }

    /// Tabs get every member's name, again only when a name, email, or role
    /// changes.
    #[test]
    fn member_names_reach_tabs_when_they_change() {
        let dir = temp();
        let team = team(&dir);
        let (events, mut rx) = tokio::sync::broadcast::channel(16);
        team.events.set(events).unwrap();
        let (ada, cookie) = team.add_test_member(Role::Admin);
        let message: serde_json::Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(message["type"], "members");
        assert_eq!(message["members"][0]["id"], ada.to_string());
        assert_eq!(message["members"][0]["name"], "Test");
        // A sign-in changes no name.
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("{MEMBER_COOKIE}={cookie}").parse().unwrap(),
        );
        team.sign_out(&headers, None).unwrap();
        assert!(rx.try_recv().is_err());
        team.change(None, |store| {
            store.members[0].name = "Ada".into();
            Ok(())
        })
        .unwrap();
        let message: serde_json::Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(message["members"][0]["name"], "Ada");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&team.members_message()).unwrap()["members"]
                [0]["name"],
            "Ada"
        );
        // Tabs refetch their own member on these, which the message leaves out.
        team.add_test_member(Role::Member);
        while rx.try_recv().is_ok() {}
        let changes: [fn(&mut Member); 2] = [
            |m| m.role = Role::Admin,
            |m| m.email = Some("bob@example.com".into()),
        ];
        for change in changes {
            team.change(None, |store| {
                change(&mut store.members[1]);
                Ok(())
            })
            .unwrap();
            let message = rx.try_recv().unwrap();
            assert!(!message.contains("role") && !message.contains("bob@"));
            assert!(rx.try_recv().is_err());
        }
    }

    /// A socket's snapshot, read before a rename, doesn't make renaming
    /// back look like no change.
    #[test]
    fn a_stale_snapshot_keeps_renames_broadcast() {
        let dir = temp();
        let team = Arc::new(team(&dir));
        let (events, mut rx) = tokio::sync::broadcast::channel(16);
        team.events.set(events).unwrap();
        team.add_test_member(Role::Admin);
        let rename = |team: &Team, name: &str| {
            let name = name.to_owned();
            team.change(None, move |store| {
                store.members[0].name = name;
                Ok(())
            })
            .unwrap();
        };
        let name = |json: &str| {
            serde_json::from_str::<serde_json::Value>(json).unwrap()["members"][0]["name"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        assert_eq!(name(&rx.try_recv().unwrap()), "Test");
        let weak = Arc::downgrade(&team);
        *team.after_snapshot.lock().unwrap() = Some(Box::new(move || {
            rename(&weak.upgrade().unwrap(), "Robert");
        }));
        assert_eq!(name(&team.members_message()), "Test");
        assert_eq!(name(&rx.try_recv().unwrap()), "Robert");
        rename(&team, "Test");
        assert_eq!(name(&rx.try_recv().unwrap()), "Test");
    }

    #[test]
    fn sign_in_names_no_credential_and_is_rate_limited() {
        let dir = temp();
        let team = team(&dir);
        let client = |last: u8| Client::Addr([192, 0, 2, last].into());
        let (_, options) = team.login_start(client(1)).unwrap();
        assert!(options.get("mediation").is_none());
        let allowed = &options["publicKey"]["allowCredentials"];
        assert!(allowed.is_null() || allowed.as_array().is_some_and(Vec::is_empty));
        assert_eq!(options["publicKey"]["userVerification"], "required");
        for _ in 1..crate::sign_in_limit::PER_CLIENT {
            team.admit(client(1)).unwrap();
        }
        assert_eq!(
            team.login_start(client(1)).err().unwrap().0,
            StatusCode::TOO_MANY_REQUESTS
        );
        // Others still sign in.
        assert!(team.login_start(client(2)).is_ok());
    }

    #[test]
    fn sessions_change_only_once_saved() {
        let dir = temp();
        let team = team(&dir);
        let (ada, cookie) = team.add_test_member(Role::Member);
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("{MEMBER_COOKIE}={cookie}").parse().unwrap(),
        );
        let mut store = team.store.lock().unwrap();
        let passkey = store
            .member(ada)
            .unwrap()
            .passkeys()
            .next()
            .unwrap()
            .id
            .clone();
        for _ in 1..users::MAX_SESSIONS {
            store
                .start_session(
                    ada,
                    SessionMethod::Passkey(passkey.clone()),
                    session::now(),
                    3600,
                )
                .unwrap();
        }
        team.save(&store).unwrap();
        drop(store);
        let writer = crate::database::block(&dir);
        assert!(team.sign_out(&headers, None).is_err());
        assert_eq!(
            team.session(&headers),
            Some(ada),
            "an unsaved sign-out held"
        );
        assert!(team.record_passkey_sign_in(ada, &passkey, |_| {}).is_err());
        let store = team.store();
        assert!(store
            .member(ada)
            .unwrap()
            .passkeys()
            .next()
            .unwrap()
            .last_used
            .is_none());
        assert_eq!(
            store.member(ada).unwrap().sessions.len(),
            users::MAX_SESSIONS
        );
        drop(store);
        assert_eq!(team.session(&headers), Some(ada));
        drop(writer);
        team.sign_out(&headers, None).unwrap();
        assert_eq!(team.session(&headers), None);
    }

    #[test]
    fn sessions_name_enabled_members_and_admins_administer() {
        let dir = temp();
        let team = team(&dir);
        let (ada, cookie) = team.add_test_member(Role::Member);
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("{MEMBER_COOKIE}={cookie}").parse().unwrap(),
        );
        assert_eq!(team.session(&headers), Some(ada));
        assert!(!team.is_admin(&Principal::Member(ada)));
        assert!(team.is_admin(&Principal::Admin));
        assert!(!team.is_admin(&Principal::Guest(None)));
        team.store.lock().unwrap().members[0].role = Role::Admin;
        assert!(team.is_admin(&Principal::Member(ada)));
        assert!(!team.needs_bootstrap());
        // Signing out ends this session; the store keeps that.
        let (_, other) = team.add_test_member(Role::Member);
        let mut elsewhere = HeaderMap::new();
        elsewhere.insert(
            header::COOKIE,
            format!("{MEMBER_COOKIE}={other}").parse().unwrap(),
        );
        team.sign_out(&headers, None).unwrap();
        assert_eq!(team.session(&headers), None);
        assert!(team.session(&elsewhere).is_some());
        let reloaded = Team::new("http://localhost:5173", &dir.join("state.json"), "t").unwrap();
        assert_eq!(reloaded.session(&headers), None);
        assert!(reloaded.session(&elsewhere).is_some());
        // Disabled: no session, no admin.
        team.store.lock().unwrap().members[0].disabled = true;
        assert!(!team.is_admin(&Principal::Member(ada)));
        team.store.lock().unwrap().members[1].disabled = true;
        assert_eq!(team.session(&elsewhere), None);
        // A connect session cookie under the same secret isn't a member's.
        let mut connect = HeaderMap::new();
        connect.insert(
            header::COOKIE,
            format!("{}={cookie}", session::SESSION_COOKIE)
                .parse()
                .unwrap(),
        );
        assert_eq!(team.session(&connect), None);
    }
}
