//! Load the shared database and any legacy JSON still awaiting import.
//! Read all stores before making changes. A file that
//! exists but doesn't load is never overwritten, and nothing is pruned for
//! lack of its records: an unparsable file is moved aside (`set_aside`), and
//! one that can't be read stays, with saving off.
//!
//! A user's change that can't be saved is undone and refused (the stores'
//! `try_` functions). One the server makes itself can't always be undone, so
//! it stays in memory and `spawn` retries saving it.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::{database, epics, tasks, workspaces};

/// `handoff-version`'s exit status when a file doesn't load.
pub const DAMAGED_STATUS: i32 = 4;
/// What it prints before the reason. Servers up to 0.0.252 don't know the
/// status and say to restart, so `oodi upgrade` looks for this in their reply.
pub const UNLOADED: &str = "its saved state doesn't load: ";

fn write_db(
    db: &Mutex<database::Database>,
    commit: impl FnOnce(&mut database::Database) -> database::Result<()>,
) -> Result<(), String> {
    use tokio::runtime::{Handle, RuntimeFlavor};
    let write = || commit(&mut db.lock().unwrap()).map_err(|e| format!("oodi.db: {e}"));
    if Handle::try_current().is_ok_and(|h| h.runtime_flavor() == RuntimeFlavor::MultiThread) {
        tokio::task::block_in_place(write)
    } else {
        write()
    }
}

pub fn save_members(
    db: &Mutex<database::Database>,
    members: &crate::team::users::Store,
) -> Result<(), String> {
    write_db(db, |db| {
        db.commit_with_members(None, None, None, Some(members))
    })
}

/// Where a store saves.
#[derive(Default)]
pub(crate) enum StoreFile {
    /// Nowhere.
    #[default]
    Memory,
    Database(Arc<Mutex<database::Database>>),
    /// Nowhere, as a file couldn't be read: saving would replace it. Says why.
    Blocked(String),
}

impl StoreFile {
    /// Why the records in memory may lack some in the file, if they do.
    pub fn check(&self) -> Result<(), String> {
        match self {
            Self::Blocked(why) => Err(why.clone()),
            Self::Memory | Self::Database(_) => Ok(()),
        }
    }

    pub fn is_blocked(&self) -> bool {
        matches!(self, Self::Blocked(_))
    }
}

/// Why a store can't save, until it can again.
#[derive(Clone, Debug, PartialEq)]
pub struct Failure {
    pub error: String,
    /// Unix seconds of the first failure in a row, and of the last.
    pub since: u64,
    pub at: u64,
}

/// A store's file, and whether it has the store's records.
#[derive(Default)]
pub(crate) struct Saver {
    file: StoreFile,
    pending: bool,
    failure: Option<Failure>,
}

impl Saver {
    /// Saves nothing, saying `why`.
    pub fn off(why: &str) -> Self {
        Self::new(StoreFile::Blocked(why.into()), false)
    }

    /// `pending` if the records differ from the file already.
    pub fn new(file: StoreFile, pending: bool) -> Self {
        Self {
            file,
            pending,
            failure: None,
        }
    }

    pub fn database(&self) -> Option<Arc<Mutex<database::Database>>> {
        match &self.file {
            StoreFile::Database(db) => Some(db.clone()),
            _ => None,
        }
    }

    pub fn commit(
        &mut self,
        tasks: Option<&tasks::Saved>,
        epics: Option<&epics::Saved>,
        places: Option<&workspaces::Saved>,
    ) -> Result<(), String> {
        self.write(|db| db.commit(tasks, epics, places))
    }

    /// A failed server change stays in memory. Keep its audit identity too.
    pub fn retain(
        &mut self,
        tasks: Option<&tasks::Saved>,
        epics: Option<&epics::Saved>,
        places: Option<&workspaces::Saved>,
    ) -> Result<(), String> {
        self.write(|db| db.keep(tasks, epics, places))
    }

    /// Synchronous callers hold store locks. Let Tokio replace this worker
    /// while SQLite waits for a durable commit.
    fn write(
        &mut self,
        commit: impl FnOnce(&mut database::Database) -> database::Result<()>,
    ) -> Result<(), String> {
        let result = if let StoreFile::Database(db) = &self.file {
            write_db(db, commit)
        } else {
            self.check()
        };
        self.record(result)
    }

    pub(crate) fn record(&mut self, result: Result<(), String>) -> Result<(), String> {
        match result {
            Ok(()) => {
                self.pending = false;
                if self.failure.take().is_some() {
                    tracing::info!("saved oodi.db again");
                }
                Ok(())
            }
            Err(error) => {
                self.failed(error.clone());
                Err(error)
            }
        }
    }

    /// Records that saving failed. It's retried even if the change was
    /// undone, which tells when saving works again.
    pub fn failed(&mut self, error: String) {
        // Blocked stores only mark changes the server keeps.
        if self.file.is_blocked() {
            return;
        }
        self.pending = true;
        let at = tasks::now();
        match &mut self.failure {
            Some(failure) => {
                if failure.error != error {
                    tracing::warn!("cannot save {error}");
                }
                failure.error = error;
                failure.at = at;
            }
            None => {
                tracing::warn!("cannot save {error}");
                self.failure = Some(Failure {
                    error,
                    since: at,
                    at,
                });
            }
        }
    }

    /// Notes a change to save later.
    pub fn changed(&mut self) {
        self.pending = true;
    }

    /// Whether the file may lack changes.
    pub fn pending(&self) -> bool {
        self.pending
    }

    /// Whether the file may lack changes that it can take: nothing is ever
    /// saved to a blocked one.
    pub fn can_retry(&self) -> bool {
        self.pending && !self.file.is_blocked()
    }

    pub fn failing(&self) -> bool {
        self.failure.is_some()
    }

    /// `StoreFile::check`.
    pub fn check(&self) -> Result<(), String> {
        self.file.check()
    }

    /// Adds what Health tells of this store to `saving`.
    pub fn describe(&self, saving: &mut Saving) {
        if let StoreFile::Blocked(why) = &self.file {
            if !saving.off.contains(why) {
                saving.off.push(why.clone());
            }
        }
        if let Some(failure) = &self.failure {
            // One transaction can fail for several stores.
            if !saving.failures.iter().any(|f| f.error == failure.error) {
                saving.failures.push(failure.clone());
            }
        }
    }
}

/// Whether the stores can save.
#[derive(Default, Clone, Debug)]
pub struct Saving {
    /// Why a store's saving is off for this run.
    pub off: Vec<String>,
    pub failures: Vec<Failure>,
}

/// What to do with a change that can't be saved.
#[derive(Clone, Copy, PartialEq)]
pub enum Unsaved {
    /// Undo and refuse it.
    Undo,
    /// Keep it in memory, to save later.
    Keep,
}

/// A store whose changes can be staged.
pub(crate) trait Store {
    type Records: Clone + PartialEq;
    const WHAT: &'static str;

    fn parts(&mut self) -> (&mut Self::Records, &mut Saver);
    fn persist(&mut self) -> Result<(), String>;
}

/// Holds the lock until commit. Drop restores unpublished changes in memory.
pub(crate) struct Staged<'a, S: Store> {
    store: MutexGuard<'a, S>,
    /// Gone once finished.
    before: Option<S::Records>,
}

impl<'a, S: Store> Staged<'a, S> {
    pub fn new(mut store: MutexGuard<'a, S>) -> Self {
        let before = Some(store.parts().0.clone());
        Self { store, before }
    }

    pub fn records(&mut self) -> &mut S::Records {
        self.store.parts().0
    }

    fn changed(&mut self) -> bool {
        self.before.as_ref() != Some(self.store.parts().0)
    }

    /// Writes the change, if it is one.
    pub fn save(&mut self) -> Result<(), String> {
        if self.changed() {
            self.store.persist().map_err(|e| unsaved(S::WHAT, &e))?;
        }
        Ok(())
    }

    /// Keeps the saved change and unlocks the store. Returns whether there
    /// is one to publish.
    pub fn finish(mut self) -> bool {
        let changed = self.changed();
        self.before = None;
        changed
    }
}

impl<S: Store> Drop for Staged<'_, S> {
    fn drop(&mut self) {
        let Some(before) = self.before.take() else {
            return;
        };
        *self.store.parts().0 = before;
    }
}

impl Staged<'_, workspaces::Inner> {
    pub fn keep_with(
        &mut self,
        saver: &mut Saver,
        tasks: &tasks::Saved,
        epics: Option<&epics::Saved>,
    ) -> Result<(), String> {
        let (places, other) = self.store.parts();
        saver.changed();
        other.changed();
        other.record(saver.retain(Some(tasks), epics, Some(places)))
    }

    pub fn save_with(
        &mut self,
        saver: &mut Saver,
        tasks: Option<&tasks::Saved>,
        epics: Option<&epics::Saved>,
    ) -> Result<(), String> {
        let (places, other) = self.store.parts();
        other.check()?;
        let result = saver.commit(tasks, epics, Some(places));
        other.record(result)
    }
}

impl Staged<'_, epics::Inner> {
    pub fn save_all(
        &mut self,
        task_saver: &mut Saver,
        tasks: &tasks::Saved,
        places: &mut Staged<'_, workspaces::Inner>,
        removal: Option<&crate::team::users::Store>,
    ) -> Result<(), String> {
        let (epics, saver) = self.store.parts();
        let result = match removal {
            Some(members) => {
                saver.check()?;
                let (saved, other) = places.store.parts();
                other.check()?;
                other.record(task_saver.write(|db| {
                    db.commit_with_members(Some(tasks), Some(epics), Some(saved), Some(members))
                }))
            }
            None => {
                saver.changed();
                places.keep_with(task_saver, tasks, Some(epics))
            }
        };
        saver.record(result)
    }

    pub fn save_with_places(
        &mut self,
        places: &mut Staged<'_, workspaces::Inner>,
    ) -> Result<(), String> {
        let (saved, saver) = self.store.parts();
        places
            .save_with(saver, None, Some(saved))
            .map_err(|e| unsaved("epics and workspaces", &e))
    }
}

/// The error for a change to `what` that was undone.
pub(crate) fn unsaved(what: &str, error: &str) -> String {
    format!(
        "oodi couldn't save its {what} ({error}), so this change wasn't made. Fix that, then try \
         again"
    )
}

const RETRY_EVERY: std::time::Duration = std::time::Duration::from_secs(5);

/// Retries failed saves until they work.
pub fn spawn(state: crate::AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(RETRY_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            // The runner flushes batched usage.
            if !state.read().await.saving().failures.is_empty() {
                let state = state.clone();
                let _ =
                    tokio::task::spawn_blocking(move || state.blocking_read().save_pending()).await;
            }
        }
    })
}

/// A store's records as loaded.
pub(crate) struct Stored<T> {
    pub value: T,
    pub file: StoreFile,
    /// False while records may be missing: the file couldn't be read, or a
    /// damaged one set aside, now or at an earlier start, is still there.
    pub complete: bool,
    /// New records are numbered from here at least, past any in a file that
    /// didn't load (`floor`).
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

impl Loaded {
    pub fn database(&self) -> Result<Arc<Mutex<database::Database>>, String> {
        match &self.tasks.file {
            StoreFile::Database(db) => Ok(db.clone()),
            _ => Err("team mode needs a writable database".into()),
        }
    }

    pub fn restore(self, mgr: &mut crate::session::manager::SessionManager, dir: &Path) {
        if let StoreFile::Blocked(reason) = &self.tasks.file {
            mgr.automation.block(reason);
        }
        mgr.set_state_report(self.report);
        mgr.tasks.restore(dir, self.tasks, self.workspaces);
        tasks::restore_retired_pauses(mgr);
        epics::restore_and_prune(mgr, dir, self.epics);
    }
}

#[derive(Clone)]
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

/// The files as read once, so what's checked is what loads.
pub(crate) struct Files {
    tasks: Read<tasks::File>,
    workspaces: Read<workspaces::Saved>,
    epics: Read<epics::Saved>,
    database: bool,
    legacy: bool,
    dir: PathBuf,
}

impl Files {
    /// Startup holds the profile lock, so SQLite can recover a hot journal.
    pub fn read(dir: &Path) -> Result<Self, String> {
        let db = database::startup(dir).map_err(|e| database::message(dir, e))?;
        Ok(Self::records(dir, db))
    }

    fn inspect(dir: &Path) -> Result<Self, String> {
        let db = database::inspect(dir).map_err(|e| database::message(dir, e))?;
        Ok(Self::records(dir, db))
    }

    fn records(dir: &Path, db: Option<(epics::Saved, Option<database::Pair>)>) -> Self {
        let database = db.is_some();
        let (epics, pair) = match db {
            Some((saved, pair)) => (Read::Parsed(saved), pair),
            None => (
                Read::of(&dir.join(epics::FILE_NAME), |b| serde_json::from_slice(b)),
                None,
            ),
        };
        let legacy = pair.is_none();
        let (tasks, workspaces) = match pair {
            Some(pair) => (
                Read::Parsed(tasks::File {
                    saved: pair.tasks,
                    ..Default::default()
                }),
                Read::Parsed(pair.places),
            ),
            None => (
                Read::of(&dir.join(tasks::FILE_NAME), tasks::File::parse),
                Read::of(&dir.join(workspaces::FILE_NAME), |b| {
                    serde_json::from_slice(b)
                }),
            ),
        };
        Self {
            dir: dir.into(),
            database,
            legacy,
            tasks,
            workspaces,
            epics,
        }
    }
}

/// Whether every file in `dir` loads or is missing, changing nothing.
pub fn check(dir: &Path) -> Result<(), String> {
    Files::inspect(dir)?.check()
}

/// The old server still owns the profile. Never write its database.
pub fn check_upgrade(dir: &Path, team: bool) -> Result<(), String> {
    Files::inspect(dir)?.preflight(true, team)
}

/// Reads and loads the files in `dir`.
#[cfg(test)]
pub(crate) fn load(dir: &Path) -> Loaded {
    Files::read(dir).unwrap().load(dir, false).unwrap()
}

impl Files {
    /// Whether every file loaded or is missing. The error is one line.
    fn check_json(&self) -> Result<(), String> {
        let errors: Vec<_> = [
            self.tasks.error(),
            self.workspaces.error(),
            self.epics.error(),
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

    pub fn check(&self) -> Result<(), String> {
        self.preflight(false, true)
    }

    fn preflight(&self, upgrade: bool, team: bool) -> Result<(), String> {
        self.check_json()?;

        let mut report = Report::default();
        let mut tasks = settle(
            self.dir.join(tasks::FILE_NAME),
            self.tasks.clone(),
            "tasks",
            &mut report,
        );
        let mut places = settle(
            self.dir.join(workspaces::FILE_NAME),
            self.workspaces.clone(),
            "workspaces",
            &mut report,
        );
        let empty = epics::Saved::default();
        let saved = match &self.epics {
            Read::Parsed(value) => value,
            _ => &empty,
        };
        tasks.value.prepare(
            &mut places.value,
            saved,
            tasks.complete,
            self.legacy,
            tasks.next_id,
            places.next_id,
        );
        let pair = database::Pair {
            tasks: tasks.value.saved,
            places: places.value,
        };
        if upgrade && !self.database {
            database::try_import(&self.dir, saved, &pair, team)
        } else {
            database::check_import(&self.dir, self.database, saved, &pair, team)
        }
        .map_err(|e| {
            format!(
                "cannot import tasks.json, workspaces.json, epics.json or state.users into {}: {e}",
                self.dir.join(database::NAME).display()
            )
        })
    }

    /// Settles what didn't load, read from `dir`, which the caller has held
    /// the profile lock for since.
    pub fn load(self, dir: &Path, team: bool) -> Result<Loaded, String> {
        let files = self;
        let mut report = Report::default();
        let pair = "tasks, workspaces or epics";
        let mut tasks = settle(dir.join(tasks::FILE_NAME), files.tasks, pair, &mut report);
        let mut workspaces = settle(
            dir.join(workspaces::FILE_NAME),
            files.workspaces,
            pair,
            &mut report,
        );
        let mut epics = settle(dir.join(epics::FILE_NAME), files.epics, pair, &mut report);
        tasks.value.prepare(
            &mut workspaces.value,
            &epics.value,
            tasks.complete,
            files.legacy,
            tasks.next_id,
            workspaces.next_id,
        );
        // Lost epic records must not let a later epic claim old work.
        if let Some(last) = tasks
            .value
            .saved
            .tasks
            .iter()
            .flat_map(|t| [t.epic, t.epic_logged])
            .flatten()
            .chain(
                workspaces
                    .value
                    .workspaces
                    .iter()
                    .filter_map(|w| w.owner?.epic()),
            )
            .max()
        {
            epics.next_id = epics.next_id.max(last.saturating_add(1));
        }
        let mut blocked = [&tasks.file, &workspaces.file, &epics.file]
            .into_iter()
            .find_map(|file| file.check().err());
        if blocked.is_none() {
            let pair = database::Pair {
                tasks: tasks.value.saved.clone(),
                places: workspaces.value.clone(),
            };
            let initial = (!files.database).then_some(&epics.value);
            match database::Database::open(dir, initial, &pair, team) {
                Ok(db) => {
                    epics.value = db.saved().clone();
                    archive_legacy(dir, epics::FILE_NAME, files.database, &db, &mut report);
                    for name in [tasks::FILE_NAME, workspaces::FILE_NAME] {
                        archive_legacy(dir, name, !files.legacy, &db, &mut report);
                    }
                    let shared = Arc::new(Mutex::new(db));
                    tasks.file = StoreFile::Database(shared.clone());
                    workspaces.file = StoreFile::Database(shared.clone());
                    epics.file = StoreFile::Database(shared);
                }
                Err(e) if !team && files.legacy => {
                    let reason = format!(
                        "oodi couldn't initialize {}: {e}",
                        dir.join(database::NAME).display()
                    );
                    report.errors.push(format!(
                        "{reason}. Automation is blocked. oodi can't save tasks, workspaces or epics. \
                         Fix the problem and restart oodi to retry."
                    ));
                    blocked = Some(reason);
                    epics.complete = false;
                }
                Err(e) => return Err(database::message(dir, e)),
            }
        }
        if let Some(why) = blocked {
            for file in [&mut tasks.file, &mut workspaces.file, &mut epics.file] {
                *file = StoreFile::Blocked(why.clone());
            }
        }
        for error in &report.errors {
            tracing::error!("{error}");
        }
        Ok(Loaded {
            tasks,
            workspaces,
            epics,
            report,
        })
    }
}

/// Also finish a rename interrupted after publishing the database.
fn archive_legacy(
    dir: &Path,
    name: &str,
    skipped: bool,
    db: &database::Database,
    report: &mut Report,
) {
    let legacy = dir.join(name);
    if legacy.is_file() {
        let skipped = skipped
            && !db.imported(dir, name).unwrap_or_else(|e| {
                tracing::warn!("cannot tell whether {name} was imported: {e}");
                false
            });
        let mut to = dir.join(format!("{name}.imported"));
        if to.symlink_metadata().is_ok() {
            to = dir.join(format!("{name}.imported-{}", uuid::Uuid::new_v4()));
        }
        match std::fs::rename(&legacy, &to) {
            Ok(()) => {
                crate::persistence::sync_parent(&legacy);
                if let Err(e) = db.renamed(name) {
                    tracing::warn!("cannot note that {name} was renamed: {e}");
                }
                if skipped {
                    report.errors.push(format!(
                        "oodi uses oodi.db, so it moved {name} to {} without reading it. \
                         Restore a backup to recover missing records.",
                        to.display()
                    ));
                }
            }
            Err(e) => report.errors.push(format!(
                "oodi.db is in use but oodi couldn't rename {}: {e}",
                legacy.display()
            )),
        }
    }
}

/// Moves the file at `path` aside if it's damaged. `what` isn't saved if it
/// can't be read.
fn settle<T: Default>(path: PathBuf, read: Read<T>, what: &str, report: &mut Report) -> Stored<T> {
    let mut block = |error: String| {
        report.errors.push(format!(
            "{error}. It started without that file and won't save {what}, so your changes to \
             them are refused. Automation is blocked. Fix the file, then restart oodi."
        ));
        StoreFile::Blocked(format!("{error} when it started"))
    };
    let (value, file) = match read {
        Read::Missing => (T::default(), StoreFile::Memory),
        Read::Parsed(value) => (value, StoreFile::Memory),
        Read::Unreadable(error) => (T::default(), block(error)),
        Read::Damaged(error) => match set_aside(&path) {
            Ok(kept) => {
                report.errors.push(format!(
                    "{error}. oodi started without it and kept it as {}.",
                    kept.display()
                ));
                (T::default(), StoreFile::Memory)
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
        next_id: kept
            .iter()
            .map(|file| floor(file))
            // Its numbers are unknown for now.
            .chain(file.is_blocked().then(tasks::now))
            .max()
            .unwrap_or(0),
        file,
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

/// Every damaged copy in `dir`.
pub(crate) fn all_kept(dir: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut all = Vec::new();
    for name in [tasks::FILE_NAME, workspaces::FILE_NAME, epics::FILE_NAME] {
        all.extend(kept_files(&dir.join(name))?);
    }
    Ok(all)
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

/// A number past every record's in the damaged copy `kept`: its `next_id`.
/// Without one, records may be lost that nothing tells of, so the number is
/// the Unix time it was set aside. That is past any number given out
/// before, and numbers from there stay behind the clock.
fn floor(kept: &Path) -> u64 {
    let numbers = std::fs::read(kept)
        .map(|bytes| Numbers::of(&bytes))
        .unwrap_or_default();
    let past_records = numbers.last.map_or(0, |id| id + 1);
    let next = numbers.next.unwrap_or_else(|| {
        let name = kept.file_name().unwrap_or_default().to_string_lossy();
        name.rsplit_once(".damaged-")
            .and_then(|(_, time)| time.split('-').next()?.parse().ok())
            .filter(|time| *time <= MAX_ID)
            .unwrap_or_else(tasks::now)
    });
    next.max(past_records)
}

/// The largest number JavaScript holds exactly; more is damage.
const MAX_ID: u64 = (1 << 53) - 1;

/// What a damaged store says of its numbers, as far as it's JSON.
#[derive(Default, Debug, PartialEq)]
struct Numbers {
    /// The top-level `next_id`.
    next: Option<u64>,
    /// The highest `id` of a record: an object in a top-level array.
    last: Option<u64>,
}

impl Numbers {
    /// Reads `bytes` token by token, as a parser gives up at the damage.
    fn of(bytes: &[u8]) -> Self {
        let mut found = Self::default();
        let mut open = Vec::new();
        let (mut text, mut key): (&[u8], &[u8]) = (b"", b"");
        let mut at = 0;
        while let Some(&byte) = bytes.get(at) {
            let start = at;
            at += 1;
            match byte {
                b'"' => {
                    while bytes.get(at).is_some_and(|b| *b != b'"') {
                        at += if bytes[at] == b'\\' { 2 } else { 1 };
                    }
                    text = bytes.get(start + 1..at).unwrap_or_default();
                    at += 1;
                }
                b':' => key = std::mem::take(&mut text),
                b',' => key = b"",
                b'{' | b'[' => {
                    open.push(byte);
                    key = b"";
                }
                b'}' | b']' => {
                    open.pop();
                    key = b"";
                }
                b'0'..=b'9' | b'-' => {
                    while bytes
                        .get(at)
                        .is_some_and(|b| b.is_ascii_alphanumeric() || b"+-.".contains(b))
                    {
                        at += 1;
                    }
                    let number = std::str::from_utf8(&bytes[start..at])
                        .ok()
                        .and_then(|number| number.parse().ok())
                        // Cut off at the end, it may lack digits.
                        .filter(|number| at < bytes.len() && *number <= MAX_ID);
                    match (&open[..], key) {
                        (b"{", b"next_id") => found.next = found.next.max(number),
                        (b"{[{", b"id") => found.last = found.last.max(number),
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epics::Scratch;
    use crate::session::manager::SessionManager;
    use crate::tasks::create;
    use crate::tasks::tests::{manager, spec};
    use crate::workspaces::{Owner, Workspace, WorkspacePhase};

    const LEGACY: [&str; 3] = [tasks::FILE_NAME, workspaces::FILE_NAME, epics::FILE_NAME];

    fn legacy() -> Scratch {
        let source = saved();
        let dir = Scratch::new();
        for name in LEGACY {
            std::fs::write(dir.path().join(name), contents(source.path(), name)).unwrap();
        }
        dir
    }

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
        LEGACY
            .iter()
            .filter(|n| **n != name)
            .map(|n| contents(dir, n))
            .collect()
    }

    /// The records under another name, as from another version.
    fn renamed(bytes: &[u8]) -> Vec<u8> {
        let mut value: serde_json::Value = serde_json::from_slice(bytes).unwrap();
        let file = value.as_object_mut().unwrap();
        let name = file.keys().find(|key| *key != "next_id").unwrap().clone();
        let records = file.remove(&name).unwrap();
        file.insert(format!("{name}z"), records);
        serde_json::to_vec(&value).unwrap()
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
        for name in LEGACY {
            for damage in [truncated, incompatible, renamed] {
                let dir = legacy();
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

                // Stale JSON after import is never parsed.
                std::fs::write(&path, "").unwrap();
                let (_, report) = start(dir.path());
                assert_eq!(report.kept.len(), 1);
                assert!(report.errors[0].contains("without reading"));
                assert!(report.errors[0].contains(name));
                assert_eq!(std::fs::read(kept).unwrap(), damaged);
            }
        }
    }

    #[test]
    fn an_import_cut_short_before_the_renames_is_complete() {
        for renamed in 0..=LEGACY.len() {
            let dir = legacy();
            let files = Files::read(dir.path()).unwrap();
            let (Read::Parsed(tasks), Read::Parsed(places), Read::Parsed(epics)) =
                (files.tasks, files.workspaces, files.epics)
            else {
                panic!("a file didn't load")
            };
            let pair = database::Pair {
                tasks: tasks.saved,
                places,
            };
            // Killed once the database had its name.
            drop(database::Database::open(dir.path(), Some(&epics), &pair, false).unwrap());
            let path = |name: &str| dir.path().join(name);
            for name in &LEGACY[..renamed] {
                std::fs::rename(path(name), path(&format!("{name}.imported"))).unwrap();
            }
            let (mgr, report) = start(dir.path());
            assert!(report.errors.is_empty(), "{:?}", report.errors);
            assert_eq!(change(&mgr), (4, 4, 4));
            drop(mgr);
            for name in LEGACY {
                assert!(!path(name).exists());
                // Put back, it's another file.
                std::fs::copy(path(&format!("{name}.imported")), path(name)).unwrap();
            }
            let (mgr, report) = start(dir.path());
            // A crash can also come between a rename and its note.
            let unread = LEGACY.len() - renamed;
            assert!(report.errors.len() >= unread, "{:?}", report.errors);
            assert!(report.errors.iter().all(|e| e.contains("without reading")));
            assert!(mgr.tasks.get(4).is_some());
        }
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_files_stay_and_are_not_saved_to() {
        for name in LEGACY {
            let dir = legacy();
            let path = dir.path().join(name);
            let good = std::fs::read(&path).unwrap();
            let before = others(dir.path(), name);
            // On a disk that's gone for now: unreadable even to root.
            let disk = dir.path().join("disk");
            let gone = dir.path().join("gone");
            std::fs::create_dir(&disk).unwrap();
            std::fs::rename(&path, disk.join(name)).unwrap();
            std::os::unix::fs::symlink(disk.join(name), &path).unwrap();
            std::fs::rename(&disk, &gone).unwrap();
            assert!(check(dir.path()).unwrap_err().contains("can't read"));
            let (mgr, report) = start(dir.path());
            assert!(report.kept.is_empty());
            assert!(report.errors[0].contains(&path.display().to_string()));
            // A user's changes are refused, and the server's own kept.
            assert!(create(&mgr, spec()).unwrap_err().contains("can't read"));
            assert!(mgr.epics.reserve().unwrap_err().contains("can't read"));
            mgr.workspaces.transact(|saved| {
                saved.insert(|id| Workspace::new(id, "t".into(), "/r".into(), None))
            });
            // Off, which isn't a failure to retry.
            let saving = mgr.saving();
            assert_eq!((saving.off.len(), saving.failures.len()), (1, 0));
            mgr.tasks.flush();
            mgr.tasks.stop();
            assert!(mgr.save_pending().unwrap_err().contains("can't read"));
            std::fs::rename(&gone, &disk).unwrap();
            assert!(std::fs::symlink_metadata(&path).unwrap().is_symlink());
            assert_eq!(std::fs::read(&path).unwrap(), good, "{name}");
            assert_eq!(others(dir.path(), name), before);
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
        assert!(create(&mgr, spec()).is_err());
        assert!(mgr.epics.reserve().is_err());
        assert!(std::fs::symlink_metadata(&path).unwrap().is_symlink());
    }

    fn contents(dir: &Path, name: &str) -> Vec<u8> {
        if !dir.join(database::NAME).exists() {
            return std::fs::read(dir.join(name)).unwrap();
        }
        let (epics, pair) = database::inspect(dir).unwrap().unwrap();
        let pair = pair.unwrap();
        match name {
            tasks::FILE_NAME => serde_json::to_vec_pretty(&pair.tasks),
            workspaces::FILE_NAME => serde_json::to_vec_pretty(&pair.places),
            _ => serde_json::to_vec_pretty(&epics),
        }
        .unwrap()
    }

    #[test]
    fn user_changes_that_cannot_be_saved_are_undone() {
        let dir = saved();
        let (mgr, _) = start(dir.path());
        let files = || LEGACY.map(|name| contents(dir.path(), name));
        let all = |mgr: &SessionManager| {
            let epics = serde_json::to_value(mgr.epics.list()).unwrap();
            (mgr.tasks.list(), mgr.workspaces.list(), epics)
        };
        let (before, on_disk) = (all(&mgr), files());
        let locks = database::block(dir.path());
        let mut events = mgr.events().subscribe();

        let error = create(&mgr, spec()).unwrap_err();
        assert!(error.contains("couldn't save its tasks"), "{error}");
        let edit = mgr.tasks.try_update(1, |task| {
            task.title = "Edited".into();
            Ok::<_, String>(())
        });
        assert!(edit.is_err());
        assert!(mgr.tasks.set_epic(1, Some(1), &mgr.epics).is_err());
        assert!(mgr
            .workspaces
            .try_transact(|saved| Ok(saved.insert(|id| Workspace::new(
                id,
                "t".into(),
                "/r".into(),
                None
            ))))
            .is_err());
        assert!(mgr.epics.reserve().is_err());
        assert!(mgr.epics.add(epics::new_epic(9, "E".into(), None)).is_err());
        assert!(mgr
            .epics
            .try_update(1, |epic| {
                epic.title = "Edited".into();
                Ok(())
            })
            .is_err());
        assert!(all(&mgr) == before);
        assert!(files() == on_disk);
        // Nobody was told of them.
        assert!(events.try_recv().is_err());
        assert_eq!(mgr.saving().failures.len(), 1);
        assert!(mgr.check_saving().is_err());

        // Their numbers weren't used up, and retrying clears the failures.
        drop(locks);

        mgr.save_pending().unwrap();
        assert!(mgr.saving().failures.is_empty());
        assert_eq!(change(&mgr), (4, 4, 4));
    }

    #[test]
    fn the_servers_own_changes_are_kept_and_retried() {
        let name = database::NAME;
        let dir = saved();
        let (mgr, _) = start(dir.path());
        let _lock = database::block(dir.path());
        mgr.tasks.update(1, |task| task.title = "Pushed".into());
        mgr.workspaces.update(1, |ws| ws.title = "Pushed".into());
        mgr.epics.update(1, |epic| epic.title = "Pushed".into());
        // A refused change doesn't take the kept ones with it.
        let _ = mgr.tasks.try_update(1, |_| Err::<(), _>("refused"));
        let titles = |mgr: &SessionManager| {
            [
                mgr.tasks.get(1).unwrap().title,
                mgr.workspaces.get(1).unwrap().title,
                mgr.epics.get(1).unwrap().title,
            ]
        };
        assert_eq!(titles(&mgr), ["Pushed"; 3]);
        assert_ne!(titles(&start(dir.path()).0), ["Pushed"; 3], "{name}");
        // A backup has what the file lacks.
        let copy = Scratch::new();
        mgr.tasks.backup(&mgr.epics, copy.path()).unwrap();
        assert_eq!(titles(&start(copy.path()).0), ["Pushed"; 3]);
        let pair = database::inspect(copy.path()).unwrap().unwrap().1.unwrap();
        assert!(pair.tasks.stopped_at.is_some());
        let failures = mgr.saving().failures;
        assert_eq!(failures.len(), 1, "{failures:?}");
        assert!(failures[0].error.contains(name), "{failures:?}");
        assert!(mgr.save_pending().unwrap_err().contains(name));
        assert_eq!(mgr.saving().failures[0].since, failures[0].since);

        drop(_lock);

        mgr.save_pending().unwrap();
        assert!(mgr.saving().failures.is_empty());
        assert_eq!(titles(&start(dir.path()).0), ["Pushed"; 3], "{name}");
    }

    #[tokio::test(start_paused = true)]
    async fn failed_saves_are_retried_by_themselves() {
        let dir = saved();
        let state = shared(start(dir.path()).0);
        let retries = spawn(state.clone());
        let lock = database::block(dir.path());
        state
            .read()
            .await
            .tasks
            .update(1, |task| task.title = "Pushed".into());
        tokio::time::sleep(RETRY_EVERY * 2).await;
        assert_eq!(state.read().await.saving().failures.len(), 1);
        drop(lock);
        tokio::time::sleep(RETRY_EVERY * 2).await;
        assert!(state.read().await.saving().failures.is_empty());
        assert_eq!(start(dir.path()).0.tasks.get(1).unwrap().title, "Pushed");
        retries.abort();
        let _ = retries.await;
    }

    #[test]
    fn stopping_saves_what_failed_before() {
        let dir = saved();
        let (mgr, _) = start(dir.path());
        let locks = database::block(dir.path());
        mgr.tasks.update(1, |task| task.title = "Pushed".into());
        mgr.workspaces.update(1, |ws| ws.title = "Pushed".into());
        mgr.epics.update(1, |epic| epic.title = "Pushed".into());
        drop(locks);

        mgr.tasks.stop();
        mgr.save_pending().unwrap();
        let (mgr, _) = start(dir.path());
        assert_eq!(mgr.tasks.get(1).unwrap().title, "Pushed");
        assert_eq!(mgr.workspaces.get(1).unwrap().title, "Pushed");
        assert_eq!(mgr.epics.get(1).unwrap().title, "Pushed");
    }

    #[tokio::test]
    async fn actions_that_cannot_be_saved_have_no_effect() {
        use crate::tasks::{act, MergeMode, Phase, TaskAction};
        let dir = saved();
        let state = shared(start(dir.path()).0);
        {
            let mgr = state.read().await;
            mgr.tasks.update(1, |task| task.phase = Phase::Running);
            mgr.tasks.update(2, |task| task.phase = Phase::Canceled);
        }
        let before = state.read().await.tasks.list();
        let lock = database::block(dir.path());
        for (id, action) in [
            (
                1,
                TaskAction::Cancel {
                    keep_workspace: false,
                },
            ),
            (
                1,
                TaskAction::SetMerge {
                    merge: MergeMode::Auto,
                },
            ),
            (
                2,
                TaskAction::CleanUp {
                    keep_branch: false,
                    programs: None,
                },
            ),
            (2, TaskAction::Delete),
            (2, TaskAction::Duplicate),
        ] {
            let described = format!("{action:?}");
            let error = act(&state, id, action).await.unwrap_err();
            assert!(error.contains("couldn't save"), "{described}: {error}");
            assert!(state.read().await.tasks.list() == before, "{described}");
        }
        let ws = state.read().await.workspaces.get(2).unwrap();
        assert_eq!(ws.phase, WorkspacePhase::Active);
        drop(lock);
        act(&state, 2, TaskAction::Delete).await.unwrap();
        assert!(state.read().await.tasks.get(2).is_none());
    }

    /// Everything in memory and on disk, to see that nothing changed.
    fn snapshot(mgr: &SessionManager, dir: &Path) -> (serde_json::Value, Vec<Vec<u8>>) {
        let panes = mgr.sessions.iter().flat_map(|s| &s.windows);
        let panes: Vec<_> = panes.flat_map(|w| &w.panes).map(|p| p.id).collect();
        let memory = serde_json::json!([mgr.epics.list(), mgr.workspaces.list(), panes]);
        let files = LEGACY.map(|name| contents(dir, name));
        (memory, files.to_vec())
    }

    fn shared(mgr: SessionManager) -> crate::AppState {
        std::sync::Arc::new(tokio::sync::RwLock::new(mgr))
    }

    #[tokio::test]
    async fn deletion_excludes_planners_and_detaches_any_remaining_workspace() {
        let dir = saved();
        let state = shared(start(dir.path()).0);
        let ws = {
            let mgr = state.read().await;
            mgr.epics.claim(1).unwrap();
            mgr.workspaces.transact(|places| {
                places.insert(|id| Workspace {
                    phase: WorkspacePhase::Active,
                    repo_root: Some("/r".into()),
                    ..Workspace::new(id, "planner".into(), "/r".into(), None)
                })
            })
        };
        let repo = Some(dir.path().to_string_lossy().into_owned());
        for error in [
            epics::planner::start(&state, 1, repo, None, None)
                .await
                .unwrap_err(),
            epics::planner::adopt(&state, 1, ws).await.unwrap_err(),
        ] {
            assert!(error.contains("being deleted"), "{error}");
        }
        {
            let mgr = state.read().await;
            // Simulate an owner acquired after the claim.
            mgr.workspaces
                .update(ws, |w| w.owner = Some(Owner::Epic(1)));
            mgr.tasks.forget_epic(&mgr.epics, 1);
            mgr.save_pending().unwrap();
            change(&mgr);
        }
        let (mgr, _) = start(dir.path());
        assert!(mgr.epics.get(1).is_none());
        assert_eq!(mgr.workspaces.get(ws).unwrap().owner, None);

        mgr.workspaces
            .update(ws, |w| w.owner = Some(Owner::Epic(2)));
        let state = shared(mgr);
        let error = epics::control::delete(&state, 2).await.unwrap_err();
        assert!(error.contains("planner"), "{error}");
        assert!(!state.read().await.epics.claimed(2));
    }

    #[tokio::test]
    async fn cleanup_after_workspace_loss_finishes_ready_and_merged_tasks() {
        use tasks::{Phase, TaskAction};
        let dir = legacy();
        let path = dir.path().join(workspaces::FILE_NAME);
        std::fs::write(path, "").unwrap();
        let (mgr, report) = start(dir.path());
        mgr.tasks.update(1, |t| t.phase = Phase::Ready);
        mgr.tasks.update(2, |t| t.phase = Phase::Merged);
        let cleanup = TaskAction::CleanUp {
            keep_branch: false,
            programs: None,
        };
        let error = tasks::act(&shared(mgr), 1, cleanup.clone())
            .await
            .unwrap_err();
        assert!(error.contains("Restore a backup"), "{error}");
        std::fs::remove_file(&report.kept[0]).unwrap();
        let state = shared(start(dir.path()).0);
        for id in [1, 2] {
            tasks::act(&state, id, cleanup.clone()).await.unwrap();
        }
        let (mgr, _) = start(dir.path());
        for id in [1, 2] {
            let task = mgr.tasks.get(id).unwrap();
            assert_eq!(task.phase, Phase::Done);
            assert!(task.finished_at.is_some());
            assert_eq!(task.workspace, Some(id));
        }
        assert!(mgr.workspaces.list().is_empty());
    }

    #[tokio::test]
    async fn a_planner_that_cannot_be_saved_leaves_no_trace() {
        let name = database::NAME;
        let dir = saved();
        let state = shared(start(dir.path()).0);
        let adopted = {
            let mgr = state.read().await;
            mgr.workspaces.transact(|saved| {
                saved.insert(|id| Workspace {
                    phase: WorkspacePhase::Active,
                    repo_root: Some("/r".into()),
                    quiet_since: Some(5),
                    ..Workspace::new(id, "t".into(), "/r".into(), None)
                })
            })
        };
        let before = snapshot(&*state.read().await, dir.path());
        let mut events = state.read().await.events().subscribe();
        let _lock = database::block(dir.path());
        let repo = Some(dir.path().to_string_lossy().into_owned());
        let error = epics::planner::start(&state, 1, repo, Some(true), None)
            .await
            .unwrap_err();
        assert!(error.contains("couldn't save"), "{error}");
        let error = epics::planner::adopt(&state, 1, adopted).await.unwrap_err();
        assert!(error.contains("couldn't save"), "{error}");
        // Not even for a moment.
        assert!(events.try_recv().is_err());
        let mgr = state.read().await;
        assert!(snapshot(&mgr, dir.path()) == before, "{name}");
        drop(_lock);

        mgr.save_pending().unwrap();
        assert!(snapshot(&mgr, dir.path()) == before, "{name}");
        let next = mgr
            .workspaces
            .transact(|saved| saved.insert(|id| Workspace::new(id, "t".into(), "/r".into(), None)));
        assert_eq!(next, adopted + 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_planner_restart_that_cannot_be_saved_changes_nothing() {
        use crate::session::{AgentState, AgentStatus};
        for phase in [WorkspacePhase::Error, WorkspacePhase::Active] {
            let name = database::NAME;
            let dir = saved();
            let mut mgr = start(dir.path()).0;
            mgr.create_session(None).await;
            let window = &mgr.sessions[0].windows[0];
            let (window, pane) = (window.id, window.panes[0].id);
            mgr.workspaces.transact(|saved| {
                saved.insert(|id| Workspace {
                    phase,
                    window_id: Some(window),
                    shell_pane: Some(pane),
                    ..Workspace::new(id, "t".into(), "/r".into(), Some(Owner::Epic(1)))
                })
            });
            mgr.epics
                .update(1, |e| e.planner = Some(Default::default()));
            // Busy, so a new agent would get a pane beside it.
            let status = AgentStatus {
                state: AgentState::Working,
                agent: Some("codex".into()),
                ..Default::default()
            };
            mgr.set_agent_status(pane, status);
            let state = shared(mgr);
            let before = snapshot(&*state.read().await, dir.path());
            let _lock = database::block(dir.path());
            let spec = tasks::AgentSpec {
                cli: tasks::AgentCli::Claude,
                model: Some("m".into()),
                effort: None,
            };
            let error = epics::planner::start(&state, 1, None, None, Some(spec))
                .await
                .unwrap_err();
            assert!(error.contains("couldn't save"), "{phase:?} {error}");
            let after = snapshot(&*state.read().await, dir.path());
            assert!(after == before, "{phase:?} {name}");
        }
    }

    #[test]
    fn workspaces_of_lost_tasks_stay_until_the_damaged_file_goes() {
        let dir = Scratch::new();
        let mut places = workspaces::Saved::default();
        places.insert(|id| Workspace::new(id, "t".into(), "/r".into(), Some(Owner::Task(7))));
        std::fs::write(
            dir.path().join(workspaces::FILE_NAME),
            serde_json::to_vec(&places).unwrap(),
        )
        .unwrap();
        std::fs::write(dir.path().join(tasks::FILE_NAME), "").unwrap();
        for _ in 0..2 {
            assert_eq!(start(dir.path()).0.workspaces.list().len(), 1);
        }
        let (mgr, report) = start(dir.path());
        assert!(create(&mgr, spec()).unwrap() > 7);
        std::fs::remove_file(&report.kept[0]).unwrap();
        assert!(start(dir.path()).0.workspaces.list().is_empty());
    }

    #[test]
    fn numbers_are_read_from_damaged_files() {
        let of = |text: &str| {
            let numbers = Numbers::of(text.as_bytes());
            (numbers.next, numbers.last)
        };
        assert_eq!(
            of("{\n  \"next_id\": 136,\n  \"tasks\": [{"),
            (Some(136), None)
        );
        assert_eq!(of("{\"next_id\" :\t5}"), (Some(5), None));
        assert_eq!(of("{\"next_id\": 4294967300, "), (Some(4294967300), None));
        // Cut off in the number, or nonsense.
        assert_eq!(of("{\"next_id\": 13"), (None, None));
        assert_eq!(of("{\"next_id\": 99999999999999999999, "), (None, None));
        assert_eq!(of("{\"next_id\": \"5\", "), (None, None));
        // Records' own numbers, not those in text or deeper.
        let records = r#"{"next_id": -2, "tasks": [{"id": 3, "title": "\"id\": 9, {[\\", "steps": [{"id": 70}]}, {"id": 8, "workspace": {"id": 90}, "x": [{"next_id": 80}"#;
        assert_eq!(of(records), (None, Some(8)));
        assert_eq!(of(""), (None, None));
        assert_eq!(of("]}\"\\"), (None, None));
    }

    /// Alone, so no other file tells of the numbers used.
    #[test]
    fn numbers_are_not_reused_after_damage() {
        let standalone = |mgr: &SessionManager| {
            mgr.workspaces.transact(|saved| {
                saved.insert(|id| Workspace::new(id, "t".into(), "/r".into(), None))
            })
        };
        let path = |dir: &Scratch| dir.path().join(workspaces::FILE_NAME);
        for (damaged, next) in [
            (r#"{"next_id" : 2, "workspaces": [{"id": "x"}]}"#, Some(2)),
            (
                r#"{"next_id": 4294967300, "workspaces": [{"#,
                Some(4294967300),
            ),
            (r#"{"next_id": 2, "workspaces": [{"id": 6, "#, Some(7)),
            (r#"{"next_id": "x", "workspaces": [{"id": 1}]}"#, None),
            ("", None),
        ] {
            let dir = Scratch::new();
            std::fs::write(path(&dir), damaged).unwrap();
            let before = tasks::now();
            let (mgr, report) = start(dir.path());
            let id = standalone(&mgr);
            match next {
                Some(next) => assert_eq!(id, next, "{damaged}"),
                None => assert!(id >= before, "{damaged}"),
            }
            // Saved, so also once the copy is gone.
            std::fs::remove_file(&report.kept[0]).unwrap();
            assert_eq!(standalone(&start(dir.path()).0), id + 1);
        }
        // A copy that can't be read.
        let dir = Scratch::new();
        std::fs::create_dir(dir.path().join("workspaces.json.damaged-1700000000")).unwrap();
        assert_eq!(standalone(&start(dir.path()).0), 1_700_000_000);
    }

    #[test]
    fn a_released_workspaces_number_is_not_reused() {
        let dir = Scratch::new();
        let (mgr, _) = start(dir.path());
        let task = create(&mgr, spec()).unwrap();
        mgr.tasks.update(task, |t| t.released_workspace = Some(5));
        // Lost without a copy, so only the task tells.
        std::fs::remove_file(dir.path().join(workspaces::FILE_NAME)).ok();
        let (mgr, _) = start(dir.path());
        let next = create(&mgr, spec()).unwrap();
        assert_eq!(mgr.tasks.set_workspace(next, |_| {}), 6);
    }

    /// What a team's start checked is what it loads.
    #[test]
    fn files_are_read_once() {
        let dir = saved();
        let files = Files::read(dir.path()).unwrap();
        assert_eq!(files.check(), Ok(()));
        std::fs::write(dir.path().join(tasks::FILE_NAME), "").unwrap();
        let loaded = files.load(dir.path(), false).unwrap();
        assert!(loaded.tasks.complete && loaded.report.kept.is_empty());
        let mgr = manager();
        mgr.tasks
            .restore(dir.path(), loaded.tasks, loaded.workspaces);
        assert_eq!(mgr.tasks.list().len(), 3);
    }

    #[test]
    fn import_reserves_task_numbers_kept_only_in_history() {
        for planner in [false, true] {
            let dir = Scratch::new();
            if planner {
                let mut epic = epics::new_epic(1, "Epic".into(), None);
                epic.planner = Some(epics::Planner {
                    briefed: true,
                    unheard: vec![epics::Heard {
                        task: 1,
                        entry: "Done".into(),
                    }],
                });
                database::schema_one(
                    dir.path(),
                    &epics::Saved {
                        next_id: 2,
                        epics: vec![epic],
                    },
                );
            } else {
                let mgr = manager();
                let id = create(&mgr, spec()).unwrap();
                let mut task = mgr.tasks.get(id).unwrap();
                task.blocked = Some(tasks::Blocked {
                    after: vec![2],
                    until: Some(10),
                });
                std::fs::write(
                    dir.path().join(tasks::FILE_NAME),
                    serde_json::to_vec(&tasks::Saved {
                        next_id: 2,
                        tasks: vec![task],
                        stopped_at: None,
                    })
                    .unwrap(),
                )
                .unwrap();
            }
            let (mgr, _) = start(dir.path());
            assert_eq!(
                create(&mgr, spec()).unwrap(),
                if planner { 2 } else { 3 },
                "planner={planner}"
            );
        }
    }

    #[test]
    fn one_uncleaned_planner_workspace_per_epic() {
        let dir = saved();
        let (mgr, _) = start(dir.path());
        let add = |phase| {
            mgr.workspaces.try_transact(|places| {
                Ok(places.insert(|id| Workspace {
                    phase,
                    ..Workspace::new(id, "planner".into(), "/r".into(), Some(Owner::Epic(1)))
                }))
            })
        };
        let active = add(WorkspacePhase::Active).unwrap();
        assert!(add(WorkspacePhase::Setup).is_err());
        mgr.workspaces
            .try_update(active, |w| {
                w.phase = WorkspacePhase::CleanedUp;
                Ok(())
            })
            .unwrap();
        let next = add(WorkspacePhase::Setup).unwrap();
        assert!(add(WorkspacePhase::Error).is_err());
        let (mgr, _) = start(dir.path());
        assert!(mgr.workspaces.get(active).unwrap().cleaned_up());
        assert_eq!(epics::planner::workspace(&mgr, 1).unwrap().id, next);
    }
}
