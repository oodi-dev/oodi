//! One connection per profile, used synchronously under the store lock.
mod audit;
mod members;
mod tasks;
use crate::team::users::Store;
use crate::{
    discovery,
    epics::{Epic, Saved},
};
use rusqlite::{Connection, OpenFlags, Transaction};
use std::path::{Path, PathBuf};
use std::time::Duration;
pub(crate) use tasks::Pair;

const OPEN_TIMEOUT: Duration = Duration::from_secs(5);

pub const BACKUP_QUEUE: &str = "state.audit-backups";
pub const NAME: &str = "oodi.db";
pub const SIDECARS: [&str; 3] = ["oodi.db-wal", "oodi.db-shm", "oodi.db-journal"];
const MIGRATIONS: &[&str] = &[
    "CREATE TABLE counters (name TEXT PRIMARY KEY, next_id INTEGER NOT NULL) STRICT;
     INSERT INTO counters VALUES ('epics', 0);
     CREATE TABLE epics (id INTEGER PRIMARY KEY, record TEXT NOT NULL CHECK(json_valid(record))) STRICT;",
    tasks::SCHEMA,
    members::SCHEMA,
    audit::SCHEMA,
    // The JSON files imported, until they have their `.imported` names.
    "CREATE TABLE imports (name TEXT PRIMARY KEY, hash TEXT NOT NULL) STRICT;",
];
/// `handoff-version` prints it, so a server never execs an oodi that can't
/// read its database.
pub const SCHEMA: usize = MIGRATIONS.len();

pub(crate) type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn message(dir: &Path, error: Box<dyn std::error::Error>) -> String {
    use rusqlite::ErrorCode;
    let code = error
        .downcast_ref::<rusqlite::Error>()
        .and_then(|e| e.sqlite_error_code());
    let full = error
        .downcast_ref::<std::io::Error>()
        .is_some_and(|e| e.kind() == std::io::ErrorKind::StorageFull);
    let advice = match code {
        None if full => "Free space and restart oodi",
        Some(ErrorCode::DiskFull) => "Free space and restart oodi",
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => {
            "Release the database lock and restart oodi"
        }
        Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => {
            "Repair the database or restore a backup before restarting oodi"
        }
        _ => "Resolve this before restarting oodi",
    };
    format!("{}: {error}. {advice}", dir.join(NAME).display())
}

pub struct Database {
    path: PathBuf,
    connection: Option<Connection>,
    committed: Saved,
    task_log: audit::Pending<crate::tasks::Saved>,
    epic_log: audit::Pending<Saved>,
    backups: audit::Backups,
    member_log: audit::Pending<Store>,
    members: Option<Store>,
    pair: Pair,
    // A subsequent single-store save must also commit the other half
    // of a failed, retained transition.
    pending: Option<(Pair, Option<Saved>)>,
}

fn exists(path: &Path) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err(format!("{} isn't a regular file", path.display()).into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

pub fn present(dir: &Path) -> Result<bool> {
    let db = exists(&dir.join(NAME))?;
    for name in SIDECARS {
        if exists(&dir.join(name))? && !db {
            return Err(format!("{name} exists without {NAME}").into());
        }
    }
    Ok(db)
}

fn private(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if path.metadata()?.permissions().mode() & 0o077 != 0 {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{READ_CONTROL, WRITE_DAC};
        // SetSecurityInfo also reads the descriptor it changes.
        let file = std::fs::OpenOptions::new()
            .access_mode(READ_CONTROL | WRITE_DAC)
            .open(path)?;
        discovery::acl::restrict(&file)?;
    }
    Ok(())
}

fn integrity(db: &Connection) -> Result<usize> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > MIGRATIONS.len() as i64 {
        return Err(
            format!("schema {version} needs a newer oodi. Install a compatible version").into(),
        );
    }
    if version < 1 {
        return Err("missing or invalid schema version".into());
    }
    let check: String = db.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if check != "ok" {
        return Err(check.into());
    }
    Ok(version as usize)
}

fn read(db: &Connection) -> Result<Saved> {
    let next_id = db
        .query_row("SELECT next_id FROM counters WHERE name='epics'", [], |r| {
            r.get::<_, i64>(0)
        })?
        .try_into()?;
    let mut stmt = db.prepare("SELECT id,record FROM epics ORDER BY id")?;
    let mut rows = stmt.query([])?;
    let mut epics = Vec::new();
    while let Some(row) = rows.next()? {
        let epic: Epic = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
        if epic.id != u64::try_from(row.get::<_, i64>(0)?)? {
            return Err("epic id mismatch".into());
        }
        epics.push(epic);
    }
    Ok(Saved { next_id, epics })
}

fn snapshot(db: &Connection, path: &Path) -> Result<()> {
    // A failed or interrupted backup must never look like a finished copy.
    with_sibling(path, true, |temp| {
        db.backup(rusqlite::MAIN_DB, temp, rusqlite::backup::NO_PROGRESS)?;
        Connection::open(temp)?.execute_batch("PRAGMA journal_mode=DELETE")?;
        std::fs::OpenOptions::new()
            .write(true)
            .open(temp)?
            .sync_all()?;
        Ok(())
    })
}

fn sync_dir(path: &Path) -> Result<()> {
    #[cfg(unix)]
    std::fs::File::open(path.parent().unwrap())?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn migrate(
    db: &mut Connection,
    path: &Path,
    version: usize,
    migrations: &[&str],
    pair: &Pair,
    users: Option<&Path>,
) -> Result<()> {
    if version < migrations.len() {
        let copy = path.with_file_name(format!(
            "{NAME}.before-v{}-{}",
            migrations.len(),
            uuid::Uuid::new_v4()
        ));
        snapshot(db, &copy)?;
    } else if users.is_none() {
        return Ok(());
    }
    apply(db, version, migrations, None, pair, users, path.parent())
}

/// `legacy` is the directory with the JSON files that `initial` and `pair`
/// come from.
fn apply(
    db: &mut Connection,
    version: usize,
    migrations: &[&str],
    initial: Option<&Saved>,
    pair: &Pair,
    users: Option<&Path>,
    legacy: Option<&Path>,
) -> Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    for sql in &migrations[version..] {
        tx.execute_batch(sql)?;
    }
    if let Some(saved) = initial {
        write(&tx, &Saved::default(), saved)?;
    }
    if version < 2 && migrations.len() >= 2 {
        Pair::default().write(&tx, Some(&pair.tasks), Some(&pair.places), true)?;
        tasks::read(&tx)?;
    }
    if let Some(path) = users {
        members::import(&tx, path)?;
    }
    if let Some(dir) = legacy.filter(|_| migrations.len() == MIGRATIONS.len()) {
        let mut names = Vec::new();
        if initial.is_some() {
            names.push(crate::epics::FILE_NAME);
        }
        if version < 2 {
            names.extend([crate::tasks::FILE_NAME, crate::workspaces::FILE_NAME]);
        }
        for name in names {
            if let Some(hash) = file_hash(&dir.join(name))? {
                tx.execute("INSERT INTO imports VALUES (?1,?2)", [name, &hash])?;
            }
        }
    }
    tx.pragma_update(None, "user_version", migrations.len() as i64)?;
    read(&tx)?;
    tx.commit()?;
    Ok(())
}

fn file_hash(path: &Path) -> Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(crate::team::users::code_hash(&text))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn write(tx: &Transaction, before: &Saved, saved: &Saved) -> Result<()> {
    use std::collections::HashMap;
    let mut old: HashMap<_, _> = before.epics.iter().map(|e| (e.id, e)).collect();
    for epic in &saved.epics {
        match old.remove(&epic.id) {
            Some(e) if e == epic => continue,
            Some(_) => {
                if tx.execute(
                    "UPDATE epics SET record=?2 WHERE id=?1",
                    rusqlite::params![i64::try_from(epic.id)?, serde_json::to_string(epic)?],
                )? != 1
                {
                    return Err("missing epic".into());
                }
            }
            None => {
                tx.execute(
                    "INSERT INTO epics VALUES (?1,?2)",
                    rusqlite::params![i64::try_from(epic.id)?, serde_json::to_string(epic)?],
                )?;
            }
        }
    }
    for id in old.keys() {
        tx.execute("DELETE FROM epics WHERE id=?1", [i64::try_from(*id)?])?;
    }
    if before.next_id != saved.next_id
        && tx.execute(
            "UPDATE counters SET next_id=? WHERE name='epics'",
            [i64::try_from(saved.next_id)?],
        )? != 1
    {
        return Err("missing epic counter".into());
    }
    Ok(())
}

fn settings(db: &Connection) -> Result<()> {
    db.busy_timeout(OPEN_TIMEOUT)?;
    db.execute_batch(
        "PRAGMA fullfsync=ON;
         PRAGMA checkpoint_fullfsync=ON;
         PRAGMA synchronous=FULL;
         PRAGMA secure_delete=ON;
         PRAGMA foreign_keys=ON;
         PRAGMA trusted_schema=OFF",
    )?;
    Ok(())
}

fn wal(db: &Connection) -> Result<()> {
    // SQLite can skip its busy handler when upgrading a read lock.
    let deadline = std::time::Instant::now() + OPEN_TIMEOUT;
    loop {
        match db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get::<_, String>(0)) {
            Ok(mode) if mode == "wal" => return Ok(()),
            Ok(_) => return Err("WAL unavailable".into()),
            Err(error)
                if error.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseBusy)
                    && std::time::Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(25));
                db.busy_timeout(deadline.saturating_duration_since(std::time::Instant::now()))?;
            }
            Err(error) => return Err(error.into()),
        }
    }
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

fn writable(path: &Path) -> Result<Connection> {
    // Windows sidecars inherit directory permissions.
    #[cfg(windows)]
    for suffix in ["-wal", "-shm"] {
        let side = sidecar(path, suffix);
        if !exists(&side)? {
            discovery::create_private_file(&side)?;
        }
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    settings(&db)?;
    Ok(db)
}

/// Build and checkpoint a private sibling. Preflight discards it instead of
/// publishing it. JSON remains authoritative until the rename.
fn build(
    path: &Path,
    saved: &Saved,
    pair: &Pair,
    users: Option<&Path>,
    publish: bool,
) -> Result<()> {
    with_sibling(path, publish, |temp| {
        let mut db = writable(temp)?;
        wal(&db)?;
        apply(
            &mut db,
            0,
            MIGRATIONS,
            Some(saved),
            pair,
            users,
            path.parent(),
        )?;
        // Close alone can silently fail to checkpoint a full disk.
        let busy: i64 = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))?;
        if busy != 0 {
            return Err("couldn't checkpoint the imported database".into());
        }
        db.close().map_err(|(_, error)| error)?;
        Ok(())
    })
}

fn with_sibling(path: &Path, publish: bool, fill: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
    let temp = path.with_file_name(format!("{NAME}.new-{}", uuid::Uuid::new_v4()));
    discovery::create_private_file(&temp)?;
    let result = fill(&temp).and_then(|()| {
        if publish {
            std::fs::rename(&temp, path)?;
        } else {
            std::fs::remove_file(&temp)?;
        }
        sync_dir(path)
    });
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let _ = std::fs::remove_file(sidecar(&temp, suffix));
    }
    result
}

pub fn try_import(dir: &Path, saved: &Saved, pair: &Pair, team: bool) -> Result<()> {
    build(
        &dir.join(NAME),
        saved,
        pair,
        members::source(dir, team)?.as_deref(),
        false,
    )
}

fn connect(path: &Path, pair: &Pair, users: Option<&Path>) -> Result<Connection> {
    let mut db = writable(path)?;
    let version = integrity(&db)?;
    migrate(&mut db, path, version, MIGRATIONS, pair, users)?;
    wal(&db)?;
    // A busy writer should surface through Saver without blocking the manager.
    db.busy_timeout(Duration::ZERO)?;
    Ok(db)
}

/// Check legacy records against SQLite's constraints without writing files.
pub fn check_import(
    dir: &Path,
    existing: bool,
    saved: &Saved,
    pair: &Pair,
    team: bool,
) -> Result<()> {
    let users = members::source(dir, team)?;
    if existing {
        let db = Connection::open_with_flags(dir.join(NAME), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        settings(&db)?;
        let version = integrity(&db)?;
        if team && version >= 3 {
            members::cleanup(&db, dir, true)?;
        }
        return preflight(&db, version, MIGRATIONS, pair, users.as_deref()).map(drop);
    }
    let mut db = Connection::open_in_memory()?;
    settings(&db)?;
    apply(
        &mut db,
        0,
        MIGRATIONS,
        Some(saved),
        pair,
        users.as_deref(),
        None,
    )
}

pub fn inspect(dir: &Path) -> Result<Option<(Saved, Option<Pair>)>> {
    inspect_with(dir, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

/// Only startup holds the profile lock and may recover a hot rollback journal.
pub fn startup(dir: &Path) -> Result<Option<(Saved, Option<Pair>)>> {
    remove_abandoned(dir)?;
    if exists(&dir.join("oodi.db-journal"))? {
        inspect_with(dir, OpenFlags::SQLITE_OPEN_READ_WRITE)
    } else {
        inspect(dir)
    }
}

// Staging databases, sidecars and old JSON writes can contain credentials.
// Only startup holds the profile lock. Never follow links or enter profiles.
fn remove_abandoned(dir: &Path) -> Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let mut removed = false;
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        if (name == "state.users.tmp" || name.to_string_lossy().starts_with("oodi.db.new-"))
            && entry.file_type()?.is_file()
        {
            std::fs::remove_file(entry.path())
                .map_err(|e| format!("cannot remove {}: {e}", entry.path().display()))?;
            removed = true;
        }
    }
    if removed {
        sync_dir(&dir.join(NAME))?;
    }
    Ok(())
}

fn inspect_with(dir: &Path, flags: OpenFlags) -> Result<Option<(Saved, Option<Pair>)>> {
    if !present(dir)? {
        return Ok(None);
    }
    let db = Connection::open_with_flags(dir.join(NAME), flags)?;
    settings(&db)?;
    let version = integrity(&db)?;
    if version >= 3 {
        members::read(&db)?;
    }
    Ok(Some((
        read(&db)?,
        (version >= 2).then(|| tasks::read(&db)).transpose()?,
    )))
}

/// An upgrade must catch a failing migration before replacing the server.
fn preflight(
    db: &Connection,
    version: usize,
    migrations: &[&str],
    pair: &Pair,
    users: Option<&Path>,
) -> Result<Saved> {
    if version == migrations.len() && users.is_none() {
        return read(db);
    }
    let mut copy = Connection::open_in_memory()?;
    let step = rusqlite::backup::Backup::new(db, &mut copy)?.step(-1)?;
    if !matches!(step, rusqlite::backup::StepResult::Done) {
        return Err("database busy during migration check".into());
    }
    settings(&copy)?;
    apply(&mut copy, version, migrations, None, pair, users, None)?;
    read(&copy)
}

impl Database {
    pub fn open(dir: &Path, initial: Option<&Saved>, pair: &Pair, team: bool) -> Result<Self> {
        let users = members::source(dir, team)?;
        let path = dir.join(NAME);
        let deferred = if let Some(initial) = initial {
            build(&path, initial, pair, users.as_deref(), true)?;
            None
        } else {
            users.as_deref()
        };
        private(&path)?;
        for name in SIDECARS {
            let side = dir.join(name);
            if exists(&side)? {
                private(&side)?;
            }
        }
        let db = connect(&path, pair, deferred)?;
        let committed = read(&db)?;
        let mut store = Self {
            path,
            committed,
            backups: audit::Backups::load(dir),
            task_log: Default::default(),
            epic_log: Default::default(),
            member_log: Default::default(),
            members: members::read(&db)?,
            pair: tasks::read(&db)?,
            pending: None,
            connection: Some(db),
        };
        if store.pair.tasks != pair.tasks || store.pair.places != pair.places {
            store.commit(Some(&pair.tasks), None, Some(&pair.places))?;
        }
        if let Err(error) = members::cleanup(store.connection.as_ref().unwrap(), dir, false) {
            if team {
                return Err(error);
            }
            tracing::warn!("could not finish removing state.users: {error}");
        }
        store.retry_backups();
        Ok(store)
    }

    /// Whether the file `name` in `dir` is the one imported, left there when
    /// oodi was stopped before it was renamed.
    pub fn imported(&self, dir: &Path, name: &str) -> Result<bool> {
        use rusqlite::OptionalExtension;
        let hash: Option<String> = self
            .connection
            .as_ref()
            .ok_or("database closed")?
            .query_row("SELECT hash FROM imports WHERE name=?1", [name], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(hash.is_some() && hash == file_hash(&dir.join(name))?)
    }

    /// The file `name` was renamed: another one by that name isn't it.
    pub fn renamed(&self, name: &str) -> Result<()> {
        let db = self.connection.as_ref().ok_or("database closed")?;
        db.execute("DELETE FROM imports WHERE name=?1", [name])?;
        Ok(())
    }

    pub fn members(&self) -> Option<Store> {
        self.members.clone()
    }

    pub fn saved(&self) -> &Saved {
        &self.committed
    }

    #[cfg(test)]
    pub fn changes(&self) -> u64 {
        self.connection.as_ref().unwrap().total_changes()
    }

    #[cfg(all(test, unix))]
    pub fn kill_after(&mut self, mut remaining: usize) {
        use rusqlite::trace::{TraceEvent, TraceEventCodes};
        self.connection
            .as_mut()
            .unwrap()
            .trace_v2(
                TraceEventCodes::SQLITE_TRACE_PROFILE,
                Some(move |_: TraceEvent<'_>| {
                    remaining -= 1;
                    if remaining == 0 {
                        // SAFETY: only this test subprocess receives the signal.
                        unsafe {
                            libc::raise(libc::SIGKILL);
                        }
                    }
                }),
            )
            .unwrap();
    }

    #[cfg(test)]
    fn save(&mut self, saved: &Saved) -> Result<()> {
        self.commit(None, Some(saved), None)
    }

    /// Retained store changes must advance the queued records and audit
    /// history together. Another store's commit can flush both before retry.
    pub fn keep(
        &mut self,
        tasks: Option<&crate::tasks::Saved>,
        epics: Option<&Saved>,
        places: Option<&crate::workspaces::Saved>,
    ) -> Result<()> {
        self.commit(tasks, epics, places).inspect_err(|_| {
            self.retain_audit(tasks, epics);
            if let Some((pair, docs)) = &mut self.pending {
                pair.committed(tasks, places);
                if let Some(saved) = epics {
                    *docs = Some(saved.clone());
                }
            } else if let (Some(tasks), Some(places)) = (tasks, places) {
                self.pending = Some((
                    Pair {
                        tasks: tasks.clone(),
                        places: places.clone(),
                    },
                    epics.cloned(),
                ));
            }
        })
    }

    pub fn commit(
        &mut self,
        tasks: Option<&crate::tasks::Saved>,
        epics: Option<&Saved>,
        places: Option<&crate::workspaces::Saved>,
    ) -> Result<()> {
        self.commit_with_members(tasks, epics, places, None)
    }

    pub fn commit_with_members(
        &mut self,
        tasks: Option<&crate::tasks::Saved>,
        epics: Option<&Saved>,
        places: Option<&crate::workspaces::Saved>,
        members: Option<&Store>,
    ) -> Result<()> {
        if self.connection.is_none() {
            self.connection = Some(connect(&self.path, &self.pair, None)?);
        }
        // Unrelated retry failures must never block a revocation.
        let member_only =
            members.is_some() && tasks.is_none() && places.is_none() && epics.is_none();
        let pending = self.pending.as_ref().filter(|_| !member_only);
        let tasks = tasks.or_else(|| pending.map(|(pair, _)| &pair.tasks));
        let places = places.or_else(|| pending.map(|(pair, _)| &pair.places));
        let epics = epics.or_else(|| pending.and_then(|(_, e)| e.as_ref()));
        let db = self.connection.as_mut().unwrap();
        let before = db.total_changes();
        let tx = db.transaction()?;
        if let Some(saved) = epics {
            write(&tx, &self.committed, saved)?;
        }
        self.pair.write(&tx, tasks, places, false)?;
        if let Some(store) = members {
            members::write(&tx, self.members.as_ref(), store)?;
        }
        if let Some(store) = &self.members {
            if let Some(saved) = tasks {
                self.task_log
                    .write(&tx, store, &self.pair.tasks, saved, audit::tasks)?;
            }
            if let Some(saved) = epics {
                self.epic_log
                    .write(&tx, store, &self.committed, saved, audit::epics)?;
            }
            if let Some(next) = members {
                self.member_log
                    .write(&tx, store, store, next, audit::members)?;
            }
        }
        if tx.total_changes() == before {
            // Probe the disk for check_saving and retries of refused changes.
            let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            tx.pragma_update(None, "user_version", version)?;
        }
        tx.commit()?;
        if let Some(saved) = epics {
            self.epic_log = Default::default();
            self.committed.clone_from(saved);
        }
        if let Some(store) = members {
            self.member_log = Default::default();
            self.members = Some(store.clone());
        }
        if tasks.is_some() {
            self.task_log = Default::default();
        }
        self.pair.committed(tasks, places);
        if !member_only {
            self.pending = None;
        }
        self.retry_backups();
        Ok(())
    }

    pub fn backup(
        &self,
        dir: &Path,
        tasks: &crate::tasks::Saved,
        saved: &Saved,
        places: &crate::workspaces::Saved,
    ) -> Result<()> {
        let path = dir.join(NAME);
        snapshot(self.connection.as_ref().ok_or("database closed")?, &path)?;
        let mut copy = Connection::open(path)?;
        settings(&copy)?;
        let tx = copy.transaction()?;
        write(&tx, &self.committed, saved)?;
        self.pair.write(&tx, Some(tasks), Some(places), false)?;
        if let Some(store) = &self.members {
            self.task_log
                .write(&tx, store, &self.pair.tasks, tasks, audit::tasks)?;
            self.epic_log
                .write(&tx, store, &self.committed, saved, audit::epics)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Closes its file, as Windows can't delete one in use.
    #[cfg(test)]
    pub fn close(&mut self) {
        self.connection = None;
    }

    #[cfg(unix)]
    pub fn handoff(
        &mut self,
        exec: impl FnOnce() -> String,
    ) -> std::result::Result<String, String> {
        drop(self.connection.take());
        let error = exec();
        match connect(&self.path, &self.pair, None) {
            Ok(db) => {
                self.connection = Some(db);
                Ok(error)
            }
            Err(e) => Err(format!(
                "{error}; cannot reopen {}: {e}",
                self.path.display()
            )),
        }
    }
}

/// Restore rewrites epic paths even in schema 1 archives. Leave their
/// task JSON authoritative until startup imports it.
pub fn restore_epics(dir: &Path, saved: &Saved) -> Result<()> {
    let mut db = writable(&dir.join(NAME))?;
    let tx = db.transaction()?;
    write(&tx, &read(&tx)?, saved)?;
    tx.commit()?;
    Ok(())
}

/// Fail closed if the config is ambiguous and the team marker can't be checked.
pub fn team_was_on(state: &Path) -> bool {
    let check = || -> Result<bool> {
        if exists(&state.with_extension("users"))? {
            return Ok(true);
        }
        let dir = state.parent().ok_or("missing profile")?;
        members_imported(dir)
    };
    check().unwrap_or(true)
}

/// Personal profiles can have the schema before they import any members.
pub fn members_imported(dir: &Path) -> Result<bool> {
    if !present(dir)? {
        return Ok(false);
    }
    let db = Connection::open_with_flags(dir.join(NAME), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    settings(&db)?;
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 3 {
        return Ok(false);
    }
    Ok(db.query_row("SELECT EXISTS(SELECT 1 FROM team)", [], |r| r.get(0))?)
}

/// A personal server can still have an unimported team. Verify the
/// exact bytes going into the archive against the member constraints.
pub fn backup_members(dir: &Path, path: &Path) -> Result<Option<Vec<u8>>> {
    if members_imported(dir)? || !exists(path)? {
        return Ok(None);
    }
    let mut db = Connection::open_in_memory()?;
    settings(&db)?;
    let tx = db.transaction()?;
    tx.execute_batch(members::SCHEMA)?;
    Ok(Some(members::import(&tx, path)?.into_bytes()))
}

pub fn end_access(dir: &Path, restored_at: u64) -> Result<usize> {
    let mut db = writable(&dir.join(NAME))?;
    let tx = db.transaction()?;
    if tx.query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0))? >= 4 {
        audit::restore(&tx, restored_at)?;
    }
    let count: i64 = tx.query_row("SELECT count(id) FROM members", [], |r| r.get(0))?;
    tx.execute_batch(
        "DELETE FROM member_sessions; DELETE FROM personal_tokens; DELETE FROM invites;",
    )?;
    tx.commit()?;
    Ok(count.try_into()?)
}

pub fn audit_stopped_backup(dir: &Path) -> Result<()> {
    if members_imported(dir)? {
        let mut db = writable(&dir.join(NAME)).ok();
        if let Some(db) = &db {
            db.busy_timeout(Duration::ZERO)?;
        }
        audit::Backups::load(dir).stopped(db.as_mut())?;
    }
    Ok(())
}

pub fn backup_stopped(dir: &Path, staging: &Path) -> Result<()> {
    let db = Connection::open_with_flags(dir.join(NAME), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    snapshot(&db, &staging.join(NAME))
}

#[cfg(test)]
pub fn schema_one(dir: &Path, saved: &Saved) {
    legacy_schema(dir, saved, 1);
}

#[cfg(test)]
pub fn legacy_schema(dir: &Path, saved: &Saved, version: usize) {
    let mut db = Connection::open(dir.join(NAME)).unwrap();
    settings(&db).unwrap();
    apply(
        &mut db,
        0,
        &MIGRATIONS[..version],
        Some(saved),
        &Pair::default(),
        None,
        None,
    )
    .unwrap();
}

#[cfg(test)]
pub fn block(dir: &Path) -> Connection {
    let db = Connection::open(dir.join(NAME)).unwrap();
    db.execute_batch("BEGIN IMMEDIATE").unwrap();
    db
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        epics::{new_epic, Scratch},
        saved_state,
    };
    use std::fs;

    fn example() -> Saved {
        let mut epics = vec![
            new_epic(3, "Ship".into(), None),
            new_epic(6, "Fix".into(), None),
        ];
        // Rebuilding the expected rows can cross a second boundary.
        for epic in &mut epics {
            epic.created_at = 1_700_000_000;
        }
        Saved { next_id: 8, epics }
    }

    #[test]
    fn imports_once_even_if_interrupted_on_either_side_of_publication() {
        for published in [false, true] {
            let scratch = Scratch::new();
            let dir = scratch.path();
            let path = dir.join("epics.json");
            let mut saved = example();
            let json = serde_json::to_vec(&saved).unwrap();
            fs::write(&path, &json).unwrap();
            if published {
                saved.next_id = 10;
                build(&dir.join(NAME), &saved, &Pair::default(), None, true).unwrap();
            } else {
                build(
                    &dir.join("oodi.db.new-interrupted"),
                    &Saved::default(),
                    &Pair::default(),
                    None,
                    true,
                )
                .unwrap();
            }
            let orphan = dir.join("oodi.db.new-interrupted");
            if !published {
                for suffix in ["-wal", "-shm", "-journal"] {
                    fs::write(sidecar(&orphan, suffix), b"leftover").unwrap();
                }
                fs::create_dir(dir.join("oodi.db.new-profile")).unwrap();
            }
            let abandoned = dir.join("state.users.tmp");
            fs::write(&abandoned, b"unfinished credential write").unwrap();
            saved_state::check(dir).unwrap();
            assert!(abandoned.exists());
            assert_eq!(orphan.exists(), !published);
            assert!(path.exists());
            assert!(saved_state::load(dir).epics.value == saved);
            assert!(!path.exists());
            assert!(!abandoned.exists());
            if !published {
                assert!(!orphan.exists());
                for suffix in ["-wal", "-shm", "-journal"] {
                    assert!(!sidecar(&orphan, suffix).exists());
                }
                assert!(dir.join("oodi.db.new-profile").is_dir());
            }
            assert_eq!(fs::read(dir.join("epics.json.imported")).unwrap(), json);
            fs::write(&path, b"bad").unwrap();
            saved_state::check(dir).unwrap();
            assert!(saved_state::load(dir).epics.value == saved);
            assert_eq!(fs::read(dir.join("epics.json.imported")).unwrap(), json);
        }
    }

    #[test]
    fn publication_already_uses_wal_and_preflight_leaves_no_files() {
        let dir = Scratch::new();
        let path = dir.path().join(NAME);
        try_import(dir.path(), &example(), &Pair::default(), true).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        build(&path, &example(), &Pair::default(), None, true).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        let db = Connection::open(&path).unwrap();
        assert_eq!(
            db.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "wal"
        );
        assert!(read(&db).unwrap() == example());
    }

    #[test]
    fn only_startup_recovers_a_hot_journal() {
        let source = Scratch::new();
        let path = source.path().join(NAME);
        let mut db = Connection::open(&path).unwrap();
        apply(
            &mut db,
            0,
            MIGRATIONS,
            Some(&example()),
            &Pair::default(),
            None,
            None,
        )
        .unwrap();
        // Spill uncommitted pages, then freeze the files as at a crash.
        db.execute_batch(
            "PRAGMA journal_mode=DELETE;
                          PRAGMA cache_size=1;
                          BEGIN IMMEDIATE;
                          UPDATE counters SET next_id=100;
                          DELETE FROM epics;
                          CREATE TABLE spill(x);
                          INSERT INTO spill VALUES(zeroblob(131072))",
        )
        .unwrap();
        let dir = Scratch::new();
        for name in [NAME, "oodi.db-journal"] {
            fs::copy(source.path().join(name), dir.path().join(name)).unwrap();
        }
        db.execute_batch("ROLLBACK").unwrap();
        assert!(saved_state::check_upgrade(dir.path(), false).is_err());
        assert!(dir.path().join("oodi.db-journal").exists());
        let loaded = saved_state::load(dir.path());
        assert!(loaded.epics.value == example());
        assert!(!dir.path().join("oodi.db-journal").exists());
    }

    #[test]
    fn opening_waits_for_a_brief_writer_before_enabling_wal() {
        let dir = Scratch::new();
        let path = dir.path().join(NAME);
        let mut writer = Connection::open(&path).unwrap();
        apply(
            &mut writer,
            0,
            MIGRATIONS,
            Some(&example()),
            &Pair::default(),
            None,
            None,
        )
        .unwrap();
        writer
            .execute_batch("PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE")
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            writer.execute_batch("ROLLBACK").unwrap();
        });
        let opened = connect(&path, &Pair::default(), None).unwrap();
        release.join().unwrap();
        assert!(read(&opened).unwrap() == example());
    }

    #[test]
    fn failed_import_keeps_json_in_charge() {
        let scratch = Scratch::new();
        let dir = scratch.path();
        let mut saved = example();
        saved.epics[1].id = 3;
        let json = serde_json::to_vec(&saved).unwrap();
        fs::write(dir.join("epics.json"), &json).unwrap();
        assert!(saved_state::check(dir).is_err());
        assert!(saved_state::Files::read(dir)
            .unwrap()
            .load(dir, true)
            .is_err());
        let loaded = saved_state::load(dir);
        assert!(loaded.epics.value == saved);
        assert!(loaded.epics.file.is_blocked());
        assert!(loaded.report.errors[0].contains(NAME));
        assert_eq!(fs::read(dir.join("epics.json")).unwrap(), json);
        assert!(!dir.join(NAME).exists());
    }

    #[test]
    fn failed_copy_does_not_publish_a_migration_backup() {
        let scratch = Scratch::new();
        let dir = scratch.path();
        let mut db = Database::open(dir, Some(&example()), &Pair::default(), false).unwrap();
        let conn = db.connection.as_mut().unwrap();
        // SQLite refuses to back up a source with an active write transaction.
        conn.execute_batch("BEGIN IMMEDIATE; DELETE FROM epics")
            .unwrap();
        assert!(migrate(
            conn,
            &dir.join(NAME),
            1,
            &[MIGRATIONS[0], "SELECT 1"],
            &Pair::default(),
            None
        )
        .is_err());
        conn.execute_batch("ROLLBACK").unwrap();
        assert!(read(conn).unwrap() == example());
        assert!(!fs::read_dir(dir).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("oodi.db.before-")));
    }

    #[test]
    fn failed_migration_keeps_version_rows_and_a_copy_including_the_wal() {
        let scratch = Scratch::new();
        let dir = scratch.path();
        let mut db = Database::open(dir, Some(&Saved::default()), &Pair::default(), false).unwrap();
        db.save(&example()).unwrap();
        let conn = db.connection.as_mut().unwrap();
        let migrations = [MIGRATIONS[0], "DELETE FROM epics; DROP TABLE absent"];
        assert!(preflight(conn, 1, &migrations, &Pair::default(), None).is_err());
        assert!(preflight(
            conn,
            1,
            &[MIGRATIONS[0], "DELETE FROM epics"],
            &Pair::default(),
            None
        )
        .unwrap()
        .epics
        .is_empty());
        assert!(read(conn).unwrap() == example());
        assert!(migrate(
            conn,
            &dir.join(NAME),
            1,
            &migrations,
            &Pair::default(),
            None
        )
        .is_err());
        let copy = fs::read_dir(dir)
            .unwrap()
            .flatten()
            .find(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("oodi.db.before-v2-")
            })
            .unwrap();
        let copy = Connection::open(copy.path()).unwrap();
        for c in [&*conn, &copy] {
            assert_eq!(integrity(c).unwrap(), MIGRATIONS.len());
            assert!(read(c).unwrap() == example());
        }
    }

    #[test]
    fn settings_and_only_changed_rows() {
        let scratch = Scratch::new();
        let mut saved = example();
        let mut db = Database::open(scratch.path(), Some(&saved), &Pair::default(), false).unwrap();
        let conn = db.connection.as_ref().unwrap();
        for (pragma, value) in [
            ("synchronous", 2),
            ("foreign_keys", 1),
            ("secure_delete", 1),
            ("fullfsync", 1),
            ("checkpoint_fullfsync", 1),
            ("busy_timeout", 0),
        ] {
            assert_eq!(
                conn.pragma_query_value(None, pragma, |r| r.get::<_, i64>(0))
                    .unwrap(),
                value
            );
        }
        assert_eq!(
            conn.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "wal"
        );
        let before = conn.total_changes();
        saved.epics[1].title = "Done".into();
        db.save(&saved).unwrap();
        assert_eq!(db.connection.as_ref().unwrap().total_changes(), before + 1);
        #[cfg(unix)]
        for name in [NAME, SIDECARS[0], SIDECARS[1]] {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(scratch.path().join(name))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn failed_exec_reopens_after_closing() {
        let scratch = Scratch::new();
        let mut db =
            Database::open(scratch.path(), Some(&example()), &Pair::default(), false).unwrap();
        assert_eq!(
            db.handoff(|| {
                assert!(!scratch.path().join("oodi.db-wal").exists());
                "exec failed".into()
            })
            .unwrap(),
            "exec failed"
        );
        db.save(&Saved::default()).unwrap();
        assert!(inspect(scratch.path()).unwrap().unwrap().0 == Saved::default());
    }
}
