use std::io::{Read, Write};

use axum::http::Request;
use tower::ServiceExt;

use super::*;
use crate::epics::Scratch;

fn gzip(data: &[u8]) -> Vec<u8> {
    let mut out = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    out.write_all(data).unwrap();
    out.finish().unwrap()
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn only_a_whole_archive_gets_its_name() {
    let dir = Scratch::new();
    let path = dir.path().join("backup.tar.gz");
    let whole = gzip(&[7; 5000]);
    for cut in [0, 5, whole.len() / 2, whole.len() - 1] {
        let mut out = cli::Out::create(Some(path.clone())).unwrap();
        out.write_all(&whole[..cut]).unwrap();
        assert!(out.finish().is_err(), "cut at {cut}");
        assert!(names(dir.path()).is_empty(), "cut at {cut}");
    }
    // Dropped, as when writing failed.
    drop(cli::Out::create(Some(path.clone())).unwrap());
    assert!(names(dir.path()).is_empty());

    let mut out = cli::Out::create(Some(path.clone())).unwrap();
    out.write_all(&whole).unwrap();
    assert!(!path.exists());
    assert_eq!(out.finish().unwrap(), Some(path.clone()));
    assert_eq!(names(dir.path()), ["backup.tar.gz"]);
    assert_eq!(std::fs::read(&path).unwrap(), whole);

    // Never over a file that came meanwhile.
    let mut out = cli::Out::create(Some(path.clone())).unwrap();
    out.write_all(&whole).unwrap();
    assert!(out.finish().unwrap_err().contains("exists already"));
    assert_eq!(names(dir.path()), ["backup.tar.gz"]);
}

#[test]
fn a_full_disk_fails_the_archive() {
    /// Takes so many bytes.
    struct Full(usize);
    impl Write for Full {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            let n = data.len().min(self.0);
            if n == 0 {
                return Err(std::io::ErrorKind::StorageFull.into());
            }
            self.0 -= n;
            Ok(n)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let dir = Scratch::new();
    let state_file = dir.path().join("state.json");
    std::fs::write(&state_file, "[]").unwrap();
    let source = Source {
        state_file,
        profile: None,
    };
    let mut whole = Vec::new();
    archive::write(capture::stopped(&source).unwrap(), &mut whole).unwrap();
    for room in [0, 1, whole.len() / 2, whole.len() - 1] {
        let captured = capture::stopped(&source).unwrap();
        assert!(archive::write(captured, Full(room)).is_err(), "{room}");
    }
    // The copies went too.
    assert_eq!(names(dir.path()), ["state.json"]);
}

#[test]
fn the_latest_backup_is_recorded() {
    let dir = Scratch::new();
    let state_file = dir.path().join("state.json");
    assert_eq!(last_of(&state_file), None);
    record(&state_file, 20).unwrap();
    record(&state_file, 10).unwrap();
    assert_eq!(last_of(&state_file), Some(20));
    record(&state_file, 30).unwrap();
    assert_eq!(last_of(&state_file), Some(30));
}

#[test]
fn only_old_copies_of_backups_are_abandoned() {
    let dir = Scratch::new();
    let old = std::time::SystemTime::now() - Duration::from_secs(3 * 24 * 60 * 60);
    let make = |name: String| {
        std::fs::create_dir(dir.path().join(&name)).unwrap();
        name
    };
    let left = make(format!("state.backup-{}", Uuid::new_v4()));
    let running = make(format!("state.backup-{}", Uuid::new_v4()));
    let profile = make("state.backup-work".into());
    for name in [&left, &profile] {
        let dir = std::fs::File::open(dir.path().join(name)).unwrap();
        dir.set_modified(old).unwrap();
    }
    capture::remove_abandoned(dir.path());
    let mut kept = vec![running, profile];
    kept.sort();
    assert_eq!(names(dir.path()), kept);
}

#[cfg(unix)]
#[test]
fn folders_are_copied_without_locks_pipes_or_following_links() {
    let dir = Scratch::new();
    let (from, to) = (dir.path().join("3"), dir.path().join("copy"));
    std::fs::create_dir_all(from.join(".git/objects/ab")).unwrap();
    std::fs::create_dir_all(from.join(".git/refs/heads")).unwrap();
    std::fs::write(from.join(".git/objects/ab/cd"), "object").unwrap();
    std::fs::write(from.join(".git/index.lock"), "").unwrap();
    std::fs::write(from.join("bun.lock"), "doc").unwrap();
    std::os::unix::fs::symlink("/etc/passwd", from.join("link")).unwrap();
    let pipe = std::ffi::CString::new(from.join("pipe").to_str().unwrap()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
    capture::copy_folder(&from, &to).unwrap();
    assert_eq!(names(&to), [".git", "bun.lock", "link"]);
    // Git needs its empty directories.
    assert_eq!(names(&to.join(".git")), ["objects", "refs"]);
    assert!(to.join(".git/refs/heads").is_dir());
    assert_eq!(
        std::fs::read(to.join(".git/objects/ab/cd")).unwrap(),
        b"object"
    );
    let link = std::fs::read_link(to.join("link")).unwrap();
    assert_eq!(link, Path::new("/etc/passwd"));
}

fn server() -> AppState {
    let (exit_tx, _) = mpsc::unbounded_channel();
    let (meta_tx, _) = mpsc::unbounded_channel();
    let manager = crate::session::manager::SessionManager::new(
        "/bin/sh".into(),
        crate::config::FileConfig::default(),
        exit_tx,
        meta_tx,
        8004,
        None,
    );
    std::sync::Arc::new(tokio::sync::RwLock::new(manager))
}

/// The epics in `captured`: those listed, and those with a folder.
fn epics_of(captured: &capture::Captured) -> (usize, usize) {
    let (_, json) = captured
        .files
        .iter()
        .find(|(name, _)| name == crate::epics::FILE_NAME)
        .unwrap();
    let saved: serde_json::Value = serde_json::from_slice(json).unwrap();
    let folders = captured.staging.path().join(crate::epics::DIR_NAME);
    (
        saved["epics"].as_array().unwrap().len(),
        names(&folders).len(),
    )
}

#[tokio::test]
async fn waits_for_commits_and_deletions_without_the_manager_lock() {
    let dir = Scratch::new();
    let state = server();
    let source = Source {
        state_file: dir.path().join("state.json"),
        profile: None,
    };
    let epics = state.read().await.epics.clone();
    epics.load(dir.path().join(crate::epics::FILE_NAME));
    let make = |id| crate::epics::new_epic(id, "Ship".into(), None);
    let (kept, deleted) = (epics.insert(make), epics.insert(make));
    for id in [kept, deleted] {
        crate::epics::folder::create(&epics.dir(id).unwrap(), "Ship", "")
            .await
            .unwrap();
    }
    let mut backup = std::pin::pin!(capture::running(&state, &source));
    let mut pending = async || {
        let wait = tokio::time::timeout(Duration::from_millis(300), &mut backup);
        assert!(wait.await.is_err());
        // The server goes on.
        drop(state.try_write().unwrap());
    };
    let git = epics.git.lock().await;
    pending().await;
    // Its folder goes before its record.
    epics.claim(deleted).unwrap();
    std::fs::remove_dir_all(epics.dir(deleted).unwrap()).unwrap();
    drop(git);
    let remove = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        epics.remove(deleted);
    };
    let (captured, ()) = tokio::join!(backup, remove);
    assert_eq!(epics_of(&captured.unwrap()), (1, 1));
}

/// Over the relay not even the owner may, whom their passkey makes an admin.
#[tokio::test]
async fn refused_over_the_relay_and_to_guests() {
    let state = server();
    let app = routes().with_state(state);
    let guest = app.clone().layer(Extension(Principal::Guest(None)));
    let app = app.layer(Extension(Principal::Admin));
    let relayed = crate::connect::app(app.clone());
    let saved = format!("/api/server/backup/{}/saved", Uuid::new_v4());
    for path in ["/api/server/backup", &saved] {
        let call = async |app: &Router| {
            let request = Request::post(path).body(Body::empty()).unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            let status = response.status();
            let body = axum::body::to_bytes(response.into_body(), 1024).await;
            (status, String::from_utf8(body.unwrap().to_vec()).unwrap())
        };
        let (status, body) = call(&relayed).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(body.contains("oodi connect"), "{body}");
        assert_eq!(call(&guest).await.0, StatusCode::FORBIDDEN);
        assert_ne!(call(&app).await.0, StatusCode::FORBIDDEN);
    }
}

#[test]
fn a_damaged_file_refuses_a_backup() {
    let dir = Scratch::new();
    std::fs::write(dir.path().join(crate::tasks::FILE_NAME), "{").unwrap();
    let source = Source {
        state_file: dir.path().join("state.json"),
        profile: None,
    };
    assert!(matches!(
        capture::stopped(&source),
        Err(capture::Error::Unreadable(_))
    ));
    // One set aside goes along, so what it may lack stays known.
    let kept = format!("{}.damaged-5", crate::tasks::FILE_NAME);
    std::fs::rename(
        dir.path().join(crate::tasks::FILE_NAME),
        dir.path().join(&kept),
    )
    .unwrap();
    let mut archive = Vec::new();
    archive::write(capture::stopped(&source).unwrap(), &mut archive).unwrap();
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(&archive[..]));
    let found = tar.entries().unwrap().any(|entry| {
        let mut entry = entry.unwrap();
        let path = entry.path().unwrap().to_string_lossy().into_owned();
        let mut text = String::new();
        entry.read_to_string(&mut text).unwrap();
        path == format!("state/{kept}") && text == "{"
    });
    assert!(found);
}
