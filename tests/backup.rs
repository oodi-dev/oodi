//! `oodi backup` against a real server and its stopped state.
#![cfg(unix)]

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use common::{until, Fixture};
use serde_json::{json, Value};

/// What an archive holds, by path.
struct Archive {
    files: BTreeMap<String, Vec<u8>>,
    dirs: BTreeSet<String>,
    manifest: Value,
}

impl Archive {
    /// Reads and checks an archive: complete, private, and as its manifest
    /// says.
    fn read(bytes: &[u8]) -> Self {
        let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
        let (mut files, mut dirs) = (BTreeMap::new(), BTreeSet::new());
        let mut last = String::new();
        for entry in tar.entries().unwrap() {
            let mut entry = entry.unwrap();
            let path = entry.path().unwrap().to_str().unwrap().to_owned();
            assert_eq!(entry.header().mode().unwrap() & 0o077, 0, "{path}");
            if entry.header().entry_type().is_dir() {
                dirs.insert(path.trim_end_matches('/').to_owned());
                continue;
            }
            let mut contents = Vec::new();
            entry.read_to_end(&mut contents).unwrap();
            files.insert(path.clone(), contents);
            last = path;
        }
        assert_eq!(last, "manifest.json");
        let manifest = files.remove("manifest.json").unwrap();
        let manifest: Value = serde_json::from_slice(&manifest).unwrap();
        let listed = manifest["files"].as_array().unwrap();
        assert_eq!(listed.len(), files.len());
        for entry in listed {
            let contents = &files[entry["path"].as_str().unwrap()];
            assert_eq!(entry["size"], contents.len(), "{entry}");
            let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, contents);
            let digest: String = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
            assert_eq!(entry["sha256"], digest, "{entry}");
        }
        Self {
            files,
            dirs,
            manifest,
        }
    }

    fn json(&self, name: &str) -> Value {
        serde_json::from_slice(&self.files[&format!("state/{name}")]).unwrap()
    }

    /// Unpacks it into `dir`.
    fn unpack(bytes: &[u8], dir: &Path) {
        tar::Archive::new(flate2::read::GzDecoder::new(bytes))
            .unpack(dir)
            .unwrap();
    }
}

async fn run(mut command: Command) -> Output {
    let run = tokio::task::spawn_blocking(move || command.output().unwrap());
    tokio::time::timeout(Duration::from_secs(120), run)
        .await
        .expect("the command finishes")
        .unwrap()
}

fn backup(fixture: &Fixture, to: &str) -> Command {
    let mut command = fixture.command();
    command.args(["backup", to]);
    command
}

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "{args:?}: {output:?}");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// The names in `dir` that a backup may leave behind.
fn leftovers(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains("partial") || name.starts_with("state.backup-"))
        .collect()
}

async fn health(fixture: &Fixture) -> Value {
    let report = fixture.request("GET", "/api/health", None).await.unwrap();
    let checks = report["groups"][0]["checks"].as_array().unwrap().clone();
    checks.into_iter().find(|c| c["name"] == "Backup").unwrap()
}

async fn create_epic(fixture: &Fixture, title: &str) -> Option<u64> {
    let epic = json!({ "title": title, "body": "Why." });
    let epic = fixture.request("POST", "/api/epics", Some(epic)).await?;
    epic["id"].as_u64()
}

async fn create_task(fixture: &Fixture, title: &str, epic: Option<u64>) -> Option<u64> {
    let agent = json!({ "cli": "claude", "model": null, "effort": null });
    let task = json!({
        "title": title, "body": "", "repo": fixture.dir, "implementer": agent, "draft": true,
        "epic": epic,
    });
    let task = fixture.request("POST", "/api/tasks", Some(task)).await?;
    task["id"].as_u64()
}

fn epic_ids(dir: &Path) -> BTreeSet<u64> {
    let db = rusqlite::Connection::open(dir.join("state/oodi.db")).unwrap();
    let mut stmt = db.prepare("SELECT id FROM epics").unwrap();
    stmt.query_map([], |r| r.get::<_, i64>(0).map(|id| id as u64))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn tasks(dir: &Path) -> Vec<Value> {
    let db = rusqlite::Connection::open(dir.join("state/oodi.db")).unwrap();
    let mut stmt = db.prepare("SELECT record FROM tasks").unwrap();
    stmt.query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .map(|r| serde_json::from_str(&r.unwrap()).unwrap())
        .collect()
}

#[tokio::test]
async fn backs_up_a_running_and_a_stopped_server() {
    let mut fixture = Fixture::new();
    let state = fixture.state();
    let chat = format!("chats/{}.jsonl", uuid::Uuid::new_v4());
    std::fs::write(state.join(&chat), "{\"a chat\":1}\n").unwrap();
    for (name, text) in [
        ("state.passkeys", "keys"),
        ("state.session-key", "key"),
        // Not a backup's: this machine's, and another profile's.
        ("state.tailscale", "route"),
    ] {
        std::fs::write(state.join(name), text).unwrap();
    }
    let users = state.join("state.users");
    std::fs::write(&users, r#"{"rp_id":"localhost"}"#).unwrap();
    std::fs::set_permissions(&users, std::fs::Permissions::from_mode(0o600)).unwrap();
    for dir in ["log", "browser", "dev"] {
        std::fs::create_dir_all(state.join(dir)).unwrap();
        std::fs::write(state.join(dir).join("state.json"), "[]").unwrap();
    }
    // A profile that only looks like a backup's copies, long unchanged.
    let lookalike = state.join(format!("state.backup-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&lookalike).unwrap();
    std::fs::write(lookalike.join("state.json"), "[]").unwrap();
    let old = std::time::SystemTime::now() - Duration::from_secs(30 * 24 * 60 * 60);
    let dir = std::fs::File::open(&lookalike).unwrap();
    dir.set_modified(old).unwrap();
    fixture.start().await;
    let session = json!({ "name": "kept" });
    fixture
        .request("POST", "/api/sessions", Some(session))
        .await
        .unwrap();
    let epic = create_epic(&fixture, "Ship").await.unwrap();
    let task = create_task(&fixture, "Draft", Some(epic)).await.unwrap();
    assert_eq!(health(&fixture).await["status"], "missing");

    let path = fixture.dir.join("running.tar.gz");
    let made = run(backup(&fixture, path.to_str().unwrap())).await;
    assert!(made.status.success(), "{made:?}");
    let printed = String::from_utf8(made.stdout).unwrap();
    assert_eq!(printed.trim(), path.to_str().unwrap());
    let mode = std::fs::metadata(&path).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
    assert_eq!(health(&fixture).await["status"], "ok");
    // Not over a file that's there.
    let again = run(backup(&fixture, path.to_str().unwrap())).await;
    assert_eq!(again.status.code(), Some(1));

    let unpacked = fixture.dir.clone();
    let check = |bytes: &[u8], name: &str| {
        let archive = Archive::read(bytes);
        assert_eq!(archive.manifest["format"], 4);
        assert_eq!(archive.manifest["oodi"], env!("CARGO_PKG_VERSION"));
        assert!(archive.manifest["profile"].is_null());
        let top: BTreeSet<_> = archive
            .files
            .keys()
            .chain(&archive.dirs)
            .filter_map(|path| path.strip_prefix("state/")?.split('/').next())
            .collect();

        let expected = [
            "chats",
            "epics",
            "oodi.db",
            "state.guest-token",
            "state.json",
            "state.passkeys",
            "state.session-key",
            "state.users",
        ];
        assert_eq!(top, BTreeSet::from(expected));
        assert!(archive.json("state.json").to_string().contains("kept"));

        assert_eq!(archive.files[&format!("state/{chat}")], b"{\"a chat\":1}\n");
        assert_eq!(
            archive.files["state/state.users"],
            std::fs::read(&users).unwrap()
        );
        // The epic's history works where it's unpacked.
        let dir = unpacked.join(name);
        Archive::unpack(bytes, &dir);
        assert_eq!(epic_ids(&dir), [epic].into());
        assert_eq!(
            tasks(&dir)
                .iter()
                .map(|t| t["id"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            [task]
        );
        let docs = dir.join(format!("state/epics/{epic}"));
        git(&docs, &["fsck", "--strict"]);
        assert_eq!(git(&docs, &["log", "--format=%s"]), "Create the epic");
        assert_eq!(git(&docs, &["status", "--porcelain"]), "");
    };
    check(&std::fs::read(&path).unwrap(), "from-running");

    fixture.stop();
    let recorded = state.join("state.last-backup");
    std::fs::remove_file(&recorded).unwrap();
    let piped = run(backup(&fixture, "-")).await;
    assert!(piped.status.success(), "{piped:?}");
    check(&piped.stdout, "from-stopped");
    assert!(recorded.exists());

    // Into a directory, under a name with the time.
    let dir = fixture.dir.join("daily");
    std::fs::create_dir(&dir).unwrap();
    let made = run(backup(&fixture, dir.to_str().unwrap())).await;
    let path = PathBuf::from(String::from_utf8(made.stdout).unwrap().trim());
    assert_eq!(path.parent(), Some(dir.as_path()));
    check(&std::fs::read(&path).unwrap(), "from-directory");

    let name = lookalike.file_name().unwrap().to_str().unwrap();
    assert_eq!(leftovers(&state), [name]);
    assert!(lookalike.join("state.json").exists());
    assert!(leftovers(&fixture.dir).is_empty());
    // The profile is free again.
    fixture.start().await;
    assert_eq!(health(&fixture).await["status"], "ok");
}

/// Epics and their tasks are made and closed while backups are: each archive
/// names only epics it has, with their folders whole.
#[tokio::test]
async fn records_agree_while_tasks_change() {
    let mut fixture = Fixture::new();
    fixture.start().await;
    let fixture = &fixture;
    let done = AtomicBool::new(false);
    let changed = async {
        let mut rounds = 0;
        while !done.load(Ordering::Relaxed) {
            rounds += 1;
            let epic = create_epic(fixture, &format!("Epic {rounds}"))
                .await
                .unwrap();
            for n in 0..3 {
                create_task(fixture, &format!("Task {n}"), Some(epic))
                    .await
                    .unwrap();
            }
            if rounds % 2 == 0 {
                let action = format!("/api/epics/{epic}/action");
                let close = json!({ "type": "close", "cancel_tasks": true });
                fixture.request("POST", &action, Some(close)).await.unwrap();
            }
        }
        rounds
    };
    let backups = async {
        let mut seen = BTreeSet::new();
        for n in 0..12 {
            let made = run(backup(fixture, "-")).await;
            assert!(made.status.success(), "{made:?}");
            Archive::read(&made.stdout);
            let dir = fixture.dir.join(format!("unpacked-{n}"));
            Archive::unpack(&made.stdout, &dir);
            let epics = epic_ids(&dir);
            for task in tasks(&dir) {
                let epic = task["epic"].as_u64();
                assert!(epic.is_none_or(|epic| epics.contains(&epic)), "{task}");
            }
            for epic in &epics {
                let docs = dir.join(format!("state/epics/{epic}"));
                git(&docs, &["fsck", "--strict"]);
                assert_eq!(git(&docs, &["status", "--porcelain"]), "");
            }
            std::fs::remove_dir_all(dir).unwrap();
            seen.extend(epics);
        }
        done.store(true, Ordering::Relaxed);
        seen
    };
    let (rounds, seen) = tokio::join!(changed, backups);
    assert!(rounds > 1 && !seen.is_empty(), "{rounds} rounds, {seen:?}");
    assert!(leftovers(&fixture.state()).is_empty());
}

/// Writing fails partway, as when the disk fills up: here at the size limit
/// of the shell that runs it.
#[tokio::test]
async fn a_full_disk_leaves_no_archive() {
    let mut fixture = Fixture::new();
    // The SQLite snapshot and each chat must fit while staging. Only the
    // archive should exceed the limit (256 or 512 KiB depending on the shell).
    let mut noise = vec![0; 64 * 1024];
    for _ in 0..10 {
        aws_lc_rs::rand::fill(&mut noise).unwrap();
        let chat = format!("chats/{}.jsonl", uuid::Uuid::new_v4());
        std::fs::write(fixture.state().join(chat), &noise).unwrap();
    }
    let path = fixture.dir.join("backup.tar.gz");
    let limited = |fixture: &Fixture| {
        let plain = backup(fixture, path.to_str().unwrap());
        let mut command = fixture.command();
        // Same environment, through a shell. Blocks of 512 or 1024 bytes.
        let mut shell = Command::new("/bin/sh");
        shell.env_clear().current_dir(&fixture.dir);
        for (key, value) in command.get_envs() {
            shell.env(key, value.unwrap());
        }
        command.arg("version");
        shell
            .args(["-c", "trap '' XFSZ; ulimit -f 512; exec \"$@\"", "sh"])
            .arg(plain.get_program())
            .args(plain.get_args());
        shell
    };
    fixture.start().await;
    for running in [true, false] {
        if !running {
            fixture.stop();
        }
        let failed = run(limited(&fixture)).await;
        let error = String::from_utf8_lossy(&failed.stderr);
        assert_eq!(failed.status.code(), Some(1), "{error}");
        assert!(error.contains("can't write"), "{error}");
        assert!(!path.exists());
        assert!(leftovers(&fixture.dir).is_empty());
        // The server notices the client went.
        until("the copies to go", async || {
            leftovers(&fixture.state()).is_empty()
        })
        .await;
        assert!(!fixture.state().join("state.last-backup").exists());
    }
    let made = run(backup(&fixture, path.to_str().unwrap())).await;
    assert!(made.status.success(), "{made:?}");
}

/// Interrupted while it copies: nothing it made is left.
#[tokio::test]
async fn an_interrupted_backup_cleans_up() {
    let fixture = Fixture::new();
    let state = fixture.state();
    let docs = state.join("epics/1");
    std::fs::create_dir_all(&docs).unwrap();
    for n in 0..10_000 {
        std::fs::write(docs.join(n.to_string()), "x").unwrap();
    }
    let path = fixture.dir.join("backup.tar.gz");
    let mut command = backup(&fixture, path.to_str().unwrap());
    let mut child = command.stderr(std::process::Stdio::null()).spawn().unwrap();
    until("copying to start", async || {
        let copies = leftovers(&state).pop();
        copies.is_some_and(|name| state.join(name).join("state/epics/1").exists())
    })
    .await;
    let killed = Command::new("kill").arg(child.id().to_string()).status();
    assert!(killed.unwrap().success());
    let ended = tokio::task::spawn_blocking(move || child.wait().unwrap());
    let status = tokio::time::timeout(Duration::from_secs(60), ended)
        .await
        .expect("the command ends")
        .unwrap();
    assert_eq!(status.code(), Some(130));
    assert!(!path.exists());
    assert!(leftovers(&fixture.dir).is_empty());
    assert!(leftovers(&state).is_empty());
}
