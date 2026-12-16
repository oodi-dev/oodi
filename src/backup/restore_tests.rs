use std::collections::BTreeMap;
use std::panic::AssertUnwindSafe;

use super::super::archive;
use super::super::capture;
use super::super::Source;
use super::*;
use crate::epics::Scratch;
use crate::team::users::Role;
use crate::team::Team;

/// One of an archive's entries.
#[derive(Clone)]
enum Item {
    Dir,
    File(Vec<u8>),
    Link(String),
    Kind(EntryType),
}

fn file(text: &str) -> Item {
    Item::File(text.into())
}

fn sha256(bytes: &[u8]) -> String {
    let digest = aws_lc_rs::digest::digest(&SHA256, bytes);
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// The manifest of `items`, made in `state_dir`.
fn manifest(items: &[(&str, Item)], state_dir: &Path) -> Manifest {
    let files = items.iter().filter_map(|(path, item)| {
        let content = match item {
            Item::File(bytes) => Content::File {
                size: bytes.len() as u64,
                sha256: sha256(bytes),
            },
            Item::Link(link) => Content::Link { link: link.clone() },
            _ => return None,
        };
        let path = path.to_string();
        Some(Entry { path, content })
    });
    Manifest {
        format: FORMAT,
        oodi: crate::config::VERSION.into(),
        created_at: 1_700_000_000,
        profile: None,
        state_dir: state_dir.to_string_lossy().into_owned(),
        files: files.collect(),
    }
}

/// An archive of `items`, whose names may be ones `tar` refuses to write.
fn pack(items: &[(&str, Item)], manifest: Option<&[u8]>) -> Vec<u8> {
    let gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    let mut add = |path: &str, item: &Item| {
        let mut header = tar::Header::new_gnu();
        let name = path.as_bytes();
        header.as_mut_bytes()[..name.len()].copy_from_slice(name);
        header.set_mode(0o600);
        header.set_mtime(1_600_000_000);
        let (kind, bytes): (_, &[u8]) = match item {
            Item::Dir => (EntryType::Directory, &[]),
            Item::File(bytes) => (EntryType::Regular, bytes),
            Item::Link(link) => {
                header.as_old_mut().linkname[..link.len()].copy_from_slice(link.as_bytes());
                (EntryType::Symlink, &[])
            }
            Item::Kind(kind) => (*kind, &[]),
        };
        header.set_entry_type(kind);
        header.set_size(bytes.len() as u64);
        header.set_cksum();
        tar.append(&header, bytes).unwrap();
    };
    for (path, item) in items {
        add(path, item);
    }
    if let Some(json) = manifest {
        add(MANIFEST, &Item::File(json.to_vec()));
    }
    tar.into_inner().unwrap().finish().unwrap()
}

/// An archive of `items` with the manifest they need.
fn whole(items: &[(&str, Item)]) -> Vec<u8> {
    let manifest = serde_json::to_vec(&manifest(items, Path::new("/old/oodi"))).unwrap();
    pack(items, Some(&manifest))
}

const CHAT: &str = "11111111-1111-4111-8111-111111111111.jsonl";

fn backup() -> Vec<(&'static str, Item)> {
    vec![
        ("state/", Item::Dir),
        ("state/chats/", Item::Dir),
        (
            "state/chats/11111111-1111-4111-8111-111111111111.jsonl",
            file("restored\n"),
        ),
        ("state/epics/", Item::Dir),
        ("state/epics/3/", Item::Dir),
        ("state/epics/3/design.md", file("restored")),
        ("state/state.json", file("[]")),
        ("state/state.passkeys", file("restored")),
        ("state/state.token", file("restored")),
    ]
}

/// A profile with state, and others' that share its directories.
fn profile(dir: &Path) {
    for (path, text) in [
        ("state.json", "[]"),
        ("state.token", "old"),
        ("state.session-key", "old"),
        ("state.last-backup", "5"),
        // This machine's.
        ("state.tailscale", "kept"),
        ("epics/7/design.md", "old"),
        ("chats/22222222-2222-4222-8222-222222222222.jsonl", "old"),
        // Profiles named `chats`, `epics`, and `dev`.
        ("chats/state.json", "kept"),
        ("epics/state.json", "kept"),
        ("dev/state.json", "kept"),
    ] {
        let path = dir.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
}

/// Every file and directory below `dir` but locks, which stay and, held, can't
/// be read on Windows.
fn tree(dir: &Path) -> BTreeMap<String, String> {
    fn walk(dir: &Path, root: &Path, all: &mut BTreeMap<String, String>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.strip_prefix(root).unwrap().to_str().unwrap();
            let name = &name.replace(std::path::MAIN_SEPARATOR, "/");
            if path.is_dir() {
                all.insert(format!("{name}/"), String::new());
                walk(&path, root, all);
            } else if path.file_name().unwrap() != "state.lock" {
                let text = String::from_utf8_lossy(&std::fs::read(&path).unwrap()).into_owned();
                all.insert(name.to_owned(), text);
            }
        }
    }
    let mut all = BTreeMap::new();
    walk(dir, dir, &mut all);
    all
}

fn restore(archive: &[u8], dir: &Path) -> Result<Restored, String> {
    restore_from(archive, &dir.join("state.json"))
}

#[test]
fn replaces_a_profile_and_keeps_the_old_one_aside() {
    let dir = Scratch::new();
    profile(dir.path());
    let restored = restore(&whole(&backup()), dir.path()).unwrap();
    let read = |path: &str| std::fs::read_to_string(dir.path().join(path)).ok();
    assert_eq!(read("state.token").as_deref(), Some("restored"));
    assert_eq!(read("epics/3/design.md").as_deref(), Some("restored"));
    let chat = dir.path().join("chats").join(CHAT);
    // Old chats are pruned by it.
    let modified = std::fs::metadata(&chat).unwrap().modified().unwrap();
    let at = std::time::UNIX_EPOCH + Duration::from_secs(1_600_000_000);
    assert_eq!(modified, at);
    // Only the old state's.
    assert_eq!(read("state.last-backup"), None);
    assert!(!dir.path().join("epics/7").exists());
    for kept in [
        "state.tailscale",
        "chats/state.json",
        "epics/state.json",
        "dev/state.json",
    ] {
        assert_eq!(read(kept).as_deref(), Some("kept"), "{kept}");
    }
    let pause = pause::Automation::load(&dir.path().join("state.json")).pause();
    assert_eq!(pause.unwrap().backup_at, Some(1_700_000_000));

    let aside = restored.aside.unwrap();
    let old = tree(&aside);
    assert_eq!(old["state.token"], "old");
    assert_eq!(old["epics/7/design.md"], "old");
    assert!(!old.values().any(|text| text == "kept"), "{old:?}");
    // Nothing else is left, and another restore works.
    let left = tree(dir.path());
    let made = |name: &&String| name.starts_with("state.restor");
    assert_eq!(left.keys().find(made), None);
    let again = restore(&whole(&backup()), dir.path()).unwrap();
    assert_ne!(again.aside.unwrap(), aside);
}

#[cfg(unix)]
#[test]
fn what_it_writes_is_private() {
    use std::os::unix::fs::PermissionsExt;
    let dir = Scratch::new();
    let state = dir.path().join("new");
    restore(&whole(&backup()), &state).unwrap();
    for name in ["", "state.token", "state.session-key", "chats", "epics/3"] {
        let mode = std::fs::metadata(state.join(name)).unwrap().permissions();
        assert_eq!(mode.mode() & 0o077, 0, "{name:?}");
    }
}

#[test]
fn only_a_backups_places_are_written() {
    for path in [
        "/etc/passwd",
        "../state/state.json",
        "manifest.json/x",
        "state/../state.json",
        "state/./state.json",
        "state//state.json",
        "state/state.json//",
        "state/epics/3/../../../x",
        "state/epics/..",
        "state/epics/x/doc",
        "state/chats/state.json",
        "state/chats/a.jsonl/b",
        "state/state.lock",
        "state/state.paused",
        "state/state.restoring",
        "state/dev/state.json",
        "other/state.json",
        "",
    ] {
        assert!(place(path).is_err(), "{path:?}");
    }
    let epics = PathBuf::from("epics/3/a/b");
    assert_eq!(place("state/epics/3/a/b"), Ok(Place::Epics(epics)));
    assert_eq!(place("state/"), Ok(Place::Root));
}

/// Archives that don't restore, with what the error says.
fn refused() -> Vec<(&'static str, Vec<u8>, &'static str)> {
    let with = |extra: Vec<(&'static str, Item)>| {
        let mut items = backup();
        items.extend(extra);
        items
    };
    let altered = |change: fn(&mut Manifest)| {
        let mut manifest = manifest(&backup(), Path::new("/old"));
        change(&mut manifest);
        pack(&backup(), Some(&serde_json::to_vec(&manifest).unwrap()))
    };
    let good = whole(&backup());
    let mut flipped = good.clone();
    let middle = flipped.len() / 2;
    flipped[middle] ^= 0x10;
    let mut tail = good.clone();
    let end = tail.len() - 5;
    tail[end] ^= 1;
    vec![
        ("empty", Vec::new(), ""),
        ("not an archive", b"not an archive".to_vec(), ""),
        ("cut short", good[..good.len() / 2].to_vec(), ""),
        ("without its last byte", good[..good.len() - 1].to_vec(), ""),
        ("a flipped bit", flipped, ""),
        ("another checksum at its end", tail, ""),
        ("no manifest", pack(&backup(), None), "no manifest"),
        (
            "a damaged manifest",
            pack(&backup(), Some(b"{")),
            "manifest is damaged",
        ),
        (
            "a file missing",
            altered(|m| {
                let path = "state/state.users".into();
                let link = "x".into();
                let content = Content::Link { link };
                m.files.push(Entry { path, content });
            }),
            "is missing",
        ),
        (
            "a file not listed",
            altered(|m| drop(m.files.pop())),
            "isn't in its manifest",
        ),
        (
            "another checksum",
            altered(|m| {
                if let Content::File { sha256, .. } = &mut m.files[0].content {
                    *sha256 = "0".repeat(64);
                }
            }),
            "checksum",
        ),
        (
            "a later format",
            altered(|m| m.format = FORMAT + 1),
            "install that version",
        ),
        ("format zero", altered(|m| m.format = 0), "damaged"),
        (
            "a version that isn't one",
            altered(|m| m.oodi = "latest".into()),
            "damaged",
        ),
        (
            "half a version",
            altered(|m| m.oodi = "0.1".into()),
            "damaged",
        ),
        (
            "a later oodi",
            altered(|m| m.oodi = "999.0.0".into()),
            "999.0.0",
        ),
        (
            "a path outside",
            whole(&with(vec![("state/epics/3/../../../x", file("x"))])),
            "isn't a backup's",
        ),
        (
            "a link outside",
            whole(&with(vec![("state/epics/3/l", Item::Link("/etc".into()))])),
            "outside the state directory",
        ),
        (
            "a link up and out",
            whole(&with(vec![(
                "state/epics/3/l",
                Item::Link("../../../x".into()),
            )])),
            "outside the state directory",
        ),
        (
            "a link with a slash after its name",
            whole(&with(vec![(
                "state/epics/3/l/",
                Item::Link("../../../x".into()),
            )])),
            "isn't a directory",
        ),
        (
            "a file with a slash after its name",
            whole(&with(vec![("state/epics/3/l/", file("x"))])),
            "isn't a directory",
        ),
        (
            "a compaction's worktree that is a link",
            whole(&with(vec![
                ("state/epics/.compactions/", Item::Dir),
                ("state/epics/.compactions/3-1", Item::Link("../3".into())),
            ])),
            "isn't a directory",
        ),
        (
            "a compaction that names another directory",
            whole(&with(vec![("state/epics.json", compacting("/home/me"))])),
            "isn't its worktree",
        ),
        (
            "a compaction that names another's worktree",
            whole(&with(vec![(
                "state/epics.json",
                compacting("/old/oodi/epics/.compactions/3-2"),
            )])),
            "isn't its worktree",
        ),
        (
            "a write through a link",
            whole(&with(vec![
                ("state/epics/3/l", Item::Link("..".into())),
                ("state/epics/3/l/x", file("x")),
            ])),
            "isn't in a directory of it",
        ),
        (
            "an epic's folder that is a link",
            whole(&with(vec![("state/epics/4", Item::Link("3".into()))])),
            "isn't a directory",
        ),
        (
            "a link for a state file",
            whole(&with(vec![(
                "state/state.users",
                Item::Link("state.token".into()),
            )])),
            "isn't of a kind",
        ),
        (
            "a hard link",
            whole(&with(vec![(
                "state/epics/3/h",
                Item::Kind(EntryType::Link),
            )])),
            "isn't of a kind",
        ),
        (
            "a pipe",
            whole(&with(vec![(
                "state/epics/3/p",
                Item::Kind(EntryType::Fifo),
            )])),
            "isn't of a kind",
        ),
        (
            "a file twice",
            whole(&with(vec![("state/state.token", file("again"))])),
            "",
        ),
        (
            "tasks that don't load",
            whole(&with(vec![("state/tasks.json", file("{"))])),
            "tasks.json",
        ),
        (
            "members that don't load",
            whole(&with(vec![("state/state.users", file("{"))])),
            "state.users",
        ),
    ]
}

#[test]
fn a_refused_archive_changes_nothing() {
    let dir = Scratch::new();
    profile(dir.path());
    let before = tree(dir.path());
    for (what, archive, says) in refused() {
        let error = restore(&archive, dir.path()).expect_err(what);
        // Windows restores no links, so it stops at any that stays inside.
        let unlinked = cfg!(windows) && error.contains("links can't be restored here");
        assert!(error.contains(says) || unlinked, "{what}: {error}");
        assert_eq!(tree(dir.path()), before, "{what}");
        // Nor is a new profile made: its lock stays, as another may hold it.
        let new = Scratch::new();
        restore(&archive, &new.path().join("new")).expect_err(what);
        assert!(tree(&new.path().join("new")).is_empty(), "{what}");
        assert!(new.path().join("new/state.lock").exists());
    }
}

#[test]
fn a_running_profile_is_refused() {
    let dir = Scratch::new();
    profile(dir.path());
    let before = tree(dir.path());
    let _running = ProfileLock::acquire(&dir.path().join("state.json")).unwrap();
    let error = restore(&whole(&backup()), dir.path()).unwrap_err();
    assert!(error.contains("stop it first"), "{error}");
    assert_eq!(tree(dir.path()), before);
}

/// Unpacks the backup beside the profile in `dir`, ready to swap.
fn staged(dir: &Path) -> Staging {
    let staging = Staging::named(dir, UNPACKING).unwrap();
    let manifest = unpack(&whole(&backup())[..], staging.path(), &flush).unwrap();
    settle(staging.path(), dir, &manifest, &flush).unwrap();
    staging
}

#[test]
fn a_swap_cut_short_is_undone() {
    let moves = {
        let dir = Scratch::new();
        profile(dir.path());
        let mut moves = 0;
        swap(dir.path(), &staged(dir.path()), &flush, || moves += 1).unwrap();
        moves
    };
    assert!(moves > 10, "{moves}");
    for cut in 1..=moves {
        let dir = Scratch::new();
        profile(dir.path());
        let before = tree(dir.path());
        let staging = staged(dir.path());
        // As a crash: nothing cleans up.
        staging.keep();
        let mut moved = 0;
        let crashed = std::panic::catch_unwind(AssertUnwindSafe(|| {
            swap(dir.path(), &staging, &flush, || {
                moved += 1;
                assert!(moved < cut, "crash");
            })
        }));
        assert!(crashed.is_err());
        // A server or a backup would take it for the state.
        assert!(cut_short(dir.path()).unwrap().contains("oodi restore"));
        let source = Source {
            state_file: dir.path().join("state.json"),
            profile: None,
        };
        assert!(capture::stopped(&source).is_err());
        // The old state comes back first, even if the archive is no good.
        restore(b"", dir.path()).unwrap_err();
        assert_eq!(tree(dir.path()), before, "cut at {cut}");
        restore(&whole(&backup()), dir.path()).unwrap();
        assert_eq!(cut_short(dir.path()), None);
    }
}

#[test]
fn a_failed_swap_puts_the_old_state_back() {
    let dir = Scratch::new();
    profile(dir.path());
    let before = tree(dir.path());
    let staging = staged(dir.path());
    // In the way of one of the last moves.
    let blocked = dir.path().join("state.passkeys");
    let error = swap(dir.path(), &staging, &flush, || {
        let _ = std::fs::create_dir(&blocked);
    })
    .unwrap_err();
    assert!(error.contains("nothing changed"), "{error}");
    drop(staging);
    std::fs::remove_dir(&blocked).unwrap();
    assert_eq!(tree(dir.path()), before);
}

fn team(dir: &Path) -> Team {
    let token = "t".repeat(32);
    Team::new("https://oodi.example.com", &dir.join("state.json"), &token).unwrap()
}

#[test]
fn sessions_invites_and_tokens_end() {
    let old = Scratch::new();
    std::fs::write(old.path().join("state.json"), "[]").unwrap();
    let pane = uuid::Uuid::new_v4();
    let (member, cookie, token, personal) = {
        let team = team(old.path());
        let (member, cookie) = team.add_test_member(Role::Admin);
        let new = serde_json::from_value(serde_json::json!({ "label": "laptop" })).unwrap();
        let Ok(personal) = team.create_token(member, &new) else {
            panic!("no token")
        };
        (member, cookie, team.test_pane_token(pane), personal.token)
    };
    let invite = team(old.path()).create_invite(Role::Admin, None).unwrap();
    let code = invite.url.split_once('#').unwrap().1;
    let now = connect::session::now();
    let members = |dir: &Path| {
        saved_state::load(dir)
            .database()
            .unwrap()
            .lock()
            .unwrap()
            .members()
            .unwrap()
    };
    assert!(members(old.path()).pending_invite(code, now).is_some());

    let headers = |cookie: &str| {
        let cookie = connect::session::named_cookie(team::MEMBER_COOKIE, cookie);
        let cookie = cookie.split(';').next().unwrap().parse().unwrap();
        axum::http::HeaderMap::from_iter([(axum::http::header::COOKIE, cookie)])
    };
    // They'd work on a copy.
    assert_eq!(team(old.path()).session(&headers(&cookie)), Some(member));
    assert_eq!(team(old.path()).test_pane_token(pane), token);
    assert!(team(old.path()).token_principal(&personal).is_some());

    let original = members(old.path());
    // Team database, then a deferred member file beside either schema.
    for legacy in [None, Some(2), Some(3)] {
        if let Some(version) = legacy {
            original.save(&old.path().join("state.users")).unwrap();
            std::fs::remove_file(old.path().join(crate::database::NAME)).unwrap();
            crate::database::legacy_schema(old.path(), &Default::default(), version);
        }
        let mut archive = Vec::new();
        let source = Source {
            state_file: old.path().join("state.json"),
            profile: None,
        };
        archive::write(capture::stopped(&source).unwrap(), &mut archive).unwrap();
        let new = Scratch::new();
        let restored = restore(&archive, new.path()).unwrap();
        assert_eq!((restored.members, restored.aside), (1, None));
        assert_eq!(team(new.path()).session(&headers(&cookie)), None);
        assert_ne!(team(new.path()).test_pane_token(pane), token);
        assert!(team(new.path()).token_principal(&personal).is_none());
        let restored_team = team(new.path());
        {
            let mut db = restored_team.database().lock().unwrap();
            assert!(db.paused(Some(Default::default())).unwrap());
            assert!(db.paused(Some(Default::default())).unwrap());
            assert!(db.resume(|| Err("unlink failed".into())).is_err());
            assert!(db.paused(None).unwrap());
            db.resume(|| Ok(())).unwrap();
            assert!(!db.paused(None).unwrap());
            let log = db
                .audit_page(&crate::audit::Filter {
                    subject: Some("server".into()),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(
                log.entries
                    .iter()
                    .map(|e| e.action.as_str())
                    .collect::<Vec<_>>(),
                ["automation.resumed", "restore"]
            );
        }
        let store = members(new.path());
        assert!(store.pending_invite(code, now).is_none());
        // The member is still one, with their passkey.
        assert_eq!(store.members[0].id, member);
        assert_eq!(store.members[0].passkeys().count(), 1);
        assert!(store.members[0].sessions.is_empty() && store.members[0].tokens.is_empty());
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
    let output = std::process::Command::new("git")
        .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "{args:?}: {output:?}");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// Git names a worktree and its repository to each other by absolute path.
#[test]
fn a_compactions_worktree_works_where_it_is_restored() {
    let old = Scratch::new();
    let docs = old.path().join("epics/3");
    std::fs::create_dir_all(&docs).unwrap();
    git(&docs, &["init", "-q", "-b", "main"]);
    std::fs::write(docs.join("design.md"), "text").unwrap();
    git(&docs, &["add", "."]);
    git(&docs, &["commit", "-q", "-m", "Docs"]);
    let tree = format!("epics/{}/3-1", epics::folder::COMPACTIONS);
    let at = old.path().join(&tree);
    git(
        &docs,
        &["worktree", "add", "-q", "-b", "c", at.to_str().unwrap()],
    );
    std::fs::write(old.path().join("state.json"), "[]").unwrap();
    let mut archive = Vec::new();
    let source = Source {
        state_file: old.path().join("state.json"),
        profile: None,
    };
    archive::write(capture::stopped(&source).unwrap(), &mut archive).unwrap();
    drop(old);

    let new = Scratch::new();
    restore(&archive, new.path()).unwrap();
    let at = new.path().join(&tree);
    assert_eq!(git(&at, &["status", "--porcelain"]), "");
    assert_eq!(git(&at, &["branch", "--show-current"]), "c");
    let docs = new.path().join("epics/3");
    git(&docs, &["worktree", "prune"]);
    let listed = git(&docs, &["worktree", "list", "--porcelain"]);
    assert!(listed.contains(&tree), "{listed}");
}

/// `epics.json` with one epic, compacting in `worktree`.
fn compacting(worktree: &str) -> Item {
    let epics = serde_json::json!({ "next_id": 4, "epics": [{
        "id": 3, "title": "/old/oodi", "state": "open", "repo": "/old/oodi/r", "created_at": 1,
        "compactions": 1,
        "compaction": {
            "number": 1, "docs": [], "all": true, "base": "b", "agent": "claude",
            "phase": "closing", "worktree": worktree, "started_at": 1,
        },
    }] });
    file(&epics.to_string())
}

/// Only paths move, never a text that reads like one.
#[test]
fn paths_in_the_old_state_directory_move() {
    let id = uuid::Uuid::new_v4();
    let sessions = serde_json::json!([{ "id": id, "name": "/old/oodi", "active_window": 0,
        "windows": [{ "name": "/old/oodi", "panes": [
            { "title": "/old/oodi", "cwd": "/old/oodi/epics/3",
              "editor": { "files": ["/old/oodi/a", "/b"], "active": "/old/oodi/a" } },
            { "cwd": "/old/oodi-2/x" },
            { "cwd": "/old/oodi", "cwd_remote": true },
        ] }] }]);
    let dir = Scratch::new();
    std::fs::write(dir.path().join("state.json"), sessions.to_string()).unwrap();
    // Also one whose state was copied by hand before.
    let Item::File(epics) = compacting("/older/epics/.compactions/3-1") else {
        unreachable!()
    };
    std::fs::write(dir.path().join(epics::FILE_NAME), epics).unwrap();
    move_panes(dir.path(), "/old/oodi", Path::new("/new")).unwrap();
    move_epics(dir.path(), "/old/oodi", Path::new("/new")).unwrap();
    let json = |name: &str| -> Value {
        serde_json::from_slice(&std::fs::read(dir.path().join(name)).unwrap()).unwrap()
    };
    let window = &json("state.json")[0]["windows"][0];
    assert_eq!(json("state.json")[0]["name"], "/old/oodi");
    assert_eq!(window["name"], "/old/oodi");
    let panes = &window["panes"];
    assert_eq!(panes[0]["title"], "/old/oodi");
    assert_eq!(panes[0]["cwd"], "/new/epics/3");
    assert_eq!(
        panes[0]["editor"]["files"],
        serde_json::json!(["/new/a", "/b"])
    );
    assert_eq!(panes[0]["editor"]["active"], "/new/a");
    assert_eq!(panes[1]["cwd"], "/old/oodi-2/x");
    assert_eq!(panes[2]["cwd"], "/old/oodi");
    let epic = &json(epics::FILE_NAME)["epics"][0];
    assert_eq!(epic["title"], "/old/oodi");
    assert_eq!(epic["repo"], "/new/r");
    let worktree = epic["compaction"]["worktree"].as_str().unwrap();
    assert_eq!(
        Path::new(worktree),
        Path::new("/new/epics/.compactions/3-1")
    );
}

/// Moving matching files out of, or into, what a link names.
#[cfg(unix)]
#[test]
fn shared_directories_that_are_links_are_refused() {
    for name in SHARED {
        let (dir, outside) = (Scratch::new(), Scratch::new());
        profile(dir.path());
        let linked = dir.path().join(name);
        let _ = std::fs::remove_dir_all(&linked);
        for file in [CHAT, "7", &format!("{}-1", uuid::Uuid::new_v4())] {
            std::fs::write(outside.path().join(file), "outside").unwrap();
        }
        let untouched = tree(outside.path());
        std::os::unix::fs::symlink(outside.path(), &linked).unwrap();
        let error = restore(&whole(&backup()), dir.path()).unwrap_err();
        assert!(error.contains("is a link"), "{name}: {error}");
        assert_eq!(tree(outside.path()), untouched, "{name}");
        assert_eq!(cut_short(dir.path()), None);
        assert_eq!(
            std::fs::read_to_string(dir.path().join("state.token")).unwrap(),
            "old"
        );

        // Nor when undoing a swap cut short, if it became one since.
        std::fs::remove_file(&linked).unwrap();
        let staging = staged(dir.path());
        staging.keep();
        let crashed = std::panic::catch_unwind(AssertUnwindSafe(|| {
            swap(dir.path(), &staging, &flush, || panic!("crash"))
        }));
        assert!(crashed.is_err());
        let _ = std::fs::remove_dir_all(&linked);
        std::os::unix::fs::symlink(outside.path(), &linked).unwrap();
        let error = restore(&whole(&backup()), dir.path()).unwrap_err();
        assert!(error.contains("is a link"), "{name}: {error}");
        assert_eq!(tree(outside.path()), untouched, "{name}");
        assert!(cut_short(dir.path()).is_some());
    }
}

/// `--profile state.paused` keeps its state in a directory of that name.
#[test]
fn profiles_named_like_state_files_stay() {
    let kept = ["state.users", "tasks.json.damaged-1", "state.last-backup"];
    for name in [
        "state.paused",
        "state.passkeys",
        JOURNAL,
        crate::database::NAME,
    ]
    .into_iter()
    .chain(crate::database::SIDECARS)
    {
        let dir = Scratch::new();
        profile(dir.path());
        std::fs::remove_file(dir.path().join("state.last-backup")).unwrap();
        let sibling = dir.path().join(name);
        for at in kept.iter().map(|name| dir.path().join(name)) {
            std::fs::create_dir(&at).unwrap();
            std::fs::write(at.join("state.json"), "kept").unwrap();
        }
        std::fs::create_dir(&sibling).unwrap();
        std::fs::write(sibling.join("state.json"), "kept").unwrap();
        let running = ProfileLock::acquire(&sibling.join("state.json")).unwrap();
        let before = tree(dir.path());
        let error = restore(&whole(&backup()), dir.path()).unwrap_err();
        assert!(error.contains("in the way"), "{name}: {error}");
        assert_eq!(tree(dir.path()), before, "{name}");
        // It isn't a pause or a journal either.
        assert!(!pause::Automation::load(&dir.path().join("state.json")).paused());
        assert_eq!(cut_short(dir.path()), None);

        // Those the backup doesn't bring are in nobody's way.
        drop(running);
        std::fs::remove_dir_all(&sibling).unwrap();
        let restored = restore(&whole(&backup()), dir.path()).unwrap();
        for name in kept {
            let file = dir.path().join(name).join("state.json");
            assert_eq!(std::fs::read_to_string(file).unwrap(), "kept");
            assert!(!exists(&restored.aside.as_ref().unwrap().join(name)));
        }
    }
}

/// Data the disk didn't take must not pass for a restored state.
#[cfg(unix)]
#[test]
fn a_failed_flush_changes_nothing() {
    let failing = |at: usize, lasting: bool| {
        let calls = std::cell::Cell::new(0);
        move |_: &std::fs::File| {
            calls.set(calls.get() + 1);
            match calls.get() == at || (lasting && calls.get() > at) {
                true => Err(ErrorKind::StorageFull.into()),
                false => Ok(()),
            }
        }
    };
    for lasting in [false, true] {
        let mut at = 1;
        let mut interrupted = 0;
        loop {
            let dir = Scratch::new();
            profile(dir.path());
            let before = tree(dir.path());
            let archive = whole(&backup());
            if restore_locked(&archive[..], dir.path(), &failing(at, lasting)).is_ok() {
                break;
            }
            // Undoing may fail too: then the next restore does it.
            if cut_short(dir.path()).is_some() {
                interrupted += 1;
                restore(b"", dir.path()).unwrap_err();
            }
            assert_eq!(tree(dir.path()), before, "{at}, lasting: {lasting}");
            at += 1;
        }
        // Each file, the staged directories, and both sides of the moves.
        assert!(at > 12, "{at}");
        assert_eq!(interrupted > 0, lasting);
    }
}

#[cfg(unix)]
#[test]
fn links_stay_in_the_state_directory() {
    for (path, target, out) in [
        ("state/epics/3/l", "design.md", false),
        ("state/epics/3/l", "../4/design.md", false),
        ("state/epics/3/l", "../../chats", false),
        ("state/epics/3/l", "../../../x", true),
        ("state/epics/3/l/", "../../../x", true),
        ("state//epics/3/l", "../../../x", true),
        ("state/epics/3/l", "/etc/passwd", true),
        // `a` may be a link.
        ("state/epics/3/l", "a/../b", true),
        ("state/epics/3/a/b/l", "../../c", false),
    ] {
        assert_eq!(capture::leaves(path, target), out, "{path} -> {target}");
    }
    let dir = Scratch::new();
    std::fs::write(dir.path().join("state.json"), "[]").unwrap();
    let docs = dir.path().join("epics/3");
    std::fs::create_dir_all(&docs).unwrap();
    let source = Source {
        state_file: dir.path().join("state.json"),
        profile: None,
    };
    std::os::unix::fs::symlink("design.md", docs.join("inside")).unwrap();
    let mut archive = Vec::new();
    archive::write(capture::stopped(&source).unwrap(), &mut archive).unwrap();
    let new = Scratch::new();
    restore(&archive, new.path()).unwrap();
    let link = std::fs::read_link(new.path().join("epics/3/inside")).unwrap();
    assert_eq!(link, Path::new("design.md"));
    // A backup that couldn't be restored isn't made.
    std::os::unix::fs::symlink("/etc/hosts", docs.join("outside")).unwrap();
    let Err(error) = capture::stopped(&source) else {
        panic!("it has a link outside")
    };
    let error = error.text();
    assert!(error.contains("epics/3/outside"), "{error}");
}

#[test]
fn all_archive_formats_replace_the_old_database_and_its_sidecars() {
    for format in [1, 2, 3, 4] {
        let old = Scratch::new();
        let dir = Scratch::new();
        let mut items = backup();
        let repo = old.path().join("r").to_string_lossy().into_owned();
        let epic = epics::new_epic(3, "Keep".into(), Some(repo));
        let saved = epics::Saved {
            next_id: 7,
            epics: vec![epic],
        };
        let json = serde_json::to_vec(&saved).unwrap();
        if format == 1 {
            items.push(("state/epics.json", Item::File(json)));
        } else {
            if format < 4 {
                crate::database::legacy_schema(old.path(), &saved, (format - 1) as usize);
            } else {
                drop(
                    crate::database::Database::open(
                        old.path(),
                        Some(&saved),
                        &Default::default(),
                        false,
                    )
                    .unwrap(),
                );
            }
            items.push((
                "state/oodi.db",
                Item::File(std::fs::read(old.path().join("oodi.db")).unwrap()),
            ));
        }
        let mut m = manifest(&items, old.path());
        m.format = format;
        let bytes = pack(&items, Some(&serde_json::to_vec(&m).unwrap()));
        for name in std::iter::once("oodi.db").chain(crate::database::SIDECARS) {
            std::fs::write(dir.path().join(name), "old").unwrap();
        }
        let aside = restore(&bytes, dir.path()).unwrap().aside.unwrap();
        for name in crate::database::SIDECARS {
            assert_eq!(std::fs::read(aside.join(name)).unwrap(), b"old");
        }
        let loaded = saved_state::load(dir.path());
        assert_eq!(loaded.epics.value.next_id, 7);
        assert_eq!(
            loaded.epics.value.epics[0].repo.as_deref(),
            dir.path().join("r").to_str()
        );
        assert_eq!(loaded.epics.value.epics[0].title, "Keep");
    }
}
