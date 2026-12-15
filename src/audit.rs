//! The requesting identity survives changes of effective owner.
use crate::auth::Principal;
use axum::{
    extract::Query,
    http::StatusCode,
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde::{Deserialize, Serialize};
use std::future::Future;
use uuid::Uuid;

tokio::task_local! {
    static REQUEST: Option<Principal>;
}

pub fn principal() -> Option<Principal> {
    REQUEST.try_with(|p| *p).ok().flatten()
}

pub fn as_server<T>(work: impl FnOnce() -> T) -> T {
    REQUEST.sync_scope(None, work)
}

pub async fn request<F: Future>(who: Option<Principal>, work: F) -> F::Output {
    REQUEST.scope(who, Box::pin(work)).await
}

pub fn spawn<F>(work: F) -> tokio::task::JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    tokio::spawn(request(principal(), work))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct Entry {
    pub id: u64,
    /// Unix seconds.
    pub time: u64,
    /// member, pane, token, admin, server or local.
    pub actor: String,
    pub member: Option<Uuid>,
    pub handle: Option<String>,
    pub name: Option<String>,
    pub pane: Option<Uuid>,
    pub action: String,
    pub subject: String,
    pub detail: Option<String>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(utoipa::ToSchema))]
pub struct Page {
    pub entries: Vec<Entry>,
    /// Pass as before for the next page.
    pub next: Option<u64>,
}

#[derive(Default, Debug, Clone, clap::Args, Deserialize, Serialize)]
#[cfg_attr(test, derive(utoipa::IntoParams))]
#[cfg_attr(test, into_params(parameter_in = Query))]
pub struct Filter {
    /// Include events from this Unix second.
    #[arg(long)]
    pub since: Option<u64>,
    /// Exclude events from this Unix second onward.
    #[arg(long)]
    pub until: Option<u64>,
    /// Actor kind (member, pane, token, admin, server or local).
    #[arg(long)]
    pub kind: Option<String>,
    /// Member handle or UUID.
    #[arg(long)]
    pub actor: Option<String>,
    /// Exact subject, such as task:42, epic:7 or member:ada.
    #[arg(long)]
    pub subject: Option<String>,
    /// Return entries older than this entry ID.
    #[arg(long)]
    pub before: Option<u64>,
    /// Entries per page (1–200, default 50).
    #[arg(long)]
    pub limit: Option<u16>,
}

#[cfg_attr(test, utoipa::path(
    get, path="/api/server/audit", tag="Server", operation_id="audit",
    summary="Read the team audit log, newest first",
    params(Filter),
    responses(
        (status=200,description="One page",body=Page),
        (status=400,description="Invalid filter"),
        (status=403,description="Only admins may read the log"),
        (status=404,description="Team mode is off"),
        (status=500,description="Database error"),
    ),
))]
pub async fn api(
    principal: Option<Extension<Principal>>,
    Query(filter): Query<Filter>,
) -> Response {
    let Some(team) = crate::team::get() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !(1..=200).contains(&filter.limit.unwrap_or(50)) {
        return (StatusCode::BAD_REQUEST, "limit must be between 1 and 200").into_response();
    }
    let who = principal.as_deref().copied();
    match tokio::task::spawn_blocking(move || {
        team.unchanged_for_admin(who.as_ref(), || {
            team.database()
                .lock()
                .unwrap()
                .audit_page(&filter)
                .map_err(|e| e.to_string())
        })
    })
    .await
    {
        Ok(Some(Ok(page))) => Json(page).into_response(),
        Ok(None) => (StatusCode::FORBIDDEN, crate::auth::NOT_ADMIN).into_response(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

pub async fn run(profile: Option<&str>, filter: &Filter) -> i32 {
    let query = serde_urlencoded::to_string(filter).expect("scalar audit filters");
    let path = format!("/api/server/audit?{query}");
    match crate::api_client::request(
        profile,
        reqwest::Method::GET,
        &path,
        None,
        std::time::Duration::from_secs(10),
    )
    .await
    {
        Ok(page) => {
            println!("{page}");
            0
        }
        Err(e) => {
            eprintln!("oodi: {e}");
            1
        }
    }
}

pub static DAYS: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
pub fn days() -> u64 {
    u64::from(DAYS.get().copied().unwrap_or(365))
}
