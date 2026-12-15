//! Copies a profile's state as of one moment: the records in memory, chats
//! and photos as hard links, which later changes don't reach, and epics'
//! folders while no Git runs in them.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::Source;
use crate::{epics, tasks, AppState};

/// Files beside `state.json` copied as they are, by extension: tokens, keys,
/// oodi connect's registration, and the members.
const KEYS: [&str; 7] = [
    "token",
    "guest-token",
    "connect",
    "acme",
    "passkeys",
    "session-key",
    "users",
];
const CHATS: &str = "chats";
const AVATARS: &str = "state.avatars";
/// Where a backup copies to: `state.backup-<uuid>` beside `state.json`.
const STAGING: &str = "state.backup-";
/// No backup runs this long, so one that left a directory is gone.
const ABANDONED: Duration = Duration::from_secs(24 * 60 * 60);
/// How long a backup waits for an epic being deleted.
const DELETION: Duration = Duration::from_secs(10);

#[derive(Debug)]
pub enum Error {
    /// A saved file didn't load, so a backup would lack its records.
    Unreadable(String),
    Failed(String),
}

impl Error {
    pub fn text(self) -> String {
        match self {
            Self::Unreadable(error) | Self::Failed(error) => error,
        }
    }
}

/// The state, copied; the archive is written from it.
pub struct Captured {
    /// Unix seconds.
    pub at: u64,
    pub profile: Option<String>,
    pub state_dir: PathBuf,
    /// Small files, by name in the state directory.
    pub files: Vec<(String, Vec<u8>)>,
    /// Holds the rest of the state directory.
    pub staging: Staging,
}

/// An owner-only directory, removed with this.
pub struct Staging(PathBuf);

impl Staging {
    fn new(state_dir: &Path) -> Result<Self, Error> {
        let path = state_dir.join(format!("{STAGING}{}", uuid::Uuid::new_v4()));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&path).map_err(|e| failed(&path, e))?;
        Ok(Self(path))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.0) {
            tracing::warn!("cannot remove {}: {error}", self.0.display());
        }
    }
}

/// Removes what backups cut short (a crash, an upgrade) left in `state_dir`.
pub fn remove_abandoned(state_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(state_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let ours = name
            .to_str()
            .and_then(|name| name.strip_prefix(STAGING))
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok());
        let old = || {
            let made = entry.metadata().and_then(|meta| meta.modified()).ok();
            made.and_then(|made| made.elapsed().ok())
                .is_some_and(|age| age > ABANDONED)
        };
        if ours && old() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

fn failed(path: &Path, error: std::io::Error) -> Error {
    Error::Failed(format!("{}: {error}", path.display()))
}

/// Captures the running server's state. The manager lock is held only to
/// copy records in memory, read small files, and link the others.
pub async fn running(state: &AppState, source: &Source) -> Result<Captured, Error> {
    let epics = state.read().await.epics.clone();
    let dir = source.dir().to_owned();
    let mut staging = blocking({
        let dir = dir.clone();
        move || {
            remove_abandoned(&dir);
            Staging::new(&dir)
        }
    })
    .await?;
    let deadline = tokio::time::Instant::now() + DELETION;
    let (git, records) = loop {
        // Held until the folders are copied, so none has a commit the records
        // don't know of, or lacks one they name. Taken off the manager lock.
        let git = epics.git.lock().await;
        let late = tokio::time::Instant::now() >= deadline;
        let (state, source) = (state.clone(), source.clone());
        let (back, taken) = blocking(move || {
            let taken = records(&state, &source, &staging, late)?;
            Ok((staging, taken))
        })
        .await?;
        staging = back;
        if let Some(records) = taken {
            break (git, records);
        }
        drop(git);
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let source = source.clone();
    let captured = blocking(move || {
        let Records {
            at,
            mut files,
            sessions,
            unlinked,
        } = records;
        let (snapshots, commands) = sessions;
        let sessions =
            crate::persistence::session_json(&snapshots, &commands).map_err(Error::Failed)?;
        files.push(("state.json".into(), sessions.into_bytes()));
        copy_epics(&dir, staging.path())?;
        copy_unlinked(unlinked)?;
        Ok(Captured {
            at,
            profile: source.profile,
            state_dir: dir,
            files,
            staging,
        })
    })
    .await;
    drop(git);
    captured
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Error> + Send + 'static,
) -> Result<T, Error> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| Error::Failed(error.to_string()))?
}

type Sessions = (
    Vec<crate::session::manager::SessionSnapshot>,
    std::collections::HashSet<uuid::Uuid>,
);

struct Records {
    at: u64,
    files: Vec<(String, Vec<u8>)>,
    sessions: Sessions,
    /// Files that can't be linked, to copy off the lock.
    unlinked: Vec<(PathBuf, PathBuf)>,
}

/// What must agree, taken under the manager's lock. None while an epic is
/// being deleted, unless `late`: its folder goes before its record does.
fn records(
    state: &AppState,
    source: &Source,
    staging: &Staging,
    late: bool,
) -> Result<Option<Records>, Error> {
    // For writing, as changes across stores hold it for reading.
    let mgr = state.blocking_write();
    if mgr.epics.deleting() && !late {
        return Ok(None);
    }
    let saved = mgr.tasks.backup(&mgr.epics).map_err(Error::Unreadable)?;
    let mut files: Vec<_> = saved
        .into_iter()
        .map(|(name, json)| (name.to_owned(), json))
        .collect();
    let take = || {
        let files = small_files(source)?;
        Ok((files, link_files(source.dir(), staging.path())?))
    };
    let (small, unlinked) = match crate::team::get() {
        Some(team) => team.unchanged(take),
        None => take(),
    }?;
    files.extend(small);
    Ok(Some(Records {
        at: tasks::now(),
        files,
        sessions: (mgr.all_snapshots(), mgr.command_panes()),
        unlinked,
    }))
}

/// Captures the state of a profile no server runs, whose lock the caller
/// holds.
pub fn stopped(source: &Source) -> Result<Captured, Error> {
    let dir = source.dir();
    crate::saved_state::check(dir).map_err(Error::Unreadable)?;
    let mut files = small_files(source)?;
    for name in [
        "state.json",
        tasks::FILE_NAME,
        crate::workspaces::FILE_NAME,
        epics::FILE_NAME,
    ] {
        let path = dir.join(name);
        if let Some(bytes) = read(&path)? {
            files.push((name.to_owned(), bytes));
        }
    }
    if files.is_empty() {
        return Err(Error::Failed(format!(
            "no saved state in {}",
            dir.display()
        )));
    }
    remove_abandoned(dir);
    let staging = Staging::new(dir)?;
    copy_unlinked(link_files(dir, staging.path())?)?;
    copy_epics(dir, staging.path())?;
    Ok(Captured {
        at: tasks::now(),
        profile: source.profile.clone(),
        state_dir: dir.to_owned(),
        files,
        staging,
    })
}

/// `path`'s contents, if it exists.
fn read(path: &Path) -> Result<Option<Vec<u8>>, Error> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(failed(path, error)),
    }
}

/// Keys, members, task profiles, and damaged files set aside, which the
/// server must keep knowing of.
fn small_files(source: &Source) -> Result<Vec<(String, Vec<u8>)>, Error> {
    let dir = source.dir();
    let kept = crate::saved_state::all_kept(dir).map_err(|e| failed(dir, e))?;
    let paths = KEYS
        .iter()
        .map(|extension| source.state_file.with_extension(extension))
        .chain([dir.join(tasks::profiles::FILE_NAME)])
        .chain(kept);
    let mut files = Vec::new();
    for path in paths {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        if let Some(bytes) = read(&path)? {
            files.push((name.into_owned(), bytes));
        }
    }
    Ok(files)
}

/// Links chats and members' photos from `dir` into `staging`; returns those
/// to copy instead, as some filesystems have no links.
fn link_files(dir: &Path, staging: &Path) -> Result<Vec<(PathBuf, PathBuf)>, Error> {
    let mut unlinked = Vec::new();
    for (name, ours) in [
        (CHATS, (|name| name.ends_with(".jsonl")) as fn(&str) -> bool),
        // `<member>-<version>`; a profile of that name keeps its state here.
        (AVATARS, |name| {
            name.get(..36)
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
        }),
    ] {
        let from = dir.join(name);
        let entries = match std::fs::read_dir(&from) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(failed(&from, error)),
        };
        let to = staging.join(name);
        std::fs::create_dir(&to).map_err(|e| failed(&to, e))?;
        for entry in entries {
            let entry = entry.map_err(|e| failed(&from, e))?;
            let file = entry.file_type().map_err(|e| failed(&entry.path(), e))?;
            if !file.is_file() || !entry.file_name().to_str().is_some_and(ours) {
                continue;
            }
            let copy = to.join(entry.file_name());
            match std::fs::hard_link(entry.path(), &copy) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(_) => unlinked.push((entry.path(), copy)),
            }
        }
    }
    Ok(unlinked)
}

fn copy_unlinked(files: Vec<(PathBuf, PathBuf)>) -> Result<(), Error> {
    for (from, to) in files {
        match copy_file(&from, &to) {
            // Its pane closed since.
            Ok(()) | Err(CopyError::Gone(_)) => {}
            Err(CopyError::Failed(error)) => return Err(error),
        }
    }
    Ok(())
}

enum CopyError {
    /// The file went before it was copied.
    Gone(PathBuf),
    Failed(Error),
}

/// Keeps the time of change, which old chats are pruned by.
fn copy_file(from: &Path, to: &Path) -> Result<(), CopyError> {
    match std::fs::copy(from, to) {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Err(CopyError::Gone(from.to_owned()))
        }
        Err(error) => return Err(CopyError::Failed(failed(from, error))),
    }
    if let Ok(modified) = std::fs::metadata(from).and_then(|meta| meta.modified()) {
        let _ = std::fs::File::open(to).and_then(|file| file.set_modified(modified));
    }
    Ok(())
}

/// Copies every epic's folder and the compactions' worktrees.
fn copy_epics(dir: &Path, staging: &Path) -> Result<(), Error> {
    let from = dir.join(epics::DIR_NAME);
    let entries = match std::fs::read_dir(&from) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(failed(&from, error)),
    };
    let to = staging.join(epics::DIR_NAME);
    std::fs::create_dir(&to).map_err(|e| failed(&to, e))?;
    for entry in entries {
        let entry = entry.map_err(|e| failed(&from, e))?;
        let name = entry.file_name();
        let ours = name.to_str().is_some_and(|name| {
            name == epics::folder::COMPACTIONS || name.parse::<epics::EpicId>().is_ok()
        });
        if ours && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            copy_folder(&entry.path(), &to.join(&name))?;
        }
    }
    Ok(())
}

/// Copies a folder people and agents may be working in, again if their own
/// Git removed files meanwhile.
pub(super) fn copy_folder(from: &Path, to: &Path) -> Result<(), Error> {
    const TRIES: u32 = 5;
    let mut tries = 0;
    loop {
        tries += 1;
        match copy_tree(from, to, Place::Docs) {
            Ok(()) => return Ok(()),
            Err(CopyError::Failed(error)) => return Err(error),
            Err(CopyError::Gone(path)) if tries == TRIES => {
                return Err(Error::Failed(format!(
                    "{} changed while it was copied",
                    path.display()
                )))
            }
            Err(CopyError::Gone(_)) => {
                std::fs::remove_dir_all(to).map_err(|e| failed(to, e))?;
                std::thread::sleep(Duration::from_millis(200));
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Place {
    /// Outside `.git`, where files may come and go.
    Docs,
    /// `.git` itself.
    Git,
    /// In `.git`.
    InGit,
    /// `.git/objects`, whose files never change.
    Objects,
}

fn copy_tree(from: &Path, to: &Path, place: Place) -> Result<(), CopyError> {
    let gone = |path: &Path, error: std::io::Error| match error.kind() {
        ErrorKind::NotFound => CopyError::Gone(path.to_owned()),
        _ => CopyError::Failed(failed(path, error)),
    };
    std::fs::create_dir(to).map_err(|e| CopyError::Failed(failed(to, e)))?;
    let mut entries = std::fs::read_dir(from)
        .and_then(|entries| entries.collect::<Result<Vec<_>, _>>())
        .map_err(|e| gone(from, e))?;
    // What names objects before the objects, and loose ones before the packs
    // they may move to, so what's copied is complete.
    entries.sort_by_key(|entry| {
        let name = entry.file_name();
        let last = match place {
            Place::Git => name == "objects",
            Place::Objects => name == "pack",
            _ => false,
        };
        (last, name)
    });
    for entry in entries {
        let (name, path) = (entry.file_name(), entry.path());
        let copy = to.join(&name);
        // Git that held it isn't running where this is restored.
        if place != Place::Docs && name.to_string_lossy().ends_with(".lock") {
            continue;
        }
        let copied = (|| {
            let kind = entry.file_type().map_err(|e| gone(&path, e))?;
            if kind.is_dir() {
                let inside = match place {
                    Place::Docs if name == ".git" => Place::Git,
                    Place::Git if name == "objects" => Place::Objects,
                    Place::Git => Place::InGit,
                    same => same,
                };
                return copy_tree(&path, &copy, inside);
            }
            if kind.is_symlink() {
                let target = std::fs::read_link(&path).map_err(|e| gone(&path, e))?;
                #[cfg(unix)]
                std::os::unix::fs::symlink(target, &copy)
                    .map_err(|e| CopyError::Failed(failed(&copy, e)))?;
                #[cfg(not(unix))]
                tracing::warn!("not backing up the link {} to {target:?}", path.display());
                return Ok(());
            }
            // Not a socket or a pipe.
            if !kind.is_file() {
                return Ok(());
            }
            if place == Place::Objects && std::fs::hard_link(&path, &copy).is_ok() {
                return Ok(());
            }
            copy_file(&path, &copy)
        })();
        match copied {
            // Deleted while it was copied, so as if just before.
            Err(CopyError::Gone(gone)) if place == Place::Docs && !in_git(&gone) => {}
            Err(error) => return Err(error),
            Ok(()) => {}
        }
    }
    Ok(())
}

fn in_git(path: &Path) -> bool {
    path.components().any(|part| part.as_os_str() == ".git")
}
