//! The first start on the state of a 0.0.252 server, and what `oodi upgrade`
//! refuses. `fixtures/state-0.0.252` is what that release saved with fake
//! agents: a team, tasks in every lasting phase, two epics, and chats.
//! `@DIR@` is the directory it ran in. Only the expiry dates are changed.
#![cfg(unix)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use common::{output, until, Fixture};
use serde_json::{json, Value};

const JSON: [&str; 3] = ["tasks.json", "workspaces.json", "epics.json"];

fn copy(from: &Path, to: &Path, dir: &str) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let from = entry.unwrap().path();
        let to = to.join(from.file_name().unwrap());
        if from.is_dir() {
            copy(&from, &to, dir);
        } else {
            let text = std::fs::read_to_string(&from).unwrap();
            std::fs::write(&to, text.replace("@DIR@", dir)).unwrap();
        }
    }
}

/// A profile as 0.0.252 left it, with its epics' docs committed.
fn old_state() -> Fixture {
    let fixture = Fixture::new();
    let state = fixture.state();
    let saved = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/state-0.0.252");
    copy(&saved, &state, fixture.dir.to_str().unwrap());
    let users = state.join("state.users");
    std::fs::set_permissions(users, std::fs::Permissions::from_mode(0o600)).unwrap();
    for epic in ["1", "2"] {
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["add", "."],
            &["commit", "-qm", "Docs"],
        ] {
            let mut git = std::process::Command::new("git");
            git.current_dir(state.join("epics").join(epic))
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .args(["-c", "user.name=Test", "-c", "user.email=test@example.com"])
                .args(args);
            assert!(output(git).status.success());
        }
    }
    fixture
}

fn team(fixture: &Fixture) {
    let config = format!(
        "[team]\nurl = \"http://localhost:{}\"\nhomes = \"{}\"\n",
        fixture.port,
        fixture.dir.join("homes").display()
    );
    std::fs::write(fixture.dir.join("config/oodi/config.toml"), config).unwrap();
}

fn read(path: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

async fn get(fixture: &Fixture, path: &str) -> Value {
    fixture.request("GET", path, None).await.unwrap()
}

fn check(health: &Value, name: &str) -> Value {
    let checks = health["groups"][0]["checks"].as_array().unwrap();
    checks.iter().find(|c| c["name"] == name).unwrap().clone()
}

/// Everything 0.0.252 saved is there.
async fn expect_records(fixture: &Fixture, saved: &[Value; 3]) {
    let [tasks, workspaces, epics] = saved;
    let health = get(fixture, "/api/health").await;
    assert_eq!(check(&health, "Saved tasks")["status"], "ok", "{health}");
    for task in tasks["tasks"].as_array().unwrap() {
        let now = get(fixture, &format!("/api/tasks/{}", task["id"])).await;
        for field in ["title", "body", "phase", "epic", "owner", "created_at"] {
            assert_eq!(now[field], task[field], "{field} of task {}", task["id"]);
        }
        let reports = |task: &Value| -> Vec<Value> {
            let steps = task["steps"].as_array().unwrap();
            steps.iter().map(|step| step["report"].clone()).collect()
        };
        assert_eq!(reports(&now), reports(task));
    }
    let now = get(fixture, "/api/workspaces").await;
    let before = workspaces["workspaces"].as_array().unwrap();
    assert_eq!(now.as_array().unwrap().len(), before.len());
    for (now, before) in now.as_array().unwrap().iter().zip(before) {
        for field in ["id", "title", "owner", "branch", "worktree"] {
            assert_eq!(now[field], before[field], "{field} of {before}");
        }
    }
    for epic in epics["epics"].as_array().unwrap() {
        let path = format!("/api/epics/{}", epic["id"]);
        // Docs are counted after the start.
        until("the epic's docs", async || {
            !get(fixture, &path).await["head"].is_null()
        })
        .await;
        let now = get(fixture, &path).await;
        for field in ["title", "state", "owner", "created_at"] {
            assert_eq!(now[field], epic[field]);
        }
    }
    let docs = get(fixture, "/api/epics/1").await["docs"].to_string();
    assert!(docs.contains("design.md"), "{docs}");
    let profiles = get(fixture, "/api/task-profiles").await;
    assert_eq!(profiles[0]["name"], "quick");
}

fn saved(fixture: &Fixture) -> [Value; 3] {
    JSON.map(|name| read(&fixture.state().join(name)))
}

#[tokio::test]
async fn a_server_takes_over_the_state_of_0_0_252() {
    let mut fixture = old_state();
    let state = fixture.state();
    let before = saved(&fixture);
    let bytes = JSON.map(|name| std::fs::read(state.join(name)).unwrap());
    // Twice: the import, and the database it made.
    for _ in 0..2 {
        fixture.start().await;
        expect_records(&fixture, &before).await;
        fixture.stop();
        for (name, bytes) in JSON.iter().zip(&bytes) {
            assert!(!state.join(name).exists());
            let kept = std::fs::read(state.join(format!("{name}.imported"))).unwrap();
            assert!(kept == *bytes, "{name}");
        }
        // Not in team mode, so it stays for when it is.
        assert!(state.join("state.users").exists());
    }
}

#[tokio::test]
async fn a_team_server_takes_over_the_state_of_0_0_252() {
    let mut fixture = old_state();
    team(&fixture);
    let users = fixture.state().join("state.users");
    let (before, store) = (saved(&fixture), read(&users));
    fixture.start().await;
    expect_records(&fixture, &before).await;
    assert!(!users.exists());
    let members = get(&fixture, "/api/team/members").await;
    let old = store["members"].as_array().unwrap();
    assert_eq!(members.as_array().unwrap().len(), old.len());
    for (now, old) in members.as_array().unwrap().iter().zip(old) {
        for field in ["id", "name", "email", "role", "disabled"] {
            assert_eq!(now[field], old[field], "{field}");
        }
    }
    let invites = get(&fixture, "/api/team/invites").await;
    assert_eq!(
        invites.as_array().unwrap().len(),
        store["invites"].as_array().unwrap().len()
    );
    fixture.stop();

    let db = rusqlite::Connection::open(fixture.state().join("oodi.db")).unwrap();
    let records = |table: &str| -> Vec<Value> {
        let sql = format!("SELECT record FROM {table} ORDER BY rowid");
        let mut rows = db.prepare(&sql).unwrap();
        let rows = rows.query_map([], |row| row.get::<_, String>(0)).unwrap();
        rows.map(|r| serde_json::from_str(&r.unwrap()).unwrap())
            .collect()
    };
    let ids =
        |records: &[Value]| -> Vec<Value> { records.iter().map(|r| r["id"].clone()).collect() };
    for (table, field) in [
        ("sign_in_methods", "sign_in"),
        ("member_sessions", "sessions"),
    ] {
        let old: Vec<Value> = old
            .iter()
            .flat_map(|m| m[field].as_array().unwrap().clone())
            .collect();
        assert!(!old.is_empty());
        assert_eq!(ids(&records(table)), ids(&old), "{table}");
    }
    let retired: String = db
        .query_row("SELECT handle FROM members WHERE id IS NULL", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(json!([retired]), store["retired_handles"]);
}

/// "Going back" in the docs: its SQL writes what 0.0.252 reads, with nothing
/// left to run by itself and no one let in who isn't now.
#[tokio::test]
async fn the_documented_way_back_holds_tasks_and_keeps_access_current() {
    let mut fixture = old_state();
    team(&fixture);
    let state = fixture.state();
    let old = read(&state.join("state.users"));
    fixture.start().await;
    fixture.stop();

    let docs =
        include_str!("../docs/src/content/docs/start/installation.mdx").replace("\r\n", "\n");
    let scripts: Vec<&str> = docs
        .split("<<'SQL'\n")
        .skip(1)
        .map(|rest| rest.split("\n   SQL\n").next().unwrap())
        .collect();
    let [records, members] = scripts[..] else {
        panic!("{} scripts", scripts.len())
    };
    let db = rusqlite::Connection::open(state.join("oodi.db")).unwrap();
    db.execute_batch(
        "UPDATE counters SET next_id = 40;
         UPDATE members SET record = json_set(record, '$.suspended', json('true'))
         WHERE handle IN ('ada', 'bob');",
    )
    .unwrap();
    for output in records.split(".output ").skip(1) {
        let (name, sql) = output.split_once('\n').unwrap();
        let before = read(&state.join(format!("{name}.imported")));
        // `readfile` is the `sqlite3` command's.
        let file = format!("readfile('{name}.imported')");
        assert!(sql.contains(&file), "{sql}");
        let now: String = db
            .query_row(&sql.replace(&file, "?1"), [before.to_string()], |r| {
                r.get(0)
            })
            .unwrap();
        let mut now: Value = serde_json::from_str(&now).unwrap();
        assert_eq!(now["next_id"], 40);
        now["next_id"] = before["next_id"].clone();
        if name == "tasks.json" {
            for task in now["tasks"].as_array_mut().unwrap() {
                let idle = ["draft", "done", "canceled"].contains(&task["phase"].as_str().unwrap());
                assert_eq!(task["attention"]["reason"] == "error", !idle, "{task}");
                task["attention"] = Value::Null;
            }
        }
        assert_eq!(now, before);
    }

    let users: String = db.query_row(members, [], |r| r.get(0)).unwrap();
    let users: Value = serde_json::from_str(&users).unwrap();
    assert_eq!(users["rp_id"], old["rp_id"]);
    assert_eq!(users["retired_handles"], old["retired_handles"]);
    assert_eq!(users["invites"], json!([]));
    let old = old["members"].as_array().unwrap();
    assert_eq!(users["members"].as_array().unwrap().len(), old.len());
    for (now, old) in users["members"].as_array().unwrap().iter().zip(old) {
        for field in ["id", "handle", "role", "sign_in"] {
            assert_eq!(now[field], old[field], "{field}");
        }
        // Suspended, or disabled before.
        assert_eq!(now["disabled"], true, "{now}");
        assert_eq!(now["sessions"], json!([]));
    }
}

/// An in-place upgrade to a release that can't read `oodi.db` would show an
/// empty server, so it's refused and the server goes on.
#[tokio::test]
async fn an_upgrade_never_goes_back_to_json() {
    let mut fixture = Fixture::new();
    fixture.start().await;
    let instance = async || get(&fixture, "/api/info").await["instance"].clone();
    let before = instance().await;
    let current = output({
        let mut command = fixture.command();
        command.arg("handoff-version");
        command
    });
    let current = String::from_utf8(current.stdout).unwrap();
    let handoff = current.split_whitespace().next().unwrap();
    let old = fixture.dir.join("oodi-old");
    // 0.0.252, one with another handoff format too, and one from before
    // `handoff-version`. A restart would hide the records just the same.
    for (script, name) in [
        (format!("echo '{handoff} 0.0.252'"), "oodi 0.0.252 is older"),
        ("echo '28 0.0.249'".into(), "oodi 0.0.249 is older"),
        (
            "echo \"error: unrecognized subcommand 'handoff-version'\" >&2; exit 2".into(),
            "oodi is older",
        ),
    ] {
        // Written by a child: see `agent_launch.rs`.
        let written = std::process::Command::new("/bin/sh")
            .args(["-c", "printf '%s' \"$2\" >\"$1\" && chmod 700 \"$1\"", "sh"])
            .args([old.as_os_str(), format!("#!/bin/sh\n{script}\n").as_ref()])
            .status();
        assert!(written.unwrap().success());
        let body = json!({ "executable": old });
        let refused = fixture
            .send("POST", "/api/server/upgrade", Some(body))
            .await
            .unwrap();
        // `oodi upgrade` exits with 3 for this status.
        assert_eq!(refused.status(), 423, "{script}");
        let error = refused.text().await.unwrap();
        assert!(error.contains(name), "{error}");
        assert!(!error.contains("restart"), "{error}");
        assert_eq!(instance().await, before);
    }
}

/// Servers up to 0.0.252 pass on only the first line, where `oodi upgrade`
/// looks for the reason, so a log that doesn't open can't come before it.
#[test]
fn a_damaged_file_is_the_first_thing_an_upgrade_reports() {
    let fixture = Fixture::new();
    let state = fixture.state();
    std::fs::write(state.join("log"), "not a directory").unwrap();
    std::fs::write(state.join("tasks.json"), "{").unwrap();
    let mut command = fixture.command();
    command.arg("handoff-version");
    let out = output(command);
    assert_eq!(out.status.code(), Some(4), "{out:?}");
    let error = String::from_utf8(out.stderr).unwrap();
    let first = error.lines().next().unwrap();
    assert!(
        first.starts_with("its saved state doesn't load: "),
        "{error}"
    );
    assert!(first.contains("tasks.json"), "{error}");
}
