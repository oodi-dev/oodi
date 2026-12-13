//! The users store: `state.users` beside the state file, owner-only JSON.
//! Members, their roles and sign-in methods, and pending invites.

use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use webauthn_rs::prelude::{Passkey, Uuid};

use crate::connect::session;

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
    #[serde(default)]
    pub disabled: bool,
    /// A list, so SSO identities can join passkeys later.
    #[serde(default)]
    pub sign_in: Vec<SignInMethod>,
    /// Signed-in browsers; a session cookie names one, so signing out ends
    /// only that browser's.
    #[serde(default)]
    pub sessions: Vec<MemberSession>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct MemberSession {
    /// Random, base64url; what the cookie signs.
    pub id: String,
    /// The passkey it signed in with: removing that ends it.
    pub passkey: String,
    pub created: u64,
    pub expires: u64,
}

/// Sessions kept per member; the oldest go first.
const MAX_SESSIONS: usize = 32;
/// Invites last 72 hours.
pub const INVITE_LIFETIME: u64 = 72 * 60 * 60;
/// Pending invites at most.
pub const MAX_INVITES: usize = 100;

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SignInMethod {
    Passkey(MemberPasskey),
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

pub fn path(state_file: &Path) -> PathBuf {
    state_file.with_extension("users")
}

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
}

impl Member {
    pub fn passkeys(&self) -> impl Iterator<Item = &MemberPasskey> {
        self.sign_in.iter().map(|method| match method {
            SignInMethod::Passkey(passkey) => passkey,
        })
    }

    pub fn passkeys_mut(&mut self) -> impl Iterator<Item = &mut MemberPasskey> {
        self.sign_in.iter_mut().map(|method| match method {
            SignInMethod::Passkey(passkey) => passkey,
        })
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

    /// Loads the store; passkeys bound to another host are dropped, so their
    /// members enroll again.
    pub fn load(path: &Path, rp_id: &str) -> Result<Self, String> {
        let mut store = match crate::discovery::read_private_file(path, 16 * 1024 * 1024) {
            Ok(text) => serde_json::from_str::<Store>(&text)
                .map_err(|e| format!("{}: {e}", path.display()))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::empty(rp_id))
            }
            Err(error) => return Err(format!("{}: {error}", path.display())),
        };
        if store.rp_id != rp_id {
            tracing::warn!(
                "team: passkeys were enrolled for {}, not {rp_id}; members enroll again",
                store.rp_id
            );
            store.rp_id = rp_id.to_owned();
            for member in &mut store.members {
                member
                    .sign_in
                    .retain(|method| !matches!(method, SignInMethod::Passkey(_)));
            }
        }
        Ok(store)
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

    /// Who `removed`'s work passes to: `by`, an enabled member other than
    /// them, else the first enabled admin other than them.
    pub fn successor(&self, removed: Uuid, by: Option<Uuid>) -> Option<Uuid> {
        let enabled = |m: &&Member| m.id != removed && !m.disabled;
        by.and_then(|by| self.member(by))
            .filter(enabled)
            .or_else(|| {
                self.members
                    .iter()
                    .filter(enabled)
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
        let json = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::connect::write_private(path, &json)
    }

    pub fn member(&self, id: Uuid) -> Option<&Member> {
        self.members.iter().find(|m| m.id == id)
    }

    pub fn member_mut(&mut self, id: Uuid) -> Option<&mut Member> {
        self.members.iter_mut().find(|m| m.id == id)
    }

    /// The enabled member whose live session `id` is, while its passkey
    /// stays enrolled.
    pub fn signed_in(&self, id: &[u8; 16], now: u64) -> Option<&Member> {
        let id = b64().encode(id);
        self.members.iter().find(|m| {
            !m.disabled
                && m.sessions.iter().any(|s| {
                    s.id == id && s.expires > now && m.passkeys().any(|p| p.id == s.passkey)
                })
        })
    }

    /// Records a new session for `member`, signed in with `passkey`; its ID
    /// goes in the cookie.
    pub fn start_session(&mut self, member: Uuid, passkey: &str, now: u64) -> Option<[u8; 16]> {
        let member = self.member_mut(member)?;
        let mut id = [0u8; 16];
        aws_lc_rs::rand::fill(&mut id).ok()?;
        member.sessions.retain(|s| s.expires > now);
        if member.sessions.len() >= MAX_SESSIONS {
            member.sessions.remove(0);
        }
        member.sessions.push(MemberSession {
            id: b64().encode(id),
            passkey: passkey.to_owned(),
            created: now,
            expires: now + session::SESSION_LIFETIME.as_secs(),
        });
        Some(id)
    }

    /// Ends session `id`, returning it and its member to put back if the
    /// store can't be saved.
    pub fn end_session(&mut self, id: &[u8; 16]) -> Option<(Uuid, MemberSession)> {
        let id = b64().encode(id);
        self.members.iter_mut().find_map(|m| {
            let index = m.sessions.iter().position(|s| s.id == id)?;
            Some((m.id, m.sessions.remove(index)))
        })
    }

    /// Drops session `id`, or puts one `end_session` took back.
    pub fn restore_session(&mut self, member: Uuid, session: MemberSession) {
        if let Some(member) = self.member_mut(member) {
            member.sessions.push(session);
        }
    }

    /// Forgets a session `start_session` just recorded.
    pub fn forget_session(&mut self, id: &[u8; 16]) {
        self.end_session(id);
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

    /// Drops invites whose creator is no longer an enabled admin, so
    /// disabling, removing, or demoting an admin revokes the links they
    /// sent. The access token's (`created_by: None`) stay.
    pub fn drop_orphaned_invites(&mut self) {
        let admins: Vec<Uuid> = self
            .members
            .iter()
            .filter(|m| m.role == Role::Admin && !m.disabled)
            .map(|m| m.id)
            .collect();
        self.invites
            .retain(|i| i.created_by.is_none_or(|by| admins.contains(&by)));
    }

    /// Whether an enabled admin can sign in.
    pub fn has_admin(&self) -> bool {
        !self.needs_bootstrap()
    }

    /// Until an enabled admin can sign in, the access token sets one up.
    pub fn needs_bootstrap(&self) -> bool {
        !self
            .members
            .iter()
            .any(|m| m.role == Role::Admin && !m.disabled && m.passkeys().next().is_some())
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
            disabled: false,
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
        let file = std::env::temp_dir().join(format!("oodi-users-{}.users", Uuid::new_v4()));
        store.save(&file).unwrap();
        let loaded = Store::load(&file, "oodi.example.com").unwrap();
        assert_eq!(loaded.retired_handles, ["ada"]);
        std::fs::remove_file(file).unwrap();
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
        let passkey = b64().encode(b"credential");
        let laptop = store.start_session(id, &passkey, 1_000).unwrap();
        let phone = store.start_session(id, &passkey, 1_000).unwrap();
        assert!(store.end_session(&laptop).is_some());
        assert!(store.end_session(&laptop).is_none());
        assert!(store.signed_in(&laptop, 1_000).is_none());
        assert!(store.signed_in(&phone, 1_000).is_some());
        // Expired, or its passkey removed.
        let lifetime = session::SESSION_LIFETIME.as_secs();
        assert!(store.signed_in(&phone, 1_000 + lifetime).is_none());
        store.members[0].sign_in.clear();
        assert!(store.signed_in(&phone, 1_000).is_none());
        // Bounded, oldest first.
        let mut store = Store::empty("oodi.example.com");
        store.members.push(member(Role::Member, true));
        let id = store.members[0].id;
        let first = store.start_session(id, &passkey, 1_000).unwrap();
        for _ in 0..MAX_SESSIONS {
            store.start_session(id, &passkey, 1_000).unwrap();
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
    fn stores_round_trip_and_drop_passkeys_of_another_host() {
        let dir = std::env::temp_dir().join(format!("oodi-users-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = path(&dir.join("state.json"));
        let mut store = Store::empty("oodi.example.com");
        let admin = member(Role::Admin, true);
        let id = admin.id;
        store.members.push(admin);
        let session = store
            .start_session(id, &b64().encode(b"credential"), 1_000)
            .unwrap();
        store.save(&file).unwrap();
        let loaded = Store::load(&file, "oodi.example.com").unwrap();
        assert!(loaded.signed_in(&session, 1_000).is_some());
        assert!(loaded.enrolled(&b64().encode(b"credential")));
        let moved = Store::load(&file, "team.example.com").unwrap();
        assert_eq!(moved.members.len(), 1);
        assert!(moved.signed_in(&session, 1_000).is_none());
        assert!(moved.needs_bootstrap());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
