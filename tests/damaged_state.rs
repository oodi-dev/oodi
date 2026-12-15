//! Runs the server with damaged saved state, or state it can't save.
#![cfg(unix)]

mod common;

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use common::{output, until, Fixture};
use serde_json::{json, Value};

const FILES: [&str; 3] = ["tasks.json", "workspaces.json", "epics.json"];

/// A chat's file last changed long ago.
fn old_chat(fixture: &Fixture) -> PathBuf {
    let name = format!("{}.jsonl", uuid::Uuid::new_v4());
    let path = fixture.state().join("chats").join(name);
    let file = std::fs::File::create(&path).unwrap();
    let old = SystemTime::now() - Duration::from_secs(60 * 24 * 60 * 60);
    file.set_modified(old).unwrap();
    path
}

fn kept(dir: &Path, name: &str) -> Vec<PathBuf> {
    std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            let file = path.file_name().unwrap().to_string_lossy();
            file.starts_with(&format!("{name}.damaged-"))
        })
        .collect()
}

#[test]
fn team_mode_refuses_to_start() {
    for name in FILES {
        let fixture = Fixture::new();
        std::fs::write(
            fixture.dir.join("config/oodi/config.toml"),
            "[team]\nurl = \"http://localhost:5173\"\n",
        )
        .unwrap();
        let path = fixture.state().join(name);
        std::fs::write(&path, "{\"next_id\": 3, ").unwrap();
        let output = output(fixture.serve());
        let error = String::from_utf8_lossy(&output.stderr);
        assert_eq!(output.status.code(), Some(2), "{error}");
        assert!(error.contains(&path.display().to_string()), "{error}");
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"next_id\": 3, ");
        assert!(kept(&fixture.state(), name).is_empty());
    }
}

#[tokio::test]
async fn a_personal_server_starts_and_keeps_old_chats() {
    let mut fixture = Fixture::new();
    // Pruned while the tasks, none here, are known.
    let chat = old_chat(&fixture);
    fixture.start().await;
    until("the old chat to go", async || !chat.exists()).await;
    fixture.stop();
    let mut fixture = Fixture::new();
    let chat = old_chat(&fixture);
    let path = fixture.state().join("tasks.json");
    std::fs::write(&path, "{\"next_id\": 3, \"tasks\": [").unwrap();
    // Also once the damage is only in the file set aside.
    for _ in 0..2 {
        fixture.start().await;
        let kept = kept(&fixture.state(), "tasks.json");
        assert_eq!(kept.len(), 1);
        assert_eq!(
            std::fs::read(&kept[0]).unwrap(),
            b"{\"next_id\": 3, \"tasks\": ["
        );
        fixture.stop();
        assert!(chat.exists());
    }
}

/// The chat of a step in a tasks file on a disk that's gone for now, which
/// not even root can read.
#[tokio::test]
async fn a_steps_old_chat_survives_unreadable_tasks() {
    let mut fixture = Fixture::new();
    fixture.start().await;
    let agent = json!({ "cli": "claude", "model": null, "effort": null });
    let task = json!({
        "title": "T", "body": "", "repo": fixture.dir, "implementer": agent, "draft": true,
    });
    let task = fixture
        .request("POST", "/api/tasks", Some(task))
        .await
        .unwrap();
    let id = task["id"].as_u64().unwrap();
    fixture.stop();

    let chat = old_chat(&fixture);
    let chat_id = chat.file_stem().unwrap().to_str().unwrap().to_owned();
    let path = fixture.state().join("tasks.json");
    let db = rusqlite::Connection::open(fixture.state().join("oodi.db")).unwrap();
    let row: String = db
        .query_row("SELECT record FROM tasks", [], |r| r.get(0))
        .unwrap();
    drop(db);
    let mut saved = json!({"next_id":id+1,"tasks":[serde_json::from_str::<Value>(&row).unwrap()]});
    saved["tasks"][0]["phase"] = json!("canceled");
    saved["tasks"][0]["steps"] = json!([{
        "kind": "implement", "stage": null, "agent": agent, "pane_id": null,
        "launched": true, "started_at": 1, "ended_at": 2, "report": null,
        "reported_at": null, "head": null,
        "chat": { "id": chat_id, "agent": "claude" },
    }]);
    let saved = serde_json::to_vec(&saved).unwrap();
    let (disk, gone) = (fixture.dir.join("disk"), fixture.dir.join("gone"));
    std::fs::create_dir(&gone).unwrap();
    std::fs::write(gone.join("tasks.json"), &saved).unwrap();
    std::fs::remove_file(fixture.state().join("oodi.db")).unwrap();
    std::os::unix::fs::symlink(disk.join("tasks.json"), &path).unwrap();

    let url = format!("/api/tasks/{id}");
    fixture.start().await;
    assert!(fixture.request("GET", &url, None).await.is_none());
    // Unreferenced as far as oodi knows, but kept, like the file.
    let other = old_chat(&fixture);
    fixture.stop();
    assert!(chat.exists() && other.exists());
    assert!(std::fs::symlink_metadata(&path).unwrap().is_symlink());
    assert_eq!(std::fs::read(gone.join("tasks.json")).unwrap(), saved);

    std::fs::rename(&gone, &disk).unwrap();
    fixture.start().await;
    let task = fixture.request("GET", &url, None).await.unwrap();
    assert_eq!(task["steps"][0]["chat"]["id"], chat_id, "{task}");
    // Pruning is back, sparing the step's.
    until("the unreferenced chat to go", async || !other.exists()).await;
    assert!(chat.exists());
}

#[tokio::test]
async fn failed_saves_are_reported_until_they_work() {
    let mut fixture = Fixture::new();
    fixture.start().await;
    let saving = async || {
        let health = fixture.request("GET", "/api/health", None).await.unwrap();
        let checks = health["groups"][0]["checks"].as_array().unwrap().clone();
        checks.into_iter().find(|c| c["name"] == "Saving").unwrap()
    };
    let create = async |title: &str| {
        let task = json!({
            "title": title, "body": "", "repo": fixture.dir, "draft": true,
            "implementer": { "cli": "claude", "model": null, "effort": null },
        });
        let reply = fixture.send("POST", "/api/tasks", Some(task)).await;
        reply.unwrap()
    };
    assert!(create("First").await.status().is_success());
    assert_ne!(saving().await["status"], "error");

    let blocker = rusqlite::Connection::open(fixture.state().join("oodi.db")).unwrap();
    blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
    let refused = create("Second").await;
    assert_eq!(refused.status(), 500);
    let error = refused.text().await.unwrap();
    assert!(error.contains("couldn't save its tasks"), "{error}");
    let tasks = fixture.request("GET", "/api/tasks", None).await.unwrap();
    assert_eq!(tasks.as_array().unwrap().len(), 1, "{tasks}");
    assert_eq!(
        blocker
            .query_row("SELECT count(*) FROM tasks", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    let check = saving().await;
    assert_eq!(check["status"], "error", "{check}");
    assert!(
        check["note"].as_str().unwrap().contains("oodi.db"),
        "{check}"
    );
    // An upgrade would lose what isn't saved.
    let mut upgrade = fixture.command();
    upgrade.arg("upgrade");
    let output = tokio::task::spawn_blocking(move || output(upgrade))
        .await
        .unwrap();
    let error = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(3), "{error}");
    assert!(error.contains("couldn't save its tasks"), "{error}");

    drop(blocker);
    until("saving to work again", async || {
        saving().await["status"] != "error"
    })
    .await;
    assert!(create("Second").await.status().is_success());
}

#[tokio::test]
async fn nothing_is_accepted_without_a_state_directory() {
    let mut fixture = Fixture::new();
    let mut command = fixture.serve();
    command.env_remove("HOME").env_remove("XDG_STATE_HOME");
    fixture.start_as(command).await;
    let task = json!({
        "title": "T", "body": "", "repo": fixture.dir, "draft": true,
        "implementer": { "cli": "claude", "model": null, "effort": null },
    });
    for (path, body) in [
        ("/api/tasks", task),
        ("/api/workspaces", json!({ "repo": fixture.dir })),
    ] {
        let reply = fixture.send("POST", path, Some(body)).await.unwrap();
        assert_eq!(reply.status(), 500, "{path}");
        let error = reply.text().await.unwrap();
        assert!(error.contains("no state directory"), "{error}");
        let list = fixture.request("GET", path, None).await.unwrap();
        assert_eq!(list.as_array().unwrap().len(), 0, "{list}");
    }
}

#[tokio::test]
async fn a_refused_upgrade_keeps_its_shells() {
    let mut fixture = Fixture::new();
    fixture.start().await;
    let session = fixture
        .request("POST", "/api/sessions", Some(json!({ "name": "kept" })))
        .await
        .unwrap();
    let session = format!("/api/sessions/{}", session["id"].as_str().unwrap());
    let pane = fixture.request("GET", &session, None).await.unwrap()["windows"][0]["panes"][0]
        ["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let pid = fixture.dir.join("pid");
    let say = async |file: &Path| {
        let text = format!("echo $$ > '{}'\r", file.display());
        fixture
            .request(
                "POST",
                &format!("/api/panes/{pane}/input"),
                Some(json!({ "text": text })),
            )
            .await
            .unwrap();
        until("the shell to answer", async || {
            std::fs::read_to_string(file).is_ok_and(|text| text.ends_with('\n'))
        })
        .await;
        std::fs::read_to_string(file).unwrap()
    };
    let shell = say(&pid).await;
    let instance =
        async || fixture.request("GET", "/api/info", None).await.unwrap()["instance"].clone();
    let before = instance().await;

    {
        let path = fixture.state().join("oodi.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        let version: i64 = db
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        db.execute_batch("PRAGMA user_version=999").unwrap();
        let mut upgrade = fixture.command();
        upgrade.arg("upgrade");
        let output = tokio::task::spawn_blocking(move || output(upgrade))
            .await
            .unwrap();
        let error = String::from_utf8_lossy(&output.stderr);
        // The server keeps running unchanged.
        assert_eq!(output.status.code(), Some(3), "{error}");
        assert!(error.contains(&path.display().to_string()), "{error}");
        assert!(error.contains("newer"), "{error}");
        db.pragma_update(None, "user_version", version).unwrap();
    }
    assert_eq!(instance().await, before);
    assert_eq!(say(&fixture.dir.join("again")).await, shell);
}

#[test]
fn damaged_database_refuses_both_modes_without_falling_back_to_json() {
    for team in [false, true] {
        let fixture = Fixture::new();
        if team {
            std::fs::write(
                fixture.dir.join("config/oodi/config.toml"),
                "[team]\nurl = \"http://localhost:5173\"\n",
            )
            .unwrap();
        }
        let path = fixture.state().join("oodi.db");
        std::fs::write(&path, b"damaged database").unwrap();
        std::fs::write(
            fixture.state().join("epics.json"),
            br#"{"next_id":1,"epics":[]}"#,
        )
        .unwrap();
        let out = output(fixture.serve());
        let error = String::from_utf8_lossy(&out.stderr);
        assert_eq!(out.status.code(), Some(2), "{error}");
        assert!(error.contains("oodi.db"), "{error}");
        assert_eq!(std::fs::read(path).unwrap(), b"damaged database");
    }
}

#[tokio::test]
async fn upgrade_preserves_epics_and_reopens_for_writes() {
    let mut fixture = Fixture::new();
    fixture.start().await;
    let post = async |title: &str| {
        fixture
            .request(
                "POST",
                "/api/epics",
                Some(json!({"title":title,"body":"Why."})),
            )
            .await
            .unwrap()["id"]
            .clone()
    };
    assert_eq!(post("First").await, 1);
    let mut command = fixture.command();
    command.arg("upgrade");
    let out = tokio::task::spawn_blocking(move || output(command))
        .await
        .unwrap();
    assert!(out.status.success(), "{out:?}");
    assert_eq!(post("Second").await, 2);
    fixture.stop();
    let db = rusqlite::Connection::open(fixture.state().join("oodi.db")).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM epics", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn upgrade_checks_deferred_members_only_for_team_mode() {
    let fixture = Fixture::new();
    let users = fixture.state().join("state.users");
    std::fs::write(&users, "{").unwrap();
    let check = || {
        let mut command = fixture.command();
        command.arg("handoff-version");
        output(command)
    };
    assert!(check().status.success());
    std::fs::write(
        fixture.dir.join("config/oodi/config.toml"),
        "[team]\nurl = \"http://localhost:5173\"\n",
    )
    .unwrap();
    let refusal = check();
    assert_eq!(refusal.status.code(), Some(4));
    assert!(String::from_utf8_lossy(&refusal.stderr).contains("state.users"));
    assert!(users.exists());
}

#[test]
fn upgrade_tests_a_real_import_without_publishing_it() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let dir = fixture.state();
    let json = br#"{"next_id":1,"epics":[]}"#;
    std::fs::write(dir.join("epics.json"), json).unwrap();
    let check = || {
        let mut command = fixture.command();
        command.arg("handoff-version");
        output(command)
    };
    let mode = dir.metadata().unwrap().permissions();
    if unsafe { libc::geteuid() } != 0 {
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
        let refused = check();
        std::fs::set_permissions(&dir, mode).unwrap();
        assert_eq!(refused.status.code(), Some(4), "{refused:?}");
        assert!(String::from_utf8_lossy(&refused.stderr).contains("oodi.db"));
    }
    let accepted = check();
    assert!(accepted.status.success(), "{accepted:?}");
    assert_eq!(std::fs::read(dir.join("epics.json")).unwrap(), json);
    assert!(!std::fs::read_dir(dir)
        .unwrap()
        .flatten()
        .any(|e| e.file_name().to_string_lossy().starts_with("oodi.db")));
}

#[tokio::test]
async fn failed_first_import_keeps_personal_epics_readable_until_restart() {
    let mut fixture = Fixture::new();
    let dir = fixture.state();
    let path = dir.join("epics.json");
    let mut saved = json!({"next_id":u64::MAX, "epics":[{"id":3,"title":"Keep","created_at":1,"state":"open"}]});
    let original = serde_json::to_vec(&saved).unwrap();
    std::fs::write(&path, &original).unwrap();
    let mut check = fixture.command();
    check.arg("handoff-version");
    assert_eq!(output(check).status.code(), Some(4));

    fixture.start().await;
    let status = fixture
        .request("GET", "/api/server/automation", None)
        .await
        .unwrap();
    assert!(status["blocked"].as_str().unwrap().contains("restart"));
    let resume = fixture
        .send("POST", "/api/server/automation/resume", None)
        .await
        .unwrap();
    assert_eq!(resume.status(), 500);
    let epic = fixture.request("GET", "/api/epics/3", None).await.unwrap();
    assert_eq!(epic["title"], "Keep");
    let health = fixture.request("GET", "/api/health", None).await.unwrap();
    let saving = health["groups"][0]["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "Saving")
        .unwrap();
    assert_eq!(saving["status"], "error");
    assert!(saving.to_string().contains("oodi.db"), "{saving}");
    let post = json!({"title":"New","body":"Why."});
    let refused = fixture
        .send("POST", "/api/epics", Some(post.clone()))
        .await
        .unwrap();
    assert_eq!(refused.status(), 500);
    fixture.stop();
    assert_eq!(std::fs::read(&path).unwrap(), original);
    assert!(!dir.join("oodi.db").exists());

    saved["next_id"] = json!(4);
    std::fs::write(&path, serde_json::to_vec(&saved).unwrap()).unwrap();
    fixture.start().await;
    let next = fixture
        .request("POST", "/api/epics", Some(post))
        .await
        .unwrap();
    assert_eq!(next["id"], 4);
    assert!(dir.join("epics.json.imported").exists());
    assert!(dir.join("oodi.db").exists());
}

#[test]
fn newer_schema_calls_for_a_newer_binary() {
    let fixture = Fixture::new();
    let path = fixture.state().join("oodi.db");
    rusqlite::Connection::open(path)
        .unwrap()
        .execute_batch("PRAGMA user_version=999")
        .unwrap();
    let out = output(fixture.serve());
    let error = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(2), "{error}");
    assert!(error.contains("newer oodi"), "{error}");
    assert!(!error.contains("restore a backup"), "{error}");
}
