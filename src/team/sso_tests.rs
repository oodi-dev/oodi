//! Single sign-on against a fake provider: what it may say, and what must
//! be refused.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use aws_lc_rs::{digest, rand::SystemRandom, rsa, signature, signature::KeyPair};
use axum::{
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Form, Json, Router,
};
use base64::Engine;
use serde_json::{json, Value};

use super::sso::{self, Answered, Callback, Failure, Provider, Unanswered};
use super::users::{Role, SignInMethod};
use super::*;
use crate::config::{FileConfig, SsoConfig};

const TENANT: &str = "8c4c21f6-9d61-4b2f-a1ab-0c4a1f6d3a55";
const CLIENT: &str = "oodi-client";
const SECRET: &str = "s3cret~value";
const ORIGIN: &str = "https://oodi.example.com";

#[derive(Default)]
struct State {
    issuer: String,
    /// Merged over the claims it would send; `null` drops one.
    claims: Value,
    /// Codes given out, with their nonce and PKCE challenge.
    codes: HashMap<String, (String, String)>,
    refresh: Option<String>,
    /// Answers the token endpoint with this status and error.
    fails: Option<(u16, &'static str)>,
    /// Answers everything with 503.
    down: bool,
    /// Signs with a key it doesn't publish.
    forge: bool,
    key_id: String,
    /// What its photo endpoints answer: 404 if `None`.
    photo: Option<(StatusCode, Vec<u8>)>,
    exchanges: usize,
    discoveries: usize,
}

/// A provider on localhost, as Entra (an issuer with a tenant) or Google.
struct Fake {
    state: Arc<Mutex<State>>,
    issuer: String,
}

fn now() -> u64 {
    session::now()
}

fn jwt(key: &rsa::KeyPair, kid: &str, claims: &Value) -> String {
    let part = |value: &Value| b64().encode(value.to_string());
    let text = format!(
        "{}.{}",
        part(&json!({ "alg": "RS256", "typ": "JWT", "kid": kid })),
        part(claims)
    );
    let mut signed = vec![0; key.public_modulus_len()];
    key.sign(
        &signature::RSA_PKCS1_SHA256,
        &SystemRandom::new(),
        text.as_bytes(),
        &mut signed,
    )
    .unwrap();
    format!("{text}.{}", b64().encode(signed))
}

impl Fake {
    async fn start(google: bool) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://localhost:{}", listener.local_addr().unwrap().port());
        let issuer = if google {
            base.clone()
        } else {
            format!("{base}/{TENANT}/v2.0")
        };
        let state = Arc::new(Mutex::new(State {
            issuer: issuer.clone(),
            key_id: "key-1".into(),
            refresh: Some("refresh-1".into()),
            ..State::default()
        }));
        let key = Arc::new(rsa::KeyPair::generate(rsa::KeySize::Rsa2048).unwrap());
        let other = Arc::new(rsa::KeyPair::generate(rsa::KeySize::Rsa2048).unwrap());
        let discovery = {
            let (state, base) = (state.clone(), base.clone());
            move || async move {
                let mut state = state.lock().unwrap();
                state.discoveries += 1;
                if state.down {
                    return StatusCode::SERVICE_UNAVAILABLE.into_response();
                }
                Json(json!({
                    "issuer": state.issuer,
                    "authorization_endpoint": format!("{base}/authorize"),
                    "token_endpoint": format!("{base}/token"),
                    "jwks_uri": format!("{base}/keys"),
                    "response_types_supported": ["code"],
                    "subject_types_supported": ["pairwise"],
                    "id_token_signing_alg_values_supported": ["RS256", "HS256"],
                }))
                .into_response()
            }
        };
        let keys = {
            let (state, key) = (state.clone(), key.clone());
            move || async move {
                let public = key.public_key();
                Json(json!({ "keys": [{
                    "kty": "RSA",
                    "use": "sig",
                    "kid": state.lock().unwrap().key_id,
                    "n": b64().encode(public.modulus().big_endian_without_leading_zero()),
                    "e": b64().encode(public.exponent().big_endian_without_leading_zero()),
                }] }))
            }
        };
        let token = {
            let state = state.clone();
            move |Form(form): Form<HashMap<String, String>>| async move {
                state.lock().unwrap().token(&form, google, &key, &other)
            }
        };
        let photo = {
            let state = state.clone();
            move |headers: HeaderMap| async move {
                // Graph wants the access token; Google's host mustn't get it.
                let sent = headers.get(header::AUTHORIZATION);
                assert_eq!(sent.is_some(), !google);
                assert!(sent.is_none_or(|token| token == "Bearer access"));
                let photo = state.lock().unwrap().photo.clone();
                match photo {
                    // A redirect leads to a photo, if followed.
                    Some((status, body)) => {
                        (status, [(header::LOCATION, "/moved")], body).into_response()
                    }
                    None => StatusCode::NOT_FOUND.into_response(),
                }
            }
        };
        let app = Router::new()
            .route("/v1.0/me/photo/$value", get(photo.clone()))
            .route("/photo", get(photo))
            .route("/moved", get(|| async { png(9) }))
            .route("/.well-known/openid-configuration", get(discovery.clone()))
            .route(
                &format!("/{TENANT}/v2.0/.well-known/openid-configuration"),
                get(discovery),
            )
            .route("/keys", get(keys))
            .route("/token", post(token));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { state, issuer }
    }

    fn set(&self, change: impl FnOnce(&mut State)) {
        change(&mut self.state.lock().unwrap());
    }

    fn claims(&self, claims: Value) {
        self.set(|state| state.claims = claims);
    }

    /// The person signing in at `url`: the answer the browser brings back.
    fn authorize(&self, url: &Url) -> Callback {
        let query = params(url);
        let code = session::random_id();
        self.set(|state| {
            state.codes.insert(
                code.clone(),
                (query["nonce"].clone(), query["code_challenge"].clone()),
            );
        });
        Callback {
            code: Some(code),
            state: Some(query["state"].clone()),
            error: None,
        }
    }

    fn config(&self, dir: &Path, rest: &str) -> SsoConfig {
        let secret = dir.join("secret");
        std::fs::write(&secret, format!("{SECRET}\n")).unwrap();
        toml::from_str::<FileConfig>(&format!(
            "[sso]\nissuer = \"{}\"\nclient-id = \"{CLIENT}\"\nclient-secret-file = {:?}\n{rest}",
            self.issuer, secret
        ))
        .unwrap()
        .sso
        .unwrap()
    }
}

impl State {
    fn token(
        &mut self,
        form: &HashMap<String, String>,
        google: bool,
        key: &rsa::KeyPair,
        other: &rsa::KeyPair,
    ) -> Response {
        self.exchanges += 1;
        if let Some((status, error)) = self.fails {
            let status = StatusCode::from_u16(status).unwrap();
            let answer = json!({ "error": error, "error_description": "ada@example.com" });
            return (status, Json(answer)).into_response();
        }
        assert_eq!(form["client_id"], CLIENT);
        assert_eq!(form["client_secret"], SECRET);
        assert_eq!(form["redirect_uri"], format!("{ORIGIN}/sso/callback"));
        let challenge = b64().encode(digest::digest(
            &digest::SHA256,
            form["code_verifier"].as_bytes(),
        ));
        let Some((nonce, expected)) = self.codes.remove(&form["code"]) else {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "invalid_grant" })),
            )
                .into_response();
        };
        assert_eq!(challenge, expected, "PKCE");
        let mut claims = json!({
            "iss": self.issuer,
            "aud": CLIENT,
            "sub": "subject-ada",
            "nonce": nonce,
            "iat": now(),
            "exp": now() + 3600,
            "name": "Ada Lovelace",
            "email": "ada@example.com",
        });
        let own = if google {
            json!({ "hd": "example.com", "email_verified": true })
        } else {
            json!({ "tid": TENANT, "oid": "oid-ada" })
        };
        for extra in [&own, &self.claims] {
            for (name, value) in extra.as_object().into_iter().flatten() {
                if value.is_null() {
                    claims.as_object_mut().unwrap().remove(name);
                } else {
                    claims[name] = value.clone();
                }
            }
        }
        let signer = if self.forge { other } else { key };
        let mut answer = json!({
            "access_token": "access",
            "token_type": "Bearer",
            "expires_in": 3600,
            "id_token": jwt(signer, &self.key_id, &claims),
        });
        if let Some(refresh) = &self.refresh {
            answer["refresh_token"] = json!(refresh);
        }
        Json(answer).into_response()
    }
}

fn params(url: &Url) -> HashMap<String, String> {
    url.query_pairs().into_owned().collect()
}

fn temp() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("oodi-sso-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A team whose members sign in through `fake`.
fn team_with(dir: &Path, fake: &Fake, rest: &str) -> Team {
    let mut team = Team::new(ORIGIN, &dir.join("state.json"), "token").unwrap();
    let provider = Provider::new(fake.config(dir, rest), team.origin()).unwrap();
    team.use_sso(Some(provider)).unwrap();
    team
}

/// A PNG, as far as its content says, unlike another `n`'s.
fn png(n: u8) -> Vec<u8> {
    [&b"\x89PNG\r\n\x1a\n"[..], &[n]].concat()
}

/// Signs in, fetches the photo as the callback does, and returns the member
/// and the photo they then have.
async fn photo_after(team: &Team, fake: &Fake) -> (Uuid, Option<Vec<u8>>) {
    let (url, cookie) = begin(team, None).await.unwrap();
    let Ok(Answered::SignedIn { member, photo, .. }) =
        finish(team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not signed in");
    };
    team.fetch_photo(team.sso().unwrap(), member, photo).await;
    (member, shown(team, member).await)
}

async fn shown(team: &Team, member: Uuid) -> Option<Vec<u8>> {
    let viewer = Principal::Member(Uuid::new_v4());
    let response = team
        .avatar(Some(&viewer), &HeaderMap::new(), member)
        .await
        .ok()?;
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await;
    Some(bytes.unwrap().to_vec())
}

fn photo_files(dir: &Path) -> usize {
    std::fs::read_dir(dir.join("state.avatars")).map_or(0, |files| files.count())
}

async fn begin(team: &Team, then: Option<&str>) -> Result<(Url, String), Failure> {
    team.sso_start(team.sso().unwrap(), Client::Unknown, then)
        .await
}

async fn finish(team: &Team, cookie: &str, answer: Callback) -> Result<Answered, Failure> {
    team.sso_finish(team.sso().unwrap(), Some(cookie), answer)
        .await
        .map_err(|unanswered| unanswered.failure)
}

/// A whole sign-in: the member, and their session cookie as headers.
async fn sign_in(team: &Team, fake: &Fake) -> Result<(Uuid, HeaderMap), Failure> {
    let (url, cookie) = begin(team, None).await?;
    match finish(team, &cookie, fake.authorize(&url)).await? {
        Answered::SignedIn { member, cookie, .. } => Ok((member, headers(&cookie))),
        Answered::Consent { .. } => panic!("asked for consent again"),
    }
}

fn headers(cookie: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::COOKIE,
        format!("{MEMBER_COOKIE}={cookie}").parse().unwrap(),
    );
    headers
}

fn refresh_token(team: &Team, id: Uuid) -> Option<String> {
    let store = team.store.lock().unwrap();
    let member = store.member(id).unwrap();
    let token = member.identities().next().unwrap().refresh_token.clone();
    token
}

#[tokio::test]
async fn entra_accounts_are_made_on_first_sign_in() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(
        &dir,
        &fake,
        "admin-role = \"oodi.admin\"\nsession-hours = 2",
    );
    let (url, cookie) = begin(&team, Some("/s/1?x=1#y")).await.unwrap();
    let query = params(&url);
    let scopes: Vec<_> = query["scope"].split(' ').collect();
    assert_eq!(
        scopes,
        ["openid", "profile", "email", "offline_access", "User.Read"]
    );
    assert_eq!(query["response_type"], "code");
    assert_eq!(query["code_challenge_method"], "S256");
    assert_eq!(query["redirect_uri"], format!("{ORIGIN}/sso/callback"));
    // The cookie tells the browser nothing, and fits.
    assert!(!cookie.contains(&query["state"]) && cookie.len() < 4000);
    let Ok(Answered::SignedIn {
        member,
        cookie,
        then,
        ..
    }) = finish(&team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not signed in");
    };
    assert_eq!(then, format!("{ORIGIN}/s/1?x=1#y"));
    let ada = headers(&cookie);
    assert_eq!(team.session(&ada), Some(member));
    {
        let store = team.store.lock().unwrap();
        let entry = store.member(member).unwrap();
        assert_eq!(entry.name, "Ada Lovelace");
        assert_eq!(entry.email.as_deref(), Some("ada@example.com"));
        assert_eq!(entry.handle, "ada");
        assert_eq!(entry.role, Role::Member);
        // The app-independent `oid`, not the subject.
        assert_eq!(entry.identities().next().unwrap().subject, "oid-ada");
        assert_eq!(entry.sessions[0].expires - entry.sessions[0].created, 7200);
    }
    assert_eq!(refresh_token(&team, member).as_deref(), Some("refresh-1"));
    // It leaves only through the store.
    let seen = [
        serde_json::to_string(&team.members()).unwrap(),
        serde_json::to_string(&team.account(member, &ada).unwrap()).unwrap(),
        team.members_message(),
    ];
    assert!(seen.iter().all(|text| !text.contains("refresh-1")));

    // Again, as an admin now, under another name: the same member, whose
    // name is theirs to keep.
    fake.set(|state| {
        state.claims =
            json!({ "roles": ["oodi.admin"], "name": "Countess", "email": "x@example.com" });
        state.refresh = Some("refresh-2".into());
    });
    let (again, _) = sign_in(&team, &fake).await.unwrap();
    assert_eq!(again, member);
    assert!(team.is_admin(&Principal::Member(member)));
    assert_eq!(team.members()[0].name, "Ada Lovelace");
    assert_eq!(refresh_token(&team, member).as_deref(), Some("refresh-2"));
    // The provider's demotion applies, even to the last admin, and ends the
    // invites they sent.
    team.create_invite(Role::Member, Some(member)).unwrap();
    fake.claims(json!({}));
    sign_in(&team, &fake).await.unwrap();
    assert!(!team.is_admin(&Principal::Member(member)));
    assert!(team.invites().is_empty());
    // Kept on disk: a restart keeps the session, without SSO it ends.
    let mut reloaded = team_with(&dir, &fake, "");
    assert_eq!(reloaded.session(&ada), Some(member));
    reloaded.use_sso(None).unwrap();
    assert_eq!(reloaded.session(&ada), None);
    assert_eq!(reloaded.members().len(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Everything an ID token can get wrong, and that none signs anyone in.
#[tokio::test]
async fn tokens_that_prove_too_little_are_refused() {
    let dir = temp();
    let entra = Fake::start(false).await;
    let google = Fake::start(true).await;
    let teams = [
        (
            team_with(&temp(), &entra, "member-role = \"oodi.member\""),
            &entra,
        ),
        (
            team_with(&temp(), &google, "hosted-domain = \"example.com\""),
            &google,
        ),
    ];
    let both = [
        (json!({ "nonce": "another" }), Failure::Rejected),
        (json!({ "nonce": null }), Failure::Rejected),
        (json!({ "aud": "another-app" }), Failure::Rejected),
        (json!({ "aud": [CLIENT, "another-app"] }), Failure::Rejected),
        (
            json!({ "iss": "https://evil.example.com" }),
            Failure::Rejected,
        ),
        (json!({ "exp": now() - 10 }), Failure::Rejected),
        (json!({ "nbf": now() + 600 }), Failure::Rejected),
    ];
    let only_entra = [
        (json!({ "tid": Uuid::new_v4() }), Failure::NotAllowed),
        (json!({ "tid": null }), Failure::NotAllowed),
        (json!({ "oid": null }), Failure::Rejected),
        // Without the role `member-role` asks for.
        (json!({}), Failure::NotAllowed),
        (json!({ "roles": ["other"] }), Failure::NotAllowed),
    ];
    let only_google = [
        (json!({ "hd": "evil.com" }), Failure::NotAllowed),
        // A personal account, whatever its address.
        (json!({ "hd": null }), Failure::NotAllowed),
    ];
    for ((team, fake), own) in teams.iter().zip([&only_entra[..], &only_google[..]]) {
        for (claims, failure) in both.iter().chain(own) {
            let mut claims = claims.clone();
            if !own.iter().any(|(c, _)| *c == claims) {
                claims["roles"] = json!(["oodi.member"]);
            }
            fake.claims(claims.clone());
            let refused = sign_in(team, fake).await.err();
            assert_eq!(refused, Some(*failure), "{claims}");
        }
        fake.claims(json!({ "roles": ["oodi.member"] }));
        fake.set(|state| state.forge = true);
        assert_eq!(sign_in(team, fake).await.err(), Some(Failure::Rejected));
        fake.set(|state| state.forge = false);
        assert!(team.members().is_empty(), "a refused sign-in made a member");
        assert!(sign_in(team, fake).await.is_ok());
        // Valid already, or by a clock a little ahead of ours.
        for nbf in [now() - 300, now() + 20] {
            fake.claims(json!({ "roles": ["oodi.member"], "nbf": nbf }));
            assert!(sign_in(team, fake).await.is_ok(), "{nbf}");
        }
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn callbacks_answer_one_start_once() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let (url, cookie) = begin(&team, None).await.unwrap();
    let copy = |answer: &Callback| Callback {
        code: answer.code.clone(),
        state: answer.state.clone(),
        error: None,
    };
    let answer = fake.authorize(&url);
    let expired = Some(Failure::Expired);
    // Another start's state, none, or no cookie.
    let (_, other) = begin(&team, None).await.unwrap();
    let provider = team.sso().unwrap();
    let crossed = team.sso_finish(provider, Some(&other), copy(&answer)).await;
    // That start still waits for its own answer.
    let waits = Unanswered {
        failure: Failure::Expired,
        then: Some(format!("{ORIGIN}/")),
        waiting: true,
    };
    assert_eq!(crossed.err(), Some(waits));
    let stateless = Callback {
        state: None,
        ..copy(&answer)
    };
    assert_eq!(finish(&team, &cookie, stateless).await.err(), expired);
    let cookieless = team.sso_finish(provider, None, copy(&answer)).await;
    let gone = Unanswered {
        failure: Failure::Expired,
        then: None,
        waiting: false,
    };
    assert_eq!(cookieless.err(), Some(gone));
    // State sealed for another purpose.
    let sealed = team.seal_for(Purpose::SignIn, &json!({}));
    assert_eq!(finish(&team, &sealed, copy(&answer)).await.err(), expired);
    assert_eq!(fake.state.lock().unwrap().exchanges, 0);
    assert!(finish(&team, &cookie, copy(&answer)).await.is_ok());
    // Replayed, with its code and another, it never reaches the provider.
    assert_eq!(finish(&team, &cookie, copy(&answer)).await.err(), expired);
    let again = finish(&team, &cookie, fake.authorize(&url)).await;
    assert_eq!(again.err(), expired);
    assert_eq!(fake.state.lock().unwrap().exchanges, 1);
    assert_eq!(team.members().len(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn an_email_links_nobody_and_disabled_members_stay_out() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "admin-role = \"oodi.admin\"");
    let (passkey, _) = team.add_test_member(Role::Admin);
    team.change(None, |store| {
        store.member_mut(passkey).unwrap().email = Some("ada@example.com".into());
        Ok(())
    })
    .unwrap();
    let (member, session) = sign_in(&team, &fake).await.unwrap();
    assert_ne!(member, passkey, "an email was taken as proof");
    // Only one of them can come back through the provider.
    assert!(team.removal(member, None).await.unwrap().sso);
    team.add_test_member(Role::Admin);
    assert!(!team.removal(passkey, None).await.unwrap().sso);
    assert!(!team.is_admin(&Principal::Member(member)));
    {
        let store = team.store.lock().unwrap();
        let [old, new] = [passkey, member].map(|id| store.member(id).unwrap());
        assert!(matches!(old.sign_in[..], [SignInMethod::Passkey(_)]));
        assert_ne!(old.handle, new.handle);
    }
    let disable = api::MemberChange {
        role: None,
        disabled: Some(true),
    };
    team.change_member(member, &disable, None).unwrap();
    assert_eq!(team.session(&session), None);
    // Whatever the provider says of them.
    fake.claims(json!({ "roles": ["oodi.admin"] }));
    assert_eq!(sign_in(&team, &fake).await.err(), Some(Failure::Disabled));
    assert!(!team.is_admin(&Principal::Member(member)));
    // Removed, they come back as someone new.
    team.change(None, |store| {
        store.remove(member);
        Ok(())
    })
    .unwrap();
    let (back, _) = sign_in(&team, &fake).await.unwrap();
    assert_ne!(back, member);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn google_admins_are_verified_addresses_of_the_domain() {
    let dir = temp();
    let fake = Fake::start(true).await;
    let team = team_with(
        &dir,
        &fake,
        "hosted-domain = \"Example.com\"\nadmins = [\"ADA@example.com\"]",
    );
    let (url, _) = begin(&team, None).await.unwrap();
    let query = params(&url);
    assert_eq!(query["scope"], "openid profile email");
    assert_eq!(query["access_type"], "offline");
    assert_eq!(query["hd"], "example.com");
    assert!(!query.contains_key("prompt"));
    let (ada, _) = sign_in(&team, &fake).await.unwrap();
    assert!(team.is_admin(&Principal::Member(ada)));
    for claims in [
        json!({ "email_verified": false }),
        json!({ "email_verified": null }),
        json!({ "email": "bob@example.com" }),
    ] {
        fake.claims(claims.clone());
        assert_eq!(sign_in(&team, &fake).await.unwrap().0, ada);
        assert!(!team.is_admin(&Principal::Member(ada)), "{claims}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// Google gives a refresh token only with the first consent, so a member
/// without one is asked once more; never in circles.
#[tokio::test]
async fn google_is_asked_for_consent_when_no_refresh_token_is_held() {
    let dir = temp();
    let fake = Fake::start(true).await;
    let team = team_with(&dir, &fake, "hosted-domain = \"example.com\"");
    fake.set(|state| state.refresh = None);
    let (url, cookie) = begin(&team, Some("/s/2")).await.unwrap();
    let Ok(Answered::Consent { url, state }) = finish(&team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not asked for consent");
    };
    assert!(team.members().is_empty());
    let query = params(&url);
    assert_eq!(query["prompt"], "consent");
    assert_eq!(query["login_hint"], "subject-ada");
    // Still none: signed in without one.
    let Ok(Answered::SignedIn { member, then, .. }) =
        finish(&team, &state, fake.authorize(&url)).await
    else {
        panic!("asked in circles");
    };
    assert_eq!(then, format!("{ORIGIN}/s/2"));
    assert_eq!(refresh_token(&team, member), None);
    // Once held, it's kept when later sign-ins bring none.
    fake.set(|state| state.refresh = Some("kept".into()));
    sign_in(&team, &fake).await.unwrap();
    fake.set(|state| state.refresh = None);
    sign_in(&team, &fake).await.unwrap();
    assert_eq!(refresh_token(&team, member).as_deref(), Some("kept"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn the_provider_failing_is_told_apart_from_its_refusals() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    // Down at first: starts fail, and work once it's back.
    fake.set(|state| state.down = true);
    assert_eq!(
        sign_in(&team, &fake).await.err(),
        Some(Failure::Unavailable)
    );
    fake.set(|state| state.down = false);
    sign_in(&team, &fake).await.unwrap();
    for (status, error, failure) in [
        (400, "invalid_grant", Failure::Expired),
        (401, "invalid_client", Failure::Server),
        (500, "server_error", Failure::Unavailable),
        (503, "temporarily_unavailable", Failure::Unavailable),
    ] {
        fake.set(|state| state.fails = Some((status, error)));
        assert_eq!(sign_in(&team, &fake).await.err(), Some(failure), "{error}");
    }
    fake.set(|state| state.fails = None);
    for (error, failure) in [
        ("access_denied", Failure::Refused),
        ("<script>", Failure::Refused),
        ("temporarily_unavailable", Failure::Unavailable),
    ] {
        let (url, cookie) = begin(&team, None).await.unwrap();
        let answer = Callback {
            code: None,
            error: Some(error.into()),
            ..fake.authorize(&url)
        };
        assert_eq!(finish(&team, &cookie, answer).await.err(), Some(failure));
    }
    // Its keys are kept, and read again once it signs with a new one.
    let before = fake.state.lock().unwrap().discoveries;
    sign_in(&team, &fake).await.unwrap();
    assert_eq!(fake.state.lock().unwrap().discoveries, before);
    fake.set(|state| state.key_id = "key-2".into());
    sign_in(&team, &fake).await.unwrap();
    assert_eq!(fake.state.lock().unwrap().discoveries, before + 1);
    // A discovery document of another issuer.
    fake.set(|state| state.issuer = "https://evil.example.com".into());
    let team = team_with(&temp(), &fake, "");
    assert_eq!(
        sign_in(&team, &fake).await.err(),
        Some(Failure::Unavailable)
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn starts_are_rate_limited() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let client = Client::Addr([192, 0, 2, 1].into());
    let start = || team.sso_start(team.sso().unwrap(), client, None);
    for _ in 0..crate::sign_in_limit::PER_CLIENT {
        start().await.unwrap();
    }
    assert_eq!(start().await.err(), Some(Failure::Busy));
    assert!(begin(&team, None).await.is_ok());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn sign_ins_return_only_to_this_origin() {
    let home = format!("{ORIGIN}/");
    let to = |then: &str| sso::return_to(ORIGIN, Some(then));
    assert_eq!(sso::return_to(ORIGIN, None), home);
    assert_eq!(to("/s/0?a=b#c"), format!("{ORIGIN}/s/0?a=b#c"));
    assert_eq!(to(&format!("{ORIGIN}/x")), format!("{ORIGIN}/x"));
    // Ours, and stays so: the whole URL is followed, not its path.
    assert_eq!(to("/.//evil.com"), format!("{ORIGIN}//evil.com"));
    for away in [
        "//evil.com/",
        "/\t/evil.com/",
        "/\\evil.com/",
        "https://evil.com/",
        "http://oodi.example.com/",
        "https://oodi.example.com:444/",
        "https://a@oodi.example.com/",
        "javascript:alert(1)",
        "data:text/html,x",
        // Its origin is this one's.
        "blob:https://oodi.example.com/1234",
        "blob:blob:https://oodi.example.com/1234",
    ] {
        assert_eq!(to(away), home, "{away}");
    }
    let nested = format!("{}{ORIGIN}/", "blob:".repeat(100_000));
    assert_eq!(to(&nested), home);
    assert_eq!(to(&format!("/{}", "a".repeat(5000))), home);
    // Nothing it returns can end the header or the attribute it goes in.
    let odd = to("/\r\nSet-Cookie: a=b\"><script>");
    assert!(odd
        .bytes()
        .all(|b| b.is_ascii_graphic() && b != b'"' && b != b'<'));
}

#[test]
fn the_handoff_page_is_ours_and_leaves_at_once() {
    let response = sso::handoff("session", &format!("{ORIGIN}/s/0"));
    let header = |name| response.headers()[name].to_str().unwrap().to_owned();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(header(header::REFRESH), format!("0; url={ORIGIN}/s/0"));
    assert_eq!(header(header::REFERRER_POLICY), "no-referrer");
    assert_eq!(header(header::CACHE_CONTROL), "no-store");
    assert!(header(header::CONTENT_SECURITY_POLICY).starts_with("default-src 'none'"));
    let cookies: Vec<_> = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|c| c.to_str().unwrap())
        .collect();
    assert!(cookies[0].starts_with("__Host-oodi_member=session;"));
    assert!(cookies[0].ends_with("SameSite=Strict"));
    assert!(cookies[1].starts_with("__Host-oodi_sso=;") && cookies[1].contains("Max-Age=0"));
    // The callback is cross-site.
    assert!(sso::state_cookie("x").ends_with("HttpOnly; Secure; SameSite=Lax"));
    let back = sso::back_to_sign_in(Failure::Refused, Some("https://a/?b=c&d"), false);
    assert_eq!(back.status(), StatusCode::SEE_OTHER);
    assert_eq!(
        back.headers()[header::LOCATION],
        "/connect/login?sso=refused&then=https%3A%2F%2Fa%2F%3Fb%3Dc%26d"
    );
    assert!(back.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .contains("Max-Age=0"));
    // Another tab's sign-in goes on.
    let back = sso::back_to_sign_in(Failure::Expired, None, true);
    assert!(!back.headers().contains_key(header::SET_COOKIE));
    assert_eq!(Failure::from_code("refused"), Some(Failure::Refused));
    assert_eq!(Failure::from_code("<b>"), None);
}

#[test]
fn names_and_emails_are_made_to_fit() {
    let display =
        |name: Option<&str>, email: Option<&str>| sso::display(name, email.map(str::to_owned));
    assert_eq!(
        display(Some(" Ada\n"), Some("ada@example.com")),
        ("Ada".into(), Some("ada@example.com".into()))
    );
    assert_eq!(display(None, Some("ada@example.com")).0, "ada");
    assert_eq!(display(Some(""), Some("ada")), ("Member".into(), None));
    assert_eq!(display(Some(&"x".repeat(500)), None).0.len(), MAX_NAME);
}

async fn page(team: &Team, failure: Option<Failure>) -> String {
    let body = team.login_page(failure).into_body();
    let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap();
    String::from_utf8(bytes.to_vec()).unwrap()
}

/// With SSO, no admin having a passkey doesn't put the setup form first.
#[tokio::test]
async fn the_sign_in_page_leads_with_the_provider() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let html = page(&team, None).await;
    assert!(html.contains("href=\"/sso/start\">Sign in with Microsoft</a>"));
    assert!(html.contains("id=\"login\"") && !html.contains("role=\"alert\""));
    assert!(html.contains("<section id=\"setup\" hidden>"));
    let html = page(&team, Some(Failure::Disabled)).await;
    assert!(html.contains("This member is disabled."));
    team.add_test_member(Role::Admin);
    assert!(!page(&team, None).await.contains("id=\"setup\""));
    let google = Fake::start(true).await;
    let team = team_with(&temp(), &google, "hosted-domain = \"example.com\"");
    assert!(page(&team, None).await.contains("Sign in with Google"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_missing_or_empty_secret_stops_startup() {
    let dir = temp();
    let fake = Fake {
        state: Arc::default(),
        issuer: format!("http://localhost:1/{TENANT}/v2.0"),
    };
    let config = fake.config(&dir, "");
    assert!(Provider::new(config.clone(), ORIGIN).is_ok());
    std::fs::write(&config.client_secret_file, " \n").unwrap();
    assert!(Provider::new(config.clone(), ORIGIN).is_err());
    std::fs::remove_file(&config.client_secret_file).unwrap();
    assert!(Provider::new(config, ORIGIN).is_err());
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn entra_photos_follow_each_sign_in() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let (events, mut told) = tokio::sync::broadcast::channel(16);
    let _ = team.events.set(events);
    let ok = |body: Vec<u8>| Some((StatusCode::OK, body));
    // None yet, then one, which tabs hear of.
    let (member, photo) = photo_after(&team, &fake).await;
    assert_eq!(photo, None);
    while told.try_recv().is_ok() {}
    fake.set(|state| state.photo = ok(png(1)));
    assert_eq!(photo_after(&team, &fake).await, (member, Some(png(1))));
    let first = team.directory()[0].photo.clone().unwrap();
    assert!(told.try_recv().unwrap().contains(&first));
    // The same again is no news; another is, and replaces the file.
    photo_after(&team, &fake).await;
    assert!(told.try_recv().is_err());
    fake.set(|state| state.photo = ok(png(2)));
    assert_eq!(photo_after(&team, &fake).await.1, Some(png(2)));
    let second = team.directory()[0].photo.clone().unwrap();
    assert_ne!(first, second);
    assert!(told.try_recv().unwrap().contains(&second));
    assert_eq!(photo_files(&dir), 1);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let avatars = dir.join("state.avatars");
        let file = std::fs::read_dir(&avatars).unwrap().next().unwrap();
        let mode = |path: &Path| path.metadata().unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&avatars), 0o700);
        assert_eq!(mode(&file.unwrap().path()), 0o600);
    }
    // While the provider can't say, or redirects, the photo stays.
    for status in [
        StatusCode::SERVICE_UNAVAILABLE,
        StatusCode::FORBIDDEN,
        StatusCode::FOUND,
    ] {
        fake.set(|state| state.photo = Some((status, png(3))));
        assert_eq!(photo_after(&team, &fake).await.1, Some(png(2)), "{status}");
    }
    // A restart keeps it, and clears photos no member has, half-written
    // ones too, but nothing else: a profile can have this directory.
    let avatars = dir.join("state.avatars");
    let orphan = format!("{}-{}", Uuid::new_v4(), "0a".repeat(16));
    let upper = orphan.to_uppercase();
    let others = [
        "state.json",
        "state.users",
        "state.session-key",
        "state.json.tmp",
        &orphan[..36],
        &format!("{orphan}0"),
        &format!("{orphan}.bak"),
        &format!("{upper}-x"),
    ];
    for name in others
        .into_iter()
        .chain([&*orphan, &format!("{orphan}.tmp")])
    {
        std::fs::write(avatars.join(name), "x").unwrap();
    }
    let team = team_with(&dir, &fake, "");
    assert_eq!(shown(&team, member).await, Some(png(2)));
    assert_eq!(photo_files(&dir), 1 + others.len());
    for name in others {
        assert!(avatars.join(name).exists(), "{name}");
        std::fs::remove_file(avatars.join(name)).unwrap();
    }
    // What oodi doesn't take leaves none, and the sign-in works.
    let mut large = png(0);
    large.resize(photos::MAX_PHOTO + 1, 0);
    for refused in [
        None,
        ok(large),
        ok(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec()),
        ok(b"GIF89a".to_vec()),
        ok(Vec::new()),
    ] {
        fake.set(|state| state.photo = ok(png(4)));
        assert_eq!(photo_after(&team, &fake).await.1, Some(png(4)));
        fake.set(|state| state.photo = refused);
        assert_eq!(photo_after(&team, &fake).await, (member, None));
        assert_eq!(photo_files(&dir), 0);
    }
    let mut largest = png(0);
    largest.resize(photos::MAX_PHOTO, 0);
    fake.set(|state| state.photo = ok(largest.clone()));
    assert_eq!(photo_after(&team, &fake).await.1, Some(largest));
    // Gone with the member, as is one that arrives after that.
    let (url, cookie) = begin(&team, None).await.unwrap();
    let Ok(Answered::SignedIn { photo, .. }) = finish(&team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not signed in");
    };
    team.add_test_member(Role::Admin);
    team.change(None, |store| {
        store.remove(member);
        Ok(())
    })
    .unwrap();
    assert_eq!(photo_files(&dir), 0);
    team.fetch_photo(team.sso().unwrap(), member, photo).await;
    assert_eq!(photo_files(&dir), 0);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn google_photos_come_only_from_its_host() {
    let dir = temp();
    let fake = Fake::start(true).await;
    let team = team_with(&dir, &fake, "hosted-domain = \"example.com\"");
    fake.set(|state| state.photo = Some((StatusCode::OK, png(1))));
    assert_eq!(photo_after(&team, &fake).await.1, None);
    let ours = format!("{}/photo", fake.issuer);
    // The same server, by a name that isn't the provider's.
    let other = ours.replace("localhost", "127.0.0.1");
    for (picture, photo) in [(&ours, Some(png(1))), (&other, None)] {
        fake.claims(json!({ "picture": picture }));
        assert_eq!(photo_after(&team, &fake).await.1, photo, "{picture}");
    }
    let google = |url: &str| sso::google_photo(&Url::parse(url).unwrap(), None);
    assert!(google("https://lh3.googleusercontent.com/a/x=s96-c"));
    for url in [
        "http://lh3.googleusercontent.com/a/x",
        "https://lh3.googleusercontent.com:8443/a/x",
        "https://googleusercontent.com.evil.com/",
        "https://evilgoogleusercontent.com/",
        "https://evil.com/lh3.googleusercontent.com",
        "https://lh3.googleusercontent.com@evil.com/",
        "file:///etc/passwd",
    ] {
        assert!(!google(url), "{url}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn photos_are_served_to_members_only() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    fake.set(|state| state.photo = Some((StatusCode::OK, png(1))));
    let (member, _) = photo_after(&team, &fake).await;
    let mut headers = HeaderMap::new();
    for refused in [None, Some(Principal::Guest(None))] {
        let answer = team.avatar(refused.as_ref(), &headers, member).await;
        assert_eq!(answer.err().map(|r| r.0), Some(StatusCode::FORBIDDEN));
    }
    let someone = Some(Principal::Member(Uuid::new_v4()));
    let answer = team.avatar(someone.as_ref(), &headers, member).await;
    let answer = answer.ok().unwrap();
    assert_eq!(answer.status(), StatusCode::OK);
    assert_eq!(answer.headers()[header::CONTENT_TYPE], "image/png");
    assert_eq!(answer.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(answer.headers()[header::CACHE_CONTROL], "private, no-cache");
    headers.insert(
        header::IF_NONE_MATCH,
        answer.headers()[header::ETAG].clone(),
    );
    let answer = team.avatar(someone.as_ref(), &headers, member).await;
    assert_eq!(answer.ok().unwrap().status(), StatusCode::NOT_MODIFIED);
    // Members' shells could write to the file: only the photo is served, and
    // the next sign-in puts it back.
    let file = std::fs::read_dir(dir.join("state.avatars")).unwrap().next();
    let file = file.unwrap().unwrap().path();
    let mut large = png(1);
    large.resize(photos::MAX_PHOTO + 1, 0);
    for other in [b"<script>".to_vec(), png(2), large] {
        std::fs::write(&file, other).unwrap();
        assert_eq!(shown(&team, member).await, None);
        assert_eq!(photo_after(&team, &fake).await, (member, Some(png(1))));
        assert_eq!(std::fs::read(&file).unwrap(), png(1));
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// Two sign-ins, most likely within a second: the later one's photo stays,
/// also when the earlier one's fetch starts or ends after it.
#[tokio::test]
async fn the_latest_sign_ins_photo_stays() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let provider = team.sso().unwrap();
    let admit = || async {
        let (url, cookie) = begin(&team, None).await.unwrap();
        match finish(&team, &cookie, fake.authorize(&url)).await {
            Ok(Answered::SignedIn { member, photo, .. }) => (member, photo),
            _ => panic!("not signed in"),
        }
    };
    for (newer, older) in [(Some(png(2)), Some(png(1))), (None, Some(png(3)))] {
        let answer = |photo: &Option<Vec<u8>>| {
            let photo = photo.clone().map(|photo| (StatusCode::OK, photo));
            fake.set(|state| state.photo = photo);
        };
        let (member, first) = admit().await;
        let (_, second) = admit().await;
        answer(&newer);
        team.fetch_photo(provider, member, second).await;
        assert_eq!(shown(&team, member).await, newer);
        answer(&older);
        team.fetch_photo(provider, member, first).await;
        assert_eq!(shown(&team, member).await, newer);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// What a link in the directory's place leads to is left alone.
#[cfg(unix)]
#[tokio::test]
async fn a_linked_photo_directory_is_refused() {
    let dir = temp();
    let elsewhere = temp();
    let orphan = elsewhere.join(format!("{}-{}", Uuid::new_v4(), "0a".repeat(16)));
    std::fs::write(&orphan, "x").unwrap();
    std::os::unix::fs::symlink(&elsewhere, dir.join("state.avatars")).unwrap();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    fake.set(|state| state.photo = Some((StatusCode::OK, png(1))));
    assert_eq!(photo_after(&team, &fake).await.1, None);
    assert!(orphan.exists());
    assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 1);
    std::fs::remove_dir_all(dir).unwrap();
    std::fs::remove_dir_all(elsewhere).unwrap();
}
