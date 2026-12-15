//! Single sign-on (`[sso]`): members sign in at their company's identity
//! provider over OpenID Connect, Microsoft Entra ID or Google Workspace.
//!
//! `/sso/start` sends the browser there, with what the answer must match
//! sealed in a short-lived cookie, so unauthenticated starts store nothing.
//! `/sso/callback` trades the code for an ID token, checks it and the
//! provider's own rules, and signs the member in, making their account the
//! first time. The provider's account is known by issuer and subject, never
//! by its email.

use std::future::Future;
use std::pin::Pin;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::{
    extract::{rejection::QueryRejection, Query},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Extension, Json, Router,
};
use openidconnect::core::{
    CoreAuthDisplay, CoreAuthPrompt, CoreAuthenticationFlow, CoreErrorResponseType,
    CoreGenderClaim, CoreJsonWebKey, CoreJweContentEncryptionAlgorithm, CoreJwsSigningAlgorithm,
    CoreProviderMetadata, CoreRevocableToken, CoreRevocationErrorResponse,
    CoreTokenIntrospectionResponse, CoreTokenType,
};
use openidconnect::{
    AccessToken, AdditionalClaims, AsyncHttpClient, AuthType, AuthorizationCode,
    ClaimsVerificationError, Client as OidcClient, ClientId, ClientSecret, CsrfToken,
    EmptyExtraTokenFields, EndpointMaybeSet, EndpointNotSet, EndpointSet, HttpRequest,
    HttpResponse, IdToken, IdTokenClaims, IdTokenFields, IssuerUrl, LoginHint, Nonce,
    NonceVerifier, OAuth2TokenResponse, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl,
    RefreshToken, RequestTokenError, Scope, SignatureVerificationError, StandardErrorResponse,
    StandardTokenResponse, TokenResponse,
};
use serde::{Deserialize, Serialize};
use webauthn_rs::prelude::{Url, Uuid};

use super::users::{code_hash, Member, Role, SessionMethod, SignInMethod, SsoIdentity, Store};
use super::{
    make_home, not_a_member, photos, profile, team, Purpose, Team, MAX_NAME, MEMBER_COOKIE,
};
use crate::config::{SsoConfig, SsoProvider};
use crate::connect::passkeys::{escape, Refusal};
use crate::connect::session;
use crate::connection::Connection;
use crate::sign_in_limit::Client;

/// Carries a started sign-in across the provider's pages. `Lax`, as the
/// callback is a cross-site navigation, which withholds `Strict` cookies.
const STATE_COOKIE: &str = "__Host-oodi_sso";
/// How long signing in at the provider may take.
const START_TTL: u64 = 10 * 60;
/// Longest path to return to, so the state fits in a cookie.
const MAX_THEN: usize = 1500;
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
/// Largest answer read from the provider.
const MAX_ANSWER: usize = 1024 * 1024;
/// Where Entra's photos are, with the signed-in user's access token.
const GRAPH: &str = "https://graph.microsoft.com";
const MAX_SECRET: u64 = 4096;
/// How far, in seconds, the provider's clock may be ahead of ours.
const CLOCK_SKEW: u64 = 60;
/// How long the provider's endpoints and keys are kept.
const METADATA_TTL: Duration = Duration::from_secs(60 * 60);

/// Claims beyond OpenID Connect's own.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub(super) struct Extra {
    /// Entra: the tenant.
    tid: Option<String>,
    /// Entra: the user, the same for every app.
    oid: Option<String>,
    /// Entra: the app roles assigned.
    #[serde(default)]
    roles: Vec<String>,
    /// Google: the Workspace domain.
    hd: Option<String>,
    /// Not valid before, in Unix seconds; the crate leaves it unchecked.
    nbf: Option<f64>,
}

impl AdditionalClaims for Extra {}

type Claims = IdTokenClaims<Extra, CoreGenderClaim>;
type Token =
    IdToken<Extra, CoreGenderClaim, CoreJweContentEncryptionAlgorithm, CoreJwsSigningAlgorithm>;
type Tokens = StandardTokenResponse<
    IdTokenFields<
        Extra,
        EmptyExtraTokenFields,
        CoreGenderClaim,
        CoreJweContentEncryptionAlgorithm,
        CoreJwsSigningAlgorithm,
    >,
    CoreTokenType,
>;
type Oidc = OidcClient<
    Extra,
    CoreAuthDisplay,
    CoreGenderClaim,
    CoreJweContentEncryptionAlgorithm,
    CoreJsonWebKey,
    CoreAuthPrompt,
    StandardErrorResponse<CoreErrorResponseType>,
    Tokens,
    CoreTokenIntrospectionResponse,
    CoreRevocableToken,
    CoreRevocationErrorResponse,
    EndpointSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointMaybeSet,
    EndpointMaybeSet,
>;

/// Why a sign-in failed, as the sign-in page says it: fixed text, never the
/// provider's own. The log says more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    Busy,
    Expired,
    Refused,
    Unavailable,
    Rejected,
    NotAllowed,
    Disabled,
    InUse,
    LastAdmin,
    OtherAccount,
    Server,
}

impl Failure {
    const ALL: [Self; 11] = [
        Self::Busy,
        Self::Expired,
        Self::Refused,
        Self::Unavailable,
        Self::Rejected,
        Self::NotAllowed,
        Self::Disabled,
        Self::InUse,
        Self::LastAdmin,
        Self::OtherAccount,
        Self::Server,
    ];

    /// Names it in the sign-in page's address.
    fn code(self) -> &'static str {
        match self {
            Self::Busy => "busy",
            Self::Expired => "expired",
            Self::Refused => "refused",
            Self::Unavailable => "unavailable",
            Self::Rejected => "rejected",
            Self::NotAllowed => "not-allowed",
            Self::Disabled => "disabled",
            Self::InUse => "in-use",
            Self::LastAdmin => "last-admin",
            Self::OtherAccount => "other-account",
            Self::Server => "server",
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|f| f.code() == code)
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::Busy => "Too many sign-in attempts. Try again in a minute.",
            Self::Expired => "This sign-in expired or was already used. Try again.",
            Self::Refused => "The identity provider didn't sign you in. Try again, or ask an admin for access.",
            Self::Unavailable => "The identity provider can't be reached. Try again later.",
            Self::Rejected => "The identity provider's answer wasn't valid. Try again, or ask an admin to check oodi's log.",
            Self::NotAllowed => "Your account has no access to this server. Ask an admin.",
            Self::Disabled => "This member is disabled. Ask an admin.",
            Self::InUse => "That company account already belongs to another member here. Link another one, or ask an admin to remove that member first.",
            Self::LastAdmin => "That company account isn't an admin's, so linking it would leave this team without an admin who has a passkey. Make it an admin's first.",
            Self::OtherAccount => "The identity provider asked twice, and you picked a different account the second time. Try again with one account.",
            Self::Server => "oodi couldn't finish signing you in. Ask an admin to check its log.",
        }
    }
}

impl From<Failure> for Refusal {
    fn from(failure: Failure) -> Self {
        let status = match failure {
            Failure::Busy => StatusCode::TOO_MANY_REQUESTS,
            Failure::Expired => StatusCode::UNAUTHORIZED,
            Failure::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
            Failure::Server => StatusCode::INTERNAL_SERVER_ERROR,
            _ => StatusCode::FORBIDDEN,
        };
        Self(status, failure.message().into())
    }
}

/// A member about to link their account at the provider, and what showed it
/// was them.
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Link {
    expires: u64,
    member: Uuid,
    proof: Proof,
}

/// Checked again once the provider answers.
#[derive(Serialize, Deserialize, Clone)]
enum Proof {
    /// A passkey's credential ID, hashed, as the state cookie has to fit it.
    Passkey(String),
    Session([u8; 16]),
}

impl Link {
    pub(super) fn by_passkey(member: Uuid, credential_id: &str) -> Self {
        Self::new(member, Proof::Passkey(code_hash(credential_id)))
    }

    fn new(member: Uuid, proof: Proof) -> Self {
        Self {
            expires: session::now() + START_TTL,
            member,
            proof,
        }
    }

    /// Whether they may link `identity`'s account at `issuer` (any, if not
    /// known yet).
    fn check(
        &self,
        store: &Store,
        issuer: &str,
        identity: Option<&Identity>,
    ) -> Result<(), Failure> {
        let member = store.member(self.member).ok_or(Failure::Expired)?;
        if member.disabled {
            return Err(Failure::Disabled);
        }
        // Only signing in through the provider lifts it.
        if member.suspended {
            return Err(Failure::Expired);
        }
        let proven = match &self.proof {
            Proof::Passkey(hash) => member.passkeys().any(|p| code_hash(&p.id) == *hash),
            Proof::Session(id) => store
                .signed_in(id, session::now())
                .is_some_and(|m| m.id == self.member),
        };
        if !proven {
            return Err(Failure::Expired);
        }
        match identity.and_then(|i| store.sso_member(issuer, &i.subject)) {
            Some(other) if other.id != self.member => Err(Failure::InUse),
            Some(_) => Ok(()),
            // Linked meanwhile, to another account.
            None if member.linked(issuer) => Err(Failure::Expired),
            None => Ok(()),
        }
    }
}

/// A started sign-in, sealed in `STATE_COOKIE`.
#[derive(Serialize, Deserialize)]
struct Started {
    id: String,
    expires: u64,
    state: String,
    nonce: String,
    verifier: String,
    /// Where to go once signed in: a URL of ours.
    then: String,
    /// The account the provider was told to ask for consent again, by
    /// subject: the only one this may sign in.
    consent: Option<String>,
    /// The member the account is to be linked to, rather than its own.
    link: Option<Link>,
}

/// Someone the provider vouches for, as its rules see them.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Identity {
    pub subject: String,
    pub name: String,
    pub email: Option<String>,
    pub role: Role,
}

/// Where the photo of someone who signed in is.
pub(super) enum PhotoSource {
    /// Entra's: Microsoft Graph, with the sign-in's access token.
    Graph(AccessToken),
    /// Google's: the `picture` claim, if there was one.
    Claim(Option<String>),
}

/// How a callback ended, if not in a failure.
pub(super) enum Answered {
    SignedIn {
        member: Uuid,
        cookie: String,
        then: String,
        photo: photos::PhotoRequest,
    },
    /// Once more through the provider, for a refresh token.
    Consent { url: Url, state: String },
}

/// A callback that signed nobody in.
#[derive(Debug, PartialEq)]
pub(super) struct Unanswered {
    pub failure: Failure,
    /// Where the sign-in was going, if known.
    pub then: Option<String>,
    /// Whether the cookie's sign-in is still waiting: this answered another,
    /// such as an older tab's, or was made up by some site.
    pub waiting: bool,
    /// Whether it was to link an account.
    pub linking: bool,
}

#[derive(Debug)]
enum HttpError {
    Request(reqwest::Error),
    TooLarge,
    /// It is down or overloaded, whatever its answer says.
    Busy(StatusCode),
    Other(openidconnect::http::Error),
}

impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Request(error) => write!(f, "{error}"),
            Self::TooLarge => f.write_str("the answer is too large"),
            Self::Busy(status) => write!(f, "the provider answered {status}"),
            Self::Other(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for HttpError {}

/// Our HTTP client for the `openidconnect` crate: no redirects, a timeout,
/// and answers of a bounded size.
struct Http(reqwest::Client);

impl<'c> AsyncHttpClient<'c> for Http {
    type Error = HttpError;
    type Future = Pin<Box<dyn Future<Output = Result<HttpResponse, HttpError>> + Send + 'c>>;

    fn call(&'c self, request: HttpRequest) -> Self::Future {
        Box::pin(async move {
            let request = request.try_into().map_err(HttpError::Request)?;
            let mut response = self.0.execute(request).await.map_err(HttpError::Request)?;
            let status = response.status();
            if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
                return Err(HttpError::Busy(status));
            }
            let mut answer = openidconnect::http::Response::builder().status(status);
            for (name, value) in response.headers() {
                answer = answer.header(name, value);
            }
            let body = read_body(&mut response, MAX_ANSWER).await?;
            answer.body(body).map_err(HttpError::Other)
        })
    }
}

async fn read_body(response: &mut reqwest::Response, max: usize) -> Result<Vec<u8>, HttpError> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(HttpError::Request)? {
        if body.len() + chunk.len() > max {
            return Err(HttpError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// The configured provider.
pub struct Provider {
    config: SsoConfig,
    secret: ClientSecret,
    issuer: IssuerUrl,
    redirect: RedirectUrl,
    http: Http,
    /// Fetched on demand, so oodi starts while the provider can't be reached.
    metadata: Mutex<Option<(Instant, CoreProviderMetadata)>>,
}

impl Provider {
    /// `origin` is the team's.
    pub fn new(config: SsoConfig, origin: &str) -> Result<Self, String> {
        let secret = read_secret(&config.client_secret_file)?;
        let issuer = IssuerUrl::new(config.issuer.clone()).map_err(|e| e.to_string())?;
        let redirect =
            RedirectUrl::new(format!("{origin}/sso/callback")).map_err(|e| e.to_string())?;
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(HTTP_TIMEOUT)
            // Tests' providers are `http://localhost`.
            .https_only(config.issuer.starts_with("https://"))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            config,
            secret,
            issuer,
            redirect,
            http: Http(http),
            metadata: Mutex::default(),
        })
    }

    pub fn issuer(&self) -> &str {
        &self.config.issuer
    }

    pub(super) fn client_id(&self) -> &str {
        &self.config.client_id
    }

    /// What the sign-in button calls it.
    pub fn name(&self) -> &'static str {
        match self.config.provider {
            SsoProvider::Entra { .. } => "Microsoft",
            SsoProvider::Google { .. } => "Google",
        }
    }

    /// The provider's endpoints and keys: cached, unless `fresh`.
    async fn client(&self, fresh: bool) -> Result<Oidc, Failure> {
        let cached = self
            .metadata
            .lock()
            .unwrap()
            .as_ref()
            .filter(|(at, _)| !fresh && at.elapsed() < METADATA_TTL)
            .map(|(_, metadata)| metadata.clone());
        let metadata = match cached {
            Some(metadata) => metadata,
            None => {
                let metadata =
                    CoreProviderMetadata::discover_async(self.issuer.clone(), &self.http)
                        .await
                        .map_err(|error| {
                            tracing::warn!(
                                "sso: reading the provider's configuration: {}",
                                chain(&error)
                            );
                            Failure::Unavailable
                        })?;
                *self.metadata.lock().unwrap() = Some((Instant::now(), metadata.clone()));
                metadata
            }
        };
        Ok(Oidc::from_provider_metadata(
            metadata,
            ClientId::new(self.config.client_id.clone()),
            Some(self.secret.clone()),
        )
        .set_redirect_uri(self.redirect.clone())
        // Both providers take it, and it needs no escaping rules.
        .set_auth_type(AuthType::RequestBody))
    }

    /// The provider's page to sign in at, and what its answer must match.
    /// `consent` names the account to ask for consent again.
    async fn begin(
        &self,
        then: String,
        link: Option<Link>,
        consent: Option<&str>,
    ) -> Result<(Url, Started), Failure> {
        let client = self.client(false).await?;
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let mut request = client
            .authorize_url(
                CoreAuthenticationFlow::AuthorizationCode,
                CsrfToken::new_random,
                Nonce::new_random,
            )
            .add_scope(Scope::new("profile".into()))
            .add_scope(Scope::new("email".into()))
            .set_pkce_challenge(challenge);
        match &self.config.provider {
            SsoProvider::Entra { .. } => {
                request = request
                    .add_scope(Scope::new("offline_access".into()))
                    // For the photo.
                    .add_scope(Scope::new("User.Read".into()));
            }
            SsoProvider::Google { hosted_domain, .. } => {
                request = request
                    .add_extra_param("access_type", "offline")
                    // Only picks the account; the token's claim decides.
                    .add_extra_param("hd", hosted_domain.clone());
            }
        }
        if let Some(subject) = consent {
            request = request
                .add_prompt(CoreAuthPrompt::Consent)
                .set_login_hint(LoginHint::new(subject.to_owned()));
        } else if link.is_some() {
            // It lasts, so not just whichever account the browser is in.
            request = request.add_prompt(CoreAuthPrompt::SelectAccount);
        }
        let (url, state, nonce) = request.url();
        Ok((
            url,
            Started {
                id: session::random_id(),
                expires: session::now() + START_TTL,
                state: state.secret().clone(),
                nonce: nonce.secret().clone(),
                verifier: verifier.secret().clone(),
                then,
                consent: consent.map(str::to_owned),
                link,
            },
        ))
    }

    /// Trades the code for who signed in, their refresh token, and where
    /// their photo is.
    async fn finish(
        &self,
        code: String,
        started: &Started,
        subject: &mut Option<String>,
    ) -> Result<(Identity, Option<String>, PhotoSource), Failure> {
        let client = self.client(false).await?;
        let tokens: Tokens = client
            .exchange_code(AuthorizationCode::new(code))
            .map_err(|_| {
                tracing::warn!("sso: the provider names no token endpoint");
                Failure::Unavailable
            })?
            .set_pkce_verifier(PkceCodeVerifier::new(started.verifier.clone()))
            .request_async(&self.http)
            .await
            .map_err(token_failure)?;
        let token = tokens.id_token().ok_or_else(|| {
            tracing::warn!("sso: the provider sent no ID token");
            Failure::Rejected
        })?;
        let nonce = Nonce::new(started.nonce.clone());
        let claims = self.claims(&client, token, &nonce).await?;
        *subject = match self.config.provider {
            SsoProvider::Entra { .. } => claims.additional_claims().oid.clone(),
            SsoProvider::Google { .. } => Some(claims.subject().to_string()),
        };
        let identity = self.identify(&claims)?;
        let refresh = tokens.refresh_token().map(|token| token.secret().clone());
        let photo = match self.config.provider {
            SsoProvider::Entra { .. } => PhotoSource::Graph(tokens.access_token().clone()),
            SsoProvider::Google { .. } => PhotoSource::Claim(
                claims
                    .picture()
                    .and_then(|urls| urls.get(None))
                    .map(|url| url.as_str().to_owned()),
            ),
        };
        Ok((identity, refresh, photo))
    }

    /// What `token` says, once it is known to be the provider's, for us, and
    /// valid now.
    async fn claims(
        &self,
        client: &Oidc,
        token: &Token,
        nonce: impl NonceVerifier + Copy,
    ) -> Result<Claims, Failure> {
        match verify(client, token, nonce) {
            // Signed with a key newer than those cached.
            Err(ClaimsVerificationError::SignatureVerification(
                SignatureVerificationError::NoMatchingKey,
            )) => verify(&self.client(true).await?, token, nonce),
            verified => verified,
        }
        .map_err(|error| {
            tracing::warn!("sso: refused an ID token: {}", chain(&error));
            Failure::Rejected
        })
    }

    /// Asks whether the account `subject` is still admitted, with its
    /// refresh token.
    pub(super) async fn check(&self, subject: &str, token: &str) -> Checked {
        let tokens = match self.refresh(token).await {
            Ok(tokens) => tokens,
            Err(failure) => {
                return Checked {
                    refresh: None,
                    outcome: Err(failure),
                }
            }
        };
        let outcome = self.recheck(subject, &tokens).await;
        Checked {
            // Kept even if the rest of the answer isn't readable, as the one
            // it replaces may be spent; never another account's.
            refresh: tokens
                .refresh_token()
                .filter(|_| outcome != Err(CheckFailure::OtherAccount))
                .map(|token| token.secret().clone()),
            outcome,
        }
    }

    async fn refresh(&self, token: &str) -> Result<Tokens, CheckFailure> {
        let client = self.client(false).await?;
        let token = RefreshToken::new(token.to_owned());
        let mut request = client.exchange_refresh_token(&token).map_err(|_| {
            tracing::warn!("sso: the provider names no token endpoint");
            CheckFailure::Unavailable
        })?;
        if let SsoProvider::Entra { .. } = self.config.provider {
            // As at sign-in, so that it sends an ID token again.
            for scope in ["openid", "profile", "email", "offline_access", "User.Read"] {
                request = request.add_scope(Scope::new(scope.into()));
            }
        }
        request
            .request_async(&self.http)
            .await
            .map_err(check_failure)
    }

    /// The role a refreshed ID token gives `subject`: `None` if there is no
    /// token, or it doesn't say.
    async fn recheck(&self, subject: &str, tokens: &Tokens) -> Result<Option<Role>, CheckFailure> {
        let Some(token) = tokens.id_token() else {
            return Ok(None);
        };
        let client = self.client(false).await?;
        let claims = self.claims(&client, token, any_nonce).await?;
        let extra = claims.additional_claims();
        let (theirs, silent) = match self.config.provider {
            SsoProvider::Entra { .. } => (extra.oid.as_deref() == Some(subject), false),
            // Google doesn't promise these claims, and a missing one mustn't
            // suspend or demote anyone.
            SsoProvider::Google { .. } => (
                claims.subject().as_str() == subject,
                extra.hd.is_none() || claims.email().is_none() || claims.email_verified().is_none(),
            ),
        };
        if !theirs {
            tracing::warn!("sso: a refreshed ID token is another account's");
            return Err(CheckFailure::OtherAccount);
        }
        if silent && extra.hd.is_none() {
            return Ok(None);
        }
        let identity = self.identify(&claims)?;
        Ok((!silent).then_some(identity.role))
    }

    /// The photo at `source`: `None` if there is none, or none oodi takes
    /// (too large, not a PNG, JPEG, or WebP, or on another host). An error if
    /// the provider didn't say. Never logs the URL, which names someone.
    pub(super) async fn photo(&self, source: PhotoSource) -> Result<Option<Vec<u8>>, String> {
        // Tests' providers serve photos themselves.
        let local = Url::parse(self.issuer())
            .ok()
            .filter(|issuer| issuer.scheme() == "http")
            .map(|issuer| issuer.origin().ascii_serialization());
        let request = match source {
            PhotoSource::Graph(token) => {
                let graph = local.as_deref().unwrap_or(GRAPH);
                self.http
                    .0
                    .get(format!("{graph}/v1.0/me/photo/$value"))
                    .bearer_auth(token.secret())
            }
            PhotoSource::Claim(None) => return Ok(None),
            PhotoSource::Claim(Some(url)) => {
                let url = Url::parse(&url)
                    .ok()
                    .filter(|url| google_photo(url, local.as_deref()));
                let Some(url) = url else {
                    tracing::warn!("sso: ignored a profile photo on another host");
                    return Ok(None);
                };
                self.http.0.get(url)
            }
        };
        let mut response = request.send().await.map_err(|e| chain(&e.without_url()))?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::NOT_FOUND => return Ok(None),
            // Redirects too, which aren't followed.
            status => return Err(format!("the provider answered {status}")),
        }
        let photo = match read_body(&mut response, photos::MAX_PHOTO).await {
            Ok(photo) => photo,
            Err(HttpError::TooLarge) => {
                tracing::warn!("sso: ignored a profile photo over 1 MiB");
                return Ok(None);
            }
            Err(HttpError::Request(error)) => return Err(chain(&error.without_url())),
            Err(error) => return Err(error.to_string()),
        };
        if photos::image_type(&photo).is_none() {
            tracing::warn!("sso: ignored a profile photo that isn't a PNG, JPEG, or WebP");
            return Ok(None);
        }
        Ok(Some(photo))
    }

    /// The provider's own rules: who may sign in, and as what.
    fn identify(&self, claims: &Claims) -> Result<Identity, Failure> {
        let extra = claims.additional_claims();
        let email = claims.email().map(|email| email.as_str().to_owned());
        let (subject, email, role) = match &self.config.provider {
            SsoProvider::Entra {
                tenant,
                admin_role,
                member_role,
            } => {
                if extra.tid.as_deref().and_then(|tid| tid.parse().ok()) != Some(*tenant) {
                    tracing::warn!("sso: refused an account of another tenant");
                    return Err(Failure::NotAllowed);
                }
                let Some(subject) = extra.oid.clone().filter(|oid| !oid.is_empty()) else {
                    tracing::warn!("sso: the ID token has no `oid` claim");
                    return Err(Failure::Rejected);
                };
                let has = |role: &String| extra.roles.contains(role);
                let role = if admin_role.as_ref().is_some_and(has) {
                    Role::Admin
                } else if member_role.as_ref().is_none_or(has) {
                    Role::Member
                } else {
                    tracing::warn!(%subject, "sso: refused an account without the member role");
                    return Err(Failure::NotAllowed);
                };
                let email = email.or_else(|| {
                    claims
                        .preferred_username()
                        .map(|name| name.as_str().to_owned())
                });
                (subject, email, role)
            }
            SsoProvider::Google {
                hosted_domain,
                admins,
            } => {
                if !extra
                    .hd
                    .as_ref()
                    .is_some_and(|hd| hd.to_lowercase() == *hosted_domain)
                {
                    tracing::warn!("sso: refused an account outside the hosted domain");
                    return Err(Failure::NotAllowed);
                }
                let email = email.filter(|_| claims.email_verified() == Some(true));
                let admin = email
                    .as_ref()
                    .is_some_and(|email| admins.contains(&email.to_lowercase()));
                let role = if admin { Role::Admin } else { Role::Member };
                (claims.subject().to_string(), email, role)
            }
        };
        let name = claims
            .name()
            .and_then(|names| names.get(None))
            .map(|name| name.as_str());
        let (name, email) = display(name, email);
        Ok(Identity {
            subject,
            name,
            email,
            role,
        })
    }
}

/// Whether `url` is a Google photo's, or at `local`, a test's provider.
pub(super) fn google_photo(url: &Url, local: Option<&str>) -> bool {
    let google = url.scheme() == "https"
        && url.port().is_none()
        && url
            .host_str()
            .is_some_and(|host| host.ends_with(".googleusercontent.com"));
    google || local.is_some_and(|local| url.origin().ascii_serialization() == local)
}

/// A name and email `profile` takes, whatever the provider sent.
pub(super) fn display(name: Option<&str>, email: Option<String>) -> (String, Option<String>) {
    let clean = |text: &str, max: usize| -> String {
        let text: String = text.chars().filter(|c| !c.is_control()).collect();
        text.trim().chars().take(max).collect()
    };
    let email = email
        .map(|email| clean(&email, usize::MAX))
        .filter(|email| profile("-", email, true).is_ok());
    let local = email.as_deref().and_then(|email| email.split('@').next());
    let name = [name, local]
        .into_iter()
        .flatten()
        .map(|name| clean(name, MAX_NAME))
        .find(|name| !name.is_empty())
        .unwrap_or_else(|| "Member".to_owned());
    (name, email)
}

/// Refreshed ID tokens answer no request of ours, so there is none to match.
fn any_nonce(_: Option<&Nonce>) -> Result<(), String> {
    Ok(())
}

fn verify(
    client: &Oidc,
    token: &Token,
    nonce: impl NonceVerifier,
) -> Result<Claims, ClaimsVerificationError> {
    let verifier = client
        .id_token_verifier()
        // Public-key signatures only, whatever the discovery document lists.
        .set_allowed_algs([
            CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256,
            CoreJwsSigningAlgorithm::RsaSsaPssSha256,
            CoreJwsSigningAlgorithm::EcdsaP256Sha256,
        ]);
    let claims = token.claims(&verifier, nonce)?;
    let latest = (session::now() + CLOCK_SKEW) as f64;
    if claims
        .additional_claims()
        .nbf
        .is_some_and(|nbf| nbf > latest)
    {
        return Err(ClaimsVerificationError::Other("not valid yet".into()));
    }
    Ok(claims.clone())
}

/// Logs a refused code exchange: the provider's error code, never its text
/// or answer, which can name people or carry tokens.
fn token_failure(
    error: RequestTokenError<HttpError, StandardErrorResponse<CoreErrorResponseType>>,
) -> Failure {
    match error {
        RequestTokenError::ServerResponse(answer) => {
            let code = answer.error();
            tracing::warn!("sso: the provider refused the sign-in code: {code:?}");
            match code {
                CoreErrorResponseType::InvalidGrant => Failure::Expired,
                CoreErrorResponseType::Extension(code)
                    if matches!(code.as_str(), "server_error" | "temporarily_unavailable") =>
                {
                    Failure::Unavailable
                }
                // Ours to fix, such as an expired client secret.
                _ => Failure::Server,
            }
        }
        RequestTokenError::Request(error) => {
            tracing::warn!("sso: trading the sign-in code: {}", chain(&error));
            Failure::Unavailable
        }
        RequestTokenError::Parse(..) | RequestTokenError::Other(_) => {
            tracing::warn!("sso: the provider's token answer wasn't readable");
            Failure::Unavailable
        }
    }
}

/// Why a check didn't find someone admitted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CheckFailure {
    /// The provider no longer admits them.
    Refused,
    // The rest say nothing about them.
    Unavailable,
    /// It refuses oodi itself, as once the client secret expired.
    App,
    Rejected,
    /// The answer was about someone else.
    OtherAccount,
    /// Not asked: the refresh token was issued to another client ID, so the
    /// provider would refuse it whoever it is for.
    OtherClient,
}

/// What the provider said about an account.
pub(super) struct Checked {
    /// The refresh token to use next time, if it changed.
    pub refresh: Option<String>,
    /// Their role, if the answer says.
    pub outcome: Result<Option<Role>, CheckFailure>,
}

impl From<Failure> for CheckFailure {
    fn from(failure: Failure) -> Self {
        match failure {
            Failure::NotAllowed => Self::Refused,
            Failure::Unavailable => Self::Unavailable,
            _ => Self::Rejected,
        }
    }
}

/// Tells a refusal of the person from everything else that goes wrong. Only
/// errors known to be about them count: an unknown one suspends nobody.
fn check_failure(
    error: RequestTokenError<HttpError, StandardErrorResponse<CoreErrorResponseType>>,
) -> CheckFailure {
    match error {
        RequestTokenError::ServerResponse(answer) => match answer.error() {
            CoreErrorResponseType::InvalidGrant => CheckFailure::Refused,
            CoreErrorResponseType::Extension(code) => match code.as_str() {
                "interaction_required"
                | "login_required"
                | "consent_required"
                | "access_denied" => CheckFailure::Refused,
                "server_error" | "temporarily_unavailable" => CheckFailure::Unavailable,
                _ => {
                    tracing::warn!("sso: the provider refused a check: {code:?}");
                    CheckFailure::App
                }
            },
            code => {
                tracing::warn!("sso: the provider refused a check: {code:?}");
                CheckFailure::App
            }
        },
        RequestTokenError::Request(error) => {
            tracing::warn!("sso: checking a member: {}", chain(&error));
            CheckFailure::Unavailable
        }
        RequestTokenError::Parse(..) | RequestTokenError::Other(_) => {
            tracing::warn!("sso: the provider's answer to a check wasn't readable");
            CheckFailure::Unavailable
        }
    }
}

/// An error with what caused it.
fn chain(error: &dyn std::error::Error) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(error) = source {
        text = format!("{text}: {error}");
        source = error.source();
    }
    text
}

fn read_secret(path: &std::path::Path) -> Result<ClientSecret, String> {
    use std::io::Read;
    let failed = |error: &dyn std::fmt::Display| {
        format!("[sso] client-secret-file {}: {error}", path.display())
    };
    let file = std::fs::File::open(path).map_err(|e| failed(&e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = file
            .metadata()
            .map_err(|e| failed(&e))?
            .permissions()
            .mode();
        if mode & 0o007 != 0 {
            tracing::warn!(
                "[sso] client-secret-file {} is readable by every account on this machine",
                path.display()
            );
        }
    }
    let mut secret = String::new();
    file.take(MAX_SECRET + 1)
        .read_to_string(&mut secret)
        .map_err(|e| failed(&e))?;
    let secret = secret.trim();
    if secret.is_empty() {
        return Err(failed(&"it is empty"));
    }
    if secret.len() as u64 > MAX_SECRET {
        return Err(failed(&"it is too large for a secret"));
    }
    Ok(ClientSecret::new(secret.to_owned()))
}

/// Where `then` leads, resolved as the browser would, if on `origin`; else
/// its home. A whole URL: a path alone could start with `//`. As
/// `signin.js`'s `returnTo`.
pub(super) fn return_to(origin: &str, then: Option<&str>) -> String {
    let home = format!("{origin}/");
    let target = Url::parse(origin).and_then(|base| base.join(then.unwrap_or("/")));
    match target {
        Ok(url)
            // Length and scheme first: a `blob:` URL's origin is that of the
            // URL inside it, however deep.
            if url.as_str().len() <= MAX_THEN
                && matches!(url.scheme(), "http" | "https")
                && url.origin().ascii_serialization() == origin
                && url.username().is_empty()
                && url.password().is_none() =>
        {
            url.into()
        }
        _ => home,
    }
}

impl Team {
    /// Signs members in through `provider`. Sessions from another provider,
    /// or from any without one, end; with one, so do invites and what
    /// `settle_sso` does. Suspended members it can't restore are disabled.
    pub(super) fn use_sso(&mut self, provider: Option<Provider>) -> Result<(), String> {
        let issuer = provider.as_ref().map(|p| p.issuer().to_owned());
        let store = self.store.get_mut().unwrap();
        let mut changed = store.end_other_sso_sessions(issuer.as_deref())
            | store.disable_stranded(issuer.as_deref());
        if let Some(issuer) = &issuer {
            changed |= store.settle_sso(issuer) | !store.invites.is_empty();
            store.invites.clear();
        }
        if changed {
            crate::saved_state::save_members(&self.db, store)?;
        }
        self.sso = provider;
        Ok(())
    }

    pub fn sso(&self) -> Option<&Provider> {
        self.sso.as_ref()
    }

    pub(super) fn issuer(&self) -> Option<&str> {
        self.sso().map(Provider::issuer)
    }

    /// The provider's name, as in "Sign in with Microsoft".
    pub(super) fn provider_name(&self) -> Option<String> {
        self.sso().map(|provider| provider.name().to_owned())
    }

    /// Refused with SSO, where the provider decides who joins.
    pub(super) fn takes_invites(&self) -> Result<(), Refusal> {
        match self.sso() {
            Some(provider) => Err(Refusal(
                StatusCode::CONFLICT,
                format!(
                    "Invites are off with single sign-on: people join by signing in with {}.",
                    provider.name()
                ),
            )),
            None => Ok(()),
        }
    }

    /// Refuses a passkey for anyone but an admin, with SSO.
    pub(super) fn may_add_passkey(&self, member: &Member) -> Result<(), Refusal> {
        match self.sso() {
            Some(provider) if member.role != Role::Admin => Err(Refusal(
                StatusCode::CONFLICT,
                format!(
                    "Only admins have passkeys here; you sign in with {}.",
                    provider.name()
                ),
            )),
            _ => Ok(()),
        }
    }

    /// Starts linking an account at the provider, for who `sealed` names
    /// after signing in with their passkey.
    pub(super) async fn link_by_passkey(
        &self,
        provider: &Provider,
        client: Client,
        sealed: &str,
        then: Option<&str>,
    ) -> Result<(Url, String), Failure> {
        self.admit(client).map_err(|_| Failure::Busy)?;
        let link: Link = self
            .open_for(Purpose::Link, sealed)
            .filter(|link: &Link| link.expires > session::now())
            .ok_or(Failure::Expired)?;
        self.link_start(provider, link, then).await
    }

    /// The same for the member a request's session is, an admin who signed
    /// in with a passkey.
    pub(super) async fn link_by_session(
        &self,
        provider: &Provider,
        headers: &HeaderMap,
        then: Option<&str>,
    ) -> Result<(Url, String), Refusal> {
        let (member, session) = self.signed_in(headers).ok_or_else(not_a_member)?;
        let linked = self
            .store()
            .member(member)
            .is_some_and(|m| m.linked(provider.issuer()));
        if linked {
            return Err(Refusal(
                StatusCode::CONFLICT,
                format!("Your {} account is linked already.", provider.name()),
            ));
        }
        let link = Link::new(member, Proof::Session(session));
        Ok(self.link_start(provider, link, then).await?)
    }

    async fn link_start(
        &self,
        provider: &Provider,
        link: Link,
        then: Option<&str>,
    ) -> Result<(Url, String), Failure> {
        link.check(&self.store(), provider.issuer(), None)?;
        let then = return_to(&self.origin, then);
        let (url, started) = provider.begin(then, Some(link), None).await?;
        Ok((url, self.seal_for(Purpose::Sso, &started)))
    }

    /// Starts a sign-in: the provider's page, and the state cookie's value.
    pub(super) async fn sso_start(
        &self,
        provider: &Provider,
        client: Client,
        then: Option<&str>,
    ) -> Result<(Url, String), Failure> {
        self.admit(client).map_err(|_| Failure::Busy)?;
        let (url, started) = provider
            .begin(return_to(&self.origin, then), None, None)
            .await?;
        Ok((url, self.seal_for(Purpose::Sso, &started)))
    }

    /// Finishes the sign-in `cookie` carries with the provider's answer,
    /// which came on the connection `keep`.
    pub(super) async fn sso_finish(
        &self,
        provider: &Provider,
        cookie: Option<&str>,
        answer: Callback,
        keep: Option<&Connection>,
    ) -> Result<Answered, Unanswered> {
        let started: Started = cookie
            .and_then(|cookie| self.open_for(Purpose::Sso, cookie))
            .ok_or(Unanswered {
                failure: Failure::Expired,
                then: None,
                waiting: false,
                linking: false,
            })?;
        let then = Some(started.then.clone());
        let linking = started.link.is_some();
        let same = answer.state.as_ref().is_some_and(|state| {
            crate::auth::constant_time_eq(state.as_bytes(), started.state.as_bytes())
        });
        if !same {
            return Err(Unanswered {
                failure: Failure::Expired,
                then,
                waiting: true,
                linking,
            });
        }
        let session_link = matches!(
            started.link.as_ref().map(|l| &l.proof),
            Some(Proof::Session(_))
        );
        let link = started.link.as_ref().map(|l| l.member);
        let mut subject = started.consent.clone();
        self.sso_answer(provider, started, answer, keep, &mut subject)
            .await
            .inspect_err(|failure| {
                if session_link || *failure == Failure::Unavailable {
                    return;
                }
                let known = subject
                    .as_deref()
                    .and_then(|s| self.store().sso_member(provider.issuer(), s).map(|m| m.id));
                if let Some(id) = known.or(link) {
                    self.failed_sign_in(id, "sso");
                }
            })
            .map_err(|failure| Unanswered {
                failure,
                then,
                waiting: false,
                linking,
            })
    }

    /// `sso_finish`, once `answer` is known to be to `started`.
    async fn sso_answer(
        &self,
        provider: &Provider,
        started: Started,
        answer: Callback,
        keep: Option<&Connection>,
        subject: &mut Option<String>,
    ) -> Result<Answered, Failure> {
        // Before anything else, so a replay never reaches the provider.
        if started.expires <= session::now() || !self.spend(started.id.clone(), started.expires) {
            return Err(Failure::Expired);
        }
        if let Some(error) = answer.error {
            let failure = match error.as_str() {
                "server_error" | "temporarily_unavailable" => Failure::Unavailable,
                _ => Failure::Refused,
            };
            // Attackers choose this text: only its known values are logged.
            tracing::warn!(?failure, "sso: the provider answered with an error");
            return Err(failure);
        }
        let code = answer.code.ok_or(Failure::Rejected)?;
        let (identity, refresh, source) = provider.finish(code, &started, subject).await?;
        if started
            .consent
            .as_ref()
            .is_some_and(|subject| *subject != identity.subject)
        {
            return Err(Failure::OtherAccount);
        }
        let wants_consent = matches!(provider.config.provider, SsoProvider::Google { .. })
            && refresh.is_none()
            && started.consent.is_none()
            && self.lacks_refresh(provider, &identity, started.link.as_ref())?;
        if wants_consent {
            // Google gives a refresh token only with the first consent.
            let (url, again) = provider
                .begin(started.then, started.link, Some(&identity.subject))
                .await?;
            return Ok(Answered::Consent {
                url,
                state: self.seal_for(Purpose::Sso, &again),
            });
        }
        let (member, cookie, turn) =
            self.sso_admit(provider, identity, refresh, started.link.as_ref(), keep)?;
        Ok(Answered::SignedIn {
            member,
            cookie,
            then: started.then,
            photo: photos::PhotoRequest { source, turn },
        })
    }

    /// Whether no refresh token we can use is held for this account; refused
    /// for a disabled member, or an account that can't be linked, who needn't
    /// consent first.
    fn lacks_refresh(
        &self,
        provider: &Provider,
        identity: &Identity,
        link: Option<&Link>,
    ) -> Result<bool, Failure> {
        let store = self.store();
        if let Some(link) = link {
            link.check(&store, provider.issuer(), Some(identity))?;
        }
        let Some(member) = store.sso_member(provider.issuer(), &identity.subject) else {
            return Ok(true);
        };
        if member.disabled {
            return Err(Failure::Disabled);
        }
        let held = member.identities().any(|i| {
            i.is(provider.issuer(), &identity.subject)
                && i.refresh_token.is_some()
                && i.client_id.as_deref() == Some(provider.client_id())
        });
        Ok(!held)
    }

    /// Signs `identity` in: the member it belongs to, the one it is being
    /// linked to, or a new one. Never one with the same email, which isn't
    /// proof of being them. The role is the provider's to set, even the last
    /// admin's, though linking, which is done here, can't leave none. Returns
    /// the member, their cookie, and their photo's turn.
    fn sso_admit(
        &self,
        provider: &Provider,
        identity: Identity,
        refresh: Option<String>,
        link: Option<&Link>,
        keep: Option<&Connection>,
    ) -> Result<(Uuid, String, u64), Failure> {
        let issuer = provider.issuer();
        let now = session::now();
        let mut store = self.store();
        let mut next = store.clone();
        if let Some(link) = link {
            link.check(&store, issuer, Some(&identity))?;
        }
        let known = next.sso_member(issuer, &identity.subject).map(|m| m.id);
        let account = SsoIdentity {
            issuer: issuer.to_owned(),
            subject: identity.subject.clone(),
            created: now,
            last_used: Some(now),
            refresh_token: refresh.clone(),
            client_id: Some(provider.client_id().to_owned()),
            checked: Some(now),
        };
        let id = match (known, link) {
            (Some(id), _) => {
                let member = next.member_mut(id).expect("the member just found");
                if member.disabled {
                    return Err(Failure::Disabled);
                }
                member.role = identity.role;
                member.last_sign_in = Some(now);
                member.suspended = false;
                if let Some(account) = member
                    .identities_mut()
                    .find(|i| i.is(issuer, &identity.subject))
                {
                    account.last_used = Some(now);
                    account.checked = Some(now);
                    // One issued to another client is no use, even if there
                    // is none to replace it.
                    let client = Some(provider.client_id());
                    if refresh.is_some() || account.client_id.as_deref() != client {
                        account.refresh_token = refresh;
                        account.client_id = client.map(str::to_owned);
                    }
                }
                id
            }
            (None, Some(link)) => {
                let member = next.member_mut(link.member).expect("the member checked");
                member.sign_in.push(SignInMethod::Sso(account));
                member.role = identity.role;
                member.last_sign_in = Some(now);
                link.member
            }
            (None, None) => {
                let id = Uuid::new_v4();
                next.add(Member {
                    handle: String::new(),
                    id,
                    name: identity.name,
                    email: identity.email,
                    role: identity.role,
                    created: now,
                    invited_by: None,
                    last_sign_in: Some(now),
                    photo: None,
                    disabled: false,
                    suspended: false,
                    sign_in: vec![SignInMethod::Sso(account)],
                    sessions: Vec::new(),
                    tokens: Vec::new(),
                });
                id
            }
        };
        // The passkeys of a member just linked, or an admin just demoted.
        next.settle_sso(issuer);
        if known.is_none() && link.is_some() && self.keeps_admin(&store, &next).is_err() {
            return Err(Failure::LastAdmin);
        }
        // This browser's cookie is about to name the new session, so nothing
        // could sign the one it linked from out anymore.
        if let Some(Proof::Session(session)) = link.map(|link| &link.proof) {
            next.end_session(session);
        }
        let method = SessionMethod::Sso {
            issuer: issuer.to_owned(),
            subject: identity.subject,
        };
        let lifetime = provider.config.session_hours * 3600;
        let cookie = self
            .new_session(&mut next, id, method, now, lifetime)
            .map_err(|Refusal(_, error)| {
                tracing::error!("sso: saving a sign-in: {error}");
                Failure::Server
            })?;
        *store = next;
        self.forget_check_failure(id);
        self.cut_ended(&store, keep);
        let turn = self.next_photo_turn(id);
        drop(store);
        let linked = known.is_none() && link.is_some();
        let new = known.is_none() && link.is_none();
        tracing::info!(member = %id, role = ?identity.role, new, linked, "team: signed in with SSO");
        Ok((id, cookie, turn))
    }
}

#[derive(Deserialize)]
struct StartQuery {
    then: Option<String>,
}

#[derive(Deserialize, Default)]
pub(super) struct Callback {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

pub(super) fn state_cookie(value: &str) -> String {
    format!("{STATE_COOKIE}={value}; Path=/; Max-Age={START_TTL}; HttpOnly; Secure; SameSite=Lax")
}

fn clear_state_cookie() -> String {
    format!("{STATE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax")
}

/// On to `location`, keeping this URL, which may hold a code, to ourselves.
fn redirect(location: &str, cookie: Option<&str>) -> Response {
    let mut response = (
        StatusCode::SEE_OTHER,
        [
            (header::LOCATION, location),
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
        ]
        .map(|(name, value)| (name, value.to_owned())),
    )
        .into_response();
    if let Some(cookie) = cookie {
        response.headers_mut().insert(
            header::SET_COOKIE,
            HeaderValue::from_str(cookie).expect("cookies are ASCII"),
        );
    }
    response
}

/// Back to the sign-in page, which says what went wrong and offers another
/// try, or goes on if this browser is signed in after all (linking an
/// account, it says so instead). A sign-in still `waiting` for its answer
/// keeps its cookie.
pub(super) fn back_to_sign_in(no: &Unanswered) -> Response {
    let mut url = Url::parse("http://localhost/connect/login").expect("a valid URL");
    url.query_pairs_mut()
        .append_pair("sso", no.failure.code())
        .extend_pairs(no.linking.then_some(("link", "")))
        .extend_pairs(no.then.as_deref().map(|then| ("then", then)));
    let location = format!("{}?{}", url.path(), url.query().unwrap_or_default());
    let clear = (!no.waiting).then(clear_state_cookie);
    redirect(&location, clear.as_deref())
}

/// The callback's page. The provider's site led here, so a redirect into the
/// app would arrive without the `SameSite=Strict` session cookie this sets;
/// this page is ours, so going on from it is same-site. The refresh takes
/// this URL's place in the history.
pub(super) fn handoff(cookie: &str, then: &str) -> Response {
    let mut response = (
        [
            (header::CACHE_CONTROL, "no-store"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; \
                 frame-ancestors 'none'; base-uri 'none'",
            ),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        Html(format!(
            "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
             <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
             <meta name=\"color-scheme\" content=\"light dark\">\
             <title>Signing in · oodi</title>\
             <style>body{{font:16px system-ui,sans-serif;margin:2rem}}</style></head>\
             <body><p>Signed in. <a href=\"{}\">Continue to oodi</a></p></body></html>",
            escape(then)
        )),
    )
        .into_response();
    let headers = response.headers_mut();
    let refresh = HeaderValue::from_str(&format!("0; url={then}"));
    // `return_to` serialized it: always ASCII.
    if let Ok(refresh) = refresh {
        headers.insert(header::REFRESH, refresh);
    }
    for cookie in [
        session::named_cookie(MEMBER_COOKIE, cookie),
        clear_state_cookie(),
    ] {
        headers.append(
            header::SET_COOKIE,
            HeaderValue::from_str(&cookie).expect("cookies are ASCII"),
        );
    }
    response
}

pub(super) fn provider(team: &Team) -> Result<&Provider, Refusal> {
    team.sso()
        .ok_or_else(|| Refusal(StatusCode::NOT_FOUND, "Single sign-on isn't set up.".into()))
}

async fn start(
    client: Client,
    query: Result<Query<StartQuery>, QueryRejection>,
) -> Result<Response, Refusal> {
    let team = team()?;
    let provider = provider(team)?;
    let then = query.ok().and_then(|Query(query)| query.then);
    Ok(
        match team.sso_start(provider, client, then.as_deref()).await {
            Ok((url, state)) => redirect(url.as_str(), Some(&state_cookie(&state))),
            Err(failure) => {
                back_to_sign_in(&Unanswered {
                    failure,
                    then: Some(return_to(team.origin(), then.as_deref())),
                    // Another tab's may still be.
                    waiting: true,
                    linking: false,
                })
            }
        },
    )
}

#[derive(Deserialize)]
pub(super) struct LinkStart {
    link: String,
    then: Option<String>,
}

/// Where to go on to link an account at the provider.
#[derive(Serialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct LinkStarted {
    /// The provider's page, to open in this browser, which got a cookie for
    /// its answer.
    pub url: String,
}

pub(super) fn link_started(url: &Url, state: &str) -> Response {
    (
        [
            (header::SET_COOKIE, state_cookie(state)),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
        Json(LinkStarted {
            url: url.to_string(),
        }),
    )
        .into_response()
}

/// `POST /team/link`: on to the provider from a passkey sign-in.
pub(super) async fn start_link(
    client: Client,
    Json(body): Json<LinkStart>,
) -> Result<Response, Refusal> {
    let team = team()?;
    let (url, state) = team
        .link_by_passkey(provider(team)?, client, &body.link, body.then.as_deref())
        .await?;
    Ok(link_started(&url, &state))
}

async fn callback(
    connection: Option<Extension<Connection>>,
    headers: HeaderMap,
    query: Result<Query<Callback>, QueryRejection>,
) -> Result<Response, Refusal> {
    let team = team()?;
    let provider = provider(team)?;
    let answer = query.map(|Query(answer)| answer).unwrap_or_default();
    let cookie = session::cookie_from(&headers, STATE_COOKIE);
    let finished = team.sso_finish(provider, cookie, answer, connection.as_deref());
    Ok(match finished.await {
        Ok(Answered::SignedIn {
            member,
            cookie,
            then,
            photo,
        }) => {
            make_home(member).await;
            // Tabs hear of it once it's here; signing in doesn't wait.
            tokio::spawn(team.fetch_photo(provider, member, photo));
            handoff(&cookie, &then)
        }
        Ok(Answered::Consent { url, state }) => redirect(url.as_str(), Some(&state_cookie(&state))),
        Err(no) => back_to_sign_in(&no),
    })
}

pub fn routes() -> Router {
    Router::new()
        .route("/sso/start", get(start))
        .route("/sso/callback", get(callback))
}
