//! `oodi restore` with real servers: what a backup brings back, and that
//! nothing acts by itself until automation is resumed.
#![cfg(unix)]

mod common;

use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::Duration;

use common::{output, until, Fixture};
use serde_json::{json, Value};

/// Records that it was launched and, unless its task says to wait, commits
/// and reports. It must never be a real agent.
const CLAUDE: &str = r#"#!/bin/sh
if [ "$1" = --version ]; then echo "2.1.336 (Claude Code)"; exit; fi
for prompt; do :; done
case "$prompt" in *"You are the implementer"*) ;; *) exit 2 ;; esac
case "$prompt" in
*"Wait for me."*) echo wait >>"$FAKE_DIR/launched"; exec sleep 600 ;;
esac
echo done >>"$FAKE_DIR/launched"
echo Hello. >hello.txt
git add hello.txt
git commit -qm "Add hello.txt"
"$OODI_BIN" task report done --step 1 "Adds hello.txt."
exec sleep 600
"#;

/// Serves one pull request, whose check runs until `passed` exists, and logs
/// each call.
const GH: &str = r#"#!/bin/sh
if [ "$1" = --version ]; then echo "gh version 0.0.0-fake"; exit; fi
echo "$*" >>"$FAKE_DIR/gh-log"
url=https://github.com/test/repo/pull/7
case "$1 $2" in
"pr create")
  while [ $# -gt 0 ]; do
    [ "$1" = --head ] && echo "$2" >"$FAKE_DIR/pr-branch"
    shift
  done
  echo OPEN >"$FAKE_DIR/pr-state"
  echo true >"$FAKE_DIR/pr-draft"
  echo $url ;;
"pr view")
  if [ ! -e "$FAKE_DIR/pr-branch" ]; then
    echo "no pull requests found for branch \"$3\"" >&2
    exit 1
  fi
  head=$(git ls-remote origin "refs/heads/$(cat "$FAKE_DIR/pr-branch")" | cut -f1)
  status=IN_PROGRESS conclusion=
  [ -e "$FAKE_DIR/passed" ] && status=COMPLETED conclusion=SUCCESS
  printf '{"number":7,"url":"%s","state":"%s","isDraft":%s,"headRefOid":"%s","baseRefName":"main","mergeable":"MERGEABLE","autoMergeRequest":null,"statusCheckRollup":[{"name":"test","workflowName":"CI","status":"%s","conclusion":"%s","detailsUrl":"https://github.com/test/repo/actions/runs/1"}]}\n' \
    $url "$(cat "$FAKE_DIR/pr-state")" "$(cat "$FAKE_DIR/pr-draft")" "$head" $status "$conclusion" ;;
"api --hostname") echo '{"total_count":0,"workflow_runs":[]}' ;;
"pr ready") echo false >"$FAKE_DIR/pr-draft" ;;
"pr merge") echo MERGED >"$FAKE_DIR/pr-state" ;;
*) echo "fake gh: $*" >&2; exit 1 ;;
esac
"#;

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "{args:?}: {output:?}");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// A server with a fake `claude` and `gh`, and a repository whose origin looks
/// like GitHub's.
fn with_agents() -> (Fixture, PathBuf) {
    let mut fixture = Fixture::new();
    // Git records real paths.
    fixture.dir = fixture.dir.canonicalize().unwrap();
    let (dir, bin) = (fixture.dir.clone(), fixture.dir.join("bin"));
    std::fs::create_dir(&bin).unwrap();
    for (name, script) in [("claude", CLAUDE), ("gh", GH)] {
        // Written by a child: see `agent_launch.rs`.
        let written = Command::new("/bin/sh")
            .args(["-c", "printf '%s' \"$2\" >\"$1\" && chmod 700 \"$1\"", "sh"])
            .arg(bin.join(name))
            .arg(script)
            .status();
        assert!(written.unwrap().success());
    }
    let path = format!("{}:/usr/bin:/bin", bin.display());
    // Login shells start over.
    let profile = format!("PATH='{path}'; export PATH\n");
    std::fs::write(dir.join(".profile"), profile).unwrap();
    for (name, value) in [
        ("PATH", path.as_str()),
        ("FAKE_DIR", dir.to_str().unwrap()),
        ("OODI_TEST_FAST_TASKS", "1"),
        ("GIT_CONFIG_GLOBAL", "/dev/null"),
        ("GIT_CONFIG_NOSYSTEM", "1"),
    ] {
        fixture.env.push((name.into(), value.into()));
    }
    let config = "[tasks]\ninterface = \"tui\"\n";
    std::fs::write(dir.join("config/oodi/config.toml"), config).unwrap();

    let (origin, repo) = (dir.join("origin.git"), dir.join("repo"));
    std::fs::create_dir(&origin).unwrap();
    std::fs::create_dir(&repo).unwrap();
    git(&origin, &["init", "-q", "--bare", "-b", "main"]);
    git(&repo, &["init", "-q", "-b", "main"]);
    let url = "https://github.com/test/repo.git";
    let instead = format!("url.{}.insteadOf", origin.display());
    for (key, value) in [
        ("user.name", "Test"),
        ("user.email", "test@example.com"),
        (&instead, url),
    ] {
        git(&repo, &["config", key, value]);
    }
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "Initial"]);
    git(&repo, &["remote", "add", "origin", url]);
    git(&repo, &["push", "-q", "origin", "main"]);
    (fixture, repo)
}

async fn run(mut command: Command, args: &[&str]) -> Output {
    command.args(args);
    tokio::task::spawn_blocking(move || output(command))
        .await
        .unwrap()
}

async fn oodi(fixture: &Fixture, args: &[&str]) -> String {
    let output = run(fixture.command(), args).await;
    assert!(output.status.success(), "{args:?}: {output:?}");
    String::from_utf8(output.stdout).unwrap()
}

/// What a refused command says.
async fn refused(fixture: &Fixture, args: &[&str]) -> String {
    let output = run(fixture.command(), args).await;
    assert_eq!(output.status.code(), Some(1), "{args:?}: {output:?}");
    String::from_utf8(output.stderr).unwrap()
}

fn task(title: &str, body: &str, repo: &Path) -> Value {
    json!({
        "title": title, "body": body, "repo": repo, "outcome": {"type":"pull_request","merge":"auto"}, "stages": [],
        "implementer": { "cli": "claude", "model": null, "effort": null },
    })
}

async fn get(fixture: &Fixture, id: u64) -> Value {
    let path = format!("/api/tasks/{id}");
    fixture.request("GET", &path, None).await.unwrap()
}

/// The reply's status and body.
async fn reply(fixture: &Fixture, method: &str, path: &str, body: Option<Value>) -> (u16, String) {
    let response = fixture.send(method, path, body).await.unwrap();
    (response.status().as_u16(), response.text().await.unwrap())
}

fn lines(path: &Path) -> Vec<String> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    text.lines().map(str::to_owned).collect()
}

/// Everything in `dir`, with files' contents.
fn tree(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut all = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            all.extend(tree(&path));
            all.push((path, Vec::new()));
        } else {
            let contents = std::fs::read(&path).unwrap();
            all.push((path, contents));
        }
    }
    all.sort();
    all
}

#[tokio::test]
async fn nothing_acts_after_a_restore_until_resumed() {
    let (mut fixture, repo) = with_agents();
    let dir = fixture.dir.clone();
    fixture.start().await;
    let create = async |title, body| {
        let task = task(title, body, &repo);
        let made = fixture.request("POST", "/api/tasks", Some(task)).await;
        made.unwrap()["id"].as_u64().unwrap()
    };
    // One waits for its checks to merge by itself, and one's agent works.
    let due = create("Hello", "Say hello.").await;
    until("the pull request", async || {
        let task = get(&fixture, due).await;
        task["phase"] == "ready" && task["pr"]["status"] == "open"
    })
    .await;
    let running = create("Long", "Wait for me.").await;
    let launched = dir.join("launched");
    until("the agent to work", async || {
        lines(&launched) == ["done", "wait"]
    })
    .await;
    oodi(&fixture, &["backup", "backup.tar.gz"]).await;

    let error = refused(&fixture, &["restore", "backup.tar.gz"]).await;
    assert!(error.contains("stop it first"), "{error}");
    fixture.stop();

    // Onto a machine without state, where its checks passed meanwhile.
    std::fs::rename(dir.join("state"), dir.join("old-state")).unwrap();
    std::fs::write(dir.join("passed"), "").unwrap();
    std::fs::remove_file(dir.join("gh-log")).unwrap();
    let said = oodi(&fixture, &["restore", "backup.tar.gz"]).await;
    assert!(said.contains("Automation is paused"), "{said}");

    let calls = dir.join("gh-log");
    // Also after a restart.
    for _ in 0..2 {
        fixture.start().await;
        let said = oodi(&fixture, &["automation"]).await;
        assert!(said.contains("paused"), "{said}");
        // Many of the runner's ticks, which would have merged and launched.
        tokio::time::sleep(Duration::from_secs(2)).await;
        for (id, phase) in [(due, "ready"), (running, "running")] {
            let task = get(&fixture, id).await;
            assert_eq!(task["phase"], phase, "{task}");
            assert!(task["attention"].is_null(), "{task}");
        }
        assert_eq!(lines(&launched), ["done", "wait"]);
        let pr = |call: &String| call.starts_with("pr ");
        assert!(!lines(&calls).iter().any(pr), "{:?}", lines(&calls));

        let new = Some(task("New", "", &repo));
        let (status, body) = reply(&fixture, "POST", "/api/tasks", new).await;
        assert!(status >= 400 && body.contains("paused"), "{status} {body}");
        let action = format!("/api/tasks/{running}/action");
        for action_type in ["restart_step", "retry", "merge"] {
            let body = Some(json!({ "type": action_type }));
            let (status, body) = reply(&fixture, "POST", &action, body).await;
            assert!(status >= 400 && body.contains("paused"), "{status} {body}");
        }
        fixture.stop();
    }
    // Drafts start nothing, so they're fine.
    fixture.start().await;
    let mut draft = task("Draft", "", &repo);
    draft["draft"] = true.into();
    let made = fixture.request("POST", "/api/tasks", Some(draft)).await;
    let draft = made.unwrap()["id"].as_u64().unwrap();
    let start = refused(&fixture, &["task", "start", &draft.to_string()]).await;
    assert!(start.contains("paused"), "{start}");

    oodi(&fixture, &["automation", "resume"]).await;
    let said = oodi(&fixture, &["automation"]).await;
    assert_eq!(said.trim(), "Automation runs.");
    until("the merge and cleanup", async || {
        get(&fixture, due).await["phase"] == "done"
    })
    .await;
    assert!(lines(&calls)
        .iter()
        .any(|call| call.starts_with("pr merge")));
    until("the agent to start again", async || {
        lines(&launched) == ["done", "wait", "wait"]
    })
    .await;
    // For good.
    fixture.stop();
    fixture.start().await;
    let status = fixture.request("GET", "/api/server/automation", None).await;
    assert!(status.unwrap()["paused"].is_null());
}

#[tokio::test]
async fn tasks_without_their_worktree_or_repository_need_the_user() {
    let (mut fixture, repo) = with_agents();
    let dir = fixture.dir.clone();
    fixture.start().await;
    let new = task("Long", "Wait for me.", &repo);
    let made = fixture.request("POST", "/api/tasks", Some(new)).await;
    let id = made.unwrap()["id"].as_u64().unwrap();
    let launched = dir.join("launched");
    until("the agent to work", async || lines(&launched) == ["wait"]).await;
    oodi(&fixture, &["backup", "backup.tar.gz"]).await;
    fixture.stop();
    std::fs::rename(dir.join("state"), dir.join("old-state")).unwrap();
    oodi(&fixture, &["restore", "backup.tar.gz"]).await;
    let missing = async |fixture: &Fixture| {
        let task = get(fixture, id).await;
        let message = task["attention"]["message"].as_str().unwrap_or_default();
        (task["attention"]["reason"] == "missing").then(|| message.to_owned())
    };
    let listed = git(&repo, &["worktree", "list", "--porcelain"]);
    let mut worktrees = listed.lines().filter_map(|l| l.strip_prefix("worktree "));
    let worktree = PathBuf::from(worktrees.next_back().unwrap());
    assert_ne!(worktree, repo);
    let (away, repo_away) = (dir.join("worktree-away"), dir.join("repo-away"));

    std::fs::rename(&repo, &repo_away).unwrap();
    fixture.start().await;
    // Before anyone resumes.
    until("the repository to be missed", async || {
        let message = missing(&fixture).await;
        message.is_some_and(|message| message.contains("repository"))
    })
    .await;
    fixture.stop();
    std::fs::rename(&repo_away, &repo).unwrap();
    std::fs::rename(&worktree, &away).unwrap();
    fixture.start().await;
    until("the worktree to be missed", async || {
        let message = missing(&fixture).await;
        message.is_some_and(|message| message.contains("worktree"))
    })
    .await;
    oodi(&fixture, &["automation", "resume"]).await;
    // Retrying doesn't make it again either.
    let action = format!("/api/tasks/{id}/action");
    let retry = Some(json!({ "type": "retry" }));
    let (status, body) = reply(&fixture, "POST", &action, retry.clone()).await;
    assert!(
        status >= 400 && body.contains("worktree"),
        "{status} {body}"
    );
    assert!(missing(&fixture).await.is_some());
    assert!(!worktree.exists());
    assert_eq!(lines(&launched), ["wait"]);
    // Once it's back, it goes on.
    std::fs::rename(&away, &worktree).unwrap();
    fixture.request("POST", &action, retry).await.unwrap();
    until("the agent to start again", async || {
        lines(&launched) == ["wait", "wait"]
    })
    .await;
}

/// Its checks passed, so only the hold keeps it from merging.
#[tokio::test]
async fn an_auto_merge_waits_for_its_worktree() {
    let (mut fixture, repo) = with_agents();
    let dir = fixture.dir.clone();
    fixture.start().await;
    let new = Some(task("Hello", "Say hello.", &repo));
    let made = fixture.request("POST", "/api/tasks", new).await;
    let id = made.unwrap()["id"].as_u64().unwrap();
    until("the pull request", async || {
        let task = get(&fixture, id).await;
        task["phase"] == "ready" && task["pr"]["status"] == "open"
    })
    .await;
    oodi(&fixture, &["backup", "backup.tar.gz"]).await;
    fixture.stop();
    std::fs::rename(dir.join("state"), dir.join("old-state")).unwrap();
    let listed = git(&repo, &["worktree", "list", "--porcelain"]);
    let mut worktrees = listed.lines().filter_map(|l| l.strip_prefix("worktree "));
    let worktree = PathBuf::from(worktrees.next_back().unwrap());
    let away = dir.join("worktree-away");
    std::fs::rename(&worktree, &away).unwrap();
    std::fs::write(dir.join("passed"), "").unwrap();
    std::fs::remove_file(dir.join("gh-log")).unwrap();
    oodi(&fixture, &["restore", "backup.tar.gz"]).await;

    fixture.start().await;
    until("the worktree to be missed", async || {
        get(&fixture, id).await["attention"]["reason"] == "missing"
    })
    .await;
    oodi(&fixture, &["automation", "resume"]).await;
    let action = format!("/api/tasks/{id}/action");
    let retry = Some(json!({ "type": "retry" }));
    // Also after a restart, which isn't paused.
    for _ in 0..2 {
        let (status, body) = reply(&fixture, "POST", &action, retry.clone()).await;
        assert!(
            status >= 400 && body.contains("worktree"),
            "{status} {body}"
        );
        // Many of the runner's ticks.
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(get(&fixture, id).await["phase"], "ready");
        let calls = lines(&dir.join("gh-log"));
        assert!(!calls.iter().any(|c| c.starts_with("pr ")), "{calls:?}");
        fixture.stop();
        fixture.start().await;
    }
    std::fs::rename(&away, &worktree).unwrap();
    fixture.request("POST", &action, retry).await.unwrap();
    until("the merge and cleanup", async || {
        get(&fixture, id).await["phase"] == "done"
    })
    .await;
}

#[tokio::test]
async fn a_damaged_archive_changes_nothing() {
    let mut fixture = Fixture::new();
    fixture.start().await;
    let epic = json!({ "title": "Ship", "body": "Why." });
    fixture.request("POST", "/api/epics", Some(epic)).await;
    fixture.stop();
    oodi(&fixture, &["backup", "backup.tar.gz"]).await;
    let archive = std::fs::read(fixture.dir.join("backup.tar.gz")).unwrap();
    let before = tree(&fixture.state());
    let mut flipped = archive.clone();
    flipped[archive.len() / 2] ^= 1;
    for damaged in [&archive[..archive.len() / 2], &flipped, b"nothing"] {
        std::fs::write(fixture.dir.join("damaged.tar.gz"), damaged).unwrap();
        let error = refused(&fixture, &["restore", "damaged.tar.gz"]).await;
        assert!(error.contains("can't restore this archive"), "{error}");
        assert!(tree(&fixture.state()) == before);
    }
    // Through a pipe, as from `age -d`, over what's there.
    let mut command = fixture.command();
    let file = std::fs::File::open(fixture.dir.join("backup.tar.gz")).unwrap();
    command.stdin(file);
    let restored = run(command, &["restore", "-"]).await;
    assert!(restored.status.success(), "{restored:?}");
    fixture.start().await;
    let epics = fixture.request("GET", "/api/epics", None).await.unwrap();
    assert!(epics.to_string().contains("Ship"), "{epics}");
}
