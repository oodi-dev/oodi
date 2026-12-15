//! Team mode's REST API: invites and members for admins (Settings →
//! Members, `oodi invite`), and each member's own account (Settings →
//! Account). Changes go through `Team::change`, which saves the store and
//! cuts the connections of sessions they end.

use axum::{
    extract::Path,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use webauthn_rs::prelude::{RegisterPublicKeyCredential, Uuid};

use super::removal::{self, MemberRemoval};
use super::users::{Role, SessionMethod, Store, INVITE_LIFETIME};
use super::{not_a_member, session, team, Team, MAX_LABEL, MEMBER_COOKIE};
#[cfg(test)]
use crate::api::Binary;
use crate::auth::Principal;
use crate::connect::passkeys::Refusal;
use crate::connection::Connection;

/// A member, as admins see them.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct MemberView {
    pub id: Uuid,
    pub name: String,
    pub email: Option<String>,
    pub role: Role,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub created: u64,
    /// The admin who invited them; `null` for the first admin.
    pub invited_by: Option<String>,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub last_sign_in: Option<u64>,
    pub disabled: bool,
    /// Whether they have no access until they sign in through the identity
    /// provider again: it no longer admits them, or it gave oodi no way to
    /// check and their last session ended.
    pub suspended: bool,
    /// How many passkeys they can sign in with. With single sign-on, only
    /// admins can; others use theirs once, to link their account.
    pub passkeys: usize,
    /// Whether they sign in through the identity provider, which then sets
    /// their role.
    pub linked: bool,
    /// When it last said it admits them, at a sign-in or an hourly check, in
    /// Unix seconds. `null` if never, or for anyone not linked.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub checked: Option<u64>,
    /// Why the latest check got no answer, if it didn't. That suspends
    /// nobody.
    pub check_error: Option<String>,
}

/// A pending invite. Its code is only in the link, shown once.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct InviteView {
    /// Names the invite for revoking; not its code.
    pub id: String,
    pub role: Role,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub created: u64,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub expires: u64,
    /// The admin who made it; `null` for the access token.
    pub created_by: Option<String>,
}

/// A new invite and its link, which can't be shown again.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct CreatedInvite {
    /// `<team url>/team/join#<code>`: single use.
    pub url: String,
    pub invite: InviteView,
}

/// The signed-in member's own account.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct Account {
    pub id: Uuid,
    pub name: String,
    pub email: Option<String>,
    pub role: Role,
    /// Names their home; never changes.
    pub handle: String,
    /// Their home, which their panes start with as `HOME`.
    pub home: Option<String>,
    /// The identity provider's name with single sign-on (Microsoft, Google).
    /// Only admins have passkeys then.
    pub sso: Option<String>,
    /// Whether they sign in through it.
    pub linked: bool,
    pub passkeys: Vec<AccountPasskey>,
}

#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct AccountPasskey {
    /// The credential ID, base64url.
    pub id: String,
    pub label: String,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub created: u64,
    /// Unix seconds.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub last_used: Option<u64>,
    /// Whether this browser signed in with it: removing it signs it out.
    pub current: bool,
}

#[derive(Deserialize, Default)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct NewInvite {
    /// The role the new member gets; `member` if left out.
    #[serde(default)]
    pub role: Option<Role>,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct MemberChange {
    /// A new role.
    #[serde(default)]
    pub role: Option<Role>,
    /// Disabling a member ends their sessions and closes every connection
    /// they opened; they can't sign in until enabled again.
    #[serde(default)]
    pub disabled: Option<bool>,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct AccountChange {
    #[serde(default)]
    pub name: Option<String>,
    /// An empty string removes it.
    #[serde(default)]
    pub email: Option<String>,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct PasskeyChange {
    pub label: String,
}

/// A started passkey enrollment, for `navigator.credentials.create`.
#[derive(Serialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct PasskeyCeremony {
    /// Sealed state to send back with the credential.
    pub ceremony: String,
    /// WebAuthn's `PublicKeyCredentialCreationOptions` in JSON form, under
    /// `publicKey`.
    #[cfg_attr(test, schema(value_type = Object))]
    pub options: serde_json::Value,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct PasskeyFinish {
    /// `ceremony` from the start.
    pub ceremony: String,
    /// The new credential, as `PublicKeyCredential.toJSON()` gives it.
    #[cfg_attr(test, schema(value_type = Object))]
    pub credential: RegisterPublicKeyCredential,
}

fn forbidden() -> Refusal {
    Refusal(StatusCode::FORBIDDEN, "Only an admin can do this.".into())
}

fn no_member() -> Refusal {
    Refusal(StatusCode::NOT_FOUND, "No such member.".into())
}

impl Team {
    fn member_view(&self, store: &Store, id: Uuid) -> Option<MemberView> {
        let member = store.member(id)?;
        Some(MemberView {
            id: member.id,
            name: member.name.clone(),
            email: member.email.clone(),
            role: member.role,
            created: member.created,
            invited_by: member
                .invited_by
                .and_then(|by| store.member(by))
                .map(|by| by.name.clone()),
            last_sign_in: member.last_sign_in,
            disabled: member.disabled,
            suspended: member.suspended,
            passkeys: member.passkeys().count(),
            linked: self.issuer().is_some_and(|issuer| member.linked(issuer)),
            checked: self
                .issuer()
                .and_then(|issuer| member.identities().find(|i| i.issuer == issuer))
                .and_then(|identity| identity.checked),
            check_error: self.check_error(id),
        })
    }

    fn invite_view(store: &Store, invite: &super::users::Invite) -> InviteView {
        InviteView {
            id: invite.code_hash.clone(),
            role: invite.role,
            created: invite.created,
            expires: invite.expires,
            created_by: invite
                .created_by
                .and_then(|by| store.member(by))
                .map(|by| by.name.clone()),
        }
    }

    /// Refuses principals that aren't admins, and personal access tokens,
    /// even an admin's.
    pub(super) fn admin(&self, principal: Option<&Principal>) -> Result<Option<Uuid>, Refusal> {
        match principal {
            Some(Principal::Token { .. }) => Err(Refusal(
                StatusCode::FORBIDDEN,
                "Personal access tokens can't manage members or invites. Use Settings → Members."
                    .into(),
            )),
            Some(principal) if self.is_admin(principal) => Ok(principal.member()),
            _ => Err(forbidden()),
        }
    }

    pub(crate) fn members(&self) -> Vec<MemberView> {
        let store = self.store();
        store
            .members
            .iter()
            .filter_map(|m| self.member_view(&store, m.id))
            .collect()
    }

    pub(crate) fn invites(&self) -> Vec<InviteView> {
        let store = self.store();
        let now = session::now();
        store
            .invites
            .iter()
            .filter(|i| i.expires > now)
            .map(|i| Self::invite_view(&store, i))
            .collect()
    }

    pub(crate) fn create_invite(
        &self,
        role: Role,
        created_by: Option<Uuid>,
    ) -> Result<CreatedInvite, Refusal> {
        self.takes_invites()?;
        let created = self.change(None, |store| {
            let code = store
                .invite(role, created_by, session::now())
                .map_err(|error| Refusal(StatusCode::CONFLICT, error))?;
            let invite = Self::invite_view(store, store.invites.last().unwrap());
            Ok(CreatedInvite {
                url: format!("{}/team/join#{code}", self.origin),
                invite,
            })
        })?;
        tracing::info!(?role, "team: invite created");
        Ok(created)
    }

    pub(crate) fn revoke_invite(&self, id: &str) -> Result<(), Refusal> {
        self.change(None, |store| {
            let index = store
                .invites
                .iter()
                .position(|i| i.code_hash == id)
                .ok_or_else(|| Refusal(StatusCode::NOT_FOUND, "No such invite.".into()))?;
            store.invites.remove(index);
            Ok(())
        })
    }

    pub(crate) fn change_member(
        &self,
        id: Uuid,
        change: &MemberChange,
        keep: Option<&Connection>,
    ) -> Result<MemberView, Refusal> {
        let view = self.change(keep, |store| {
            let member = store.member_mut(id).ok_or_else(no_member)?;
            if let Some(role) = change.role {
                if let Some(provider) = self.sso() {
                    if role != member.role && member.linked(provider.issuer()) {
                        return Err(Refusal(
                            StatusCode::CONFLICT,
                            format!(
                                "{} sets this member's role; change it there.",
                                provider.name()
                            ),
                        ));
                    }
                }
                member.role = role;
            }
            if let Some(disabled) = change.disabled {
                if disabled && !member.disabled {
                    // Enabling again doesn't revive them.
                    member.sessions.clear();
                }
                member.disabled = disabled;
            }
            Ok(self.member_view(store, id).unwrap())
        })?;
        tracing::info!(member = %id, role = ?view.role, disabled = view.disabled, "team: member changed");
        Ok(view)
    }

    /// What removing `id` would affect, `by` removing them: refused as
    /// removing them would be.
    pub(crate) async fn removal(
        &self,
        id: Uuid,
        by: Option<Uuid>,
    ) -> Result<MemberRemoval, Refusal> {
        let (mut removal, _, _) = self.plan_removal(&self.store(), id, by)?;
        if let Some(state) = self.state.get() {
            removal::count(&*state.read().await, id, &mut removal);
        }
        Ok(removal)
    }

    /// Who `id`'s work passes to, and their home; refused for an unknown
    /// member, or the last enabled admin who can sign in.
    fn plan_removal(
        &self,
        store: &Store,
        id: Uuid,
        by: Option<Uuid>,
    ) -> Result<(MemberRemoval, Option<Uuid>, Option<std::path::PathBuf>), Refusal> {
        // Checked again under the manager's lock: they may have changed.
        if let Some(by) = by {
            if !store
                .member(by)
                .is_some_and(|m| m.role == Role::Admin && m.active())
            {
                return Err(forbidden());
            }
        }
        let member = store.member(id).ok_or_else(no_member)?;
        let home = super::homes::home_of(&member.handle);
        let mut next = store.clone();
        next.remove(id);
        self.keeps_admin(store, &next)?;
        let to = store.successor(id, by);
        let removal = MemberRemoval {
            sso: self.sso().is_some(),
            linked: self.issuer().is_some_and(|issuer| member.linked(issuer)),
            to: to
                .and_then(|to| store.member(to))
                .map(super::MemberName::from),
            home: home
                .as_ref()
                .filter(|home| home.symlink_metadata().is_ok())
                .map(|home| home.display().to_string()),
            ..MemberRemoval::default()
        };
        Ok((removal, to, home))
    }

    /// Removes `id`, `by` removing them: their work passes to `by` (or the
    /// first enabled admin), their panes close, and their home is archived.
    /// Runs to the end even if the request is dropped.
    pub(crate) async fn remove_member(
        self: &std::sync::Arc<Self>,
        id: Uuid,
        by: Option<Uuid>,
        keep: Option<Connection>,
    ) -> Result<MemberRemoval, Refusal> {
        let team = self.clone();
        crate::audit::spawn(async move { team.remove_now(id, by, keep.as_ref()).await })
            .await
            .map_err(|error| {
                Refusal(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Removing the member failed: {error}"),
                )
            })?
    }

    async fn remove_now(
        &self,
        id: Uuid,
        by: Option<Uuid>,
        keep: Option<&Connection>,
    ) -> Result<MemberRemoval, Refusal> {
        // One lock for the whole change: removals, runner passes, and work
        // being published take turns with it, and the plan is checked again
        // under it.
        let mut mgr = match self.state.get() {
            Some(state) => Some(state.write().await),
            None => None,
        };
        let (mut removal, to, home, handed) = {
            let mut store = self.store();
            let (plan, to, home) = self.plan_removal(&store, id, by)?;
            let mut next = store.clone();
            next.remove(id).ok_or_else(no_member)?;
            self.prepare_change(&store, &mut next)?;
            let failed = |error: String| Refusal(StatusCode::INTERNAL_SERVER_ERROR, error);
            let handed = match mgr.as_deref() {
                Some(mgr) => mgr
                    .tasks
                    .reassign(&mgr.epics, &next, id, to)
                    .map_err(failed)?,
                None => {
                    crate::saved_state::save_members(&self.db, &next).map_err(failed)?;
                    removal::Handed::default()
                }
            };
            *store = next;
            self.saved(&store);
            self.cut_ended(&store, keep);
            (plan, to, home, handed)
        };
        removal.tasks = handed.tasks.len();
        removal.epics = handed.epics.len();
        if let Some(mgr) = mgr.as_deref_mut() {
            removal.workspaces = removal::standalone(mgr, &handed.workspaces);
            removal.panes = removal::close_panes(mgr, id, to).await;
        }
        drop(mgr);
        if let Some(home) = home {
            let date = removal::today();
            let archived =
                tokio::task::spawn_blocking(move || super::homes::archive(&home, &date)).await;
            match archived.unwrap_or_else(|e| Err(e.to_string())) {
                Ok(to) => removal.archived = to.map(|to| to.display().to_string()),
                Err(error) => {
                    tracing::warn!(member = %id, "team: archiving a removed member's home: {error}");
                    removal.archive_error = Some(error);
                }
            }
        }
        tracing::info!(
            member = %id,
            to = ?to,
            panes = removal.panes,
            tasks = removal.tasks,
            epics = removal.epics,
            workspaces = removal.workspaces,
            archived = ?removal.archived,
            "team: member removed"
        );
        Ok(removal)
    }

    /// The passkey the session a request's cookie names came from, if it is
    /// `member`'s and did.
    fn current_passkey(&self, store: &Store, member: Uuid, headers: &HeaderMap) -> Option<String> {
        let id = self.session_id(headers)?;
        let signed_in = store.signed_in(&id, session::now())?;
        let id = super::b64().encode(id);
        (signed_in.id == member)
            .then(|| signed_in.sessions.iter().find(|s| s.id == id))
            .flatten()
            .and_then(|s| match &s.method {
                SessionMethod::Passkey(id) => Some(id.clone()),
                SessionMethod::Sso { .. } => None,
            })
    }

    fn account_in(&self, store: &Store, member: Uuid, headers: &HeaderMap) -> Option<Account> {
        let current = self.current_passkey(store, member, headers);
        let member = store.member(member)?;
        Some(Account {
            id: member.id,
            name: member.name.clone(),
            email: member.email.clone(),
            role: member.role,
            handle: member.handle.clone(),
            home: super::homes::home_of(&member.handle).map(|home| home.display().to_string()),
            sso: self.provider_name(),
            linked: self.issuer().is_some_and(|issuer| member.linked(issuer)),
            passkeys: member
                .passkeys()
                .map(|p| AccountPasskey {
                    id: p.id.clone(),
                    label: p.label.clone(),
                    created: p.created,
                    last_used: p.last_used,
                    current: current.as_deref() == Some(p.id.as_str()),
                })
                .collect(),
        })
    }

    pub(crate) fn account(&self, member: Uuid, headers: &HeaderMap) -> Result<Account, Refusal> {
        let store = self.store();
        self.account_in(&store, member, headers)
            .ok_or_else(not_a_member)
    }

    pub(crate) fn change_account(
        &self,
        member: Uuid,
        change: &AccountChange,
    ) -> Result<(), Refusal> {
        self.change(None, |store| {
            let entry = store.member_mut(member).ok_or_else(not_a_member)?;
            let name = change.name.as_deref().unwrap_or(&entry.name).to_owned();
            let email = match &change.email {
                Some(email) => email.clone(),
                None => entry.email.clone().unwrap_or_default(),
            };
            let (name, email) = super::profile(&name, &email, false)?;
            entry.name = name;
            entry.email = email;
            Ok(())
        })
    }

    pub(crate) fn rename_passkey(
        &self,
        member: Uuid,
        passkey: &str,
        label: &str,
    ) -> Result<(), Refusal> {
        let label = label.trim();
        if label.is_empty() || label.chars().count() > MAX_LABEL {
            return Err(Refusal(
                StatusCode::BAD_REQUEST,
                format!("Give a name of at most {MAX_LABEL} characters."),
            ));
        }
        self.change(None, |store| {
            let entry = store
                .member_mut(member)
                .ok_or_else(not_a_member)?
                .passkeys_mut()
                .find(|p| p.id == passkey)
                .ok_or_else(no_passkey)?;
            entry.label = label.to_owned();
            Ok(())
        })
    }

    /// Removes one of `member`'s passkeys, never the last unless they sign in
    /// through the provider; sessions signed in with it end, and their
    /// connections close.
    pub(crate) fn remove_passkey(
        &self,
        member: Uuid,
        passkey: &str,
        keep: Option<&Connection>,
    ) -> Result<(), Refusal> {
        self.change(keep, |store| {
            let entry = store.member_mut(member).ok_or_else(not_a_member)?;
            if !entry.passkeys().any(|p| p.id == passkey) {
                return Err(no_passkey());
            }
            let linked = self.issuer().is_some_and(|issuer| entry.linked(issuer));
            if entry.passkeys().count() <= 1 && !linked {
                return Err(Refusal(
                    StatusCode::CONFLICT,
                    "This is your last passkey; add another before removing it.".into(),
                ));
            }
            entry.sign_in.retain(|method| match method {
                super::users::SignInMethod::Passkey(p) => p.id != passkey,
                super::users::SignInMethod::Sso(_) => true,
            });
            entry
                .sessions
                .retain(|s| !matches!(&s.method, SessionMethod::Passkey(id) if id == passkey));
            Ok(())
        })?;
        tracing::info!(%member, "team: passkey removed");
        Ok(())
    }

    /// Ends every session of `member`'s, closing their connections but
    /// `keep`.
    pub(crate) fn sign_out_everywhere(
        &self,
        member: Uuid,
        keep: Option<&Connection>,
    ) -> Result<(), Refusal> {
        self.change(keep, |store| {
            store
                .member_mut(member)
                .ok_or_else(not_a_member)?
                .sessions
                .clear();
            Ok(())
        })?;
        tracing::info!(%member, "team: signed out everywhere");
        Ok(())
    }
}

fn no_passkey() -> Refusal {
    Refusal(StatusCode::NOT_FOUND, "No such passkey.".into())
}

/// The member a request acts as; refused for the access token and guests.
fn member(principal: Option<&Principal>) -> Result<Uuid, Refusal> {
    principal
        .and_then(Principal::member)
        .ok_or_else(not_a_member)
}

/// `member`, for changing passkeys: refused for personal access tokens.
pub(super) fn passkey_member(principal: Option<&Principal>) -> Result<Uuid, Refusal> {
    if matches!(principal, Some(Principal::Token { .. })) {
        return Err(Refusal(
            StatusCode::FORBIDDEN,
            "Personal access tokens can't manage passkeys. Use Settings → Account.".into(),
        ));
    }
    member(principal)
}

/// `account` as `principal` may see it: personal access tokens have nothing
/// to do with passkeys.
fn account_for(principal: Option<&Principal>, mut account: Account) -> Account {
    if matches!(principal, Some(Principal::Token { .. })) {
        account.passkeys.clear();
    }
    account
}

type P = Option<Extension<Principal>>;
type C = Option<Extension<Connection>>;

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/team/members",
    tag = "Team",
    operation_id = "list-members",
    security(("token" = []), ("member" = [])),
    summary = "List members",
    description = "Team mode's members, with their roles and how many passkeys each has. With single sign-on, also whether they have to sign in through the identity provider again before they have access (`suspended`), when it last admitted them (`checked`), and why the latest check failed (`check_error`). Admins only.",
    responses(
        (status = 200, description = "Members", body = Vec<MemberView>),
        (status = 403, description = "Not an admin", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn list_members(principal: P) -> Result<Json<Vec<MemberView>>, Refusal> {
    let team = team()?;
    team.admin(principal.as_deref())?;
    Ok(Json(team.members()))
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/members/{member_id}",
    tag = "Team",
    operation_id = "change-a-member",
    security(("token" = []), ("member" = [])),
    summary = "Change a member",
    description = "Changes a member's role, or disables or enables them. Disabling ends their sessions and closes every connection they opened. With single sign-on, the provider sets the role of everyone who signs in through it. At least one enabled admin with a passkey must remain. Admins only.",
    params(("member_id", description = "Member ID")),
    request_body = MemberChange,
    responses(
        (status = 200, description = "The member, changed", body = MemberView),
        (status = 403, description = "Not an admin", body = String, content_type = "text/plain"),
        (status = 404, description = "No such member, or team mode is off", body = String, content_type = "text/plain"),
        (status = 409, description = "No enabled admin would remain, or the identity provider sets their role", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn change_member(
    principal: P,
    connection: C,
    Path(member_id): Path<Uuid>,
    Json(change): Json<MemberChange>,
) -> Result<Json<MemberView>, Refusal> {
    let team = team()?;
    team.admin(principal.as_deref())?;
    Ok(Json(team.change_member(
        member_id,
        &change,
        connection.as_deref(),
    )?))
}

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/team/members/{member_id}/removal",
    tag = "Team",
    operation_id = "preview-removing-a-member",
    security(("token" = []), ("member" = [])),
    summary = "Preview removing a member",
    description = "What removing a member would affect: how many panes close, how many tasks, epics, and standalone workspaces pass to you (with the access token: to the first enabled admin), and the home that is archived. Admins only.",
    params(("member_id", description = "Member ID")),
    responses(
        (status = 200, description = "What removing them affects", body = MemberRemoval),
        (status = 403, description = "Not an admin", body = String, content_type = "text/plain"),
        (status = 404, description = "No such member, or team mode is off", body = String, content_type = "text/plain"),
        (status = 409, description = "No enabled admin would remain", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn preview_removal(
    principal: P,
    Path(member_id): Path<Uuid>,
) -> Result<Json<MemberRemoval>, Refusal> {
    let team = team()?;
    let by = team.admin(principal.as_deref())?;
    Ok(Json(team.removal(member_id, by).await?))
}

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/team/members/{member_id}/avatar",
    tag = "Team",
    operation_id = "get-member-photo",
    security(("token" = []), ("member" = [])),
    summary = "Get a member's photo",
    description = "Their profile photo, which oodi fetched from the identity provider when they last signed in through it: a PNG, JPEG, or WebP of at most 1 MiB. For every member, not only admins. Revalidate it with its `ETag`.",
    params(("member_id", description = "Member ID")),
    responses(
        (status = 200, description = "The photo", content((inline(Binary) = "image/png"), (inline(Binary) = "image/jpeg"), (inline(Binary) = "image/webp"))),
        (status = 304, description = "The one `If-None-Match` names is current"),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "No such member, no photo of them, or team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn member_photo(
    principal: P,
    headers: HeaderMap,
    Path(member_id): Path<Uuid>,
) -> Result<Response, Refusal> {
    team()?
        .avatar(principal.as_deref(), &headers, member_id)
        .await
}

#[cfg_attr(test, utoipa::path(
    delete,
    path = "/api/team/members/{member_id}",
    tag = "Team",
    operation_id = "remove-a-member",
    security(("token" = []), ("member" = [])),
    summary = "Remove a member",
    description = "Removes a member with their passkeys, and closes every connection they opened. Their tasks, epics, and standalone workspaces pass to you (with the access token: to the first enabled admin); steps already running stop with their panes and run as the new owner once restarted. Their panes and the popups over them close. Their home moves to `<homes>/.archived/<handle>-<date>`, never deleted. With single sign-on (`sso`), they can come back as a new member for as long as the identity provider lets them in. Disabling keeps out one who signs in through it (`linked`). At least one enabled admin with a passkey must remain. Admins only.",
    params(("member_id", description = "Member ID")),
    responses(
        (status = 200, description = "Removed: what was affected", body = MemberRemoval),
        (status = 403, description = "Not an admin", body = String, content_type = "text/plain"),
        (status = 404, description = "No such member, or team mode is off", body = String, content_type = "text/plain"),
        (status = 409, description = "No enabled admin would remain", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn remove_member(
    principal: P,
    connection: C,
    Path(member_id): Path<Uuid>,
) -> Result<Json<MemberRemoval>, Refusal> {
    let team = team()?;
    let by = team.admin(principal.as_deref())?;
    Ok(Json(
        team.remove_member(member_id, by, connection.map(|c| c.0))
            .await?,
    ))
}

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/team/invites",
    tag = "Team",
    operation_id = "list-invites",
    security(("token" = []), ("member" = [])),
    summary = "List pending invites",
    description = "Invites not yet used or expired. Admins only.",
    responses(
        (status = 200, description = "Pending invites", body = Vec<InviteView>),
        (status = 403, description = "Not an admin", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn list_invites(principal: P) -> Result<Json<Vec<InviteView>>, Refusal> {
    let team = team()?;
    team.admin(principal.as_deref())?;
    Ok(Json(team.invites()))
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/invites",
    tag = "Team",
    operation_id = "create-an-invite",
    security(("token" = []), ("member" = [])),
    summary = "Invite a member",
    description = "Makes a single-use invite link, `<team url>/team/join#<code>`, valid for 72 hours, as `oodi invite` does. At most 100 can be pending. Whoever opens it gives a name and email and enrolls a passkey. The code is only in the link, which can't be shown again. Refused with single sign-on, where the identity provider decides who joins. Admins only.",
    request_body = NewInvite,
    responses(
        (status = 201, description = "The invite and its link", body = CreatedInvite),
        (status = 409, description = "100 invites are pending, the most there can be, or single sign-on is on", body = String, content_type = "text/plain"),
        (status = 403, description = "Not an admin", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn create_invite(
    principal: P,
    Json(request): Json<NewInvite>,
) -> Result<Response, Refusal> {
    let team = team()?;
    let by = team.admin(principal.as_deref())?;
    let created = team.create_invite(request.role.unwrap_or(Role::Member), by)?;
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(created),
    )
        .into_response())
}

#[cfg_attr(test, utoipa::path(
    delete,
    path = "/api/team/invites/{invite_id}",
    tag = "Team",
    operation_id = "revoke-an-invite",
    security(("token" = []), ("member" = [])),
    summary = "Revoke an invite",
    description = "Its link no longer works. Admins only.",
    params(("invite_id", description = "Invite ID, from the list")),
    responses(
        (status = 204, description = "Revoked"),
        (status = 403, description = "Not an admin", body = String, content_type = "text/plain"),
        (status = 404, description = "No such invite, or team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn revoke_invite(
    principal: P,
    Path(invite_id): Path<String>,
) -> Result<StatusCode, Refusal> {
    let team = team()?;
    team.admin(principal.as_deref())?;
    team.revoke_invite(&invite_id)?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/team/account",
    tag = "Team",
    operation_id = "get-account",
    security(("member" = [])),
    summary = "Your account",
    description = "The signed-in member's name, email, role, and passkeys. Members only: the access token has no account. For a personal access token, `passkeys` is always empty.",
    responses(
        (status = 200, description = "The account", body = Account),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn get_account(
    principal: P,
    headers: HeaderMap,
) -> Result<Json<Account>, Refusal> {
    let team = team()?;
    let member = member(principal.as_deref())?;
    let account = team.account(member, &headers)?;
    Ok(Json(account_for(principal.as_deref(), account)))
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/account",
    tag = "Team",
    operation_id = "change-account",
    security(("member" = [])),
    summary = "Change your name or email",
    description = "For a personal access token, the reply's `passkeys` is always empty.",
    request_body = AccountChange,
    responses(
        (status = 200, description = "The account, changed", body = Account),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn change_account(
    principal: P,
    headers: HeaderMap,
    Json(change): Json<AccountChange>,
) -> Result<Json<Account>, Refusal> {
    let team = team()?;
    let member = member(principal.as_deref())?;
    team.change_account(member, &change)?;
    let account = team.account(member, &headers)?;
    Ok(Json(account_for(principal.as_deref(), account)))
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/account/passkeys/{passkey_id}",
    tag = "Team",
    operation_id = "rename-a-passkey",
    security(("member" = [])),
    summary = "Rename one of your passkeys",
    params(("passkey_id", description = "Passkey ID")),
    request_body = PasskeyChange,
    responses(
        (status = 200, description = "The account, changed", body = Account),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "No such passkey, or team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn rename_passkey(
    principal: P,
    headers: HeaderMap,
    Path(passkey_id): Path<String>,
    Json(change): Json<PasskeyChange>,
) -> Result<Json<Account>, Refusal> {
    let team = team()?;
    let member = passkey_member(principal.as_deref())?;
    team.rename_passkey(member, &passkey_id, &change.label)?;
    Ok(Json(team.account(member, &headers)?))
}

#[cfg_attr(test, utoipa::path(
    delete,
    path = "/api/team/account/passkeys/{passkey_id}",
    tag = "Team",
    operation_id = "remove-a-passkey",
    security(("member" = [])),
    summary = "Remove one of your passkeys",
    description = "Browsers that signed in with it are signed out, and their connections close. The last passkey can't be removed, except by an admin who signs in through the identity provider while another admin has one.",
    params(("passkey_id", description = "Passkey ID")),
    responses(
        (status = 204, description = "Removed"),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "No such passkey, or team mode is off", body = String, content_type = "text/plain"),
        (status = 409, description = "It is your last passkey, or the last of any admin", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn remove_passkey(
    principal: P,
    connection: C,
    Path(passkey_id): Path<String>,
) -> Result<StatusCode, Refusal> {
    let team = team()?;
    let member = passkey_member(principal.as_deref())?;
    team.remove_passkey(member, &passkey_id, connection.as_deref())?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/account/sign-out-everywhere",
    tag = "Team",
    operation_id = "sign-out-everywhere",
    security(("member" = [])),
    summary = "Sign out everywhere",
    description = "Ends every session of yours, this browser's too, and closes their connections.",
    responses(
        (status = 204, description = "Signed out"),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn sign_out_everywhere(principal: P, connection: C) -> Result<Response, Refusal> {
    let team = team()?;
    team.sign_out_everywhere(member(principal.as_deref())?, connection.as_deref())?;
    Ok((
        StatusCode::NO_CONTENT,
        [
            (
                header::SET_COOKIE,
                session::clear_named_cookie(MEMBER_COOKIE),
            ),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
    )
        .into_response())
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/account/passkeys/start",
    tag = "Team",
    operation_id = "start-adding-a-passkey",
    security(("member" = [])),
    summary = "Start adding a passkey",
    description = "Starts enrolling another passkey for the signed-in member. Pass `options.publicKey` to `navigator.credentials.create`, then send the credential and `ceremony` to finish, within 2 minutes. A member has at most 10 passkeys. With single sign-on, only admins have them.",
    responses(
        (status = 200, description = "The ceremony", body = PasskeyCeremony),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
        (status = 409, description = "The member has 10 passkeys, or isn't an admin with single sign-on", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn start_passkey(principal: P) -> Result<Json<PasskeyCeremony>, Refusal> {
    let team = team()?;
    let (ceremony, options) = team.passkey_start(passkey_member(principal.as_deref())?)?;
    Ok(Json(PasskeyCeremony { ceremony, options }))
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/account/passkeys/finish",
    tag = "Team",
    operation_id = "finish-adding-a-passkey",
    security(("member" = [])),
    summary = "Finish adding a passkey",
    description = "Enrolls the credential the browser created for a started ceremony, named after the browser and system.",
    request_body = PasskeyFinish,
    responses(
        (status = 200, description = "The account, with the passkey", body = Account),
        (status = 401, description = "The ceremony expired, or the passkey wasn't accepted", body = String, content_type = "text/plain"),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off", body = String, content_type = "text/plain"),
        (status = 409, description = "The passkey is already enrolled, the member has 10, or isn't an admin with single sign-on", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn finish_passkey(
    principal: P,
    headers: HeaderMap,
    Json(body): Json<PasskeyFinish>,
) -> Result<Json<Account>, Refusal> {
    let team = team()?;
    let member = passkey_member(principal.as_deref())?;
    let label = crate::connect::passkeys::device_label(&headers);
    team.passkey_finish(member, &body.ceremony, &body.credential, label)?;
    Ok(Json(team.account(member, &headers)?))
}

#[derive(Deserialize, Default)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct LinkAccount {
    /// Where to return to afterward: a path on this server.
    #[serde(default)]
    pub then: Option<String>,
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/account/link",
    tag = "Team",
    operation_id = "link-account",
    security(("member" = [])),
    summary = "Link your account at the identity provider",
    description = "With single sign-on, starts linking the company account of an admin who signs in with a passkey, from the browser they are signed in with. Open `url` in that browser. From then on, the provider sets their role. Other members link theirs by signing in with their passkey.",
    request_body = LinkAccount,
    responses(
        (status = 200, description = "Where to go on", body = super::sso::LinkStarted),
        (status = 403, description = "Not a member signed in with a browser", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode or single sign-on is off", body = String, content_type = "text/plain"),
        (status = 409, description = "An account is linked already", body = String, content_type = "text/plain"),
        (status = 503, description = "The identity provider can't be reached", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn link_account(
    headers: HeaderMap,
    Json(body): Json<LinkAccount>,
) -> Result<Response, Refusal> {
    let team = team()?;
    let provider = super::sso::provider(team)?;
    let (url, state) = team
        .link_by_session(provider, &headers, body.then.as_deref())
        .await?;
    Ok(super::sso::link_started(&url, &state))
}

/// oodi's skill and hooks for each agent, in the member's home.
#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct AgentSetup {
    pub home: String,
    pub agents: Vec<super::homes::AgentSkill>,
}

/// Runs `oodi skill` (setup first, if `setup`) in the member's home.
async fn agent_setup(principal: P, setup: bool) -> Result<Json<AgentSetup>, Refusal> {
    let team = team()?;
    let member = member(principal.as_deref())?;
    let (home, profile) = team.home_profile(member).ok_or_else(|| {
        Refusal(
            StatusCode::NOT_FOUND,
            "This server keeps no member homes: they need Linux or macOS.".into(),
        )
    })?;
    let failed = |error: String| Refusal(StatusCode::INTERNAL_SERVER_ERROR, error);
    let agents = tokio::task::spawn_blocking({
        let home = home.clone();
        move || {
            // Made already, unless it was removed since.
            super::homes::ensure(&home, &profile)?;
            super::homes::skill(&home, setup)
        }
    })
    .await
    .map_err(|e| failed(e.to_string()))?
    .map_err(failed)?;
    Ok(Json(AgentSetup {
        home: home.display().to_string(),
        agents,
    }))
}

#[cfg_attr(test, utoipa::path(
    get,
    path = "/api/team/account/agents",
    tag = "Team",
    operation_id = "agent-setup-status",
    security(("member" = [])),
    summary = "Show oodi's setup for your agents",
    description = "What `oodi skill status` reports in the signed-in member's home: for each agent, whether it was found and the state of oodi's skill, context hook, and status hooks.",
    responses(
        (status = 200, description = "The setup", body = AgentSetup),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off, or members get no homes on this system", body = String, content_type = "text/plain"),
        (status = 500, description = "The home couldn't be made, or oodi skill failed", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn agent_status(principal: P) -> Result<Json<AgentSetup>, Refusal> {
    agent_setup(principal, false).await
}

#[cfg_attr(test, utoipa::path(
    post,
    path = "/api/team/account/agents/setup",
    tag = "Team",
    operation_id = "set-up-agents",
    security(("member" = [])),
    summary = "Set up oodi for your agents",
    description = "Runs `oodi skill setup` in the signed-in member's home, for the agents found, and returns the setup after it. Refused when something it would write resolves outside the home through a link; fails with the steps that failed.",
    responses(
        (status = 200, description = "The setup", body = AgentSetup),
        (status = 403, description = "Not a member", body = String, content_type = "text/plain"),
        (status = 404, description = "Team mode is off, or members get no homes on this system", body = String, content_type = "text/plain"),
        (status = 500, description = "The home couldn't be made, or oodi skill failed", body = String, content_type = "text/plain"),
    ),
))]
pub(crate) async fn set_up_agents(principal: P) -> Result<Json<AgentSetup>, Refusal> {
    agent_setup(principal, true).await
}

pub fn routes() -> Router {
    Router::new()
        .route("/api/team/account/agents", get(agent_status))
        .route("/api/team/account/agents/setup", post(set_up_agents))
        .route("/api/team/members", get(list_members))
        .route(
            "/api/team/members/{member_id}",
            post(change_member).delete(remove_member),
        )
        .route(
            "/api/team/members/{member_id}/removal",
            get(preview_removal),
        )
        .route("/api/team/members/{member_id}/avatar", get(member_photo))
        .route("/api/team/invites", get(list_invites).post(create_invite))
        .route(
            "/api/team/invites/{invite_id}",
            axum::routing::delete(revoke_invite),
        )
        .route("/api/team/account", get(get_account).post(change_account))
        .route("/api/team/account/link", post(link_account))
        .route("/api/team/account/passkeys/start", post(start_passkey))
        .route("/api/team/account/passkeys/finish", post(finish_passkey))
        .route(
            "/api/team/account/passkeys/{passkey_id}",
            post(rename_passkey).delete(remove_passkey),
        )
        .route(
            "/api/team/account/sign-out-everywhere",
            post(sign_out_everywhere),
        )
}

/// `oodi invite`: prints a one-time invite link for a new member.
#[derive(clap::Args, Clone, Debug)]
pub struct InviteArgs {
    /// Make the new member an admin.
    #[arg(long)]
    admin: bool,
}

pub async fn invite_cli(args: &InviteArgs, profile: Option<&str>) -> i32 {
    let body = serde_json::json!({ "role": if args.admin { "admin" } else { "member" } });
    let response = crate::api_client::request(
        profile,
        reqwest::Method::POST,
        "/api/team/invites",
        Some(body),
        std::time::Duration::from_secs(5),
    )
    .await
    .and_then(|body| serde_json::from_str::<serde_json::Value>(&body).map_err(|e| e.to_string()));
    match response {
        Ok(body) => {
            println!("{}", body["url"].as_str().unwrap_or_default());
            eprintln!(
                "Send it to the new {}. It works once, for {} hours: they give a name and \
                 email and create a passkey.",
                if args.admin { "admin" } else { "member" },
                INVITE_LIFETIME / 3600,
            );
            0
        }
        Err(error) => {
            eprintln!("oodi: {error}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::users::{MemberPasskey, SignInMethod};
    use std::path::PathBuf;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oodi-team-api-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn team(dir: &std::path::Path) -> Team {
        Team::new("http://localhost:5173", &dir.join("state.json"), "t").unwrap()
    }

    fn cookie(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("{MEMBER_COOKIE}={value}").parse().unwrap(),
        );
        headers
    }

    /// A connection `member` opened with the session `headers` names.
    fn opened(team: &Team, headers: &HeaderMap) -> Connection {
        let connection = Connection::new();
        assert!(team.sign_in_request(headers, Some(&connection)).is_some());
        connection
    }

    #[test]
    fn invites_make_links_that_join_once() {
        let dir = temp();
        let team = team(&dir);
        let (ada, _) = team.add_test_member(Role::Admin);
        let created = team.create_invite(Role::Member, Some(ada)).unwrap();
        let code = created
            .url
            .strip_prefix("http://localhost:5173/team/join#")
            .unwrap()
            .to_owned();
        assert_eq!(created.invite.created_by.as_deref(), Some("Test"));
        assert_eq!(team.invites().len(), 1);
        let start = |code: &str, email: &str| {
            team.join_start(
                crate::team::JoinStart {
                    code: code.into(),
                    name: "Cy".into(),
                    email: email.into(),
                },
                crate::sign_in_limit::Client::Unknown,
            )
        };
        assert_eq!(
            start("guess", "cy@example.com").err().unwrap().0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(start(&code, "").err().unwrap().0, StatusCode::BAD_REQUEST);
        let (sealed, options) = start(&code, "cy@example.com").unwrap();
        assert_eq!(
            options["publicKey"]["authenticatorSelection"]["residentKey"],
            "required"
        );
        let enrollment: crate::team::Enrollment =
            team.open_for(crate::team::Purpose::Join, &sealed).unwrap();
        assert_eq!(
            enrollment.invite.as_deref(),
            Some(created.invite.id.as_str())
        );
        // Starting doesn't spend it; revoking does.
        assert!(start(&code, "cy@example.com").is_ok());
        team.revoke_invite(&created.invite.id).unwrap();
        assert!(team.invites().is_empty());
        assert_eq!(
            start(&code, "cy@example.com").err().unwrap().0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            team.revoke_invite(&created.invite.id).err().unwrap().0,
            StatusCode::NOT_FOUND
        );
        // Kept on disk.
        team.create_invite(Role::Admin, None).unwrap();
        let reloaded = Team::new("http://localhost:5173", &dir.join("state.json"), "t").unwrap();
        assert_eq!(reloaded.invites()[0].role, Role::Admin);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn an_enabled_admin_remains() {
        let dir = temp();
        let team = std::sync::Arc::new(team(&dir));
        let (ada, _) = team.add_test_member(Role::Admin);
        let (bob, _) = team.add_test_member(Role::Member);
        let change = |role, disabled| MemberChange { role, disabled };
        for refused in [change(Some(Role::Member), None), change(None, Some(true))] {
            assert_eq!(
                team.change_member(ada, &refused, None).err().unwrap().0,
                StatusCode::CONFLICT
            );
        }
        assert_eq!(
            team.remove_member(ada, None, None).await.err().unwrap().0,
            StatusCode::CONFLICT
        );
        assert!(team.is_admin(&Principal::Member(ada)));
        team.change_member(bob, &change(Some(Role::Admin), None), None)
            .unwrap();
        team.change_member(ada, &change(None, Some(true)), None)
            .unwrap();
        assert!(team.members().iter().any(|m| m.id == ada && m.disabled));
        assert_eq!(
            team.remove_member(bob, None, None).await.err().unwrap().0,
            StatusCode::CONFLICT
        );
        team.remove_member(ada, None, None).await.unwrap();
        assert_eq!(
            team.remove_member(ada, None, None).await.err().unwrap().0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(team.members().len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn disabling_or_removing_a_member_closes_their_connections() {
        let dir = temp();
        let team = std::sync::Arc::new(team(&dir));
        let (_ada, _) = team.add_test_member(Role::Admin);
        let (bob, bob_cookie) = team.add_test_member(Role::Member);
        let (cy, cy_cookie) = team.add_test_member(Role::Member);
        let bob_tab = opened(&team, &cookie(&bob_cookie));
        let bob_socket = opened(&team, &cookie(&bob_cookie));
        let cy_tab = opened(&team, &cookie(&cy_cookie));
        // A pane token's connection lasts as long as its owner.
        let bob_pane = Connection::new();
        team.track(bob, None, &bob_pane);
        let disable = MemberChange {
            role: None,
            disabled: Some(true),
        };
        team.change_member(bob, &disable, None).unwrap();
        assert!(bob_tab.is_cut() && bob_socket.is_cut() && bob_pane.is_cut());
        assert!(!cy_tab.is_cut());
        assert_eq!(team.session(&cookie(&bob_cookie)), None);
        // Enabled again, the old session stays ended.
        let enable = MemberChange {
            role: None,
            disabled: Some(false),
        };
        team.change_member(bob, &enable, None).unwrap();
        assert_eq!(team.session(&cookie(&bob_cookie)), None);
        // Removing keeps the connection that asked: it carries the reply.
        let asking = opened(&team, &cookie(&cy_cookie));
        team.remove_member(cy, None, Some(asking.clone()))
            .await
            .unwrap();
        assert!(cy_tab.is_cut() && !asking.is_cut());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// An admin who stops being one takes their pending invites along; the
    /// token's stay.
    #[test]
    fn invites_end_with_their_admin() {
        let dir = temp();
        let team = team(&dir);
        let (_ada, _) = team.add_test_member(Role::Admin);
        let (bob, _) = team.add_test_member(Role::Admin);
        let by_token = team.create_invite(Role::Member, None).unwrap();
        team.create_invite(Role::Admin, Some(bob)).unwrap();
        team.create_invite(Role::Member, Some(bob)).unwrap();
        assert_eq!(team.invites().len(), 3);
        let demote = MemberChange {
            role: Some(Role::Member),
            disabled: None,
        };
        team.change_member(bob, &demote, None).unwrap();
        let left: Vec<_> = team.invites().into_iter().map(|i| i.id).collect();
        assert_eq!(left, [by_token.invite.id]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A disable that starts after a request's sign-in check, but before
    /// its connection is registered, still cuts that connection: the two
    /// steps hold the store lock the disable needs.
    #[test]
    fn revocation_cuts_a_connection_signing_in_meanwhile() {
        use std::sync::mpsc::channel;
        let dir = temp();
        let team = std::sync::Arc::new(team(&dir));
        let (_ada, _) = team.add_test_member(Role::Admin);
        let (bob, bob_cookie) = team.add_test_member(Role::Member);
        let (reached, at_hook) = channel();
        let (go, released) = channel::<()>();
        let released = std::sync::Mutex::new(released);
        *team.between.lock().unwrap() = Some(Box::new(move || {
            reached.send(()).unwrap();
            released.lock().unwrap().recv().unwrap();
        }));
        let connection = Connection::new();
        let signing_in = {
            let (team, connection) = (team.clone(), connection.clone());
            std::thread::spawn(move || {
                team.sign_in_request(&cookie(&bob_cookie), Some(&connection))
            })
        };
        at_hook.recv().unwrap();
        let disabling = {
            let team = team.clone();
            std::thread::spawn(move || {
                let disable = MemberChange {
                    role: None,
                    disabled: Some(true),
                };
                team.change_member(bob, &disable, None).unwrap();
            })
        };
        // delay: give the disable time to finish, as it could if the check
        // and the registration didn't share the lock.
        std::thread::sleep(std::time::Duration::from_millis(200));
        go.send(()).unwrap();
        assert_eq!(signing_in.join().unwrap(), Some(bob));
        disabling.join().unwrap();
        assert!(
            connection.is_cut(),
            "the connection signed in meanwhile stayed open"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn members_manage_their_own_passkeys_and_sessions() {
        let dir = temp();
        let team = team(&dir);
        let (ada, laptop_cookie) = team.add_test_member(Role::Member);
        let laptop = cookie(&laptop_cookie);
        let first = team.account(ada, &laptop).unwrap().passkeys[0].id.clone();
        assert!(team.account(ada, &laptop).unwrap().passkeys[0].current);
        assert_eq!(
            team.remove_passkey(ada, &first, None).err().unwrap().0,
            StatusCode::CONFLICT
        );
        // A second passkey, and a phone signed in with it.
        let second = super::super::b64().encode(b"phone");
        let phone_cookie = {
            let mut store = team.store.lock().unwrap();
            store
                .member_mut(ada)
                .unwrap()
                .sign_in
                .push(SignInMethod::Passkey(MemberPasskey {
                    id: second.clone(),
                    label: "Phone".into(),
                    created: 0,
                    last_used: None,
                    passkey: crate::team::users::passkey_from_p256(b"phone", &[1; 32], &[2; 32])
                        .unwrap(),
                }));
            team.new_passkey_session(&mut store, ada, &second, session::now())
                .unwrap()
        };
        let phone = cookie(&phone_cookie);
        let phone_tab = opened(&team, &phone);
        let laptop_tab = opened(&team, &laptop);
        team.rename_passkey(ada, &second, " Pixel ").unwrap();
        assert_eq!(
            team.account(ada, &phone).unwrap().passkeys[1].label,
            "Pixel"
        );
        assert_eq!(
            team.rename_passkey(ada, &second, "").err().unwrap().0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            team.rename_passkey(ada, "nope", "x").err().unwrap().0,
            StatusCode::NOT_FOUND
        );
        team.change_account(
            ada,
            &AccountChange {
                name: Some("Ada L".into()),
                email: Some("ada@example.com".into()),
            },
        )
        .unwrap();
        let account = team.account(ada, &laptop).unwrap();
        assert_eq!(
            (account.name.as_str(), account.email.as_deref()),
            ("Ada L", Some("ada@example.com"))
        );
        assert!(team
            .change_account(
                ada,
                &AccountChange {
                    name: Some(" ".into()),
                    email: None
                }
            )
            .is_err());
        // Removing the phone's passkey signs the phone out, and closes its tab.
        team.remove_passkey(ada, &second, None).unwrap();
        assert!(phone_tab.is_cut() && !laptop_tab.is_cut());
        assert_eq!(team.session(&phone), None);
        assert_eq!(team.session(&laptop), Some(ada));
        // Everywhere, but the connection asking.
        let asking = opened(&team, &laptop);
        team.sign_out_everywhere(ada, Some(&asking)).unwrap();
        assert!(laptop_tab.is_cut() && !asking.is_cut());
        assert_eq!(team.session(&laptop), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_token_and_members_reach_what_their_role_allows() {
        let dir = temp();
        let team = team(&dir);
        let (ada, _) = team.add_test_member(Role::Admin);
        let (bob, _) = team.add_test_member(Role::Member);
        assert_eq!(team.admin(Some(&Principal::Admin)).unwrap(), None);
        assert_eq!(
            team.admin(Some(&Principal::Member(ada))).unwrap(),
            Some(ada)
        );
        let pane = Principal::Pane {
            pane: Uuid::new_v4(),
            owner: ada,
        };
        assert_eq!(team.admin(Some(&pane)).unwrap(), Some(ada));
        // A member's pane has no more than they do.
        let bobs_pane = Principal::Pane {
            pane: Uuid::new_v4(),
            owner: bob,
        };
        assert_eq!(member(Some(&bobs_pane)).unwrap(), bob);
        for refused in [Principal::Member(bob), bobs_pane, Principal::Guest(None)] {
            assert_eq!(
                team.admin(Some(&refused)).err().unwrap().0,
                StatusCode::FORBIDDEN
            );
        }
        assert!(team.admin(None).is_err());
        // The token has no account.
        assert_eq!(
            member(Some(&Principal::Admin)).err().unwrap().0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(member(Some(&Principal::Member(bob))).unwrap(), bob);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
