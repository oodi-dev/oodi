//! Loading and saving `tasks.json`, `workspaces.json`, and `epics.json`, which
//! refer to each other. All three are read before any is changed. One that
//! exists but doesn't load is never overwritten, and nothing is pruned for
//! lack of its records: an unparsable file is moved aside (`set_aside`), and
//! one that can't be read stays, with saving off.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::{epics, tasks, workspaces};

/// `handoff-version`'s exit status when a file doesn't load.
pub const DAMAGED_STATUS: i32 = 4;

/// Where a store saves.
#[derive(Default)]
pub(crate) enum StoreFile {
    /// Nowhere.
    #[default]
    Memory,
    At(PathBuf),
    /// Nowhere, as a file couldn't be read: saving would replace it. Says why.
    Blocked(String),
}

impl StoreFile {
    pub fn write(&self, value: &impl Serialize) -> Result<(), String> {
        match self {
            Self::Memory => Ok(()),
            // Reported at startup.
            Self::Blocked(why) => Err(why.clone()),
            Self::At(path) => {
                let json = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
                crate::persistence::write_private(path, &json)
                    .inspect_err(|error| tracing::warn!("cannot save {error}"))
            }
        }
    }

    pub fn is_blocked(&self) -> bool {
        matches!(self, Self::Blocked(_))
    }
}

/// A store's records as loaded.
pub(crate) struct Stored<T> {
    pub value: T,
    pub file: StoreFile,
    /// False while records may be missing: the file couldn't be read, or a
    /// damaged one set aside, now or at an earlier start, is still there.
    pub complete: bool,
    /// The next number according to files set aside, never to be reused.
    pub next_id: u64,
}

/// What to tell the user about loading.
#[derive(Default, Clone)]
pub struct Report {
    /// What didn't load at this start.
    pub errors: Vec<String>,
    /// Damaged files set aside, now or at an earlier start.
    pub kept: Vec<PathBuf>,
}

pub(crate) struct Loaded {
    pub tasks: Stored<tasks::File>,
    pub workspaces: Stored<workspaces::Saved>,
    pub epics: Stored<epics::Saved>,
    pub report: Report,
}

enum Read<T> {
    Missing,
    Parsed(T),
    Damaged(String),
    Unreadable(String),
}

impl<T> Read<T> {
    fn of(path: &Path, parse: impl Fn(&[u8]) -> serde_json::Result<T>) -> Self {
        match std::fs::read(path) {
            Ok(bytes) => match parse(&bytes) {
                Ok(value) => Self::Parsed(value),
                Err(error) => Self::Damaged(format!(
                    "{} is damaged or from another version of oodi ({error})",
                    path.display()
                )),
            },
            // Unlike a link to a file that's gone, as on an unmounted disk.
            Err(error)
                if error.kind() == ErrorKind::NotFound
                    && std::fs::symlink_metadata(path)
                        .is_err_and(|e| e.kind() == ErrorKind::NotFound) =>
            {
                Self::Missing
            }
            Err(error) => Self::Unreadable(format!("oodi can't read {} ({error})", path.display())),
        }
    }

    fn error(&self) -> Option<&str> {
        match self {
            Self::Missing | Self::Parsed(_) => None,
            Self::Damaged(error) | Self::Unreadable(error) => Some(error),
        }
    }
}

struct Files {
    tasks: Read<tasks::File>,
    workspaces: Read<workspaces::Saved>,
    epics: Read<epics::Saved>,
}

impl Files {
    fn read(dir: &Path) -> Self {
        Self {
            tasks: Read::of(&dir.join(tasks::FILE_NAME), tasks::File::parse),
            workspaces: Read::of(&dir.join(workspaces::FILE_NAME), |b| {
                serde_json::from_slice(b)
            }),
            epics: Read::of(&dir.join(epics::FILE_NAME), |b| serde_json::from_slice(b)),
        }
    }
}

/// Whether every file in `dir` loads or is missing, changing nothing. The
/// error is one line.
pub fn check(dir: &Path) -> Result<(), String> {
    let files = Files::read(dir);
    let errors: Vec<_> = [
        files.tasks.error(),
        files.workspaces.error(),
        files.epics.error(),
    ]
    .into_iter()
    .flatten()
    .collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; ").replace('\n', " "))
    }
}

/// Loads the files in `dir`, which the caller holds the profile lock for.
pub(crate) fn load(dir: &Path) -> Loaded {
    let files = Files::read(dir);
    let mut report = Report::default();
    let pair = "tasks or workspaces";
    let mut tasks = settle(dir.join(tasks::FILE_NAME), files.tasks, pair, &mut report);
    let mut workspaces = settle(
        dir.join(workspaces::FILE_NAME),
        files.workspaces,
        pair,
        &mut report,
    );
    let epics = settle(
        dir.join(epics::FILE_NAME),
        files.epics,
        "epics",
        &mut report,
    );
    // Each names the other's records by number, so one saved without the
    // other could claim a number the unread file uses.
    let blocked = [&tasks.file, &workspaces.file]
        .into_iter()
        .find_map(|file| match file {
            StoreFile::Blocked(why) => Some(why.clone()),
            _ => None,
        });
    if let Some(why) = blocked {
        tasks.file = StoreFile::Blocked(why.clone());
        workspaces.file = StoreFile::Blocked(why);
    }
    for error in &report.errors {
        tracing::error!("{error}");
    }
    Loaded {
        tasks,
        workspaces,
        epics,
        report,
    }
}

/// Moves the file at `path` aside if it's damaged. `what` isn't saved if it
/// can't be read.
fn settle<T: Default>(path: PathBuf, read: Read<T>, what: &str, report: &mut Report) -> Stored<T> {
    let mut block = |error: String| {
        report.errors.push(format!(
            "{error}. It started without that file and won't save {what}. Fix the file, \
             then restart oodi."
        ));
        StoreFile::Blocked(format!("{error} when it started"))
    };
    let (value, file) = match read {
        Read::Missing => (T::default(), StoreFile::At(path.clone())),
        Read::Parsed(value) => (value, StoreFile::At(path.clone())),
        Read::Unreadable(error) => (T::default(), block(error)),
        Read::Damaged(error) => match set_aside(&path) {
            Ok(kept) => {
                report.errors.push(format!(
                    "{error}. oodi started without it and kept it as {}.",
                    kept.display()
                ));
                (T::default(), StoreFile::At(path.clone()))
            }
            Err(e) => (
                T::default(),
                block(format!("{error}; oodi can't move it aside ({e})")),
            ),
        },
    };
    let (kept, listed) = match kept_files(&path) {
        Ok(kept) => (kept, true),
        Err(error) => {
            tracing::warn!(
                "cannot look for damaged copies of {}: {error}",
                path.display()
            );
            (Vec::new(), false)
        }
    };
    let stored = Stored {
        value,
        complete: listed && kept.is_empty() && !file.is_blocked(),
        file,
        next_id: kept
            .iter()
            .filter_map(|file| std::fs::read(file).ok())
            .map(|bytes| next_id(&bytes))
            .max()
            .unwrap_or(0),
    };
    report.kept.extend(kept);
    stored
}

/// What a damaged copy of `path` is named, before its time.
fn kept_prefix(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    format!("{name}.damaged-")
}

/// Renames the damaged file at `path` to a name nothing has.
fn set_aside(path: &Path) -> std::io::Result<PathBuf> {
    let prefix = kept_prefix(path);
    let now = tasks::now();
    let mut kept = path.with_file_name(format!("{prefix}{now}"));
    let mut n = 1;
    while std::fs::symlink_metadata(&kept).is_ok() {
        n += 1;
        kept = path.with_file_name(format!("{prefix}{now}-{n}"));
    }
    std::fs::rename(path, &kept)?;
    crate::persistence::sync_parent(path);
    Ok(kept)
}

/// The damaged copies of `path`.
fn kept_files(path: &Path) -> std::io::Result<Vec<PathBuf>> {
    let prefix = kept_prefix(path);
    let entries = match std::fs::read_dir(path.parent().unwrap_or(path)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut kept = Vec::new();
    for entry in entries {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with(&prefix) {
            kept.push(entry.path());
        }
    }
    kept.sort();
    Ok(kept)
}

/// The `next_id` a damaged store starts with, or 0.
fn next_id(bytes: &[u8]) -> u64 {
    let text = String::from_utf8_lossy(bytes);
    text.split_once(r#""next_id":"#)
        .map(|(_, rest)| rest.trim_start())
        .and_then(|rest| {
            // The number may be cut off without what ends it.
            let end = rest.find(|c: char| !c.is_ascii_digit())?;
            rest[..end].parse::<u32>().ok()
        })
        .map_or(0, u64::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epics::Scratch;
    use crate::session::manager::SessionManager;
    use crate::tasks::create;
    use crate::tasks::tests::{manager, spec};
    use crate::workspaces::{Owner, Workspace, WorkspacePhase};

    const NAMES: [&str; 3] = [tasks::FILE_NAME, workspaces::FILE_NAME, epics::FILE_NAME];

    /// Every store loaded from `dir`, as at startup.
    fn start(dir: &Path) -> (SessionManager, Report) {
        let mut mgr = manager();
        let saved = load(dir);
        mgr.tasks.restore(dir, saved.tasks, saved.workspaces);
        epics::restore_and_prune(&mut mgr, dir, saved.epics);
        (mgr, saved.report)
    }

    /// Adds a record to each store; returns their numbers.
    fn change(mgr: &SessionManager) -> (u64, u64, u64) {
        let task = create(mgr, spec()).unwrap();
        let workspace = mgr.tasks.set_workspace(task, |_| {});
        let epic = mgr
            .epics
            .insert(|id| epics::new_epic(id, "Epic".into(), None));
        (task, workspace, epic)
    }

    fn saved() -> Scratch {
        let dir = Scratch::new();
        let (mgr, report) = start(dir.path());
        assert!(report.errors.is_empty() && report.kept.is_empty());
        for n in 1..=3 {
            assert_eq!(change(&mgr), (n, n, n));
        }
        assert_eq!(check(dir.path()), Ok(()));
        dir
    }

    /// Every other file's bytes, by name.
    fn others(dir: &Path, name: &str) -> Vec<Vec<u8>> {
        NAMES
            .iter()
            .filter(|n| **n != name)
            .map(|n| std::fs::read(dir.join(n)).unwrap())
            .collect()
    }

    fn truncated(bytes: &[u8]) -> Vec<u8> {
        bytes[..bytes.len() / 2].to_vec()
    }

    /// Valid JSON whose first record's `id` isn't a number.
    fn incompatible(bytes: &[u8]) -> Vec<u8> {
        let text = std::str::from_utf8(bytes).unwrap();
        text.replacen("\"id\": 1,", "\"id\": \"one\",", 1)
            .into_bytes()
    }

    #[test]
    fn damaged_files_are_kept_through_later_changes() {
        for name in NAMES {
            for damage in [truncated, incompatible] {
                let dir = saved();
                let path = dir.path().join(name);
                let good = std::fs::read(&path).unwrap();
                let damaged = damage(&good);
                assert_ne!(damaged, good);
                std::fs::write(&path, &damaged).unwrap();

                // Checking, as an upgrade does, changes nothing.
                let before = others(dir.path(), name);
                let error = check(dir.path()).unwrap_err();
                assert!(error.contains(&path.display().to_string()), "{error}");
                assert_eq!(std::fs::read(&path).unwrap(), damaged);
                assert_eq!(others(dir.path(), name), before);

                let (mgr, report) = start(dir.path());
                let [kept] = &report.kept[..] else {
                    panic!("{:?}", report.kept)
                };
                assert_eq!(report.errors.len(), 1);
                assert!(report.errors[0].contains(&kept.display().to_string()));
                // Nothing the other files hold is dropped for want of it.
                assert_eq!(others(dir.path(), name), before, "{name}");
                // New records don't take the lost ones' numbers.
                assert_eq!(change(&mgr), (4, 4, 4), "{name}");
                assert_eq!(std::fs::read(kept).unwrap(), damaged);

                // It stays through later starts, which still prune nothing.
                let (mgr, report) = start(dir.path());
                assert!(report.errors.is_empty());
                assert_eq!(report.kept, std::slice::from_ref(kept));
                assert_eq!(mgr.tasks.incomplete(), name == tasks::FILE_NAME);
                assert_eq!(mgr.epics.incomplete(), name == epics::FILE_NAME);
                assert_eq!(
                    mgr.workspaces.list().len(),
                    if name == workspaces::FILE_NAME { 1 } else { 4 }
                );
                assert_eq!(change(&mgr), (5, 5, 5));
                assert_eq!(std::fs::read(kept).unwrap(), damaged);

                // Damaged again, the first copy isn't replaced.
                std::fs::write(&path, "").unwrap();
                let (_, report) = start(dir.path());
                assert_eq!(report.kept.len(), 2);
                assert_eq!(std::fs::read(kept).unwrap(), damaged);
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_files_stay_and_are_not_saved_to() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path, mode| {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap()
        };
        for name in NAMES {
            let dir = saved();
            let path = dir.path().join(name);
            let good = std::fs::read(&path).unwrap();
            let before = others(dir.path(), name);
            mode(&path, 0o000);
            if std::fs::read(&path).is_ok() {
                return; // Root reads anything.
            }
            assert!(check(dir.path()).unwrap_err().contains("can't read"));
            let (mgr, report) = start(dir.path());
            assert!(report.kept.is_empty());
            assert!(report.errors[0].contains(&path.display().to_string()));
            change(&mgr);
            mgr.tasks.flush();
            mgr.tasks.stop();
            mode(&path, 0o600);
            assert_eq!(std::fs::read(&path).unwrap(), good, "{name}");
            // Tasks and workspaces name each other, so neither is saved alone.
            let after = others(dir.path(), name);
            if name == epics::FILE_NAME {
                assert_ne!(after, before);
            } else {
                assert_eq!(after[0], before[0]);
            }
            // Readable again, everything is back.
            let (mgr, report) = start(dir.path());
            assert!(report.errors.is_empty());
            assert!(!mgr.tasks.incomplete() && !mgr.epics.incomplete());
            assert!(mgr.tasks.get(3).is_some() && mgr.epics.get(3).is_some());
            assert!(mgr.workspaces.get(3).is_some());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_dangling_link_is_not_a_missing_file() {
        let dir = Scratch::new();
        let path = dir.path().join(epics::FILE_NAME);
        std::os::unix::fs::symlink(dir.path().join("unmounted/epics.json"), &path).unwrap();
        let (mgr, report) = start(dir.path());
        assert_eq!(report.errors.len(), 1);
        change(&mgr);
        assert!(std::fs::symlink_metadata(&path).unwrap().is_symlink());
    }

    #[test]
    fn workspaces_of_lost_tasks_stay_until_the_damaged_file_goes() {
        let dir = Scratch::new();
        let (mgr, _) = start(dir.path());
        mgr.workspaces.transact(|saved| {
            saved.insert(|id| Workspace {
                phase: WorkspacePhase::Setup,
                ..Workspace::new(id, "t".into(), "/r".into(), Some(Owner::Task(7)))
            })
        });
        std::fs::write(dir.path().join(tasks::FILE_NAME), "").unwrap();
        for _ in 0..2 {
            assert_eq!(start(dir.path()).0.workspaces.list().len(), 1);
        }
        // Even with no number in the file, its task's isn't reused.
        let (mgr, report) = start(dir.path());
        assert_eq!(create(&mgr, spec()).unwrap(), 8);
        std::fs::remove_file(&report.kept[0]).unwrap();
        assert!(start(dir.path()).0.workspaces.list().is_empty());
    }

    #[test]
    fn the_next_number_is_read_from_damaged_files() {
        assert_eq!(next_id(b"{\n  \"next_id\": 136,\n  \"tasks\": [{"), 136);
        assert_eq!(next_id(b"{\"next_id\":5}"), 5);
        // Cut off in the number, or nonsense.
        assert_eq!(next_id(b"{\"next_id\": 13"), 0);
        assert_eq!(next_id(b"{\"next_id\": 99999999999999999999, "), 0);
        assert_eq!(next_id(b"{\"title\": \"\\\"next_id\\\": 9,\""), 0);
        assert_eq!(next_id(b""), 0);
    }
}
