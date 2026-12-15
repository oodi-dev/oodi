//! Asks the identity provider, about hourly, whether it still admits each
//! linked member, by using their refresh token, whether or not they have a
//! session: their agents may still run. One it refuses is suspended
//! (`Member::suspended`) until they sign in through it again. An outage, or an
//! error about oodi itself, suspends nobody.

use std::sync::{Arc, LazyLock};
use std::time::Duration;

use axum::http::StatusCode;
use futures_util::StreamExt;
use webauthn_rs::prelude::Uuid;

use super::sso::{CheckFailure, Checked, Provider};
use super::users::{Role, SessionMethod, SsoIdentity, Store};
use super::{session, Refusal, Team};

/// Seconds between checks, plus up to `jitter`, so that together they stay
/// within an hour.
struct Pace {
    every: u64,
    jitter: u64,
    /// After one that got no answer, likewise.
    retry: u64,
    retry_jitter: u64,
    tick: Duration,
}

static PACE: LazyLock<Pace> = LazyLock::new(|| {
    if cfg!(all(debug_assertions, not(test)))
        && std::env::var("OODI_TEST_FAST_SSO_CHECKS").as_deref() == Ok("1")
    {
        return Pace {
            every: 1,
            jitter: 1,
            retry: 1,
            retry_jitter: 1,
            tick: Duration::from_millis(250),
        };
    }
    Pace {
        every: 50 * 60,
        jitter: 9 * 60,
        retry: 5 * 60,
        retry_jitter: 5 * 60,
        tick: Duration::from_secs(60),
    }
});

/// Checks under way at once.
const PARALLEL: usize = 8;

/// A check the provider didn't answer.
#[derive(Clone, Copy)]
pub(super) struct Failed {
    at: u64,
    why: CheckFailure,
}

/// Whom a check asks about, as they were when it started.
pub(super) struct Asked {
    member: Uuid,
    subject: String,
    token: String,
    last_used: Option<u64>,
}

/// Whether `pause` seconds and up to `jitter` more, always the same for one
/// `member` and `since`, have passed. Also once the clock was set back.
fn passed(member: Uuid, since: u64, now: u64, pause: u64, jitter: u64) -> bool {
    let jitter = (member.as_u128() as u64 ^ since) % jitter;
    now < since || now >= since + pause + jitter
}

pub(super) async fn run(team: Arc<Team>) {
    let Some(provider) = team.sso() else {
        return;
    };
    let mut tick = tokio::time::interval(PACE.tick);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        team.check_members(provider, session::now()).await;
    }
}

impl Team {
    /// Checks every member due at `now`.
    pub(super) async fn check_members(&self, provider: &Provider, now: u64) {
        self.suspend_without_token(provider, now);
        futures_util::stream::iter(self.due(provider, now))
            .for_each_concurrent(PARALLEL, |asked| async move {
                let checked = provider.check(&asked.subject, &asked.token).await;
                self.settle_check(provider, &asked, checked, now);
            })
            .await;
    }

    pub(super) fn due(&self, provider: &Provider, now: u64) -> Vec<Asked> {
        let store = self.store.lock().unwrap();
        let mut failures = self.check_failures.lock().unwrap();
        failures.retain(|id, _| store.member(*id).is_some());
        // Disabled members too: enabling one doesn't bring back access the
        // provider ended meanwhile.
        let members = store.members.iter().filter(|m| !m.suspended);
        members
            .filter_map(|member| {
                let identity = member
                    .identities()
                    .find(|i| i.issuer == provider.issuer())?;
                let token = identity.refresh_token.clone()?;
                let due = match (failures.get(&member.id), identity.checked) {
                    (Some(failed), _) => {
                        passed(member.id, failed.at, now, PACE.retry, PACE.retry_jitter)
                    }
                    (None, Some(at)) => passed(member.id, at, now, PACE.every, PACE.jitter),
                    (None, None) => true,
                };
                due.then(|| Asked {
                    member: member.id,
                    subject: identity.subject.clone(),
                    token,
                    last_used: identity.last_used,
                })
            })
            .collect()
    }

    /// Without a refresh token there is nobody to ask, so access ends with
    /// the last session the provider gave. A passkey session doesn't prolong
    /// it.
    fn suspend_without_token(&self, provider: &Provider, now: u64) {
        let issuer = provider.issuer();
        let mut store = self.store.lock().unwrap();
        let ended: Vec<Uuid> = store
            .members
            .iter()
            .filter(|m| !m.suspended)
            .filter(|m| {
                m.identities()
                    .any(|i| i.issuer == issuer && i.refresh_token.is_none())
            })
            .filter(|m| {
                !m.sessions.iter().any(|s| {
                    s.expires > now && matches!(&s.method, SessionMethod::Sso { issuer: from, .. } if from == issuer)
                })
            })
            .map(|m| m.id)
            .collect();
        if ended.is_empty() {
            return;
        }
        let mut next = store.clone();
        for id in ended {
            next.suspend(id);
            tracing::info!(member = %id, "team: suspended: their last session ended, and there is no refresh token to check them with");
        }
        self.apply_check(&mut store, next);
    }

    /// Records what the provider said about `asked`, at `now`.
    pub(super) fn settle_check(
        &self,
        provider: &Provider,
        asked: &Asked,
        checked: Checked,
        now: u64,
    ) {
        let mut store = self.store.lock().unwrap();
        let mut next = store.clone();
        let Some(identity) = identity_mut(&mut next, provider, asked) else {
            return;
        };
        if identity.refresh_token.as_ref() != Some(&asked.token) {
            // They signed in meanwhile, which says more than this answer.
            return;
        }
        let signed_in_since = identity.last_used != asked.last_used;
        if checked.refresh.is_some() {
            identity.refresh_token = checked.refresh;
        }
        let failure = match checked.outcome {
            Ok(role) => {
                identity.checked = Some(now);
                if let Some(role) = role.filter(|_| !signed_in_since) {
                    set_role(&mut next, asked.member, role);
                    // A demoted admin's passkeys; even the last admin's, as
                    // at sign-in.
                    next.settle_sso(provider.issuer());
                }
                None
            }
            Err(CheckFailure::Refused) => {
                // Spent, so the next sign-in asks for a new one.
                identity.refresh_token = None;
                if !signed_in_since {
                    next.suspend(asked.member);
                    tracing::info!(member = %asked.member, "team: suspended: the identity provider no longer admits them");
                }
                None
            }
            Err(why) => Some(Failed { at: now, why }),
        };
        {
            let mut failures = self.check_failures.lock().unwrap();
            match failure {
                Some(failed) => failures.insert(asked.member, failed),
                None => failures.remove(&asked.member),
            };
        }
        self.apply_check(&mut store, next);
    }

    /// Makes `next` the store, and cuts the connections it ends. Applied even
    /// if it can't be saved: access must end, and after a restart the next
    /// check finds the same.
    fn apply_check(&self, store: &mut Store, next: Store) {
        if let Err(error) = self.save(&next) {
            tracing::error!("team: saving what the identity provider said: {error}");
        }
        *store = next;
        self.cut_ended(store, None);
    }

    pub(super) fn forget_check_failure(&self, member: Uuid) {
        self.check_failures.lock().unwrap().remove(&member);
    }

    /// Why the latest check of `member` got no answer, for admins: never the
    /// provider's own text.
    pub(super) fn check_error(&self, member: Uuid) -> Option<String> {
        let name = self.sso()?.name();
        let why = self.check_failures.lock().unwrap().get(&member)?.why;
        Some(match why {
            CheckFailure::App => format!(
                "{name} refused oodi's request. Check the client ID and secret; the secret may have expired."
            ),
            CheckFailure::Rejected | CheckFailure::Refused => {
                format!("{name}'s answer wasn't valid. oodi's log says why.")
            }
            CheckFailure::Unavailable => format!("{name} can't be reached."),
        })
    }

    /// What a suspended admin's passkey gets.
    pub(super) fn suspended(&self) -> Refusal {
        let name = self.sso().map_or("the identity provider", Provider::name);
        Refusal(
            StatusCode::FORBIDDEN,
            format!("Your access is suspended. Sign in with {name} to restore it."),
        )
    }
}

fn identity_mut<'a>(
    store: &'a mut Store,
    provider: &Provider,
    asked: &Asked,
) -> Option<&'a mut SsoIdentity> {
    store
        .member_mut(asked.member)?
        .identities_mut()
        .find(|i| i.is(provider.issuer(), &asked.subject))
}

fn set_role(store: &mut Store, id: Uuid, role: Role) {
    if let Some(member) = store.member_mut(id).filter(|m| m.role != role) {
        member.role = role;
        tracing::info!(member = %id, ?role, "team: the identity provider changed their role");
    }
}
