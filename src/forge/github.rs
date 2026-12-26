//! GitHub, through `gh`: one GraphQL query per repository covers the pull
//! requests and checks of all its branches; tasks' pull requests use `gh pr`.
use std::path::Path;

use serde_json::Value;

use super::status::{
    Branch, CheckState, Checks, PrState, PullRequest, Review, Target, MAX_NAMES, PULL_REQUESTS,
};
use super::{Cli, Repo, Viewed, CLI_TIMEOUT};
use crate::tasks::{ChecksStatus, FailedCheck, PrStatus, TaskPr};

struct Query {
    text: String,
    variables: Vec<(String, String)>,
}

fn build_query<'a>(repo: &Repo, targets: impl Iterator<Item = &'a Target>) -> Query {
    let mut params = vec!["$owner: String!".to_string(), "$name: String!".to_string()];
    let mut fields = vec!["url".to_string()];
    let mut variables = vec![
        ("owner".to_string(), repo.owner.clone()),
        ("name".to_string(), repo.name.clone()),
    ];
    for (i, target) in targets.enumerate() {
        params.push(format!("$h{i}: String!"));
        variables.push((format!("h{i}"), target.head_ref.clone()));
        fields.push(format!(
            "b{i}: pullRequests(headRefName: $h{i}, first: {PULL_REQUESTS}, \
             orderBy: {{field: CREATED_AT, direction: DESC}}) {{ nodes {{ ...pr }} }}"
        ));
        // A fork's branch would need its own repository; its PR has checks.
        if target.head == target.base {
            params.push(format!("$r{i}: String!"));
            variables.push((format!("r{i}"), format!("refs/heads/{}", target.head_ref)));
            fields.push(format!(
                "c{i}: ref(qualifiedName: $r{i}) {{ target {{ ... on Commit {{ \
                 statusCheckRollup {{ ...rollup }} }} }} }}"
            ));
        }
    }
    let text = format!(
        "query({}) {{ repository(owner: $owner, name: $name) {{ {} }} }}\n\
         fragment pr on PullRequest {{ number title url state isDraft reviewDecision \
         headRepositoryOwner {{ login }} \
         commits(last: 1) {{ nodes {{ commit {{ statusCheckRollup {{ ...rollup }} }} }} }} }}\n\
         fragment rollup on StatusCheckRollup {{ state contexts(first: 100) {{ totalCount \
         checkRunCountsByState {{ state count }} statusContextCountsByState {{ state count }} \
         nodes {{ __typename ... on CheckRun {{ name status conclusion }} \
         ... on StatusContext {{ context state }} }} }} }}",
        params.join(", "),
        fields.join(" "),
    );
    Query { text, variables }
}

pub(super) async fn fetch(
    cli: &Cli,
    repo: &Repo,
    targets: &[Target],
) -> Result<Vec<Branch>, String> {
    let query = build_query(repo, targets.iter());
    let reply = graphql(cli, &repo.host, &query).await?;
    let repository = reply
        .pointer("/data/repository")
        .filter(|repo| !repo.is_null())
        .ok_or_else(|| super::graphql_error(&reply))?;
    Ok(targets
        .iter()
        .enumerate()
        .map(|(i, target)| parse_branch(repository, i, target))
        .collect())
}

async fn graphql(cli: &Cli, host: &str, query: &Query) -> Result<Value, String> {
    let mut command = cli.command(&std::env::temp_dir());
    // Even for github.com, or gh would follow an inherited `GH_HOST`.
    command.args(["api", "graphql", "--hostname", host]);
    command.arg("-f").arg(format!("query={}", query.text));
    for (name, value) in &query.variables {
        command.arg("-f").arg(format!("{name}={value}"));
    }
    super::graphql_reply(
        super::run(command, "gh", super::status::QUERY_TIMEOUT).await?,
        "gh",
    )
}

fn parse_branch(repository: &Value, i: usize, target: &Target) -> Branch {
    let repo_url = repository["url"].as_str().unwrap_or_default();
    let prs = repository[format!("b{i}")]["nodes"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let ours: Vec<&Value> = prs
        .iter()
        .filter(|pr| {
            pr.pointer("/headRepositoryOwner/login")
                .and_then(Value::as_str)
                .is_none_or(|login| login.eq_ignore_ascii_case(&target.head.owner))
        })
        .collect();
    let pr = ours
        .iter()
        .find(|pr| pr["state"] == "OPEN")
        .or(ours.first())
        .copied();
    match pr {
        Some(pr) => Branch {
            url: pr["url"].as_str().unwrap_or(repo_url).to_string(),
            pr: Some(parse_pr(pr)),
            checks: pr
                .pointer("/commits/nodes/0/commit/statusCheckRollup")
                .and_then(parse_checks),
        },
        None => Branch {
            url: super::status::branch_url(target),
            pr: None,
            checks: repository
                .pointer(&format!("/c{i}/target/statusCheckRollup"))
                .and_then(parse_checks),
        },
    }
}

fn parse_pr(pr: &Value) -> PullRequest {
    let state = match pr["state"].as_str() {
        Some("MERGED") => PrState::Merged,
        Some("CLOSED") => PrState::Closed,
        _ if pr["isDraft"] == true => PrState::Draft,
        _ => PrState::Open,
    };
    let review = match pr["reviewDecision"].as_str() {
        Some("APPROVED") => Some(Review::Approved),
        Some("CHANGES_REQUESTED") => Some(Review::ChangesRequested),
        Some("REVIEW_REQUIRED") => Some(Review::Required),
        _ => None,
    };
    PullRequest {
        number: pr["number"].as_u64().unwrap_or_default() as u32,
        title: pr["title"].as_str().unwrap_or_default().to_string(),
        state,
        review,
    }
}

fn parse_checks(rollup: &Value) -> Option<Checks> {
    if rollup.is_null() {
        return None;
    }
    let state = match rollup["state"].as_str()? {
        "SUCCESS" => CheckState::Success,
        "PENDING" | "EXPECTED" => CheckState::Pending,
        _ => CheckState::Failure,
    };
    let contexts = &rollup["contexts"];
    let mut checks = Checks {
        state,
        total: contexts["totalCount"].as_u64().unwrap_or_default() as u32,
        failed: 0,
        pending: 0,
        failed_names: Vec::new(),
        pending_names: Vec::new(),
    };
    // Counts cover every context; names only the first page.
    let counts = [
        (
            "checkRunCountsByState",
            check_run_outcome as fn(&str) -> Option<CheckState>,
        ),
        ("statusContextCountsByState", status_outcome),
    ];
    for (field, outcome) in counts {
        for count in contexts[field].as_array().into_iter().flatten() {
            let n = count["count"].as_u64().unwrap_or_default() as u32;
            match outcome(count["state"].as_str().unwrap_or_default()) {
                Some(CheckState::Failure) => checks.failed += n,
                Some(CheckState::Pending) => checks.pending += n,
                _ => {}
            }
        }
    }
    for node in contexts["nodes"].as_array().into_iter().flatten() {
        let (name, outcome) = if node["__typename"] == "CheckRun" {
            let state = if node["status"] == "COMPLETED" {
                &node["conclusion"]
            } else {
                &node["status"]
            };
            (
                &node["name"],
                check_run_outcome(state.as_str().unwrap_or_default()),
            )
        } else {
            (
                &node["context"],
                status_outcome(node["state"].as_str().unwrap_or_default()),
            )
        };
        let names = match outcome {
            Some(CheckState::Failure) => &mut checks.failed_names,
            Some(CheckState::Pending) => &mut checks.pending_names,
            _ => continue,
        };
        if names.len() < MAX_NAMES {
            names.push(name.as_str().unwrap_or_default().to_string());
        }
    }
    Some(checks)
}

/// A check run's status or, once completed, its conclusion (`CheckRunState`),
/// grouped as `gh pr checks` does and the rollup counts them.
fn check_run_outcome(state: &str) -> Option<CheckState> {
    match state {
        "SUCCESS" | "NEUTRAL" | "SKIPPED" | "COMPLETED" => None,
        "QUEUED" | "IN_PROGRESS" | "PENDING" | "WAITING" | "REQUESTED" | "EXPECTED" | "STALE" => {
            Some(CheckState::Pending)
        }
        _ => Some(CheckState::Failure),
    }
}

/// A commit status's state (`StatusState`).
fn status_outcome(state: &str) -> Option<CheckState> {
    match state {
        "SUCCESS" => None,
        "PENDING" | "EXPECTED" => Some(CheckState::Pending),
        _ => Some(CheckState::Failure),
    }
}

// Tasks' pull requests.

/// Whether GitHub has worked out if the pull request can be merged: it
/// doesn't for one no longer open.
fn mergeable_known(value: &Value) -> bool {
    value["state"].as_str() != Some("OPEN")
        || matches!(
            value["mergeable"].as_str(),
            Some("MERGEABLE" | "CONFLICTING")
        )
}

fn task_pr(value: &Value) -> Option<TaskPr> {
    let number = value["number"].as_u64()? as u32;
    let url = value["url"].as_str()?.to_string();
    let status = match value["state"].as_str()? {
        "MERGED" => PrStatus::Merged,
        "CLOSED" => PrStatus::Closed,
        _ if value["isDraft"].as_bool() == Some(true) => PrStatus::Draft,
        _ => PrStatus::Open,
    };
    let rollup = &value["statusCheckRollup"];
    let (checks_done, checks_total) = progress(rollup);
    Some(TaskPr {
        forge: super::Forge::Github,
        number,
        url,
        status,
        checks: checks(rollup),
        failed: failed(rollup),
        head: value["headRefOid"].as_str().map(str::to_owned),
        auto_merge: value["autoMergeRequest"].is_object(),
        // `UNKNOWN` while GitHub works it out.
        conflicts: value["mergeable"].as_str() == Some("CONFLICTING"),
        base: value["baseRefName"].as_str().map(str::to_owned),
        checks_done,
        checks_total,
    })
}

/// How many current checks ended, of how many.
fn progress(rollup: &Value) -> (u32, u32) {
    let items = current_checks(rollup);
    let done = items
        .iter()
        .filter(|item| {
            let state = check_state(item);
            is_failure(state) || matches!(state, "SUCCESS" | "NEUTRAL" | "SKIPPED")
        })
        .count();
    (done as u32, items.len() as u32)
}

/// A check run's conclusion, or a status context's state.
fn check_state(item: &Value) -> &str {
    item["conclusion"]
        .as_str()
        .filter(|c| !c.is_empty())
        .or_else(|| item["state"].as_str())
        .unwrap_or("")
}

fn is_failure(state: &str) -> bool {
    matches!(
        state,
        "FAILURE"
            | "ERROR"
            | "CANCELLED"
            | "TIMED_OUT"
            | "ACTION_REQUIRED"
            | "STARTUP_FAILURE"
            // Given up on by GitHub: it will neither pass nor fail.
            | "STALE"
    )
}

/// The rollup without runs that gave no result and were superseded by a newer
/// run of the same check: canceled by `concurrency`, say. An older failure
/// stays, since the newer run may be for another event.
fn current_checks(rollup: &Value) -> Vec<&Value> {
    let items = rollup.as_array().map(Vec::as_slice).unwrap_or_default();
    let key = |item: &Value| {
        let text = |field: &str| item[field].as_str().unwrap_or("").to_owned();
        (text("workflowName"), text("name"), text("context"))
    };
    let started = |item: &Value| item["startedAt"].as_str().unwrap_or("").to_owned();
    items
        .iter()
        .filter(|item| {
            let no_result = matches!(check_state(item), "CANCELLED" | "SKIPPED" | "STALE");
            !no_result
                || !items
                    .iter()
                    .any(|other| key(other) == key(item) && started(other) > started(item))
        })
        .collect()
}

/// The rollup's overall state. A failure counts once nothing is pending, so a
/// fix sees every failed check.
fn checks(rollup: &Value) -> Option<ChecksStatus> {
    let items = current_checks(rollup);
    if items.is_empty() {
        return None;
    }
    let mut failure = false;
    for item in items {
        match check_state(item) {
            state if is_failure(state) => failure = true,
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => {}
            _ => return Some(ChecksStatus::Pending),
        }
    }
    Some(if failure {
        ChecksStatus::Failure
    } else {
        ChecksStatus::Success
    })
}

/// Failed check runs (named with their workflow) and status contexts.
fn failed(rollup: &Value) -> Vec<FailedCheck> {
    current_checks(rollup)
        .into_iter()
        .filter(|item| is_failure(check_state(item)))
        .filter_map(|item| {
            let name = match (item["workflowName"].as_str(), item["name"].as_str()) {
                (Some(workflow), Some(name)) if !workflow.is_empty() => {
                    format!("{workflow} / {name}")
                }
                (_, Some(name)) => name.to_owned(),
                _ => item["context"].as_str()?.to_owned(),
            };
            let url = item["detailsUrl"]
                .as_str()
                .or_else(|| item["targetUrl"].as_str())
                .filter(|u| !u.is_empty())
                .map(str::to_owned);
            Some(FailedCheck { name, url })
        })
        .collect()
}

const PR_FIELDS: &str = "number,url,state,isDraft,headRefOid,baseRefName,autoMergeRequest,\
mergeable,statusCheckRollup";

/// The pull request `selector` names: its URL, or a branch of `repo`.
async fn view_selector(
    cli: &Cli,
    dir: &Path,
    selector: &str,
    repo: Option<&Repo>,
) -> Result<Option<Viewed>, String> {
    let mut command = cli.command(dir);
    command.args(["pr", "view", selector, "--json", PR_FIELDS]);
    if let Some(repo) = repo {
        command.args(["--repo", &repo.slug()]);
    }
    match super::text(command, "gh pr view", CLI_TIMEOUT).await {
        Ok(json) => {
            let value: Value =
                serde_json::from_str(&json).map_err(|e| format!("gh pr view: {e}"))?;
            Ok(task_pr(&value).map(|pr| Viewed {
                pr,
                mergeable_known: mergeable_known(&value),
            }))
        }
        Err(error) if error.contains("no pull requests found") => Ok(None),
        Err(error) => Err(error),
    }
}

/// Later commands name the pull request by URL, which names its repository.
pub(crate) async fn view(cli: &Cli, dir: &Path, url: &str) -> Result<Option<Viewed>, String> {
    view_selector(cli, dir, url, None).await
}

pub(crate) async fn view_branch(
    cli: &Cli,
    dir: &Path,
    repo: &Repo,
    branch: &str,
) -> Result<Option<Viewed>, String> {
    view_selector(cli, dir, branch, Some(repo)).await
}

pub(crate) async fn create(
    cli: &Cli,
    dir: &Path,
    repo: &Repo,
    branch: &str,
    base: &str,
    title: &str,
    body: &str,
) -> Result<(), String> {
    let mut command = cli.command(dir);
    command.args(["pr", "create", "--repo", &repo.slug(), "--draft", "--head"]);
    command.args([branch, "--base", base, "--title", title, "--body", body]);
    super::text(command, "gh pr create", CLI_TIMEOUT)
        .await
        .map(|_| ())
}

pub(crate) async fn ready(cli: &Cli, dir: &Path, url: &str) -> Result<(), String> {
    let mut command = cli.command(dir);
    command.args(["pr", "ready", url]);
    super::text(command, "gh pr ready", CLI_TIMEOUT)
        .await
        .map(|_| ())
}

pub(crate) async fn draft(cli: &Cli, dir: &Path, url: &str) -> Result<(), String> {
    let mut command = cli.command(dir);
    command.args(["pr", "ready", url, "--undo"]);
    super::text(command, "gh pr ready --undo", CLI_TIMEOUT)
        .await
        .map(|_| ())
}

/// GitHub may only queue it or turn on auto-merge.
pub(crate) async fn merge(
    cli: &Cli,
    dir: &Path,
    url: &str,
    method: crate::config::MergeMethod,
    head: Option<&str>,
) -> Result<(), String> {
    let mut command = cli.command(dir);
    command.args(["pr", "merge", url, method.flag()]);
    if let Some(head) = head {
        command.args(["--match-head-commit", head]);
    }
    super::text(command, "gh pr merge", CLI_TIMEOUT)
        .await
        .map(|_| ())
}

/// Whether GitHub still has the open pull request in its merge queue, or
/// `None` if it's no longer open.
pub(crate) async fn queued(cli: &Cli, dir: &Path, url: &str) -> Result<Option<bool>, String> {
    parse_queued(&queue(cli, dir, url).await?)
        .ok_or_else(|| "gh api graphql: unexpected reply".to_string())
}

/// Takes an open pull request out of the merge queue if it is still there.
pub(crate) async fn dequeue(cli: &Cli, dir: &Path, url: &str) -> Result<(), String> {
    let value = queue(cli, dir, url).await?;
    match parse_queued(&value) {
        Some(Some(false)) => return Ok(()),
        Some(None) => return Err("The pull request is no longer open; retry to refresh it".into()),
        Some(Some(true)) => {}
        None => return Err("gh api graphql: unexpected reply".into()),
    }
    let id = value["data"]["resource"]["id"]
        .as_str()
        .ok_or("gh api graphql: no pull request ID")?;
    const MUTATION: &str =
        "mutation($id:ID!){dequeuePullRequest(input:{id:$id}){mergeQueueEntry{id}}}";
    pr_graphql(cli, dir, url, MUTATION, format!("id={id}")).await?;
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Workflows {
    Complete,
    Pending,
    Blocked(String),
}

#[derive(serde::Deserialize)]
struct RunsPage {
    total_count: usize,
    workflow_runs: Vec<WorkflowRun>,
}

#[derive(serde::Deserialize)]
struct WorkflowRun {
    id: u64,
    workflow_id: u64,
    name: Option<String>,
    head_sha: String,
    head_branch: Option<String>,
    event: String,
    pull_requests: Option<Vec<RunPr>>,
    status: Option<String>,
    run_started_at: Option<String>,
    conclusion: Option<String>,
    created_at: String,
}

#[derive(serde::Deserialize)]
struct RunPr {
    number: u32,
}

/// Run ID to first observed queue time after approval, or None while waiting.
pub(crate) type ApprovalWaits = std::collections::HashMap<u64, Option<u64>>;

fn workflows(
    bytes: &[u8],
    head: &str,
    number: u32,
    branch: Option<&str>,
    now: u64,
    previous: &mut ApprovalWaits,
) -> Result<Workflows, String> {
    let mut runs = Vec::new();
    let mut total = None;
    let mut seen = std::collections::HashSet::new();
    for page in serde_json::Deserializer::from_slice(bytes).into_iter::<RunsPage>() {
        let page = page.map_err(|e| format!("GitHub workflow runs: {e}"))?;
        if *total.get_or_insert(page.total_count) != page.total_count {
            return Err("GitHub workflow count changed during pagination".into());
        }
        for run in page.workflow_runs {
            // Count every run before filtering by PR. Pages can overlap.
            if !seen.insert(run.id) {
                return Err("GitHub repeated a workflow run during pagination".into());
            }
            // GitHub sometimes returns an empty PR list, as on #698.
            let prs = run.pull_requests.as_deref().unwrap_or_default();
            let ours = if prs.is_empty() {
                matches!(run.event.as_str(), "pull_request" | "pull_request_target")
                    && branch.is_some()
                    && run.head_branch.as_deref() == branch
            } else {
                prs.iter().any(|pr| pr.number == number)
            };
            if run.head_sha != head || !ours {
                continue;
            }
            runs.push(run);
        }
    }
    if total != Some(seen.len()) {
        return Err("GitHub returned an incomplete list of workflow runs".into());
    }
    // A later run supersedes only finished runs. Independent triggers can overlap.
    let mut latest = std::collections::HashMap::new();
    for run in &runs {
        let id = latest
            .entry((run.workflow_id, &run.event))
            .or_insert(run.id);
        *id = (*id).max(run.id);
    }
    let mut state = Workflows::Complete;
    let mut approvals = ApprovalWaits::default();
    for run in &runs {
        let status = run.status.as_deref();
        let conclusion = run.conclusion.as_deref();
        if status == Some("completed") && run.id < latest[&(run.workflow_id, &run.event)] {
            continue;
        }
        let name = run
            .name
            .clone()
            .unwrap_or_else(|| format!("run {}", run.id));
        if matches!(status, Some("waiting" | "action_required"))
            || conclusion == Some("action_required")
        {
            approvals.insert(run.id, None);
            state = Workflows::Blocked(format!(
                "GitHub Actions needs approval for {name}. Review the run on GitHub."
            ));
        } else if status == Some("completed") {
            if let Some(
                failure @ ("startup_failure" | "failure" | "timed_out" | "cancelled" | "stale"),
            ) = conclusion
            {
                state = Workflows::Blocked(format!(
                    "GitHub Actions reported {failure} for {name}. Review or rerun the workflow on GitHub."
                ));
            }
        } else {
            if state == Workflows::Complete {
                state = Workflows::Pending;
            }
            if matches!(status, Some("queued" | "pending" | "requested")) {
                let start = time::OffsetDateTime::parse(
                    run.run_started_at.as_deref().unwrap_or(&run.created_at),
                    &time::format_description::well_known::Rfc3339,
                )
                .map_err(|e| format!("GitHub workflow start time: {e}"))?;
                let mut since = start.unix_timestamp() as u64;
                // Approval can release an old attempt without restarting it.
                if let Some(queued) = previous.get(&run.id) {
                    since = since.max(queued.unwrap_or(now));
                    approvals.insert(run.id, Some(since));
                }
                if now.saturating_sub(since) >= 30 * 60 {
                    state = Workflows::Blocked(format!(
                        "GitHub Actions has queued {name} for at least 30 minutes. \
                         Check the run and runner availability on GitHub."
                    ));
                }
            }
        }
    }
    *previous = approvals;
    Ok(state)
}

pub(crate) async fn workflow_runs(
    cli: &Cli,
    dir: &Path,
    pr: &TaskPr,
    branch: Option<&str>,
    now: u64,
    previous: &mut ApprovalWaits,
) -> Result<Workflows, String> {
    let head = pr
        .head
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or("Missing GitHub pull request head")?;
    let (origin, path) = super::split_url(&pr.url).ok_or("Missing GitHub host")?;
    let host = origin.split_once("://").map_or(origin, |(_, host)| host);
    let (repo, _) = path
        .rsplit_once("/pull/")
        .ok_or("Missing GitHub repository")?;
    let mut command = cli.command(dir);
    command.args(["api", "--hostname", host, "--paginate"]);
    command.arg(format!(
        "repos/{}/actions/runs?head_sha={}&per_page=100",
        super::encode_path(repo),
        super::encode_component(head)
    ));
    let output = super::run(command, "gh api actions/runs", CLI_TIMEOUT).await?;
    if !output.success {
        // gh may print only the HTTP status on stderr and the cause on stdout.
        let error = output.stderr.to_ascii_lowercase();
        let body = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
        let limited = |text: &str| text.contains("rate limit") || text.contains("abuse");
        if (error.contains("http 403") || error.contains("http 404"))
            && !limited(&error)
            && !limited(&body)
            // Access worked on an earlier page. Retry the incomplete poll.
            && !body.contains("\"workflow_runs\"")
        {
            tracing::warn!(
                "Cannot read Actions runs for {}. Using listed checks only.",
                pr.url
            );
            return Ok(Workflows::Complete);
        }
        return Err(output.error("gh api actions/runs"));
    }
    workflows(&output.stdout, head, pr.number, branch, now, previous)
}

async fn queue(cli: &Cli, dir: &Path, url: &str) -> Result<Value, String> {
    const QUERY: &str =
        "query($url:URI!){resource(url:$url){...on PullRequest{id state isInMergeQueue}}}";
    pr_graphql(cli, dir, url, QUERY, format!("url={url}")).await
}

async fn pr_graphql(
    cli: &Cli,
    dir: &Path,
    url: &str,
    query: &str,
    variable: String,
) -> Result<Value, String> {
    let (origin, _) =
        super::split_url(url).ok_or_else(|| format!("Not a pull request URL: {url}"))?;
    let host = origin.split_once("://").map_or(origin, |(_, host)| host);
    let mut command = cli.command(dir);
    command.args(["api", "graphql", "--hostname", host, "-f"]);
    command.arg(format!("query={query}"));
    command.arg("-f").arg(variable);
    let json = super::text(command, "gh api graphql", CLI_TIMEOUT).await?;
    serde_json::from_str(&json).map_err(|e| format!("gh api graphql: {e}"))
}

fn parse_queued(value: &Value) -> Option<Option<bool>> {
    let pr = &value["data"]["resource"];
    let queued = pr["isInMergeQueue"].as_bool()?;
    Some((pr["state"].as_str()? == "OPEN").then_some(queued))
}

pub(crate) async fn disable_auto(cli: &Cli, dir: &Path, url: &str) -> Result<(), String> {
    let mut command = cli.command(dir);
    command.args(["pr", "merge", url, "--disable-auto"]);
    super::text(command, "gh pr merge --disable-auto", CLI_TIMEOUT)
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::super::Forge;
    use super::*;
    use serde_json::json;

    fn run() -> Value {
        json!({
            "id": 2, "workflow_id": 1, "event": "pull_request", "name": "CI",
            "head_sha": "abc", "pull_requests": [{"number":7}],
            "status":"queued", "created_at":"2026-12-26T10:53:12Z"
        })
    }

    fn judge(runs: &[Value]) -> Workflows {
        let bytes =
            serde_json::to_vec(&json!({"total_count":runs.len(),"workflow_runs":runs})).unwrap();
        workflows(&bytes, "abc", 7, None, 0, &mut ApprovalWaits::default()).unwrap()
    }

    #[test]
    fn incomplete_workflow_pages_fail_the_poll() {
        let mut done = run();
        done["status"] = json!("completed");
        done["conclusion"] = json!("success");
        let page = json!({"total_count":2, "workflow_runs":[done]});
        for response in [page.to_string(), format!("{page}\n{page}")] {
            assert!(workflows(
                response.as_bytes(),
                "abc",
                7,
                None,
                0,
                &mut ApprovalWaits::default()
            )
            .is_err());
        }
    }

    #[test]
    fn only_finished_runs_can_be_superseded() {
        let mut old = run();
        let mut newer = run();
        newer["id"] = json!(3);
        newer["status"] = json!("completed");
        newer["conclusion"] = json!("skipped");
        let pages = |old: &Value, newer: &Value| {
            let bytes = format!(
                "{}\n{}",
                json!({"total_count":2,"workflow_runs":[newer]}),
                json!({"total_count":2,"workflow_runs":[old]})
            );
            workflows(
                bytes.as_bytes(),
                "abc",
                7,
                None,
                0,
                &mut ApprovalWaits::default(),
            )
            .unwrap()
        };
        assert_eq!(pages(&old, &newer), Workflows::Pending);
        old["status"] = json!("completed");
        for conclusion in ["cancelled", "action_required"] {
            old["conclusion"] = json!(conclusion);
            assert_eq!(pages(&old, &newer), Workflows::Complete);
        }
        newer["event"] = json!("push");
        assert!(matches!(pages(&old, &newer), Workflows::Blocked(_)));
    }

    #[test]
    fn nullable_runs_and_other_heads_do_not_break_the_poll() {
        let mut other = run();
        other["id"] = json!(3);
        other["pull_requests"][0]["number"] = json!(8);
        other["status"] = Value::Null;
        let mut stale = run();
        stale["id"] = json!(4);
        stale["head_sha"] = json!("old");
        let mut unknown = run();
        unknown["pull_requests"] = Value::Null;
        unknown["status"] = Value::Null;
        assert_eq!(judge(&[other, stale, unknown.clone()]), Workflows::Complete);
        unknown["pull_requests"] = json!([{"number":7}]);
        assert_eq!(judge(&[unknown]), Workflows::Pending);
        assert!(workflows(b"{}", "abc", 7, None, 0, &mut ApprovalWaits::default()).is_err());
    }

    #[test]
    fn failed_workflows_need_attention_even_without_jobs() {
        let mut run = run();
        run["status"] = json!("completed");
        for conclusion in [
            "startup_failure",
            "failure",
            "timed_out",
            "cancelled",
            "stale",
        ] {
            run["conclusion"] = json!(conclusion);
            let Workflows::Blocked(message) = judge(std::slice::from_ref(&run)) else {
                panic!("{conclusion}")
            };
            assert!(message.contains("CI") && message.contains(conclusion));
        }
    }

    #[test]
    fn queue_limit_starts_again_for_a_rerun_or_approval() {
        let mut waits = ApprovalWaits::default();
        let mut check = |run: &Value, now| {
            let bytes =
                serde_json::to_vec(&json!({"total_count":1,"workflow_runs":[run]})).unwrap();
            workflows(&bytes, "abc", 7, None, now, &mut waits).unwrap()
        };
        let mut run = run();
        run["created_at"] = json!("1970-01-01T00:00:00Z");
        run["run_started_at"] = json!("1970-01-01T01:00:00Z");
        assert_eq!(check(&run, 3601), Workflows::Pending);
        assert!(matches!(check(&run, 5400), Workflows::Blocked(_)));
        run["status"] = json!("waiting");
        assert!(matches!(check(&run, 7200), Workflows::Blocked(_)));
        run["status"] = json!("queued");
        assert_eq!(check(&run, 7230), Workflows::Pending);
        assert_eq!(check(&run, 9029), Workflows::Pending);
        assert!(matches!(check(&run, 9030), Workflows::Blocked(_)));
    }

    #[test]
    fn missing_pr_associations_need_a_matching_branch_and_event() {
        let runs = |event: &str| {
            serde_json::to_vec(&json!({"total_count":1,"workflow_runs":[{
            "id":1,"workflow_id":1,"event":event,"head_sha":"abc","head_branch":"482-memory-pressure",
            "pull_requests":null,"status":"queued","created_at":"2026-12-26T10:53:12Z"
        }]})).unwrap()
        };
        let check = |event, branch| {
            workflows(
                &runs(event),
                "abc",
                698,
                Some(branch),
                0,
                &mut ApprovalWaits::default(),
            )
            .unwrap()
        };
        assert_eq!(
            check("pull_request", "482-memory-pressure"),
            Workflows::Pending
        );
        assert_eq!(check("pull_request", "other"), Workflows::Complete);
        assert_eq!(
            check("schedule", "482-memory-pressure"),
            Workflows::Complete
        );
    }

    fn repo(owner: &str, name: &str) -> Repo {
        Repo {
            forge: Forge::Github,
            host: "github.com".into(),
            gitea_site: None,
            owner: owner.into(),
            name: name.into(),
        }
    }

    #[test]
    fn queries_take_branches_as_variables() {
        let feat = Target {
            base: repo("o", "r"),
            head: repo("o", "r"),
            head_ref: "feat\"x".into(),
            pushed: None,
        };
        let fork = Target {
            head: repo("me", "r"),
            head_ref: "fix".into(),
            ..feat.clone()
        };
        let query = build_query(&repo("o", "r"), [&feat, &fork].into_iter());
        assert!(!query.text.contains("feat"));
        assert!(query.text.contains("c0: ref(qualifiedName: $r0)"));
        assert!(!query.text.contains("$r1"));
        assert!(query.text.contains("b1: pullRequests(headRefName: $h1"));
        assert_eq!(
            query.variables,
            [
                ("owner".to_string(), "o".to_string()),
                ("name".to_string(), "r".to_string()),
                ("h0".to_string(), "feat\"x".to_string()),
                ("r0".to_string(), "refs/heads/feat\"x".to_string()),
                ("h1".to_string(), "fix".to_string()),
            ]
        );
    }

    fn check_run(name: &str, status: &str, conclusion: Option<&str>) -> Value {
        json!({"__typename": "CheckRun", "name": name, "status": status, "conclusion": conclusion})
    }

    #[test]
    fn picks_the_open_pull_request_of_the_head_owner() {
        let target = Target {
            base: repo("them", "r"),
            head: repo("me", "r"),
            head_ref: "feat".into(),
            pushed: None,
        };
        let pr = |number: u32, owner: &str, state: &str| {
            json!({
                "number": number, "title": format!("PR {number}"),
                "url": format!("https://github.com/them/r/pull/{number}"),
                "state": state, "isDraft": false, "reviewDecision": "APPROVED",
                "headRepositoryOwner": {"login": owner},
                "commits": {"nodes": [{"commit": {"statusCheckRollup": {
                    "state": "FAILURE",
                    "contexts": {"totalCount": 4,
                        "checkRunCountsByState": [
                            {"state": "SUCCESS", "count": 1},
                            {"state": "FAILURE", "count": 1},
                            {"state": "IN_PROGRESS", "count": 1},
                        ],
                        "statusContextCountsByState": [{"state": "ERROR", "count": 1}],
                        "nodes": [
                        check_run("build", "COMPLETED", Some("SUCCESS")),
                        check_run("lint", "COMPLETED", Some("FAILURE")),
                        check_run("e2e", "IN_PROGRESS", None),
                        {"__typename": "StatusContext", "context": "ci/legacy", "state": "ERROR"},
                    ]},
                }}}]},
            })
        };
        let repository = json!({
            "url": "https://github.com/them/r",
            "b0": {"nodes": [pr(3, "someone", "OPEN"), pr(2, "Me", "MERGED"), pr(1, "me", "OPEN")]},
        });
        let status = parse_branch(&repository, 0, &target);
        assert_eq!(status.url, "https://github.com/them/r/pull/1");
        assert_eq!(
            status.pr,
            Some(PullRequest {
                number: 1,
                title: "PR 1".into(),
                state: PrState::Open,
                review: Some(Review::Approved),
            })
        );
        assert_eq!(
            status.checks,
            Some(Checks {
                state: CheckState::Failure,
                total: 4,
                failed: 2,
                pending: 1,
                failed_names: vec!["lint".into(), "ci/legacy".into()],
                pending_names: vec!["e2e".into()],
            })
        );
    }

    #[test]
    fn branches_without_a_pull_request_show_their_checks() {
        let target = Target {
            base: repo("o", "r"),
            head: repo("o", "r"),
            head_ref: "release/1.0#x".into(),
            pushed: None,
        };
        let repository = json!({
            "url": "https://github.com/o/r",
            "b0": {"nodes": []},
            "c0": {"target": {"statusCheckRollup": {
                "state": "PENDING", "contexts": {"totalCount": 1,
                    "checkRunCountsByState": [{"state": "QUEUED", "count": 1}],
                    "nodes": [check_run("ci", "QUEUED", None)]},
            }}},
        });
        let status = parse_branch(&repository, 0, &target);
        assert_eq!(status.url, "https://github.com/o/r/tree/release/1.0%23x");
        assert_eq!(status.pr, None);
        assert_eq!(status.checks.unwrap().state, CheckState::Pending);

        let repository = json!({"url": "https://github.com/o/r", "b0": {"nodes": []}, "c0": null});
        let status = parse_branch(&repository, 0, &target);
        assert_eq!((status.pr, status.checks), (None, None));
    }

    #[test]
    fn fork_branches_without_a_pull_request_link_to_the_fork() {
        let target = Target {
            base: repo("upstream", "r"),
            head: repo("me", "r"),
            head_ref: "feat/a b".into(),
            pushed: None,
        };
        let repository = json!({"url": "https://github.com/Upstream/r", "b0": {"nodes": []}});
        let status = parse_branch(&repository, 0, &target);
        assert_eq!(status.url, "https://github.com/me/r/tree/feat/a%20b");
        assert_eq!((status.pr, status.checks), (None, None));
    }

    #[test]
    fn counts_checks_beyond_the_first_page() {
        let nodes: Vec<Value> = (0..100)
            .map(|i| check_run(&format!("ok{i}"), "COMPLETED", Some("SUCCESS")))
            .collect();
        let checks = parse_checks(&json!({
            "state": "FAILURE",
            "contexts": {
                "totalCount": 103,
                "checkRunCountsByState": [
                    {"state": "SUCCESS", "count": 100},
                    {"state": "TIMED_OUT", "count": 1},
                    {"state": "WAITING", "count": 1},
                ],
                "statusContextCountsByState": [{"state": "FAILURE", "count": 1}],
                "nodes": nodes,
            },
        }))
        .unwrap();
        assert_eq!((checks.total, checks.failed, checks.pending), (103, 2, 1));
        assert!(checks.failed_names.is_empty() && checks.pending_names.is_empty());
    }

    #[test]
    fn cancelled_runs_fail_as_in_the_rollup() {
        let checks = parse_checks(&json!({
            "state": "FAILURE",
            "contexts": {
                "totalCount": 2,
                "checkRunCountsByState": [
                    {"state": "CANCELLED", "count": 1},
                    {"state": "STALE", "count": 1},
                ],
                "nodes": [
                    check_run("build", "COMPLETED", Some("CANCELLED")),
                    check_run("old", "COMPLETED", Some("STALE")),
                ],
            },
        }))
        .unwrap();
        assert_eq!((checks.failed, checks.pending), (1, 1));
        assert_eq!(checks.failed_names, ["build"]);
        assert_eq!(checks.pending_names, ["old"]);
    }

    #[test]
    fn draft_and_closed_states() {
        let pr = |state: &str, draft: bool| {
            parse_pr(&json!({"number": 1, "title": "t", "state": state, "isDraft": draft, "reviewDecision": null}))
                .state
        };
        assert_eq!(pr("OPEN", true), PrState::Draft);
        assert_eq!(pr("OPEN", false), PrState::Open);
        assert_eq!(pr("MERGED", false), PrState::Merged);
        assert_eq!(pr("CLOSED", true), PrState::Closed);
    }

    #[test]
    fn groups_checks() {
        assert_eq!(checks(&json!([])), None);
        assert_eq!(
            checks(
                &json!([{"status": "COMPLETED", "conclusion": "SUCCESS"}, {"state": "SUCCESS"}])
            ),
            Some(ChecksStatus::Success)
        );
        assert_eq!(
            checks(&json!([{"status": "IN_PROGRESS", "conclusion": ""}, {"state": "SUCCESS"}])),
            Some(ChecksStatus::Pending)
        );
        assert_eq!(
            checks(&json!([{"state": "FAILURE"}, {"status": "IN_PROGRESS"}])),
            Some(ChecksStatus::Pending),
            "the rest may fail too"
        );
        assert_eq!(
            checks(&json!([{"state": "FAILURE"}, {"state": "SUCCESS"}])),
            Some(ChecksStatus::Failure)
        );
        assert_eq!(
            checks(&json!([{"status": "COMPLETED", "conclusion": "STALE"}, {"state": "SUCCESS"}])),
            Some(ChecksStatus::Failure),
            "neither passed nor pending forever"
        );
        let run = |conclusion: &str, at: &str| json!({"name": "test", "workflowName": "CI", "conclusion": conclusion, "startedAt": at});
        let (old, new) = ("2026-01-01T00:00:00Z", "2026-01-01T00:01:00Z");
        let rollup = json!([run("SUCCESS", new), run("CANCELLED", old)]);
        assert_eq!(checks(&rollup), Some(ChecksStatus::Success), "superseded");
        assert!(failed(&rollup).is_empty());
        for rollup in [
            json!([run("CANCELLED", new), run("SUCCESS", old)]),
            json!([run("SUCCESS", new), run("FAILURE", old)]),
        ] {
            assert_eq!(checks(&rollup), Some(ChecksStatus::Failure));
        }
    }

    #[test]
    fn counts_checks_that_ended() {
        assert_eq!(progress(&json!([])), (0, 0));
        let rollup = json!([
            {"status": "COMPLETED", "conclusion": "SUCCESS"},
            {"status": "IN_PROGRESS", "conclusion": ""},
            {"state": "PENDING"},
            {"state": "FAILURE"},
            {"status": "COMPLETED", "conclusion": "SKIPPED"},
        ]);
        assert_eq!(progress(&rollup), (3, 5));
        // A superseded run doesn't count.
        let run = |conclusion: &str, at: &str| json!({"name": "test", "conclusion": conclusion, "startedAt": at});
        let rollup = json!([
            run("", "2026-01-01T00:01:00Z"),
            run("CANCELLED", "2026-01-01T00:00:00Z")
        ]);
        assert_eq!(progress(&rollup), (0, 1));
    }

    #[test]
    fn names_failed_checks() {
        let rollup = json!([
            {"name": "test", "workflowName": "CI", "conclusion": "FAILURE", "detailsUrl": "https://x/1"},
            {"name": "lint", "workflowName": "CI", "conclusion": "SUCCESS", "detailsUrl": "https://x/2"},
            {"context": "deploy", "state": "ERROR", "targetUrl": ""},
        ]);
        assert_eq!(
            failed(&rollup),
            [
                FailedCheck {
                    name: "CI / test".into(),
                    url: Some("https://x/1".into())
                },
                FailedCheck {
                    name: "deploy".into(),
                    url: None
                },
            ]
        );
    }

    #[test]
    fn parses_pull_requests() {
        let pr = task_pr(&json!({
            "number": 7, "url": "https://github.com/a/b/pull/7", "state": "OPEN",
            "isDraft": true, "statusCheckRollup": []
        }))
        .unwrap();
        assert_eq!(pr.status, PrStatus::Draft);
        assert_eq!(pr.checks, None);
        assert!(!pr.auto_merge);
        assert!(!pr.conflicts);
        let conflicting = |mergeable: &str| {
            let value = json!({"number": 7, "url": "u", "state": "OPEN", "mergeable": mergeable});
            task_pr(&value).unwrap().conflicts
        };
        assert!(conflicting("CONFLICTING"));
        assert!(!conflicting("UNKNOWN"), "not known yet");
        assert!(!conflicting("MERGEABLE"));
        assert!(!mergeable_known(
            &json!({"state": "OPEN", "mergeable": "UNKNOWN"})
        ));
        assert!(mergeable_known(
            &json!({"state": "OPEN", "mergeable": "CONFLICTING"})
        ));
        assert!(mergeable_known(
            &json!({"state": "MERGED", "mergeable": "UNKNOWN"})
        ));
        let pr =
            task_pr(&json!({"number": 7, "url": "u", "state": "OPEN", "baseRefName": "release"}));
        assert_eq!(pr.unwrap().base.as_deref(), Some("release"));
        let queued = |state: &str, queued: bool| {
            parse_queued(&json!({"data": {"resource": {"state": state, "isInMergeQueue": queued}}}))
        };
        assert_eq!(queued("OPEN", true), Some(Some(true)));
        assert_eq!(queued("OPEN", false), Some(Some(false)));
        assert_eq!(queued("MERGED", false), Some(None));
        assert_eq!(parse_queued(&json!({"errors": []})), None);
        let pr = task_pr(&json!({"number": 7, "url": "u", "state": "MERGED", "isDraft": false}))
            .unwrap();
        assert_eq!(pr.status, PrStatus::Merged);
    }
}
