use std::collections::HashMap;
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

fn source(dir: &Scratch) -> Source {
    Source {
        state_file: dir.path().join("state.json"),
        profile: None,
    }
}

/// Outside team mode.
fn anyone() -> capture::Access {
    capture::Access {
        team: None,
        principal: None,
    }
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
    // At one time, as another may compress to fewer bytes.
    let capture = || capture::Captured {
        at: 1_700_000_000,
        ..capture::stopped(&source).unwrap()
    };
    let mut whole = Vec::new();
    archive::write(capture(), &mut whole).unwrap();
    for room in [0, 1, whole.len() / 2, whole.len() - 1] {
        let captured = capture();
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

/// Reported at once, also by other processes: each opens the lock itself.
#[test]
fn reports_at_the_same_time_keep_the_latest() {
    for _ in 0..20 {
        let dir = Scratch::new();
        let state_file = dir.path().join("state.json");
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            for at in 1..=8 {
                let (state_file, start) = (&state_file, &start);
                scope.spawn(move || {
                    start.wait();
                    record(state_file, at).unwrap();
                });
            }
        });
        assert_eq!(last_of(&state_file), Some(8));
    }
}

#[test]
fn one_of_two_backups_gets_a_name() {
    type Publish = fn(&Path, &Path) -> std::io::Result<()>;
    for publish in [cli::publish as Publish, cli::publish_unlinked] {
        for _ in 0..50 {
            let dir = Scratch::new();
            let path = dir.path().join("backup.tar.gz");
            let start = std::sync::Barrier::new(2);
            let won = std::thread::scope(|scope| {
                let both = ["first", "second"].map(|text| {
                    let (path, start) = (&path, &start);
                    let partial = dir.path().join(text);
                    scope.spawn(move || {
                        std::fs::write(&partial, text).unwrap();
                        start.wait();
                        publish(&partial, path).is_ok().then_some(text)
                    })
                });
                both.map(|one| one.join().unwrap())
            });
            let won: Vec<_> = won.into_iter().flatten().collect();
            assert_eq!(won.len(), 1, "{won:?}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), won[0]);
        }
    }
}

#[test]
fn two_whole_archives_finish_as_one() {
    for _ in 0..20 {
        let dir = Scratch::new();
        let path = dir.path().join("backup.tar.gz");
        let archives = [gzip(b"first"), gzip(b"second")];
        let start = std::sync::Barrier::new(2);
        let won = std::thread::scope(|scope| {
            let both = archives.each_ref().map(|archive| {
                let mut out = cli::Out::create(Some(path.clone())).unwrap();
                let start = &start;
                scope.spawn(move || {
                    out.write_all(archive).unwrap();
                    start.wait();
                    out.finish().is_ok()
                })
            });
            both.map(|one| one.join().unwrap())
        });
        assert!(won[0] != won[1], "{won:?}");
        let kept = &archives[usize::from(won[1])];
        assert_eq!(&std::fs::read(&path).unwrap(), kept);
        assert_eq!(names(dir.path()), ["backup.tar.gz"]);
    }
}

#[test]
fn only_old_copies_of_backups_are_abandoned() {
    let dir = Scratch::new();
    let source = source(&dir);
    std::fs::write(&source.state_file, "[]").unwrap();
    let copies = || {
        let captured = capture::stopped(&source).unwrap();
        let path = captured.staging.path().parent().unwrap().to_owned();
        // As when the process is killed.
        std::mem::forget(captured);
        path
    };
    let (left, running) = (copies(), copies());
    // Profiles with a backup's kind of name, one of them empty so far.
    let profile = dir.path().join(format!("state.backup-{}", Uuid::new_v4()));
    let empty = dir.path().join(format!("state.backup-{}", Uuid::new_v4()));
    for path in [&profile, &empty] {
        std::fs::create_dir(path).unwrap();
    }
    std::fs::write(profile.join("state.json"), "[]").unwrap();
    let old = std::time::SystemTime::now() - Duration::from_secs(3 * 24 * 60 * 60);
    for path in [&left, &profile, &empty] {
        let mut options = std::fs::OpenOptions::new();
        #[cfg(unix)]
        options.read(true);
        // Windows opens directories only this way.
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_FLAG_BACKUP_SEMANTICS, FILE_WRITE_ATTRIBUTES,
            };
            options
                .access_mode(FILE_WRITE_ATTRIBUTES)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
        }
        options.open(path).unwrap().set_modified(old).unwrap();
    }
    // Each removes what's abandoned: a server's start, and a backup.
    capture::remove_abandoned(dir.path());
    assert!(!left.exists());
    drop(capture::stopped(&source).unwrap());
    assert!(running.exists());
    assert_eq!(names(&profile), ["state.json"]);
    assert!(empty.exists());
}

/// Unpacks `captured`'s archive, with its manifest.
fn files_of(captured: capture::Captured) -> (HashMap<String, Vec<u8>>, archive::Manifest) {
    let mut bytes = Vec::new();
    archive::write(captured, &mut bytes).unwrap();
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(&bytes[..]));
    let mut files = HashMap::new();
    for entry in tar.entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = entry.path().unwrap().to_str().unwrap().to_owned();
        let mut contents = Vec::new();
        match entry.link_name_bytes() {
            Some(link) => contents = link.into_owned(),
            None => drop(entry.read_to_end(&mut contents).unwrap()),
        }
        files.insert(path, contents);
    }
    let manifest = serde_json::from_slice(&files[archive::MANIFEST]).unwrap();
    (files, manifest)
}

/// Chats as they were, though they grow, are replaced, or go before the
/// archive is written; linked, or held open where there are no links.
#[test]
fn chats_are_archived_as_captured() {
    let chat = |n: u8| format!("{}.jsonl", Uuid::from_bytes([n; 16]));
    let change = |chats: &Path| {
        let mut grown = std::fs::OpenOptions::new();
        let mut grown = grown.append(true).open(chats.join(chat(1))).unwrap();
        grown.write_all(b"later\n").unwrap();
        std::fs::write(chats.join("new"), "replaced").unwrap();
        std::fs::rename(chats.join("new"), chats.join(chat(2))).unwrap();
        std::fs::remove_file(chats.join(chat(3))).unwrap();
    };
    for links in [true, false] {
        let dir = Scratch::new();
        let source = source(&dir);
        let chats = dir.path().join("chats");
        std::fs::create_dir(&chats).unwrap();
        for n in 1..=3 {
            std::fs::write(chats.join(chat(n)), format!("chat {n}\n")).unwrap();
        }
        let captured = if links {
            let captured = capture::stopped(&source);
            change(&chats);
            captured
        } else {
            capture::stopped_with(
                &source,
                |_, _| Err(std::io::ErrorKind::Unsupported.into()),
                || change(&chats),
            )
        };
        let (files, _) = files_of(captured.unwrap());
        for n in 1..=3 {
            let path = format!("state/chats/{}", chat(n));
            assert_eq!(files[&path], format!("chat {n}\n").as_bytes(), "{links}");
        }
    }
}

/// A pipe nobody writes to, where a file may be: the backup fails at once
/// rather than wait with the server locked.
#[cfg(unix)]
#[tokio::test]
async fn pipes_fail_a_backup() {
    for name in ["state.acme", "task-profiles.json", "tasks.json.damaged-5"] {
        let dir = Scratch::new();
        let state = server();
        let source = source(&dir);
        let pipe = std::ffi::CString::new(dir.path().join(name).to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
        let backup = capture::running(&state, &source, anyone());
        let backup = tokio::time::timeout(Duration::from_secs(10), backup).await;
        let error = backup.unwrap().err().unwrap().text();
        assert!(error.contains("isn't a regular file"), "{error}");
        drop(state.try_write().unwrap());
        assert_eq!(names(dir.path()), [name]);
    }
}

#[test]
fn credentials_are_neither_links_nor_huge() {
    let dir = Scratch::new();
    let source = source(&dir);
    let token = dir.path().join("state.token");
    std::fs::write(&token, vec![b'a'; 17 * 1024]).unwrap();
    assert!(capture::stopped(&source).is_err());
    std::fs::remove_file(&token).unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/etc/passwd", &token).unwrap();
        assert!(capture::stopped(&source).is_err());
    }
}

/// An admin demoted, or whose pane closed, while the backup waits gets none.
#[tokio::test]
async fn a_lost_role_refuses_a_backup_underway() {
    use crate::team::users::Role;
    for pane in [false, true] {
        let dir = Scratch::new();
        let state = server();
        let source = source(&dir);
        let team =
            crate::team::Team::new("http://localhost:5173", &source.state_file, &"t".repeat(32));
        let team = std::sync::Arc::new(team.unwrap());
        let (ada, _) = team.add_test_member(Role::Admin);
        let access = |principal| capture::Access {
            team: Some(team.clone()),
            principal: Some(principal),
        };
        let member = Principal::Member(ada);
        drop(
            capture::running(&state, &source, access(member))
                .await
                .unwrap(),
        );

        let epics = state.read().await.epics.clone();
        let git = epics.git.lock().await;
        // This pane doesn't exist any more.
        let principal = match pane {
            true => Principal::Pane {
                pane: Uuid::new_v4(),
                owner: ada,
            },
            false => member,
        };
        let mut backup = std::pin::pin!(capture::running(&state, &source, access(principal)));
        let wait = tokio::time::timeout(Duration::from_millis(300), &mut backup);
        assert!(wait.await.is_err());
        if !pane {
            team.set_test_role(ada, Role::Member);
        }
        drop(git);
        assert!(matches!(backup.await, Err(capture::Error::Refused)));
    }
}

/// The deletion's folder is gone and its record isn't: no backup says that.
#[tokio::test]
async fn an_epic_without_its_folder_refuses_a_backup() {
    let dir = Scratch::new();
    let state = server();
    let source = source(&dir);
    let epics = state.read().await.epics.clone();
    let loaded = crate::saved_state::load(dir.path());
    state
        .read()
        .await
        .tasks
        .restore(dir.path(), loaded.tasks, loaded.workspaces);
    epics.restore(dir.path(), loaded.epics);
    let id = epics.insert(|id| crate::epics::new_epic(id, "Ship".into(), None));
    epics.claim(id).unwrap();
    let running = async || {
        let captured = capture::running(&state, &source, anyone()).await;
        captured.err().unwrap().text()
    };
    let error = running().await;
    assert!(error.contains("still being deleted"), "{error}");
    // Its deletion was cut short.
    epics.release(id);
    let error = running().await;
    assert!(error.contains("epic E1 is missing"), "{error}");
    let error = capture::stopped(&source).err().unwrap().text();
    assert!(error.contains("epic E1 is missing"), "{error}");
}

/// Git tracks a link's target byte for byte.
#[cfg(unix)]
#[test]
fn link_targets_are_archived_as_they_are() {
    let dir = Scratch::new();
    let folder = dir.path().join("epics/3");
    std::fs::create_dir_all(&folder).unwrap();
    let long = format!("docs//{}/./index.md", "deep/".repeat(40));
    // At the header's limit, and one past it.
    let (full, over) = ("a".repeat(100), "a".repeat(101));
    let targets = ["docs//index.md", "./a/", &long, &full, &over];
    for (n, target) in targets.iter().enumerate() {
        std::os::unix::fs::symlink(target, folder.join(n.to_string())).unwrap();
    }
    let (files, manifest) = files_of(capture::stopped(&source(&dir)).unwrap());
    for (n, target) in targets.iter().enumerate() {
        let path = format!("state/epics/3/{n}");
        assert_eq!(files[&path], target.as_bytes());
        let link = archive::Content::Link {
            link: target.to_string(),
        };
        let entry = manifest.files.iter().find(|entry| entry.path == path);
        assert_eq!(entry.unwrap().content, link);
    }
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
    let saved = crate::database::inspect(captured.staging.path())
        .unwrap()
        .unwrap();
    let folders = captured.staging.path().join(crate::epics::DIR_NAME);
    (saved.0.epics.len(), names(&folders).len())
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
    let loaded = crate::saved_state::load(dir.path());
    state
        .read()
        .await
        .tasks
        .restore(dir.path(), loaded.tasks, loaded.workspaces);
    epics.restore(dir.path(), loaded.epics);
    let make = |id| crate::epics::new_epic(id, "Ship".into(), None);
    let (kept, deleted) = (epics.insert(make), epics.insert(make));
    for id in [kept, deleted] {
        crate::epics::folder::create(&epics.dir(id).unwrap(), "Ship", "")
            .await
            .unwrap();
    }
    let mut backup = std::pin::pin!(capture::running(&state, &source, anyone()));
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
        state.read().await.tasks.forget_epic(&epics, deleted);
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

#[tokio::test]
async fn audit_failure_keeps_live_and_stopped_backups() {
    use crate::{
        database::BACKUP_QUEUE,
        team::{users::Role, Team},
    };
    let dir = Scratch::new();
    let source = source(&dir);
    let open = || Team::new("http://localhost:5173", &source.state_file, "test").unwrap();
    let team = std::sync::Arc::new(open());
    let (ada, _) = team.add_test_member(Role::Admin);
    let state = server();
    crate::saved_state::load(dir.path()).restore(&mut *state.write().await, dir.path());
    let who = Some(Principal::Member(ada));
    let writer = crate::database::block(dir.path());
    let capture = capture::running(
        &state,
        &source,
        capture::Access {
            team: Some(team.clone()),
            principal: who,
        },
    )
    .await
    .unwrap();
    let response = send(capture);
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    assert!(body.starts_with(&[31, 139]));
    let queue = dir.path().join(BACKUP_QUEUE);
    assert!(queue.exists());
    drop(writer);
    team.create_invite(Role::Member, Some(ada)).unwrap();
    assert!(!queue.exists());
    drop(state);
    drop(team);

    let file = dir.path().join("copy.tar.gz");
    let lock = crate::persistence::ProfileLock::acquire(&source.state_file).unwrap();
    let writer = crate::database::block(dir.path());
    let written = cli::from_files(source.clone(), lock, Some(file.clone()))
        .await
        .unwrap();
    assert_eq!(written, Some(file.clone()));
    assert!(std::fs::metadata(file).unwrap().len() > 0);
    let pending = std::fs::read(&queue).unwrap();
    drop(writer);
    drop(open());
    assert!(!queue.exists());
    // Simulate a crash between commit and cleanup.
    crate::persistence::write_private(&queue, &pending).unwrap();
    let log = open()
        .database()
        .lock()
        .unwrap()
        .audit_page(&Default::default())
        .unwrap();
    let backups = log
        .entries
        .iter()
        .filter(|e| e.action == "backup")
        .collect::<Vec<_>>();
    assert_eq!(backups.len(), 2);
    assert_eq!(backups[0].actor, "local");
    assert_eq!(backups[1].member, Some(ada));
}

#[tokio::test]
async fn audit_backup_keeps_the_admin_who_authorized_capture() {
    use crate::team::{users::Role, Team};
    let dir = Scratch::new();
    let source = source(&dir);
    let team = std::sync::Arc::new(
        Team::new("http://localhost:5173", &source.state_file, "test").unwrap(),
    );
    let (ada, _) = team.add_test_member(Role::Admin);
    let (bob, _) = team.add_test_member(Role::Admin);
    let state = server();
    crate::saved_state::load(dir.path()).restore(&mut *state.write().await, dir.path());
    let who = Some(Principal::Member(ada));
    let capture = capture::running(
        &state,
        &source,
        capture::Access {
            team: Some(team.clone()),
            principal: who,
        },
    )
    .await
    .unwrap();
    team.remove_member(ada, Some(bob), None).await.unwrap();
    let response = send(capture);
    assert_eq!(response.status(), StatusCode::OK);
    let page = team
        .database()
        .lock()
        .unwrap()
        .audit_page(&Default::default())
        .unwrap();
    let event = page.entries.iter().find(|e| e.action == "backup").unwrap();
    assert_eq!(event.member, Some(ada));
    assert_eq!(event.name.as_deref(), Some("Test"));
    assert!(event.handle.is_some());
    // Until it's all sent, the archive's writer has files open.
    let sent = axum::body::to_bytes(response.into_body(), usize::MAX).await;
    assert!(!sent.unwrap().is_empty());
}
