//! The team store in oodi.db.
//! Members, their roles and sign-in methods, and pending invites.

use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use webauthn_rs::prelude::{Passkey, Uuid};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum Role {
    Admin,
    Member,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Member {
    pub id: Uuid,
    /// Names their home (`homes.rs`): unique, set when they are added
    /// (`Store::add`), never changed.
    #[serde(default)]
    pub handle: String,
    pub name: String,
    pub email: Option<String>,
    pub role: Role,
    /// Unix seconds.
    pub created: u64,
    /// The admin who invited them; `None` for the first admin.
    pub invited_by: Option<Uuid>,
    pub last_sign_in: Option<u64>,
    /// The version of their photo from the identity provider (`photos.rs`).
    #[serde(default)]
    pub photo: Option<String>,
    #[serde(default)]
    pub disabled: bool,
    /// The identity provider no longer admits them (`sso_checks.rs`), or can't
    /// be asked and their last session ended (`Store::suspend_ended`), until
    /// they sign in through it again. Disabling is an admin's act instead.
    #[serde(default)]
    pub suspended: bool,
    #[serde(default)]
    pub sign_in: Vec<SignInMethod>,
    /// Signed-in browsers; a session cookie names one, so signing out ends
    /// only that browser's.
    #[serde(default)]
    pub sessions: Vec<MemberSession>,
    /// Personal access tokens (`tokens.rs`).
    #[serde(default)]
    pub tokens: Vec<super::tokens::PersonalToken>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct MemberSession {
    /// Random, base64url; what the cookie signs.
    pub id: String,
    /// What it signed in with: removing that ends it.
    #[serde(flatten)]
    pub method: SessionMethod,
    pub created: u64,
    pub expires: u64,
}

/// The sign-in method a session came from.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SessionMethod {
    /// A passkey, by credential ID.
    Passkey(String),
    Sso {
        issuer: String,
        subject: String,
    },
}

/// Sessions kept per member; the oldest go first.
pub(super) const MAX_SESSIONS: usize = 32;
/// Invites last 72 hours.
pub const INVITE_LIFETIME: u64 = 72 * 60 * 60;
/// Pending invites at most.
pub const MAX_INVITES: usize = 100;

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "snake_case")]
// Few of them, all in one store.
#[allow(clippy::large_enum_variant)]
pub enum SignInMethod {
    Passkey(MemberPasskey),
    Sso(SsoIdentity),
}

/// An account at the identity provider. The issuer and subject name it;
/// never its email, which can change hands.
#[derive(Serialize, Deserialize, Clone)]
pub struct SsoIdentity {
    pub issuer: String,
    /// Entra's `oid`, Google's `sub`.
    pub subject: String,
    pub created: u64,
    pub last_used: Option<u64>,
    /// Asks the provider whether it still admits them. Never logged or
    /// returned from the API; `None` if the provider gave none.
    #[serde(default)]
    pub refresh_token: Option<String>,
    /// The client ID `refresh_token` was issued to: another's would be
    /// refused as if the member were.
    #[serde(default)]
    pub client_id: Option<String>,
    /// When the provider last said it admits them: a sign-in or a check, in
    /// Unix seconds.
    #[serde(default)]
    pub checked: Option<u64>,
}

impl SsoIdentity {
    pub fn is(&self, issuer: &str, subject: &str) -> bool {
        self.issuer == issuer && self.subject == subject
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct MemberPasskey {
    /// The credential ID, base64url.
    pub id: String,
    pub label: String,
    pub created: u64,
    pub last_used: Option<u64>,
    pub passkey: Passkey,
}

/// A pending invite; created by admins (`oodi invite`, Settings → Members).
#[derive(Serialize, Deserialize, Clone)]
pub struct Invite {
    /// Public correlation ID, independent of the code. Absent on older invites.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audit_id: Option<Uuid>,
    /// SHA-256 of the code, base64url: the code itself is only in the link.
    pub code_hash: String,
    pub role: Role,
    pub created: u64,
    pub expires: u64,
    pub created_by: Option<Uuid>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Store {
    /// Passkeys are bound to this host (`[team] url`'s); another's are dropped.
    pub rp_id: String,
    #[serde(default)]
    pub members: Vec<Member>,
    #[serde(default)]
    pub invites: Vec<Invite>,
    /// Handles of removed members, never given out again, so a new member
    /// never gets an old one's home.
    #[serde(default)]
    pub retired_handles: Vec<String>,
}

/// Both legacy import and restore must fit the same file limit.
pub const LEGACY_LIMIT: u64 = 16 * 1024 * 1024;

pub fn path(state_file: &Path) -> PathBuf {
    state_file.with_extension("users")
}

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
}

impl Member {
    /// Neither disabled here nor suspended by the provider.
    pub fn active(&self) -> bool {
        !self.disabled && !self.suspended
    }

    pub fn passkeys(&self) -> impl Iterator<Item = &MemberPasskey> {
        self.sign_in.iter().filter_map(|method| match method {
            SignInMethod::Passkey(passkey) => Some(passkey),
            SignInMethod::Sso(_) => None,
        })
    }

    pub fn passkeys_mut(&mut self) -> impl Iterator<Item = &mut MemberPasskey> {
        self.sign_in.iter_mut().filter_map(|method| match method {
            SignInMethod::Passkey(passkey) => Some(passkey),
            SignInMethod::Sso(_) => None,
        })
    }

    pub fn identities(&self) -> impl Iterator<Item = &SsoIdentity> {
        self.sign_in.iter().filter_map(|method| match method {
            SignInMethod::Sso(identity) => Some(identity),
            SignInMethod::Passkey(_) => None,
        })
    }

    pub fn identities_mut(&mut self) -> impl Iterator<Item = &mut SsoIdentity> {
        self.sign_in.iter_mut().filter_map(|method| match method {
            SignInMethod::Sso(identity) => Some(identity),
            SignInMethod::Passkey(_) => None,
        })
    }

    /// Whether an account at the provider `issuer` is theirs.
    pub fn linked(&self, issuer: &str) -> bool {
        self.identities().any(|i| i.issuer == issuer)
    }

    /// When their access at `issuer` ends for lack of a refresh token to ask
    /// about them with: with their last session from it. `None` if it doesn't.
    fn sso_ends(&self, issuer: &str) -> Option<u64> {
        self.identities()
            .any(|i| i.issuer == issuer && i.refresh_token.is_none())
            .then(|| {
                self.sessions
                    .iter()
                    .filter(|s| matches!(&s.method, SessionMethod::Sso { issuer: from, .. } if from == issuer))
                    .map(|s| s.expires)
                    .max()
                    .unwrap_or(0)
            })
    }

    /// When their token `id` stops working by itself, if it works now. With
    /// SSO (`issuer`), not for members the provider was never asked about:
    /// only admins get in without it.
    pub fn token_until(&self, id: Uuid, issuer: Option<&str>, now: u64) -> Option<u64> {
        let token = self.tokens.iter().find(|t| t.id == id)?;
        let admitted = self.role == Role::Admin || issuer.is_none_or(|issuer| self.linked(issuer));
        let until = issuer
            .and_then(|issuer| self.sso_ends(issuer))
            .map_or(token.expires, |ends| ends.min(token.expires));
        (self.active() && admitted && until > now).then_some(until)
    }

    /// Whether they can still sign in with what a session came from.
    fn has_method(&self, method: &SessionMethod) -> bool {
        match method {
            SessionMethod::Passkey(id) => self.passkeys().any(|p| p.id == *id),
            SessionMethod::Sso { issuer, subject } => {
                self.identities().any(|i| i.is(issuer, subject))
            }
        }
    }
}

impl Store {
    pub fn empty(rp_id: &str) -> Self {
        Self {
            rp_id: rp_id.to_owned(),
            members: Vec::new(),
            invites: Vec::new(),
            retired_handles: Vec::new(),
        }
    }

    /// Drop passkeys enrolled for another host.
    pub fn bind(&mut self, rp_id: &str) {
        if self.rp_id != rp_id {
            tracing::warn!(
                "team: passkeys were enrolled for a different host; members enroll again"
            );
            self.rp_id = rp_id.to_owned();
            for member in &mut self.members {
                member
                    .sign_in
                    .retain(|method| !matches!(method, SignInMethod::Passkey(_)));
            }
        }
    }

    /// Removes a member, retiring their handle.
    pub fn remove(&mut self, id: Uuid) -> Option<Member> {
        let index = self.members.iter().position(|m| m.id == id)?;
        let member = self.members.remove(index);
        if !member.handle.is_empty() {
            self.retired_handles.push(member.handle.clone());
        }
        Some(member)
    }

    /// Who `removed`'s work passes to: `by`, an active member other than
    /// them, else the first active admin other than them.
    pub fn successor(&self, removed: Uuid, by: Option<Uuid>) -> Option<Uuid> {
        let active = |m: &&Member| m.id != removed && m.active();
        by.and_then(|by| self.member(by))
            .filter(active)
            .or_else(|| {
                self.members
                    .iter()
                    .filter(active)
                    .find(|m| m.role == Role::Admin)
            })
            .map(|m| m.id)
    }

    /// Adds a member, with a new handle.
    pub fn add(&mut self, mut member: Member) {
        member.handle = self.new_handle(member.email.as_deref(), &member.name);
        self.members.push(member);
    }

    /// Gives members without a handle one (stores from before handles).
    /// Returns whether any changed.
    pub fn assign_handles(&mut self) -> bool {
        let mut changed = false;
        for index in 0..self.members.len() {
            if self.members[index].handle.is_empty() {
                let member = &self.members[index];
                let handle = self.new_handle(member.email.as_deref(), &member.name);
                self.members[index].handle = handle;
                changed = true;
            }
        }
        changed
    }

    /// A handle no member has: from the email's local part, else the name.
    fn new_handle(&self, email: Option<&str>, name: &str) -> String {
        let local = email.and_then(|email| email.split('@').next());
        let base = [local, Some(name)]
            .into_iter()
            .flatten()
            .map(handle_base)
            .find(|base| !base.is_empty())
            .unwrap_or_else(|| "member".to_owned());
        let taken = |handle: &str| {
            self.members.iter().any(|m| m.handle == handle)
                || self.retired_handles.iter().any(|h| h == handle)
        };
        if !taken(&base) {
            return base;
        }
        (2..)
            .map(|n| format!("{base}-{n}"))
            .find(|handle| !taken(handle))
            .unwrap()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let json = serde_json::to_vec(self).map_err(|e| e.to_string())?;
        if json.len() as u64 > LEGACY_LIMIT {
            return Err("restored state.users exceeds the 16 MiB import limit".into());
        }
        crate::persistence::write_private(path, &json)
    }

    pub fn member(&self, id: Uuid) -> Option<&Member> {
        self.members.iter().find(|m| m.id == id)
    }

    pub fn member_mut(&mut self, id: Uuid) -> Option<&mut Member> {
        self.members.iter_mut().find(|m| m.id == id)
    }

    /// The member the provider's account `subject` signs in.
    pub fn sso_member(&self, issuer: &str, subject: &str) -> Option<&Member> {
        self.members
            .iter()
            .find(|m| m.identities().any(|i| i.is(issuer, subject)))
    }

    /// Ends sessions from any provider but `issuer` (all of them without
    /// SSO). Returns whether there were any.
    pub fn end_other_sso_sessions(&mut self, issuer: Option<&str>) -> bool {
        let mut ended = false;
        for member in &mut self.members {
            member.sessions.retain(|s| match &s.method {
                SessionMethod::Sso { issuer: from, .. } if Some(from.as_str()) != issuer => {
                    ended = true;
                    false
                }
                _ => true,
            });
        }
        ended
    }

    /// With SSO, only admins sign in with passkeys. Ends other members'
    /// passkey sessions, and drops their passkeys once they are linked at
    /// `issuer`; until then, a passkey is how they link. Returns whether
    /// anything changed.
    pub fn settle_sso(&mut self, issuer: &str) -> bool {
        let mut changed = false;
        for member in self.members.iter_mut().filter(|m| m.role != Role::Admin) {
            let before = member.sessions.len() + member.sign_in.len();
            member
                .sessions
                .retain(|s| !matches!(s.method, SessionMethod::Passkey(_)));
            if member.linked(issuer) {
                member
                    .sign_in
                    .retain(|method| !matches!(method, SignInMethod::Passkey(_)));
            }
            changed |= before != member.sessions.len() + member.sign_in.len();
        }
        changed
    }

    /// Ends `id`'s access until they sign in through the provider again.
    pub fn suspend(&mut self, id: Uuid) {
        if let Some(member) = self.member_mut(id) {
            member.suspended = true;
            // Signing in again doesn't revive them.
            member.sessions.clear();
        }
    }

    /// Suspends members whose access at `issuer` ended with their last session
    /// from it, as there is no refresh token to ask about them with. A passkey
    /// session doesn't prolong it. Returns them.
    pub fn suspend_ended(&mut self, issuer: Option<&str>, now: u64) -> Vec<Uuid> {
        let ended = self.ended(issuer, now);
        for id in &ended {
            self.suspend(*id);
            tracing::info!(member = %id, "team: suspended: their last session ended, and there is no refresh token to check them with");
        }
        ended
    }

    /// Whom `suspend_ended` would suspend.
    pub fn ended(&self, issuer: Option<&str>, now: u64) -> Vec<Uuid> {
        let Some(issuer) = issuer else {
            return Vec::new();
        };
        self.members
            .iter()
            .filter(|m| !m.suspended && m.sso_ends(issuer).is_some_and(|ends| ends <= now))
            .map(|m| m.id)
            .collect()
    }

    /// Disables suspended members whom signing in at `issuer` can't restore,
    /// as the provider changed or SSO is off, so that only an admin lets them
    /// back in. Returns whether there were any.
    pub fn disable_stranded(&mut self, issuer: Option<&str>) -> bool {
        let mut changed = false;
        for member in self.members.iter_mut().filter(|m| m.suspended) {
            if !issuer.is_some_and(|issuer| member.linked(issuer)) {
                member.suspended = false;
                member.disabled = true;
                changed = true;
            }
        }
        changed
    }

    /// The active member whose live session `id` is, while what it signed
    /// in with is still theirs.
    pub fn signed_in(&self, id: &[u8; 16], now: u64) -> Option<&Member> {
        let id = b64().encode(id);
        self.members.iter().find(|m| {
            m.active()
                && m.sessions
                    .iter()
                    .any(|s| s.id == id && s.expires > now && m.has_method(&s.method))
        })
    }

    /// Records a new session for `member`, signed in with `method`, for
    /// `lifetime` seconds; its ID goes in the cookie.
    pub fn start_session(
        &mut self,
        member: Uuid,
        method: SessionMethod,
        now: u64,
        lifetime: u64,
    ) -> Option<[u8; 16]> {
        let member = self.member_mut(member)?;
        let mut id = [0u8; 16];
        aws_lc_rs::rand::fill(&mut id).ok()?;
        member.sessions.retain(|s| s.expires > now);
        if member.sessions.len() >= MAX_SESSIONS {
            member.sessions.remove(0);
        }
        member.sessions.push(MemberSession {
            id: b64().encode(id),
            method,
            created: now,
            expires: now + lifetime,
        });
        Some(id)
    }

    /// Ends session `id`. Returns whether there was one.
    pub fn end_session(&mut self, id: &[u8; 16]) -> bool {
        let id = b64().encode(id);
        self.members.iter_mut().any(|m| {
            let before = m.sessions.len();
            m.sessions.retain(|s| s.id != id);
            m.sessions.len() != before
        })
    }

    /// Ends every session, personal access token, and pending invite, as after a
    /// restore, which would bring back ones ended since.
    pub fn end_access(&mut self) {
        self.invites.clear();
        for member in &mut self.members {
            member.sessions.clear();
            member.tokens.clear();
        }
    }

    /// Whether a credential ID is enrolled for anyone.
    pub fn enrolled(&self, credential_id: &str) -> bool {
        self.members
            .iter()
            .any(|m| m.passkeys().any(|p| p.id == credential_id))
    }

    /// Records an invite for a new random code, which only the link holds,
    /// and returns the code. Refused while `MAX_INVITES` are pending, rather
    /// than revoking one already sent.
    pub fn invite(
        &mut self,
        role: Role,
        created_by: Option<Uuid>,
        now: u64,
    ) -> Result<String, String> {
        self.invites.retain(|i| i.expires > now);
        if self.invites.len() >= MAX_INVITES {
            return Err(format!(
                "{MAX_INVITES} invites are pending, the most there can be; revoke one first."
            ));
        }
        let mut code = [0u8; 16];
        aws_lc_rs::rand::fill(&mut code).map_err(|_| "No system randomness.".to_owned())?;
        let code = b64().encode(code);
        self.invites.push(Invite {
            audit_id: Some(Uuid::new_v4()),
            code_hash: code_hash(&code),
            role,
            created: now,
            expires: now + INVITE_LIFETIME,
            created_by,
        });
        Ok(code)
    }

    /// The pending invite `code` names.
    pub fn pending_invite(&self, code: &str, now: u64) -> Option<&Invite> {
        let hash = code_hash(code);
        self.invites.iter().find(|i| {
            i.expires > now
                && crate::auth::constant_time_eq(i.code_hash.as_bytes(), hash.as_bytes())
        })
    }

    /// Takes the pending invite whose code hashes to `hash`, spending it.
    pub fn take_invite(&mut self, hash: &str, now: u64) -> Option<Invite> {
        let index = self
            .invites
            .iter()
            .position(|i| i.expires > now && i.code_hash == hash)?;
        Some(self.invites.remove(index))
    }

    /// Drops invites whose creator is no longer an active admin, so
    /// disabling, removing, or demoting an admin revokes the links they
    /// sent. The access token's (`created_by: None`) stay.
    pub fn drop_orphaned_invites(&mut self) {
        let admins: Vec<Uuid> = self
            .members
            .iter()
            .filter(|m| m.role == Role::Admin && m.active())
            .map(|m| m.id)
            .collect();
        self.invites
            .retain(|i| i.created_by.is_none_or(|by| admins.contains(&by)));
    }

    /// Whether an active member with `role` has a passkey but no account
    /// linked at `issuer`.
    pub fn awaits_links(&self, issuer: &str, role: Role) -> bool {
        self.members.iter().any(|m| {
            m.role == role && m.active() && !m.linked(issuer) && m.passkeys().next().is_some()
        })
    }

    /// Whether an active admin has a passkey.
    pub fn has_admin(&self) -> bool {
        !self.needs_bootstrap()
    }

    /// Whether an active admin can sign in, by passkey or, with SSO, at the
    /// provider `issuer`.
    pub fn has_any_admin(&self, issuer: Option<&str>) -> bool {
        self.has_admin()
            || self
                .members
                .iter()
                .any(|m| m.role == Role::Admin && m.active() && issuer.is_some_and(|i| m.linked(i)))
    }

    /// Until an active admin has a passkey, one can be set up.
    pub fn needs_bootstrap(&self) -> bool {
        !self
            .members
            .iter()
            .any(|m| m.role == Role::Admin && m.active() && m.passkeys().next().is_some())
    }
}

/// The longest handle: a base and a number to tell it apart.
const MAX_HANDLE: usize = 48;

/// Whether `handle` is one `Store` could have given out: lowercase
/// `[a-z0-9-]`, not starting or ending with `-`, at most 48 long. Bases are
/// at most 32 long, leaving room for a number.
pub fn is_handle(handle: &str) -> bool {
    !handle.is_empty()
        && handle.len() <= MAX_HANDLE
        && !handle.starts_with('-')
        && !handle.ends_with('-')
        && handle
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Lowercase `[a-z0-9-]`, other characters as one `-`, at most 32 long.
pub fn handle_base(text: &str) -> String {
    let mut handle = String::new();
    for c in text.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            handle.push(c);
        } else if !handle.is_empty() && !handle.ends_with('-') {
            handle.push('-');
        }
    }
    handle.truncate(32);
    handle.trim_end_matches('-').to_owned()
}

/// What the store keeps of an invite code: SHA-256, base64url.
pub fn code_hash(code: &str) -> String {
    b64().encode(aws_lc_rs::digest::digest(
        &aws_lc_rs::digest::SHA256,
        code.as_bytes(),
    ))
}

/// A passkey for a credential an authenticator already holds (tests seed
/// members this way: `oodi team-seed`).
pub fn passkey_from_p256(credential_id: &[u8], x: &[u8], y: &[u8]) -> Result<Passkey, String> {
    let json = serde_json::json!({
        "cred": {
            "cred_id": b64().encode(credential_id),
            "cred": {
                "type_": "ES256",
                "key": { "EC_EC2": { "curve": "SECP256R1", "x": b64().encode(x), "y": b64().encode(y) } },
            },
            "counter": 0,
            "transports": null,
            "user_verified": true,
            "backup_eligible": false,
            "backup_state": false,
            "registration_policy": "required",
            "extensions": {},
            "attestation": { "data": "None", "metadata": "None" },
            "attestation_format": "none",
        }
    });
    serde_json::from_value(json).map_err(|e| format!("passkey: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connect::session;
    use crate::epics::Scratch;

    fn imported(dir: &Scratch) -> Store {
        crate::saved_state::Files::read(dir.path())
            .unwrap()
            .load(dir.path(), true)
            .unwrap()
            .database()
            .unwrap()
            .lock()
            .unwrap()
            .members()
            .unwrap()
    }

    fn member(role: Role, passkey: bool) -> Member {
        Member {
            id: Uuid::new_v4(),
            handle: String::new(),
            name: "Ada".into(),
            email: None,
            role,
            created: 0,
            invited_by: None,
            last_sign_in: None,
            photo: None,
            disabled: false,
            suspended: false,
            sign_in: if passkey {
                vec![SignInMethod::Passkey(MemberPasskey {
                    id: b64().encode(b"credential"),
                    label: "Chrome".into(),
                    created: 0,
                    last_used: None,
                    passkey: passkey_from_p256(b"credential", &[1; 32], &[2; 32]).unwrap(),
                })]
            } else {
                Vec::new()
            },
            sessions: Vec::new(),
            tokens: Vec::new(),
        }
    }

    #[test]
    fn handles_are_unique_and_kept() {
        let mut store = Store::empty("oodi.example.com");
        let mut ada = member(Role::Admin, false);
        ada.email = Some("Ada.Lovelace@example.com".into());
        store.add(ada);
        store.add(member(Role::Member, false));
        let mut again = member(Role::Member, false);
        again.name = "  Ada!! ".into();
        store.add(again);
        let mut nameless = member(Role::Member, false);
        nameless.name = "Ünï".into();
        store.add(nameless);
        let handles: Vec<_> = store.members.iter().map(|m| m.handle.as_str()).collect();
        assert_eq!(handles, ["ada-lovelace", "ada", "ada-2", "n"]);
        assert_eq!(handle_base("Ελένη"), "");
        let mut greek = member(Role::Member, false);
        greek.name = "Ελένη".into();
        store.add(greek);
        assert_eq!(store.members[4].handle, "member");
        // Renaming keeps it; a store from before handles gets them.
        store.members[0].name = "Grace".into();
        assert!(!store.assign_handles());
        assert_eq!(store.members[0].handle, "ada-lovelace");
        store.members[1].handle.clear();
        assert!(store.assign_handles());
        assert_eq!(store.members[1].handle, "ada");
        // Long names collide with room for the number, and name homes.
        let long = "a".repeat(40);
        for _ in 0..3 {
            let mut m = member(Role::Member, false);
            m.name = long.clone();
            store.add(m);
        }
        let handles: Vec<_> = store.members[5..]
            .iter()
            .map(|m| m.handle.clone())
            .collect();
        assert_eq!(
            handles,
            [
                "a".repeat(32),
                format!("{}-2", "a".repeat(32)),
                format!("{}-3", "a".repeat(32))
            ]
        );
        assert!(handles.iter().all(|h| is_handle(h)));
        // A removed member's handle isn't given out again.
        let id = store.members[1].id;
        assert_eq!(store.remove(id).unwrap().handle, "ada");
        let mut again = member(Role::Member, false);
        again.name = "Ada".into();
        store.add(again);
        assert_eq!(store.members.last().unwrap().handle, "ada-3");
        let dir = Scratch::new();
        let file = dir.path().join("state.users");
        store.save(&file).unwrap();
        let loaded = imported(&dir);
        assert_eq!(loaded.retired_handles, ["ada"]);
        assert!(!file.exists());
        for bad in ["", "-a", "a-", "A", "a/b", ".."] {
            assert!(!is_handle(bad), "{bad}");
        }
    }

    #[test]
    fn work_passes_to_the_remover_else_the_first_enabled_admin() {
        let mut store = Store::empty("oodi.example.com");
        let mut off = member(Role::Admin, true);
        off.disabled = true;
        let [off, ada, cy, bob] = [
            off,
            member(Role::Admin, true),
            member(Role::Admin, true),
            member(Role::Member, true),
        ]
        .map(|m| {
            let id = m.id;
            store.members.push(m);
            id
        });
        assert_eq!(store.successor(bob, Some(cy)), Some(cy));
        // The access token, themselves, a disabled or unknown remover.
        for by in [None, Some(bob), Some(off), Some(Uuid::new_v4())] {
            assert_eq!(store.successor(bob, by), Some(ada));
        }
        assert_eq!(store.successor(ada, None), Some(cy));
    }

    #[test]
    fn bootstrap_lasts_until_an_admin_can_sign_in() {
        let mut store = Store::empty("oodi.example.com");
        assert!(store.needs_bootstrap());
        store.members.push(member(Role::Member, true));
        store.members.push(member(Role::Admin, false));
        assert!(store.needs_bootstrap());
        let mut admin = member(Role::Admin, true);
        admin.disabled = true;
        store.members.push(admin);
        assert!(store.needs_bootstrap());
        store.members.last_mut().unwrap().disabled = false;
        assert!(!store.needs_bootstrap());
    }

    #[test]
    fn signing_out_ends_one_session() {
        let mut store = Store::empty("oodi.example.com");
        let ada = member(Role::Member, true);
        let id = ada.id;
        store.members.push(ada);
        let passkey = SessionMethod::Passkey(b64().encode(b"credential"));
        let lifetime = session::SESSION_LIFETIME.as_secs();
        let laptop = store
            .start_session(id, passkey.clone(), 1_000, lifetime)
            .unwrap();
        let phone = store
            .start_session(id, passkey.clone(), 1_000, lifetime)
            .unwrap();
        assert!(store.end_session(&laptop));
        assert!(!store.end_session(&laptop));
        assert!(store.signed_in(&laptop, 1_000).is_none());
        assert!(store.signed_in(&phone, 1_000).is_some());
        // Expired, or its passkey removed.
        assert!(store.signed_in(&phone, 1_000 + lifetime).is_none());
        store.members[0].sign_in.clear();
        assert!(store.signed_in(&phone, 1_000).is_none());
        // Bounded, oldest first.
        let mut store = Store::empty("oodi.example.com");
        store.members.push(member(Role::Member, true));
        let id = store.members[0].id;
        let first = store
            .start_session(id, passkey.clone(), 1_000, lifetime)
            .unwrap();
        for _ in 0..MAX_SESSIONS {
            store
                .start_session(id, passkey.clone(), 1_000, lifetime)
                .unwrap();
        }
        assert_eq!(store.members[0].sessions.len(), MAX_SESSIONS);
        assert!(store.signed_in(&first, 1_000).is_none());
    }

    #[test]
    fn invites_are_single_use_and_expire() {
        let mut store = Store::empty("oodi.example.com");
        let code = store.invite(Role::Member, None, 1_000).unwrap();
        assert!(!store.invites[0].code_hash.contains(&code));
        assert!(store.pending_invite("guess", 1_000).is_none());
        let hash = store
            .pending_invite(&code, 1_000)
            .unwrap()
            .code_hash
            .clone();
        assert!(store
            .pending_invite(&code, 1_000 + INVITE_LIFETIME)
            .is_none());
        assert!(store.take_invite(&hash, 1_000 + INVITE_LIFETIME).is_none());
        assert_eq!(store.take_invite(&hash, 1_000).unwrap().role, Role::Member);
        assert!(store.take_invite(&hash, 1_000).is_none());
        assert!(store.pending_invite(&code, 1_000).is_none());
        // Bounded: a full list refuses, keeping the links already sent;
        // expired ones make room.
        for _ in 0..MAX_INVITES {
            store.invite(Role::Admin, None, 2_000).unwrap();
        }
        let first = store.invites[0].code_hash.clone();
        assert!(store.invite(Role::Admin, None, 2_000).is_err());
        assert_eq!(store.invites.len(), MAX_INVITES);
        assert_eq!(store.invites[0].code_hash, first);
        store
            .invite(Role::Admin, None, 2_000 + INVITE_LIFETIME)
            .unwrap();
        assert_eq!(store.invites.len(), 1);
    }

    #[test]
    fn restored_legacy_store_stays_within_the_import_limit() {
        let dir = Scratch::new();
        let path = dir.path().join("state.users");
        let mut store = Store::empty("");
        let limit = LEGACY_LIMIT as usize;
        store.rp_id = "a".repeat(limit - serde_json::to_vec(&store).unwrap().len());
        store.end_access();
        store.save(&path).unwrap();
        assert_eq!(path.metadata().unwrap().len(), LEGACY_LIMIT);
        store.rp_id.push('a');
        assert!(store.save(&path).is_err());
        assert_eq!(path.metadata().unwrap().len(), LEGACY_LIMIT);
    }

    #[test]
    fn stores_round_trip_and_drop_passkeys_of_another_host() {
        let dir = Scratch::new();
        let file = dir.path().join("state.users");
        let mut store = Store::empty("oodi.example.com");
        let admin = member(Role::Admin, true);
        let id = admin.id;
        store.members.push(admin);
        let session = store
            .start_session(
                id,
                SessionMethod::Passkey(b64().encode(b"credential")),
                1_000,
                60,
            )
            .unwrap();
        store.save(&file).unwrap();
        let loaded = imported(&dir);
        assert!(loaded.signed_in(&session, 1_000).is_some());
        assert!(loaded.enrolled(&b64().encode(b"credential")));
        let mut moved = loaded;
        moved.bind("team.example.com");
        assert_eq!(moved.members.len(), 1);
        assert!(moved.signed_in(&session, 1_000).is_none());
        assert!(moved.needs_bootstrap());
        assert!(!file.exists());
    }

    /// Stores from before SSO, whose sessions name only a passkey.
    #[test]
    fn stores_from_before_sso_load_with_their_members_and_passkeys() {
        let dir = Scratch::new();
        let file = dir.path().join("state.users");
        let mut store = Store::empty("oodi.example.com");
        store.add(member(Role::Admin, true));
        let mut json = serde_json::to_value(&store).unwrap();
        let passkey = b64().encode(b"credential");
        json["members"][0]["sessions"] = serde_json::json!([
            { "id": b64().encode([7u8; 16]), "passkey": passkey, "created": 0, "expires": 2_000 }
        ]);
        crate::persistence::write_private(&file, json.to_string().as_bytes()).unwrap();
        let loaded = imported(&dir);
        assert!(loaded.enrolled(&passkey) && loaded.has_admin());
        assert!(loaded.signed_in(&[7; 16], 1_000).is_some());
        assert!(!file.exists());
    }

    #[test]
    fn sso_sessions_last_while_the_identity_and_issuer_do() {
        let mut store = Store::empty("oodi.example.com");
        let mut ada = member(Role::Member, false);
        let id = ada.id;
        ada.sign_in.push(SignInMethod::Sso(SsoIdentity {
            issuer: "https://idp".into(),
            subject: "ada".into(),
            created: 0,
            last_used: None,
            refresh_token: None,
            client_id: None,
            checked: None,
        }));
        store.members.push(ada);
        assert_eq!(store.sso_member("https://idp", "ada").unwrap().id, id);
        assert!(store.sso_member("https://other", "ada").is_none());
        let method = SessionMethod::Sso {
            issuer: "https://idp".into(),
            subject: "ada".into(),
        };
        let session = store.start_session(id, method.clone(), 0, 10).unwrap();
        // It survives the file.
        let json = serde_json::to_string(&store).unwrap();
        let mut store: Store = serde_json::from_str(&json).unwrap();
        assert!(store.signed_in(&session, 9).is_some());
        assert!(store.signed_in(&session, 10).is_none());
        assert!(!store.end_other_sso_sessions(Some("https://idp")));
        let mut unlinked = store.clone();
        unlinked.members[0].sign_in.clear();
        assert!(unlinked.signed_in(&session, 9).is_none());
        assert!(store.end_other_sso_sessions(None));
        assert!(store.signed_in(&session, 9).is_none());
        // An account at the provider isn't a passkey to fall back on.
        store.members[0].role = Role::Admin;
        assert!(!store.has_admin());
    }
}
