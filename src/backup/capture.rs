//! Copies a profile's state as of one moment: the records in memory, chats
//! and photos as hard links, which later changes don't reach, and epics'
//! folders while no Git runs in them.

use std::collections::HashMap;
use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use super::{Source, CANCELED};
use crate::auth::Principal;
use crate::discovery::SMALL_FILE;
use crate::team::Team;
use crate::{epics, tasks, AppState};

/// Files beside `state.json` copied as they are, by extension, and the most
/// each may hold: tokens, keys, and oodi connect's registration.
/// Links are followed where what loads the file does.
const KEYS: [(&str, u64, Links); 6] = [
    ("token", SMALL_FILE, Links::Refuse),
    ("guest-token", SMALL_FILE, Links::Refuse),
    ("connect", MEBIBYTE, Links::Follow),
    ("acme", MEBIBYTE, Links::Follow),
    ("passkeys", MEBIBYTE, Links::Refuse),
    ("session-key", SMALL_FILE, Links::Refuse),
];
const MEBIBYTE: u64 = 1024 * 1024;
const CHATS: &str = "chats";
const AVATARS: &str = "state.avatars";

/// Which names in `dir`, a directory of the state directory, are a backup's;
/// none for a directory that isn't one's. A profile of that name keeps its
/// state there too.
pub(super) fn held_in(dir: &str) -> Option<fn(&str) -> bool> {
    match dir {
        CHATS => Some(|name| name.ends_with(".jsonl")),
        // `<member>-<version>`.
        AVATARS => Some(|name| {
            name.get(..36)
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
        }),
        epics::DIR_NAME => {
            Some(|name| name == epics::folder::COMPACTIONS || name.parse::<epics::EpicId>().is_ok())
        }
        _ => None,
    }
}

/// Whether a file `name` in the state directory is a backup's.
pub(super) fn holds(name: &str) -> bool {
    let records = [
        tasks::FILE_NAME,
        crate::workspaces::FILE_NAME,
        epics::FILE_NAME,
    ];
    name == "state.json"
        || name == "state.users"
        || name == tasks::profiles::FILE_NAME
        || name == crate::database::NAME
        || records.contains(&name)
        || records
            .iter()
            .any(|record| name.starts_with(&format!("{record}.damaged-")))
        || name
            .strip_prefix("state.")
            .is_some_and(|key| KEYS.iter().any(|(extension, ..)| *extension == key))
}

/// Whether the link at `path` in an archive names something outside the state
/// directory, wherever that is.
pub(super) fn leaves(path: &str, target: &str) -> bool {
    if target.starts_with(['/', '\\']) || target.get(1..2) == Some(":") {
        return true;
    }
    // Below `state/`, without the link's own name.
    let names = path.split('/').filter(|name| !name.is_empty()).count();
    let mut depth = names.saturating_sub(2);
    let mut entered = false;
    for part in target.split('/') {
        match part {
            "" | "." => {}
            // What it goes up from may be a link too, so where to isn't known.
            ".." if depth == 0 || entered => return true,
            ".." => depth -= 1,
            _ => entered = true,
        }
    }
    false
}

/// Where a backup copies to: `state.backup-<uuid>` beside `state.json`.
const STAGING: &str = "state.backup-";
/// Where a restore unpacks to, likewise.
pub(super) const UNPACKING: &str = "state.restore-";
/// In a staging directory, tells it from a profile's.
const MARKER: &str = "oodi-backup-copies";
const MARKED: &[u8] = b"Copies for an oodi backup being made.\n";
/// No backup runs this long, so one that left a directory is gone.
const ABANDONED: Duration = Duration::from_secs(24 * 60 * 60);
/// How long a backup waits for an epic being deleted.
const DELETION: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 10 });

#[derive(Debug)]
pub enum Error {
    /// A saved file didn't load, so a backup would lack its records.
    Unreadable(String),
    Failed(String),
    /// Who asked stopped being an admin.
    Refused,
}

impl Error {
    pub fn text(self) -> String {
        match self {
            Self::Unreadable(error) | Self::Failed(error) => error,
            Self::Refused => super::NOT_ADMIN.into(),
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
    /// Linked files as of the capture, by path in `staging`: they may have
    /// grown since.
    pub linked: HashMap<PathBuf, Extent>,
    /// Holds the rest of the state directory.
    pub staging: Staging,
}

/// How much of a file to archive, and when that was written.
#[derive(Clone, Copy, Debug)]
pub struct Extent {
    pub size: u64,
    pub modified: SystemTime,
}

impl Extent {
    fn of(meta: &std::fs::Metadata) -> Self {
        Self {
            size: meta.len(),
            modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        }
    }
}

/// Who asked the server for a backup, checked again as the keys are read.
pub struct Access {
    pub team: Option<Arc<Team>>,
    pub principal: Option<Principal>,
}

/// An owner-only directory, removed with this: `MARKER`, and `state/` with the
/// copies.
pub struct Staging {
    root: PathBuf,
    copies: PathBuf,
    kept: std::cell::Cell<bool>,
}

impl Staging {
    fn new(state_dir: &Path) -> Result<Self, Error> {
        Self::named(state_dir, STAGING)
    }

    pub(super) fn named(state_dir: &Path, prefix: &str) -> Result<Self, Error> {
        let root = state_dir.join(format!("{prefix}{}", uuid::Uuid::new_v4()));
        super::private_dir(&root).map_err(|e| failed(&root, e))?;
        let staging = Self {
            copies: root.join("state"),
            root,
            kept: Default::default(),
        };
        let marker = staging.root.join(MARKER);
        std::fs::write(&marker, MARKED).map_err(|e| failed(&marker, e))?;
        std::fs::create_dir(&staging.copies).map_err(|e| failed(&staging.copies, e))?;
        Ok(staging)
    }

    /// Leaves the directory when this goes.
    pub(super) fn keep(&self) {
        self.kept.set(true);
    }

    /// Where the copies are.
    pub fn path(&self) -> &Path {
        &self.copies
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if self.kept.get() {
            return;
        }
        if let Err(error) = std::fs::remove_dir_all(&self.root) {
            tracing::warn!("cannot remove {}: {error}", self.root.display());
        }
    }
}

/// Removes what backups and restores cut short (a crash, an upgrade) left in
/// `state_dir`.
pub fn remove_abandoned(state_dir: &Path) {
    remove_left(state_dir, &[STAGING, UNPACKING], ABANDONED);
}

/// Removes directories named by `prefixes` unchanged for `age`.
pub(super) fn remove_left(state_dir: &Path, prefixes: &[&str], age: Duration) {
    let Ok(entries) = std::fs::read_dir(state_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let ours = name
            .to_str()
            .and_then(|name| prefixes.iter().find_map(|prefix| name.strip_prefix(prefix)))
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok());
        let old = || {
            let made = entry.metadata().and_then(|meta| meta.modified()).ok();
            made.and_then(|made| made.elapsed().ok())
                .is_some_and(|since| since >= age)
        };
        if ours && old() && marked(&entry.path()) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Whether a backup or restore made `dir`, rather than a profile of such a name.
fn marked(dir: &Path) -> bool {
    let marker = dir.join(MARKER);
    let profile = ["state.json", "state.lock"]
        .iter()
        .any(|name| std::fs::symlink_metadata(dir.join(name)).is_ok());
    !profile
        && std::fs::symlink_metadata(&marker).is_ok_and(|meta| meta.is_file())
        && std::fs::read(&marker).is_ok_and(|text| text == MARKED)
}

fn check_canceled() -> Result<(), Error> {
    if CANCELED.load(Ordering::Relaxed) {
        return Err(Error::Failed("interrupted".into()));
    }
    Ok(())
}

fn failed(path: &Path, error: std::io::Error) -> Error {
    Error::Failed(format!("{}: {error}", path.display()))
}

/// Captures the running server's state. The manager lock is held only to
/// copy records in memory, read small files, and link the others.
pub async fn running(state: &AppState, source: &Source, access: Access) -> Result<Captured, Error> {
    let access = Arc::new(access);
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
        let (state, source, access) = (state.clone(), source.clone(), access.clone());
        let (back, taken) = blocking(move || {
            let taken = records(&state, &source, &access, &staging)?;
            Ok((staging, taken))
        })
        .await?;
        staging = back;
        if let Some(records) = taken {
            break (git, records);
        }
        drop(git);
        if tokio::time::Instant::now() >= deadline {
            return Err(Error::Failed(
                "an epic is still being deleted: try again once it's gone".into(),
            ));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let source = source.clone();
    let captured = blocking(move || {
        let Records {
            at,
            mut files,
            sessions,
            taken,
            audit,
        } = records;
        let (snapshots, commands) = sessions;
        let sessions =
            crate::persistence::session_json(&snapshots, &commands).map_err(Error::Failed)?;
        files.push(("state.json".into(), sessions.into_bytes()));
        copy_epics(&dir, staging.path())?;
        check_folders(&files, staging.path())?;
        check_links(staging.path(), "state")?;
        let linked = taken.copy()?;
        if let Some((team, entry)) = audit {
            if let Err(error) = team.database().lock().unwrap().audit_backup(entry) {
                tracing::warn!("cannot record backup: {error}");
            }
        }
        Ok(Captured {
            at,
            profile: source.profile,
            state_dir: dir,
            files,
            linked,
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
    audit: Option<(Arc<Team>, crate::audit::Entry)>,
    at: u64,
    files: Vec<(String, Vec<u8>)>,
    sessions: Sessions,
    taken: Taken,
}

/// What must agree, taken under the manager's lock. None while an epic is
/// being deleted: its folder goes before its record does.
fn records(
    state: &AppState,
    source: &Source,
    access: &Access,
    staging: &Staging,
) -> Result<Option<Records>, Error> {
    // For writing, as changes across stores hold it for reading.
    let mgr = state.blocking_write();
    if mgr.epics.deleting() {
        return Ok(None);
    }
    let take = || {
        mgr.tasks
            .backup(&mgr.epics, staging.path())
            .map_err(Error::Unreadable)?;
        let keys = keys(source, staging.path())?;
        // The admin can be removed while the rest of the archive is copied.
        let audit = access.team.as_ref().and_then(|team| {
            let entry = team
                .database()
                .lock()
                .unwrap()
                .backup_entry(access.principal)?;
            Some((team.clone(), entry))
        });
        Ok((
            keys,
            audit,
            Taken::take(source.dir(), staging.path(), |from, to| {
                std::fs::hard_link(from, to)
            })?,
        ))
    };
    let (keys, audit, taken) = match &access.team {
        Some(team) => team
            .still_admin(&mgr, access.principal.as_ref(), take)
            .ok_or(Error::Refused)?,
        None => take(),
    }?;
    Ok(Some(Records {
        audit,
        at: tasks::now(),
        files: keys,
        sessions: (mgr.all_snapshots(), mgr.command_panes()),
        taken,
    }))
}

/// Captures the state of a profile no server runs, whose lock the caller
/// holds.
pub fn stopped(source: &Source) -> Result<Captured, Error> {
    stopped_with(source, |from, to| std::fs::hard_link(from, to), || {})
}

/// `stopped`, linking files with `link`, and calling `taken` (for tests) once
/// they're taken.
pub(super) fn stopped_with(
    source: &Source,
    link: impl Fn(&Path, &Path) -> std::io::Result<()>,
    taken: impl FnOnce(),
) -> Result<Captured, Error> {
    let dir = source.dir();
    if let Some(error) = super::restore::cut_short(dir) {
        return Err(Error::Unreadable(error));
    }
    let db =
        crate::database::inspect(dir).map_err(|e| Error::Unreadable(format!("oodi.db: {e}")))?;
    let database = db.is_some();
    let imported = db.is_some_and(|(_, pair)| pair.is_some());
    let mut files = keys(source, dir)?;
    for name in [
        "state.json",
        tasks::FILE_NAME,
        crate::workspaces::FILE_NAME,
        epics::FILE_NAME,
    ] {
        if database && name == epics::FILE_NAME || imported && name != "state.json" {
            continue;
        }
        let path = dir.join(name);
        if let Some((mut file, _)) = open(&path, Links::Follow)? {
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).map_err(|e| failed(&path, e))?;
            files.push((name.to_owned(), bytes));
        }
    }
    crate::saved_state::check(dir).map_err(Error::Unreadable)?;
    remove_abandoned(dir);
    let staging = Staging::new(dir)?;
    if database {
        crate::database::backup_stopped(dir, staging.path())
            .map_err(|e| Error::Failed(format!("oodi.db: {e}")))?;
    }
    let files_taken = Taken::take(dir, staging.path(), link)?;
    let none = !database
        && files.is_empty()
        && files_taken.linked.is_empty()
        && files_taken.held.is_empty();
    if none && !dir.join(epics::DIR_NAME).exists() {
        return Err(Error::Failed(format!(
            "no saved state in {}",
            dir.display()
        )));
    }
    taken();
    let linked = files_taken.copy()?;
    copy_epics(dir, staging.path())?;
    check_folders(&files, staging.path())?;
    check_links(staging.path(), "state")?;
    Ok(Captured {
        at: tasks::now(),
        profile: source.profile.clone(),
        state_dir: dir.to_owned(),
        files,
        linked,
        staging,
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Links {
    Follow,
    Refuse,
}

/// Opens `path` if it exists. Never waits, as for a pipe's writer: anything
/// but a regular file is an error.
fn open(path: &Path, links: Links) -> Result<Option<(File, Extent)>, Error> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        let refuse = match links {
            Links::Follow => 0,
            Links::Refuse => libc::O_NOFOLLOW,
        };
        std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NONBLOCK | refuse);
    }
    #[cfg(windows)]
    if links == Links::Refuse {
        std::os::windows::fs::OpenOptionsExt::custom_flags(
            &mut options,
            windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
        );
    }
    let opened = options
        .open(path)
        .and_then(|file| file.metadata().map(|meta| (file, meta)));
    match opened {
        Ok((file, meta)) if meta.is_file() => Ok(Some((file, Extent::of(&meta)))),
        Ok(_) => Err(Error::Failed(format!(
            "{} isn't a regular file",
            path.display()
        ))),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(failed(path, error)),
    }
}

/// The tokens, keys, and members.
fn keys(source: &Source, database_dir: &Path) -> Result<Vec<(String, Vec<u8>)>, Error> {
    let mut files = Vec::new();
    if let Some(bytes) =
        crate::database::backup_members(database_dir, &source.state_file.with_extension("users"))
            .map_err(|e| Error::Unreadable(e.to_string()))?
    {
        files.push(("state.users".to_owned(), bytes));
    }
    for (extension, limit, links) in KEYS {
        let path = source.state_file.with_extension(extension);
        let Some((file, extent)) = open(&path, links)? else {
            continue;
        };
        if extent.size > limit {
            return Err(failed(&path, ErrorKind::FileTooLarge.into()));
        }
        let mut bytes = Vec::new();
        file.take(limit)
            .read_to_end(&mut bytes)
            .map_err(|e| failed(&path, e))?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        files.push((name.into_owned(), bytes));
    }
    Ok(files)
}

/// Files taken as of one moment, whatever becomes of them after.
#[derive(Default)]
struct Taken {
    linked: HashMap<PathBuf, Extent>,
    /// Open, to copy to a path off the locks.
    held: Vec<(File, Extent, PathBuf)>,
}

impl Taken {
    fn take(
        dir: &Path,
        staging: &Path,
        link: impl Fn(&Path, &Path) -> std::io::Result<()>,
    ) -> Result<Self, Error> {
        let mut taken = Self::default();
        taken.link(dir, staging, link)?;
        // Damaged files set aside, which the server must keep knowing of.
        let kept = crate::saved_state::all_kept(dir).map_err(|e| failed(dir, e))?;
        // These may be links, as what loads them follows them.
        for path in kept.iter().chain([&dir.join(tasks::profiles::FILE_NAME)]) {
            match open(path, Links::Follow)? {
                Some((file, extent)) => {
                    let to = staging.join(path.file_name().unwrap_or_default());
                    taken.held.push((file, extent, to));
                }
                None if kept.contains(path) => {
                    return Err(failed(path, ErrorKind::NotFound.into()))
                }
                None => {}
            }
        }
        Ok(taken)
    }

    /// Links chats and members' photos into `staging` with `link`, or holds
    /// them open, as some filesystems have no links.
    fn link(
        &mut self,
        dir: &Path,
        staging: &Path,
        link: impl Fn(&Path, &Path) -> std::io::Result<()>,
    ) -> Result<(), Error> {
        for name in [CHATS, AVATARS] {
            let ours = |file: &str| held_in(name).is_some_and(|ours| ours(file));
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
                let kind = entry.file_type().map_err(|e| failed(&entry.path(), e))?;
                if !kind.is_file() || !entry.file_name().to_str().is_some_and(ours) {
                    continue;
                }
                let copy = to.join(entry.file_name());
                if link(&entry.path(), &copy).is_ok() {
                    let meta = std::fs::metadata(&copy).map_err(|e| failed(&copy, e))?;
                    self.linked.insert(copy, Extent::of(&meta));
                // None if an old chat was pruned just now.
                } else if let Some((file, extent)) = open(&entry.path(), Links::Refuse)? {
                    self.held.push((file, extent, copy));
                }
            }
        }
        Ok(())
    }

    /// Copies the files held open; returns the linked ones.
    fn copy(self) -> Result<HashMap<PathBuf, Extent>, Error> {
        for (file, extent, to) in self.held {
            check_canceled()?;
            let mut copy = File::create(&to).map_err(|e| failed(&to, e))?;
            let copied = std::io::copy(&mut file.take(extent.size), &mut copy)
                .map_err(|e| failed(&to, e))?;
            if copied != extent.size {
                return Err(Error::Failed(format!(
                    "{} got shorter while it was copied",
                    to.file_name().unwrap_or_default().to_string_lossy()
                )));
            }
            // Old chats are pruned by it.
            let _ = copy.set_modified(extent.modified);
        }
        Ok(self.linked)
    }
}

/// Refuses unless every epic in `files` has its folder in `staging`.
fn check_folders(files: &[(String, Vec<u8>)], staging: &Path) -> Result<(), Error> {
    let saved: epics::Saved = if let Some(saved) =
        crate::database::inspect(staging).map_err(|e| Error::Failed(format!("oodi.db: {e}")))?
    {
        saved.0
    } else if let Some((name, json)) = files.iter().find(|(name, _)| name == epics::FILE_NAME) {
        serde_json::from_slice(json).map_err(|e| Error::Failed(format!("{name}: {e}")))?
    } else {
        return Ok(());
    };
    let root = staging.join(epics::DIR_NAME);
    match saved
        .epics
        .iter()
        .find(|epic| !epics::folder_of(&root, epic.id).is_dir())
    {
        Some(epic) => Err(Error::Failed(format!(
            "the docs folder of epic E{} is missing: restore it, or delete the epic",
            epic.id
        ))),
        None => Ok(()),
    }
}

/// Refuses links that leave the state directory, as restoring does. `path` is
/// `dir`'s in the archive.
fn check_links(dir: &Path, path: &str) -> Result<(), Error> {
    for entry in std::fs::read_dir(dir).map_err(|e| failed(dir, e))? {
        let entry = entry.map_err(|e| failed(dir, e))?;
        let path = format!("{path}/{}", entry.file_name().to_string_lossy());
        let kind = entry.file_type().map_err(|e| failed(&entry.path(), e))?;
        if kind.is_dir() {
            check_links(&entry.path(), &path)?;
        } else if kind.is_symlink() {
            let target = std::fs::read_link(entry.path()).map_err(|e| failed(&entry.path(), e))?;
            if leaves(&path, &target.to_string_lossy()) {
                let name = path.strip_prefix("state/").unwrap_or(&path);
                return Err(Error::Failed(format!(
                    "{name} in the state directory links to {}, outside it, which can't be \
                     restored: remove the link",
                    target.display()
                )));
            }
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
        let ours = held_in(epics::DIR_NAME);
        if !name
            .to_str()
            .is_some_and(|name| ours.is_some_and(|ours| ours(name)))
        {
            continue;
        }
        let kind = entry.file_type().map_err(|e| failed(&entry.path(), e))?;
        if kind.is_dir() {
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
        check_canceled().map_err(CopyError::Failed)?;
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
            Err(CopyError::Gone(gone)) if place == Place::Docs && !in_git(&gone, from) => {}
            Err(error) => return Err(error),
            Ok(()) => {}
        }
    }
    Ok(())
}

/// Whether `path` is in a `.git` below `dir`.
fn in_git(path: &Path, dir: &Path) -> bool {
    let path = path.strip_prefix(dir).unwrap_or(path);
    path.components().any(|part| part.as_os_str() == ".git")
}
