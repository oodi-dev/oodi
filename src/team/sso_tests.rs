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
    /// The client ID it knows oodi by.
    client: String,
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
    /// Sends no ID token with a refresh.
    silent: bool,
    /// Refresh tokens it was asked with.
    refreshes: Vec<String>,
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
            client: CLIENT.into(),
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
            "[sso]\nissuer = \"{}\"\nclient-id = \"{}\"\nclient-secret-file = {:?}\n{rest}",
            self.issuer,
            self.state.lock().unwrap().client,
            secret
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
        if let Some(token) = form.get("refresh_token") {
            self.refreshes.push(token.clone());
        }
        if let Some((status, error)) = self.fails {
            let status = StatusCode::from_u16(status).unwrap();
            let answer = json!({ "error": error, "error_description": "ada@example.com" });
            return (status, Json(answer)).into_response();
        }
        assert_eq!(form["client_id"], self.client);
        assert_eq!(form["client_secret"], SECRET);
        let refreshing = form["grant_type"] == "refresh_token";
        let nonce = if refreshing {
            // Entra sends an ID token only if asked for `openid` again.
            let scopes = form.get("scope").map(String::as_str);
            let entra = "openid profile email offline_access User.Read";
            assert_eq!(scopes, (!google).then_some(entra));
            None
        } else {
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
            Some(nonce)
        };
        let mut claims = json!({
            "iss": self.issuer,
            "aud": self.client,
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
        if refreshing {
            claims.as_object_mut().unwrap().remove("nonce");
        }
        let signer = if self.forge { other } else { key };
        let mut answer = json!({
            "access_token": "access",
            "token_type": "Bearer",
            "expires_in": 3600,
            "id_token": jwt(signer, &self.key_id, &claims),
        });
        if refreshing && self.silent {
            answer.as_object_mut().unwrap().remove("id_token");
        }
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
    team.sso_finish(team.sso().unwrap(), Some(cookie), answer, None)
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
    // The provider's demotion applies, even to the last admin.
    fake.claims(json!({}));
    sign_in(&team, &fake).await.unwrap();
    assert!(!team.is_admin(&Principal::Member(member)));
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
    let crossed = team
        .sso_finish(provider, Some(&other), copy(&answer), None)
        .await;
    // That start still waits for its own answer.
    let waits = Unanswered {
        failure: Failure::Expired,
        then: Some(format!("{ORIGIN}/")),
        waiting: true,
        linking: false,
    };
    assert_eq!(crossed.err(), Some(waits));
    let stateless = Callback {
        state: None,
        ..copy(&answer)
    };
    assert_eq!(finish(&team, &cookie, stateless).await.err(), expired);
    let cookieless = team.sso_finish(provider, None, copy(&answer), None).await;
    let gone = Unanswered {
        failure: Failure::Expired,
        then: None,
        waiting: false,
        linking: false,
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
    // Both can come back through the provider, but disabling keeps out only
    // the one it signs in.
    team.add_test_member(Role::Admin);
    for (id, linked) in [(member, true), (passkey, false)] {
        let removal = team.removal(id, None).await.unwrap();
        assert!(removal.sso && removal.linked == linked);
    }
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
    let log = team
        .database()
        .lock()
        .unwrap()
        .audit_page(&Default::default())
        .unwrap();
    assert_eq!(log.entries[0].action, "sign_in.failed");
    assert_eq!(log.entries[0].detail.as_deref(), Some("sso"));
    assert_eq!(log.entries[0].member, Some(member));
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
    let mut no = Unanswered {
        failure: Failure::Refused,
        then: Some("https://a/?b=c&d".into()),
        waiting: false,
        linking: false,
    };
    let back = sso::back_to_sign_in(&no);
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
    (no.then, no.waiting, no.linking) = (None, true, true);
    let back = sso::back_to_sign_in(&no);
    let location = &back.headers()[header::LOCATION];
    assert_eq!(location, "/connect/login?sso=refused&link=");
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

async fn text(response: Response) -> String {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    String::from_utf8(bytes.to_vec()).unwrap()
}

async fn page(team: &Team, failure: Option<Failure>) -> String {
    text(team.login_page(failure)).await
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
    assert!(html.contains("Passkeys are for admins, for when Microsoft can't be reached."));
    // Only an admin from before: the provider first would make them another.
    team.add_test_member(Role::Admin);
    let html = page(&team, None).await;
    assert!(!html.contains("id=\"setup\""));
    assert!(html.contains("Sign in with your passkey first, then link your Microsoft account in"));
    let google = Fake::start(true).await;
    let team = team_with(&temp(), &google, "hosted-domain = \"example.com\"");
    assert!(page(&team, None).await.contains("Sign in with Google"));
    std::fs::remove_dir_all(dir).unwrap();
}

/// A passkey a test signs in with, as a browser would.
struct Authenticator {
    member: Uuid,
    id: String,
    key: signature::EcdsaKeyPair,
    count: std::sync::atomic::AtomicU32,
}

impl Authenticator {
    /// Adds a member with it.
    fn join(team: &Team, role: Role, name: &str) -> Self {
        let signing = &signature::ECDSA_P256_SHA256_ASN1_SIGNING;
        let key = signature::EcdsaKeyPair::generate(signing).unwrap();
        let member = Uuid::new_v4();
        let credential = member.as_bytes();
        let point = key.public_key().as_ref();
        let id = b64().encode(credential);
        let passkey = users::passkey_from_p256(credential, &point[1..33], &point[33..]).unwrap();
        let mut store = team.store.lock().unwrap();
        store.add(Member {
            id: member,
            handle: String::new(),
            name: name.into(),
            email: Some(format!("{}@example.com", name.to_lowercase())),
            role,
            created: 0,
            invited_by: None,
            last_sign_in: None,
            photo: None,
            disabled: false,
            suspended: false,
            sign_in: vec![SignInMethod::Passkey(MemberPasskey {
                id: id.clone(),
                label: "Test".into(),
                created: 0,
                last_used: None,
                passkey,
            })],
            sessions: Vec::new(),
            tokens: Vec::new(),
        });
        team.save(&store).unwrap();
        Self {
            member,
            id,
            key,
            count: Default::default(),
        }
    }

    fn sign_in(&self, team: &Team) -> Result<PasskeySignIn, Refusal> {
        let (ceremony, options) = team.login_start(Client::Unknown)?;
        let client = json!({
            "type": "webauthn.get",
            "challenge": options["publicKey"]["challenge"],
            "origin": ORIGIN,
        })
        .to_string();
        let sha = |data: &[u8]| digest::digest(&digest::SHA256, data);
        let count = 1 + self
            .count
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut data = sha(b"oodi.example.com").as_ref().to_vec();
        // User present and verified.
        data.push(0b101);
        data.extend(count.to_be_bytes());
        let signed = [&data, sha(client.as_bytes()).as_ref()].concat();
        let signature = self.key.sign(&SystemRandom::new(), &signed).unwrap();
        let credential = serde_json::from_value(json!({
            "id": self.id,
            "rawId": self.id,
            "type": "public-key",
            "response": {
                "authenticatorData": b64().encode(&data),
                "clientDataJSON": b64().encode(client),
                "signature": b64().encode(signature.as_ref()),
                "userHandle": b64().encode(self.member.as_bytes()),
            },
        }))
        .unwrap();
        team.login_finish(&ceremony, &credential)
    }

    /// Signs in an admin: their session.
    fn session(&self, team: &Team) -> HeaderMap {
        match self.sign_in(team) {
            Ok(PasskeySignIn::SignedIn { member, cookie }) => {
                assert_eq!(member, self.member);
                headers(&cookie)
            }
            Ok(PasskeySignIn::Link(_)) => panic!("asked to link"),
            Err(Refusal(_, error)) => panic!("{error}"),
        }
    }

    /// Signs in anyone else: the step to link their account.
    fn link(&self, team: &Team) -> String {
        match self.sign_in(team) {
            Ok(PasskeySignIn::Link(link)) => link,
            Ok(PasskeySignIn::SignedIn { .. }) => panic!("signed in"),
            Err(Refusal(_, error)) => panic!("{error}"),
        }
    }
}

/// Links the provider's account to the member `sealed` names, and fetches the
/// photo as the callback does.
async fn link(team: &Team, fake: &Fake, sealed: &str) -> Result<(Uuid, HeaderMap), Failure> {
    let (url, cookie) = team
        .link_by_passkey(team.sso().unwrap(), Client::Unknown, sealed, Some("/s/1"))
        .await?;
    assert_eq!(params(&url)["prompt"], "select_account");
    match finish(team, &cookie, fake.authorize(&url)).await? {
        Answered::SignedIn {
            member,
            cookie,
            then,
            photo,
        } => {
            team.fetch_photo(team.sso().unwrap(), member, photo).await;
            assert_eq!(then, format!("{ORIGIN}/s/1"));
            Ok((member, headers(&cookie)))
        }
        Answered::Consent { .. } => panic!("asked for consent again"),
    }
}

fn opened(team: &Team, headers: &HeaderMap) -> Connection {
    let connection = Connection::new();
    assert!(team.sign_in_request(headers, Some(&connection)).is_some());
    connection
}

#[tokio::test]
async fn audit_sso_outages_leave_room_for_a_failed_sign_in() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    Authenticator::join(&team, Role::Admin, "Grace");
    let bob = Authenticator::join(&team, Role::Member, "Bob");
    let sealed = bob.link(&team);
    for (error, failure) in [
        ("temporarily_unavailable", Failure::Unavailable),
        ("access_denied", Failure::Refused),
    ] {
        let (url, cookie) = team
            .link_by_passkey(team.sso().unwrap(), Client::Unknown, &sealed, None)
            .await
            .unwrap();
        let mut answer = fake.authorize(&url);
        answer.code = None;
        answer.error = Some(error.into());
        assert_eq!(finish(&team, &cookie, answer).await.err(), Some(failure));
        let log = team
            .database()
            .lock()
            .unwrap()
            .audit_page(&Default::default())
            .unwrap();
        let failed = log.entries.iter().find(|e| e.action == "sign_in.failed");
        assert_eq!(
            failed.and_then(|e| e.member),
            (failure == Failure::Refused).then_some(bob.member)
        );
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn linking_keeps_the_members_id_and_handle() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    Authenticator::join(&team, Role::Admin, "Grace");
    // Not whom the provider's email names: the passkey says who.
    let bob = Authenticator::join(&team, Role::Member, "Bob");
    // Windows has no homes.
    #[cfg(unix)]
    let before = team.home_profile(bob.member).unwrap();
    let handle = |id| {
        let store = team.store.lock().unwrap();
        store.member(id).unwrap().handle.clone()
    };
    assert_eq!(handle(bob.member), "bob");
    let sealed = bob.link(&team);
    {
        // No session, nor anything else, until the provider answers.
        let store = team.store.lock().unwrap();
        let entry = store.member(bob.member).unwrap();
        assert!(entry.sessions.is_empty() && entry.last_sign_in.is_none());
        assert_eq!(entry.passkeys().count(), 1);
    }
    fake.set(|state| state.photo = Some((StatusCode::OK, png(1))));
    let (member, session) = link(&team, &fake, &sealed).await.unwrap();
    // Linking brings the company account's photo.
    assert_eq!(shown(&team, member).await, Some(png(1)));
    // Tasks, epics, panes, and workspaces are owned by this ID.
    assert_eq!(member, bob.member);
    assert_eq!(team.session(&session), Some(bob.member));
    assert_eq!(handle(bob.member), "bob");
    #[cfg(unix)]
    {
        let after = team.home_profile(bob.member).unwrap();
        assert_eq!(before.0, after.0);
        assert_eq!(after.1.email.as_deref(), Some("bob@example.com"));
    }
    assert_eq!(refresh_token(&team, member).as_deref(), Some("refresh-1"));
    // The passkey is gone, with the step it led to.
    let view = |id| team.members().into_iter().find(|m| m.id == id).unwrap();
    assert!(view(member).linked && view(member).passkeys == 0);
    assert!(bob.sign_in(&team).is_err());
    assert_eq!(
        link(&team, &fake, &sealed).await.err(),
        Some(Failure::Expired)
    );
    // The provider alone signs them in, after a restart too.
    let reloaded = team_with(&dir, &fake, "");
    assert_eq!(sign_in(&reloaded, &fake).await.unwrap().0, bob.member);
    assert_eq!(reloaded.members().len(), 2);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn an_account_in_use_links_to_nobody_else() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    // Signed in at the provider first, with the address of one of them.
    let (taken, _) = sign_in(&team, &fake).await.unwrap();
    let ada = Authenticator::join(&team, Role::Member, "Ada");
    let sealed = ada.link(&team);
    assert_eq!(
        link(&team, &fake, &sealed).await.err(),
        Some(Failure::InUse)
    );
    let view = |id| team.members().into_iter().find(|m| m.id == id).unwrap();
    assert!(!view(ada.member).linked && view(ada.member).passkeys == 1);
    // Another account works, with the same passkey sign-in.
    fake.claims(json!({ "oid": "oid-other" }));
    assert_eq!(link(&team, &fake, &sealed).await.unwrap().0, ada.member);
    fake.claims(json!({}));
    assert_eq!(sign_in(&team, &fake).await.unwrap().0, taken);

    // A member disabled meanwhile, and state sealed for something else.
    let cy = Authenticator::join(&team, Role::Member, "Cy");
    let sealed = cy.link(&team);
    team.set_test_disabled(cy.member, true);
    fake.claims(json!({ "oid": "oid-cy" }));
    assert_eq!(
        link(&team, &fake, &sealed).await.err(),
        Some(Failure::Disabled)
    );
    let (_, started) = begin(&team, None).await.unwrap();
    assert_eq!(
        link(&team, &fake, &started).await.err(),
        Some(Failure::Expired)
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn google_consent_goes_on_linking() {
    let dir = temp();
    let fake = Fake::start(true).await;
    let team = team_with(&dir, &fake, "hosted-domain = \"example.com\"");
    let bob = Authenticator::join(&team, Role::Member, "Bob");
    fake.set(|state| state.refresh = None);
    let provider = team.sso().unwrap();
    let (url, cookie) = team
        .link_by_passkey(provider, Client::Unknown, &bob.link(&team), None)
        .await
        .unwrap();
    // Leaves room in a cookie for the longest path.
    assert!(cookie.len() < 1500, "{}", cookie.len());
    let Ok(Answered::Consent { url, state }) = finish(&team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not asked for consent");
    };
    // Another account the second time isn't the one that was checked.
    fake.claims(json!({ "sub": "subject-other" }));
    let other = finish(&team, &state, fake.authorize(&url)).await;
    assert_eq!(other.err(), Some(Failure::OtherAccount));
    assert_eq!(team.members().len(), 1);
    assert!(!team.members()[0].linked && team.members()[0].passkeys == 1);
    fake.claims(json!({}));
    let (url, cookie) = team
        .link_by_passkey(provider, Client::Unknown, &bob.link(&team), None)
        .await
        .unwrap();
    let Ok(Answered::Consent { url, state }) = finish(&team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not asked for consent");
    };
    let Ok(Answered::SignedIn { member, .. }) = finish(&team, &state, fake.authorize(&url)).await
    else {
        panic!("not signed in");
    };
    assert_eq!(member, bob.member);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn admins_link_from_their_session_and_keep_their_passkeys() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "admin-role = \"oodi.admin\"");
    let provider = team.sso().unwrap();
    let grace = Authenticator::join(&team, Role::Admin, "Grace");
    let session = grace.session(&team);
    let start = || team.link_by_session(provider, &session, None);
    let nobody = HeaderMap::new();
    let refused = team.link_by_session(provider, &nobody, None).await;
    assert_eq!(refused.err().unwrap().0, StatusCode::FORBIDDEN);

    // An account that isn't an admin's would leave no admin.
    let (url, cookie) = start().await.ok().unwrap();
    let last = finish(&team, &cookie, fake.authorize(&url)).await;
    assert_eq!(last.err(), Some(Failure::LastAdmin));
    assert!(!team
        .database()
        .lock()
        .unwrap()
        .audit_page(&Default::default())
        .unwrap()
        .entries
        .iter()
        .any(|e| e.action == "sign_in.failed"));
    assert!(team.is_admin(&Principal::Member(grace.member)));
    assert!(!team.members()[0].linked);

    // Signing out meanwhile ends it.
    fake.claims(json!({ "roles": ["oodi.admin"] }));
    let other = grace.session(&team);
    let (url, cookie) = team
        .link_by_session(provider, &other, None)
        .await
        .ok()
        .unwrap();
    team.sign_out(&other, None).ok().unwrap();
    let gone = finish(&team, &cookie, fake.authorize(&url)).await;
    assert_eq!(gone.err(), Some(Failure::Expired));

    // Two tabs of this browser, and another browser.
    let tabs = [opened(&team, &session), opened(&team, &session)];
    let elsewhere = grace.session(&team);
    let other_tab = opened(&team, &elsewhere);
    let (url, cookie) = start().await.ok().unwrap();
    let Ok(Answered::SignedIn { member, cookie, .. }) =
        finish(&team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not linked");
    };
    assert_eq!(member, grace.member);
    // The new session takes the place of the one it was linked from only.
    let linked = headers(&cookie);
    assert!(team.session(&session).is_none() && tabs.iter().all(Connection::is_cut));
    assert_eq!(team.session(&elsewhere), Some(member));
    assert!(!other_tab.is_cut());
    // So signing out leaves this browser nothing.
    let tab = opened(&team, &linked);
    team.sign_out(&linked, None).ok().unwrap();
    assert!(team.session(&linked).is_none() && tab.is_cut());
    let account = team.account(member, &elsewhere).ok().unwrap();
    assert!(account.linked && account.passkeys.len() == 1);
    assert_eq!(account.sso.as_deref(), Some("Microsoft"));
    let again = team.link_by_session(provider, &elsewhere, None).await;
    assert_eq!(again.err().unwrap().0, StatusCode::CONFLICT);

    // With the provider down, only the passkey gets in.
    fake.set(|state| state.down = true);
    let team = team_with(&dir, &fake, "admin-role = \"oodi.admin\"");
    assert_eq!(
        sign_in(&team, &fake).await.err(),
        Some(Failure::Unavailable)
    );
    let session = grace.session(&team);
    assert!(team.is_admin(&Principal::Member(team.session(&session).unwrap())));
    std::fs::remove_dir_all(dir).unwrap();
}

/// Demoted by the provider, even the last admin loses their passkeys and
/// what they signed in to; `oodi team-setup` makes another.
#[tokio::test]
async fn the_last_admin_demoted_by_the_provider() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "admin-role = \"oodi.admin\"");
    let grace = Authenticator::join(&team, Role::Admin, "Grace");
    let session = grace.session(&team);
    fake.claims(json!({ "roles": ["oodi.admin"] }));
    let provider = team.sso().unwrap();
    let (url, cookie) = team
        .link_by_session(provider, &session, None)
        .await
        .ok()
        .unwrap();
    assert!(finish(&team, &cookie, fake.authorize(&url)).await.is_ok());
    // No local change may leave no admin: the role is the provider's, and
    // disabling them or dropping their passkey is refused.
    let change = |role, disabled| api::MemberChange { role, disabled };
    for refused in [change(Some(Role::Member), None), change(None, Some(true))] {
        let refused = team.change_member(grace.member, &refused, None);
        assert_eq!(refused.err().unwrap().0, StatusCode::CONFLICT);
    }
    let refused = team.remove_passkey(grace.member, &grace.id, None);
    assert_eq!(refused.err().unwrap().0, StatusCode::CONFLICT);

    fake.claims(json!({}));
    let session = grace.session(&team);
    let tab = opened(&team, &session);
    let asking = opened(&team, &session);
    let (url, cookie) = begin(&team, None).await.unwrap();
    let answer = fake.authorize(&url);
    let demoted = team.sso_finish(provider, Some(&cookie), answer, Some(&asking));
    assert!(demoted.await.is_ok());
    assert!(!team.is_admin(&Principal::Member(grace.member)));
    assert_eq!(team.members()[0].passkeys, 0);
    assert_eq!(team.session(&session), None);
    assert!(tab.is_cut() && !asking.is_cut());
    assert!(grace.sign_in(&team).is_err());

    // The page stays the provider's, and the token sets nobody up.
    let html = page(&team, None).await;
    assert!(html.contains("Sign in with Microsoft") && html.contains("id=\"setup\" hidden"));
    let setup = |token: &str, setup: Option<String>| {
        let request = BootstrapStart {
            token: token.into(),
            setup,
            name: "Root".into(),
            email: String::new(),
        };
        team.bootstrap_start(request, false, Client::Unknown)
    };
    assert_eq!(setup("token", None).err().unwrap().0, StatusCode::FORBIDDEN);
    let link = team.issue_setup_link().ok().unwrap();
    let code = link.split_once("#setup=").unwrap().1.to_owned();
    assert!(setup("", Some(code)).is_ok());
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn an_only_admin_without_a_passkey_stays() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "admin-role = \"oodi.admin\"");
    fake.claims(json!({ "roles": ["oodi.admin"] }));
    let (root, _) = sign_in(&team, &fake).await.unwrap();
    let disable = api::MemberChange {
        role: None,
        disabled: Some(true),
    };
    let refused = team.change_member(root, &disable, None);
    assert_eq!(refused.err().unwrap().0, StatusCode::CONFLICT);
    assert!(team.removal(root, None).await.is_err());
    // With another admin, they may go, and may drop their last passkey.
    let grace = Authenticator::join(&team, Role::Admin, "Grace");
    assert!(team.change_member(root, &disable, None).is_ok());
    // Roles of those not linked are still set here; a demoted admin's
    // passkey then only links.
    Authenticator::join(&team, Role::Admin, "Ida");
    let session = grace.session(&team);
    let demote = api::MemberChange {
        role: Some(Role::Member),
        disabled: None,
    };
    assert!(team.change_member(grace.member, &demote, None).is_ok());
    assert_eq!(team.session(&session), None);
    grace.link(&team);
    let added = team.passkey_start(grace.member);
    assert_eq!(added.err().unwrap().0, StatusCode::CONFLICT);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Turning SSO on ends invites and passkey sessions, but an admin's.
#[tokio::test]
async fn turning_sso_on_settles_invites_and_passkeys() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = Team::new(ORIGIN, &dir.join("state.json"), "token").unwrap();
    let grace = Authenticator::join(&team, Role::Admin, "Grace");
    let bob = Authenticator::join(&team, Role::Member, "Bob");
    let [admin, member] = [&grace, &bob].map(|who| who.session(&team));
    team.create_invite(Role::Member, None).ok().unwrap();
    for _ in 0..2 {
        // Kept on disk.
        let team = team_with(&dir, &fake, "");
        assert_eq!(team.session(&admin), Some(grace.member));
        assert_eq!(team.session(&member), None);
        assert!(team.invites().is_empty());
        let refused = team.create_invite(Role::Member, None);
        assert_eq!(refused.err().unwrap().0, StatusCode::CONFLICT);
        // An invite link sent before leads to the provider, at the team's URL.
        let html = text(team.join_page()).await;
        assert!(html.contains(&format!("href=\"{ORIGIN}/sso/start\"")));
        assert!(!html.contains("id=\"join\""));
        let html = page(&team, None).await;
        assert!(html.contains("Use it first to link your Microsoft account"));
        assert!(html.contains("Admins sign in with it, then link in Settings → Account."));
        bob.link(&team);
    }
    // Without it again, nothing linked was lost.
    let team = Team::new(ORIGIN, &dir.join("state.json"), "token").unwrap();
    assert_eq!(team.session(&bob.session(&team)), Some(bob.member));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_missing_or_empty_secret_stops_startup() {
    let dir = temp();
    let fake = Fake {
        state: Arc::new(Mutex::new(State {
            client: CLIENT.into(),
            ..State::default()
        })),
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

/// Checks `team`'s members as if `minutes` had passed.
async fn check_after(team: &Team, minutes: u64) {
    team.check_members(team.sso().unwrap(), now() + minutes * 60)
        .await;
}

fn view(team: &Team, id: Uuid) -> api::MemberView {
    team.members().into_iter().find(|m| m.id == id).unwrap()
}

/// A pane of `member`'s in a running server: its ID, pane token, and state.
async fn pane_of(team: &Team, member: Uuid) -> (Uuid, String, crate::AppState) {
    use crate::session::manager::SessionManager;
    let (exits, _) = tokio::sync::mpsc::unbounded_channel();
    let (meta, _) = tokio::sync::mpsc::unbounded_channel();
    let config = FileConfig::default();
    let mut mgr = SessionManager::new("/bin/sh".into(), config, exits, meta, 8044, None);
    let theirs = acting(Some(member), mgr.create_session(None)).await;
    let pane = mgr.snapshot_by_id(theirs).unwrap().windows[0].panes[0].id;
    let events = mgr.events().clone();
    let state: crate::AppState = Arc::new(tokio::sync::RwLock::new(mgr));
    team.set_state(state.clone(), events);
    let token = team.test_pane_token(pane);
    assert!(team.pane_principal(&token).await.is_some());
    (pane, token, state)
}

/// Ends the sessions `member` has from the provider, as time would.
fn expire_sso(team: &Team, member: Uuid) {
    let mut store = team.store.lock().unwrap();
    for session in &mut store.member_mut(member).unwrap().sessions {
        if matches!(session.method, SessionMethod::Sso { .. }) {
            session.expires = now();
        }
    }
}

#[tokio::test]
async fn a_refused_member_is_suspended_until_they_sign_in_again() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let (member, session) = sign_in(&team, &fake).await.unwrap();
    let (pane, token, state) = pane_of(&team, member).await;
    let terminal = opened(&team, &session);

    // Not asked about again within the hour, then with the token kept.
    check_after(&team, 49).await;
    assert!(fake.state.lock().unwrap().refreshes.is_empty());
    fake.set(|state| state.refresh = Some("refresh-2".into()));
    check_after(&team, 60).await;
    assert_eq!(refresh_token(&team, member).as_deref(), Some("refresh-2"));
    assert!(!terminal.is_cut() && view(&team, member).checked > Some(now()));

    // Disabled at the provider now.
    fake.set(|state| state.fails = Some((400, "invalid_grant")));
    check_after(&team, 120).await;
    assert_eq!(
        fake.state.lock().unwrap().refreshes,
        ["refresh-1", "refresh-2"]
    );
    let after = view(&team, member);
    assert!(after.suspended && !after.disabled && after.check_error.is_none());
    assert!(terminal.is_cut() && team.session(&session).is_none());
    assert!(team.pane_principal(&token).await.is_none());
    assert!(team.work_home(member).unwrap_err().contains("suspended"));
    assert_eq!(refresh_token(&team, member), None);
    // Their pane runs on.
    assert!(state.read().await.find_pane(pane).is_some());
    // A restart doesn't lift it.
    assert!(view(&team_with(&dir, &fake, ""), member).suspended);

    fake.set(|state| state.fails = None);
    check_after(&team, 240).await;
    assert!(view(&team, member).suspended);
    let (again, new) = sign_in(&team, &fake).await.unwrap();
    assert_eq!(again, member);
    assert!(!view(&team, member).suspended);
    assert_eq!(team.session(&new), Some(member));
    // Only the new session.
    assert!(team.session(&session).is_none());
    assert!(team.pane_principal(&token).await.is_some());
    // Windows has no homes.
    #[cfg(unix)]
    assert!(team.work_home(member).is_ok());
    std::fs::remove_dir_all(dir).unwrap();
}

/// Their panes outlast their sessions, so the checks do too.
#[tokio::test]
async fn members_without_a_session_are_checked() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let (member, session) = sign_in(&team, &fake).await.unwrap();
    let (_, token, _state) = pane_of(&team, member).await;
    team.sign_out(&session, None).ok().unwrap();
    assert!(team.store.lock().unwrap().members[0].sessions.is_empty());
    fake.set(|state| state.refresh = Some("refresh-2".into()));
    check_after(&team, 60).await;
    assert_eq!(refresh_token(&team, member).as_deref(), Some("refresh-2"));
    assert!(team.pane_principal(&token).await.is_some());
    fake.set(|state| state.fails = Some((400, "invalid_grant")));
    check_after(&team, 120).await;
    assert_eq!(
        fake.state.lock().unwrap().refreshes,
        ["refresh-1", "refresh-2"]
    );
    assert!(view(&team, member).suspended);
    assert!(team.pane_principal(&token).await.is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

/// The provider refuses tokens of another client as it does a person's, so
/// they are never sent, and a new sign-in replaces them.
#[tokio::test]
async fn a_changed_client_id_suspends_nobody() {
    let dir = temp();
    let fake = Fake::start(true).await;
    let rest = "hosted-domain = \"example.com\"\nadmins = [\"ada@example.com\"]";
    let team = team_with(&dir, &fake, rest);
    let grace = Authenticator::join(&team, Role::Admin, "Grace");
    let (url, cookie) = team
        .link_by_session(team.sso().unwrap(), &grace.session(&team), None)
        .await
        .ok()
        .unwrap();
    assert!(finish(&team, &cookie, fake.authorize(&url)).await.is_ok());
    fake.set(|state| {
        state.client = "another-client".into();
        state.refresh = None;
    });
    let team = team_with(&dir, &fake, rest);
    check_after(&team, 120).await;
    assert!(fake.state.lock().unwrap().refreshes.is_empty());
    let after = view(&team, grace.member);
    assert!(!after.suspended);
    assert!(after
        .check_error
        .unwrap()
        .contains("client ID in [sso] changed"));
    assert_eq!(
        refresh_token(&team, grace.member).as_deref(),
        Some("refresh-1")
    );
    grace.session(&team);

    // Google is asked for consent again, as for an account without a token.
    let (url, cookie) = begin(&team, None).await.unwrap();
    let Ok(Answered::Consent { url, state }) = finish(&team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not asked for consent");
    };
    fake.set(|state| state.refresh = Some("refresh-2".into()));
    assert!(finish(&team, &state, fake.authorize(&url)).await.is_ok());
    assert!(view(&team, grace.member).check_error.is_none());
    check_after(&team, 120).await;
    assert_eq!(fake.state.lock().unwrap().refreshes, ["refresh-2"]);
    assert!(view(&team, grace.member).check_error.is_none());

    // Back to the first client, with nothing new: the other's is dropped.
    fake.set(|state| {
        state.client = CLIENT.into();
        state.refresh = None;
    });
    let team = team_with(&dir, &fake, rest);
    let (url, cookie) = begin(&team, None).await.unwrap();
    let Ok(Answered::Consent { url, state }) = finish(&team, &cookie, fake.authorize(&url)).await
    else {
        panic!("not asked for consent");
    };
    assert!(finish(&team, &state, fake.authorize(&url)).await.is_ok());
    assert_eq!(refresh_token(&team, grace.member), None);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn only_refusals_of_the_person_suspend() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let (member, session) = sign_in(&team, &fake).await.unwrap();
    let terminal = opened(&team, &session);
    let signed_in = view(&team, member).checked;
    let mut hours = 0;
    for (status, error, says) in [
        (401, "invalid_client", "secret may have expired"),
        (400, "unauthorized_client", "refused oodi's request"),
        (400, "made_up", "refused oodi's request"),
        (400, "temporarily_unavailable", "can't be reached"),
        // Whatever a failing server says.
        (500, "invalid_grant", "can't be reached"),
        (429, "invalid_grant", "can't be reached"),
    ] {
        hours += 1;
        fake.set(|state| state.fails = Some((status, error)));
        check_after(&team, hours * 60).await;
        let after = view(&team, member);
        assert!(!after.suspended && !terminal.is_cut(), "{error}");
        assert!(after.check_error.unwrap().contains(says), "{error}");
        assert_eq!(after.checked, signed_in);
    }
    // An answer that proves nothing, whose new token is kept all the same.
    fake.set(|state| {
        state.fails = None;
        state.forge = true;
        state.refresh = Some("refresh-2".into());
    });
    check_after(&team, (hours + 1) * 60).await;
    assert!(!view(&team, member).suspended);
    assert!(view(&team, member).check_error.unwrap().contains("log"));
    assert_eq!(refresh_token(&team, member).as_deref(), Some("refresh-2"));
    fake.set(|state| state.forge = false);
    // Nor is another account's token ever taken for theirs.
    fake.claims(json!({ "oid": "oid-other" }));
    fake.set(|state| state.refresh = Some("refresh-other".into()));
    check_after(&team, (hours + 2) * 60).await;
    assert!(view(&team, member).check_error.is_some());
    assert_eq!(refresh_token(&team, member).as_deref(), Some("refresh-2"));
    fake.claims(json!({}));
    fake.set(|state| state.refresh = Some("refresh-3".into()));
    // Asked again within minutes rather than an hour.
    check_after(&team, (hours + 2) * 60 + 10).await;
    let after = view(&team, member);
    assert!(after.check_error.is_none() && after.checked > signed_in);
    let asked = fake.state.lock().unwrap().refreshes.last().cloned();
    assert_eq!(asked.as_deref(), Some("refresh-2"));

    // Down altogether, with nothing cached.
    fake.set(|state| state.down = true);
    let team = team_with(&dir, &fake, "");
    check_after(&team, 24 * 60).await;
    let after = view(&team, member);
    assert!(!after.suspended && after.check_error.is_some());
    // Interactions the provider wants do count.
    fake.set(|state| {
        state.down = false;
        state.fails = Some((400, "interaction_required"));
    });
    check_after(&team, 25 * 60).await;
    assert!(view(&team, member).suspended);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn checks_follow_roles() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let roles = "admin-role = \"oodi.admin\"\nmember-role = \"oodi.member\"";
    let team = team_with(&dir, &fake, roles);
    let grace = Authenticator::join(&team, Role::Admin, "Grace");
    fake.claims(json!({ "roles": ["oodi.admin"] }));
    let (url, cookie) = team
        .link_by_session(team.sso().unwrap(), &grace.session(&team), None)
        .await
        .ok()
        .unwrap();
    assert!(finish(&team, &cookie, fake.authorize(&url)).await.is_ok());
    let member = grace.member;

    // Suspended, an admin's passkey is no way around it.
    let before = grace.session(&team);
    let terminal = opened(&team, &before);
    fake.set(|state| state.fails = Some((400, "invalid_grant")));
    check_after(&team, 60).await;
    assert!(terminal.is_cut() && !team.is_admin(&Principal::Member(member)));
    let Err(Refusal(status, says)) = grace.sign_in(&team) else {
        panic!("a suspended admin's passkey works");
    };
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(says.contains("Sign in with Microsoft"), "{says}");
    fake.set(|state| state.fails = None);
    sign_in(&team, &fake).await.unwrap();
    grace.session(&team);

    // An answer without an ID token says nothing of their role.
    fake.claims(json!({ "roles": ["oodi.member"] }));
    fake.set(|state| state.silent = true);
    check_after(&team, 60).await;
    assert!(team.is_admin(&Principal::Member(member)));
    // Demoted, though the last admin: their passkey and its sessions go.
    let by_passkey = grace.session(&team);
    let terminal = opened(&team, &by_passkey);
    fake.set(|state| state.silent = false);
    check_after(&team, 120).await;
    let after = view(&team, member);
    assert!(after.role == Role::Member && after.passkeys == 0 && !after.suspended);
    assert!(terminal.is_cut() && grace.sign_in(&team).is_err());
    // Without any role, out.
    fake.claims(json!({}));
    check_after(&team, 180).await;
    assert!(view(&team, member).suspended);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Google doesn't promise these claims in a refreshed ID token.
#[tokio::test]
async fn claims_google_leaves_out_change_nothing() {
    let dir = temp();
    let fake = Fake::start(true).await;
    let rest = "hosted-domain = \"example.com\"\nadmins = [\"ada@example.com\"]";
    let team = team_with(&dir, &fake, rest);
    let (member, _) = sign_in(&team, &fake).await.unwrap();
    for (hours, claims) in [
        (1, json!({ "hd": null })),
        (2, json!({ "email": null, "email_verified": null })),
        (3, json!({ "email_verified": null })),
    ] {
        fake.claims(claims);
        check_after(&team, hours * 60).await;
        let after = view(&team, member);
        assert!(!after.suspended && after.role == Role::Admin);
        assert!(after.checked >= Some(now() + (hours * 60 - 1) * 60));
    }
    fake.claims(json!({ "email": "other@example.com" }));
    check_after(&team, 240).await;
    assert_eq!(view(&team, member).role, Role::Member);
    fake.claims(json!({ "hd": "elsewhere.com" }));
    check_after(&team, 300).await;
    assert!(view(&team, member).suspended);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn without_a_refresh_token_access_ends_with_the_last_session() {
    let dir = temp();
    let fake = Fake::start(false).await;
    fake.set(|state| state.refresh = None);
    fake.claims(json!({ "roles": ["oodi.admin"] }));
    let rest = "admin-role = \"oodi.admin\"\nsession-hours = 2";
    let team = team_with(&dir, &fake, rest);
    let grace = Authenticator::join(&team, Role::Admin, "Grace");
    let (url, cookie) = team
        .link_by_session(team.sso().unwrap(), &grace.session(&team), None)
        .await
        .ok()
        .unwrap();
    assert!(finish(&team, &cookie, fake.authorize(&url)).await.is_ok());
    // A passkey session, which the provider never hears of, doesn't add to it.
    let member = grace.member;
    let (_, token, _state) = pane_of(&team, member).await;
    let by_passkey = grace.session(&team);
    let terminal = opened(&team, &by_passkey);
    check_after(&team, 119).await;
    assert!(!view(&team, member).suspended);
    // At once, without waiting for a check: each way in, asked first.
    expire_sso(&team, member);
    assert!(team.pane_principal(&token).await.is_none());
    assert!(view(&team, member).suspended);
    for way in 0..5 {
        let (_, _) = sign_in(&team, &fake).await.unwrap();
        let by_passkey = grace.session(&team);
        expire_sso(&team, member);
        match way {
            0 => assert!(team.session(&by_passkey).is_none()),
            1 => assert!(team.sign_in_request(&by_passkey, None).is_none()),
            2 => assert!(grace.sign_in(&team).is_err()),
            3 => assert!(!team.is_admin(&Principal::Member(member))),
            // A backup, which holds everyone's sessions.
            _ => {
                let admin = Principal::Member(member);
                assert!(team.unchanged_for_admin(Some(&admin), || ()).is_none());
            }
        }
    }
    // What was open is cut without asking the provider anything.
    team.cut_expired();
    assert!(terminal.is_cut());
    // Signing out of the last one ends it too, with what a passkey opened.
    let (_, session) = sign_in(&team, &fake).await.unwrap();
    let (_, other) = sign_in(&team, &fake).await.unwrap();
    let by_passkey = grace.session(&team);
    let terminal = opened(&team, &by_passkey);
    team.sign_out(&session, None).ok().unwrap();
    assert!(!terminal.is_cut() && team.pane_principal(&token).await.is_some());
    team.sign_out(&other, None).ok().unwrap();
    assert!(terminal.is_cut() && team.session(&by_passkey).is_none());
    assert!(team.pane_principal(&token).await.is_none());
    assert!(grace.sign_in(&team).is_err());
    // As does everywhere, though they're the only admin.
    sign_in(&team, &fake).await.unwrap();
    team.sign_out_everywhere(member, None).ok().unwrap();
    assert!(team.pane_principal(&token).await.is_none());
    assert!(fake.state.lock().unwrap().refreshes.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

/// A personal token of `member`'s, as used now.
fn personal(team: &Team, member: Uuid) -> (String, Principal) {
    let request = tokens::NewToken {
        label: "Laptop".into(),
        days: None,
    };
    let token = team.create_token(member, &request).ok().unwrap().token;
    let principal = team.token_principal(&token).unwrap();
    (token, principal)
}

/// What a personal token has open ends as the last session expires, though
/// nothing else asks about the member then.
#[tokio::test]
async fn without_a_refresh_token_personal_tokens_end_with_the_last_session() {
    let dir = temp();
    let fake = Fake::start(false).await;
    fake.set(|state| state.refresh = None);
    let team = team_with(&dir, &fake, "");
    let (member, _) = sign_in(&team, &fake).await.unwrap();
    let expire_at = |at: &[u64]| {
        let mut store = team.store.lock().unwrap();
        let sessions = &mut store.member_mut(member).unwrap().sessions;
        assert_eq!(sessions.len(), at.len());
        for (session, at) in sessions.iter_mut().zip(at) {
            session.expires = *at;
        }
    };
    let open = |principal| team.while_valid(Some(principal), std::future::pending::<()>());
    // Sooner than the recheck every 5 seconds.
    let at_once = Duration::from_secs(4);

    let (token, principal) = personal(&team, member);
    expire_at(&[now() + 2]);
    let started = std::time::Instant::now();
    let ended = tokio::time::timeout(at_once, open(principal)).await;
    assert!(ended.expect("it outlived the session").is_none());
    assert!(started.elapsed() >= Duration::from_secs(1));
    assert!(team.token_principal(&token).is_none());
    assert!(view(&team, member).suspended);

    // Signing in brings the token back, but not what it had open.
    let (_, session) = sign_in(&team, &fake).await.unwrap();
    let again = team.token_principal(&token).unwrap();
    assert_ne!(principal, again);
    let ended = tokio::time::timeout(at_once, open(principal)).await;
    assert!(ended.expect("it came back").is_none());

    // Signing out of one browser leaves what another's session allows.
    sign_in(&team, &fake).await.unwrap();
    expire_at(&[now() + 3600, now() + 2]);
    let ended = async {
        let sign_out = async {
            tokio::task::yield_now().await;
            team.sign_out(&session, None).ok().unwrap();
        };
        tokio::join!(open(again), sign_out).0
    };
    let ended = tokio::time::timeout(at_once, ended).await;
    assert!(ended.expect("it outlived the other session").is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

/// Tokens from before SSO wait until the provider knows their member; an
/// admin's go on, as their passkeys do.
#[tokio::test]
async fn tokens_from_before_sso_wait_for_the_link() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = Team::new(ORIGIN, &dir.join("state.json"), "token").unwrap();
    let grace = Authenticator::join(&team, Role::Admin, "Grace");
    let bob = Authenticator::join(&team, Role::Member, "Bob");
    let (admins, _) = personal(&team, grace.member);
    let (members, _) = personal(&team, bob.member);
    let team = team_with(&dir, &fake, "");
    assert!(team.token_principal(&admins).is_some());
    assert!(team.token_principal(&members).is_none());
    let sealed = bob.link(&team);
    assert!(team.token_principal(&members).is_none());
    link(&team, &fake, &sealed).await.ok().unwrap();
    assert!(team.token_principal(&members).is_some());
    std::fs::remove_dir_all(dir).unwrap();
}

/// What the provider said of an older refresh token, or before the latest
/// sign-in, doesn't undo that sign-in.
#[tokio::test]
async fn signing_in_during_a_check_wins() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let team = team_with(&dir, &fake, "");
    let provider = team.sso().unwrap();
    let (member, _) = sign_in(&team, &fake).await.unwrap();
    let later = now() + 3600;
    let refused = || sso::Checked {
        refresh: None,
        outcome: Err(sso::CheckFailure::Refused),
    };
    let asked = team.due(provider, later).remove(0);
    fake.set(|state| state.refresh = Some("refresh-2".into()));
    let (_, session) = sign_in(&team, &fake).await.unwrap();
    team.settle_check(provider, &asked, refused(), later);
    assert_eq!(team.session(&session), Some(member));
    assert_eq!(refresh_token(&team, member).as_deref(), Some("refresh-2"));

    // The same token still held: it is spent, but the sign-in stands.
    let asked = team.due(provider, later).remove(0);
    {
        let mut store = team.store.lock().unwrap();
        let entry = store.member_mut(member).unwrap();
        entry.identities_mut().next().unwrap().last_used = Some(later);
    }
    team.settle_check(provider, &asked, refused(), later);
    assert_eq!(team.session(&session), Some(member));
    assert_eq!(refresh_token(&team, member), None);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Without the provider they were refused by, nothing would lift a
/// suspension, nor may turning it off let them back in.
#[tokio::test]
async fn turning_sso_off_disables_the_suspended() {
    let dir = temp();
    let fake = Fake::start(false).await;
    let mut team = team_with(&dir, &fake, "");
    let (member, _) = sign_in(&team, &fake).await.unwrap();
    fake.set(|state| state.fails = Some((400, "invalid_grant")));
    check_after(&team, 60).await;
    team.use_sso(None).unwrap();
    let after = view(&team, member);
    assert!(after.disabled && !after.suspended);
    std::fs::remove_dir_all(dir).unwrap();
}
