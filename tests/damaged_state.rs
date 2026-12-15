//! Runs the server with damaged saved state, or state it can't save.
#![cfg(unix)]

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Value};

const TOKEN: &str = "test-token-for-damaged-state";
const FILES: [&str; 3] = ["tasks.json", "workspaces.json", "epics.json"];

struct Fixture {
    dir: PathBuf,
    port: u16,
    server: Option<Child>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("oodi-damaged-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("state/oodi/chats")).unwrap();
        std::fs::create_dir_all(dir.join("config/oodi")).unwrap();
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        Self {
            dir,
            port,
            server: None,
        }
    }

    fn state(&self) -> PathBuf {
        self.dir.join("state/oodi")
    }

    fn command(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_oodi"));
        command
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", &self.dir)
            .env("XDG_STATE_HOME", self.dir.join("state"))
            .env("XDG_CONFIG_HOME", self.dir.join("config"))
            .env("OODI_AUTH_TOKEN", TOKEN)
            .env("OODI_NO_UPDATE_CHECK", "1")
            .current_dir(&self.dir)
            .stdin(Stdio::null());
        command
    }

    fn serve(&self) -> Command {
        let mut command = self.command();
        command.args(["--no-browser", "--shell", "/bin/sh", "--port"]);
        command.arg(self.port.to_string());
        command
    }

    async fn start(&mut self) {
        let log = std::fs::File::create(self.dir.join("log")).unwrap();
        let child = self
            .serve()
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .unwrap();
        self.server = Some(child);
        until("the server to start", async || {
            self.request("GET", "/api/info", None).await.is_some()
        })
        .await;
    }

    fn stop(&mut self) {
        if let Some(mut server) = self.server.take() {
            unsafe { libc::kill(server.id() as libc::pid_t, libc::SIGTERM) };
            server.wait().unwrap();
        }
    }

    async fn request(&self, method: &str, path: &str, body: Option<Value>) -> Option<Value> {
        let url = format!("http://127.0.0.1:{}{path}", self.port);
        let mut request = reqwest::Client::new()
            .request(method.parse().unwrap(), url)
            .bearer_auth(TOKEN);
        if let Some(body) = body {
            request = request
                .header("content-type", "application/json")
                .body(body.to_string());
        }
        let response = request.send().await.ok()?.error_for_status().ok()?;
        let body = response.text().await.ok()?;
        Some(serde_json::from_str(&body).unwrap_or(Value::Null))
    }

    /// A chat's file last changed long ago.
    fn old_chat(&self) -> PathBuf {
        let name = format!("{}.jsonl", uuid::Uuid::new_v4());
        let path = self.state().join("chats").join(name);
        let file = std::fs::File::create(&path).unwrap();
        let old = SystemTime::now() - Duration::from_secs(60 * 24 * 60 * 60);
        file.set_modified(old).unwrap();
        path
    }
}

async fn until(what: &str, done: impl AsyncFn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while !done().await {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// `command`'s output, killed if it runs on.
fn output(mut command: Command) -> Output {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() > deadline {
            child.kill().unwrap();
            panic!("{command:?} kept running");
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    child.stdout.unwrap().read_to_end(&mut stdout).unwrap();
    child.stderr.unwrap().read_to_end(&mut stderr).unwrap();
    Output {
        status,
        stdout,
        stderr,
    }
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
    let chat = fixture.old_chat();
    fixture.start().await;
    until("the old chat to go", async || !chat.exists()).await;
    fixture.stop();

    let chat = fixture.old_chat();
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

    let chat = fixture.old_chat();
    let chat_id = chat.file_stem().unwrap().to_str().unwrap().to_owned();
    let path = fixture.state().join("tasks.json");
    let mut saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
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
    std::fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(disk.join("tasks.json"), &path).unwrap();

    let url = format!("/api/tasks/{id}");
    fixture.start().await;
    assert!(fixture.request("GET", &url, None).await.is_none());
    // Unreferenced as far as oodi knows, but kept, like the file.
    let other = fixture.old_chat();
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
        reqwest::Client::new()
            .post(format!("http://127.0.0.1:{}/api/tasks", fixture.port))
            .bearer_auth(TOKEN)
            .header("content-type", "application/json")
            .body(task.to_string())
            .send()
            .await
            .unwrap()
    };
    assert!(create("First").await.status().is_success());
    assert_ne!(saving().await["status"], "error");

    // Its temporary file can't be created, not even by root.
    let path = fixture.state().join("tasks.json");
    let blocker = fixture.state().join("tasks.json.tmp");
    let saved = std::fs::read(&path).unwrap();
    std::fs::create_dir(&blocker).unwrap();
    let refused = create("Second").await;
    assert_eq!(refused.status(), 500);
    let error = refused.text().await.unwrap();
    assert!(error.contains("couldn't save its tasks"), "{error}");
    let tasks = fixture.request("GET", "/api/tasks", None).await.unwrap();
    assert_eq!(tasks.as_array().unwrap().len(), 1, "{tasks}");
    assert_eq!(std::fs::read(&path).unwrap(), saved);
    let check = saving().await;
    assert_eq!(check["status"], "error", "{check}");
    assert!(
        check["note"].as_str().unwrap().contains("tasks.json"),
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

    std::fs::remove_dir(&blocker).unwrap();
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
    let child = command
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    fixture.server = Some(child);
    until("the server to start", async || {
        fixture.request("GET", "/api/info", None).await.is_some()
    })
    .await;
    let task = json!({
        "title": "T", "body": "", "repo": fixture.dir, "draft": true,
        "implementer": { "cli": "claude", "model": null, "effort": null },
    });
    for (path, body) in [
        ("/api/tasks", task),
        ("/api/workspaces", json!({ "repo": fixture.dir })),
    ] {
        let reply = reqwest::Client::new()
            .post(format!("http://127.0.0.1:{}{path}", fixture.port))
            .bearer_auth(TOKEN)
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .unwrap();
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

    for name in FILES {
        let path = fixture.state().join(name);
        let good = std::fs::read(&path).ok();
        std::fs::write(&path, "{ damaged").unwrap();
        let mut upgrade = fixture.command();
        upgrade.arg("upgrade");
        let output = tokio::task::spawn_blocking(move || output(upgrade))
            .await
            .unwrap();
        let error = String::from_utf8_lossy(&output.stderr);
        // The server keeps running unchanged.
        assert_eq!(output.status.code(), Some(3), "{error}");
        assert!(error.contains(&path.display().to_string()), "{error}");
        assert_eq!(std::fs::read(&path).unwrap(), b"{ damaged");
        match good {
            Some(good) => std::fs::write(&path, good).unwrap(),
            None => std::fs::remove_file(&path).unwrap(),
        }
    }
    assert_eq!(instance().await, before);
    assert_eq!(say(&fixture.dir.join("again")).await, shell);
}
