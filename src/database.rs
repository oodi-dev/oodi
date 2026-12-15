//! One connection per profile, used synchronously under the store lock.
use crate::{
    discovery,
    epics::{Epic, Saved},
};
use rusqlite::{Connection, OpenFlags, Transaction};
use std::path::{Path, PathBuf};
use std::time::Duration;

const OPEN_TIMEOUT: Duration = Duration::from_secs(5);

pub const NAME: &str = "oodi.db";
pub const SIDECARS: [&str; 3] = ["oodi.db-wal", "oodi.db-shm", "oodi.db-journal"];
const MIGRATIONS: &[&str] = &[
    "CREATE TABLE counters (name TEXT PRIMARY KEY, next_id INTEGER NOT NULL) STRICT;
     INSERT INTO counters VALUES ('epics', 0);
     CREATE TABLE epics (id INTEGER PRIMARY KEY, record TEXT NOT NULL CHECK(json_valid(record))) STRICT;"
];

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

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
        let file = std::fs::OpenOptions::new()
            .access_mode(windows_sys::Win32::Storage::FileSystem::WRITE_DAC)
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

fn migrate(db: &mut Connection, path: &Path, version: usize, migrations: &[&str]) -> Result<()> {
    if version == migrations.len() {
        return Ok(());
    }
    let copy = path.with_file_name(format!(
        "{NAME}.before-v{}-{}",
        migrations.len(),
        uuid::Uuid::new_v4()
    ));
    snapshot(db, &copy)?;
    apply(db, version, migrations, None)
}

fn apply(
    db: &mut Connection,
    version: usize,
    migrations: &[&str],
    initial: Option<&Saved>,
) -> Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    for sql in &migrations[version..] {
        tx.execute_batch(sql)?;
    }
    if let Some(saved) = initial {
        write(&tx, &Saved::default(), saved)?;
    }
    tx.pragma_update(None, "user_version", migrations.len() as i64)?;
    read(&tx)?;
    tx.commit()?;
    Ok(())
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
    if before.next_id != saved.next_id {
        if tx.execute(
            "UPDATE counters SET next_id=? WHERE name='epics'",
            [i64::try_from(saved.next_id)?],
        )? != 1
        {
            return Err("missing epic counter".into());
        }
    } else if before == saved {
        // check_saving and a retry after rollback must actually test a write.
        let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        tx.pragma_update(None, "user_version", version)?;
    }
    Ok(())
}

fn settings(db: &Connection) -> Result<()> {
    db.busy_timeout(OPEN_TIMEOUT)?;
    db.execute_batch(
        "PRAGMA fullfsync=ON;
         PRAGMA checkpoint_fullfsync=ON;
         PRAGMA synchronous=FULL;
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
fn build(path: &Path, saved: &Saved, publish: bool) -> Result<()> {
    with_sibling(path, publish, |temp| {
        let mut db = writable(temp)?;
        wal(&db)?;
        apply(&mut db, 0, MIGRATIONS, Some(saved))?;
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

pub fn try_import(dir: &Path, saved: &Saved) -> Result<()> {
    build(&dir.join(NAME), saved, false)
}

fn connect(path: &Path) -> Result<Connection> {
    let mut db = writable(path)?;
    let version = integrity(&db)?;
    migrate(&mut db, path, version, MIGRATIONS)?;
    wal(&db)?;
    // A busy writer should surface through Saver without blocking the manager.
    db.busy_timeout(Duration::ZERO)?;
    Ok(db)
}

/// Check legacy records against SQLite's constraints without writing files.
pub fn check_import(saved: &Saved) -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    apply(&mut db, 0, MIGRATIONS, Some(saved))
}

pub fn inspect(dir: &Path) -> Result<Option<Saved>> {
    inspect_with(dir, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

/// Only startup holds the profile lock and may recover a hot rollback journal.
pub fn startup(dir: &Path) -> Result<Option<Saved>> {
    if exists(&dir.join("oodi.db-journal"))? {
        inspect_with(dir, OpenFlags::SQLITE_OPEN_READ_WRITE)
    } else {
        inspect(dir)
    }
}

fn inspect_with(dir: &Path, flags: OpenFlags) -> Result<Option<Saved>> {
    if !present(dir)? {
        return Ok(None);
    }
    let db = Connection::open_with_flags(dir.join(NAME), flags)?;
    settings(&db)?;
    let version = integrity(&db)?;
    Ok(Some(preflight(&db, version, MIGRATIONS)?))
}

/// An upgrade must catch a failing migration before replacing the server.
fn preflight(db: &Connection, version: usize, migrations: &[&str]) -> Result<Saved> {
    if version == migrations.len() {
        return read(db);
    }
    let mut copy = Connection::open_in_memory()?;
    let step = rusqlite::backup::Backup::new(db, &mut copy)?.step(-1)?;
    if !matches!(step, rusqlite::backup::StepResult::Done) {
        return Err("database busy during migration check".into());
    }
    copy.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF")?;
    apply(&mut copy, version, migrations, None)?;
    read(&copy)
}

impl Database {
    pub fn open(dir: &Path, initial: Option<&Saved>) -> Result<Self> {
        let path = dir.join(NAME);
        if let Some(initial) = initial {
            build(&path, initial, true)?;
        }
        private(&path)?;
        for name in SIDECARS {
            let side = dir.join(name);
            if exists(&side)? {
                private(&side)?;
            }
        }
        let db = connect(&path)?;
        let committed = read(&db)?;
        Ok(Self {
            path,
            connection: Some(db),
            committed,
        })
    }

    pub fn saved(&self) -> &Saved {
        &self.committed
    }

    pub fn save(&mut self, saved: &Saved) -> Result<()> {
        if self.connection.is_none() {
            self.connection = Some(connect(&self.path)?);
        }
        let db = self.connection.as_mut().unwrap();
        let tx = db.transaction()?;
        write(&tx, &self.committed, saved)?;
        tx.commit()?;
        self.committed.clone_from(saved);
        Ok(())
    }

    pub fn backup(&self, dir: &Path, saved: &Saved) -> Result<()> {
        let path = dir.join(NAME);
        snapshot(self.connection.as_ref().ok_or("database closed")?, &path)?;
        if &self.committed != saved {
            let mut copy = Connection::open(path)?;
            settings(&copy)?;
            let tx = copy.transaction()?;
            write(&tx, &self.committed, saved)?;
            tx.commit()?;
        }
        Ok(())
    }

    #[cfg(unix)]
    pub fn handoff(
        &mut self,
        exec: impl FnOnce() -> String,
    ) -> std::result::Result<String, String> {
        drop(self.connection.take());
        let error = exec();
        match connect(&self.path) {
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

pub fn backup_stopped(dir: &Path, staging: &Path) -> Result<()> {
    let db = Connection::open_with_flags(dir.join(NAME), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    snapshot(&db, &staging.join(NAME))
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
                build(&dir.join(NAME), &saved, true).unwrap();
            } else {
                build(
                    &dir.join("oodi.db.new-interrupted"),
                    &Saved::default(),
                    true,
                )
                .unwrap();
            }
            saved_state::check(dir).unwrap();
            assert!(path.exists());
            assert!(saved_state::load(dir).epics.value == saved);
            assert!(!path.exists());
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
        try_import(dir.path(), &example()).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        build(&path, &example(), true).unwrap();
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
        apply(&mut db, 0, MIGRATIONS, Some(&example())).unwrap();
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
        assert!(saved_state::check_upgrade(dir.path()).is_err());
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
        apply(&mut writer, 0, MIGRATIONS, Some(&example())).unwrap();
        writer
            .execute_batch("PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE")
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            writer.execute_batch("ROLLBACK").unwrap();
        });
        let opened = connect(&path).unwrap();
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
        let mut db = Database::open(dir, Some(&example())).unwrap();
        let conn = db.connection.as_mut().unwrap();
        // SQLite refuses to back up a source with an active write transaction.
        conn.execute_batch("BEGIN IMMEDIATE; DELETE FROM epics")
            .unwrap();
        assert!(migrate(conn, &dir.join(NAME), 1, &[MIGRATIONS[0], "SELECT 1"]).is_err());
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
        let mut db = Database::open(dir, Some(&Saved::default())).unwrap();
        db.save(&example()).unwrap();
        let conn = db.connection.as_mut().unwrap();
        let migrations = [MIGRATIONS[0], "DELETE FROM epics; DROP TABLE absent"];
        assert!(preflight(conn, 1, &migrations).is_err());
        assert!(preflight(conn, 1, &[MIGRATIONS[0], "DELETE FROM epics"])
            .unwrap()
            .epics
            .is_empty());
        assert!(read(conn).unwrap() == example());
        assert!(migrate(conn, &dir.join(NAME), 1, &migrations).is_err());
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
            assert_eq!(integrity(c).unwrap(), 1);
            assert!(read(c).unwrap() == example());
        }
    }

    #[test]
    fn settings_and_only_changed_rows() {
        let scratch = Scratch::new();
        let mut saved = example();
        let mut db = Database::open(scratch.path(), Some(&saved)).unwrap();
        let conn = db.connection.as_ref().unwrap();
        for (pragma, value) in [
            ("synchronous", 2),
            ("foreign_keys", 1),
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
        let mut db = Database::open(scratch.path(), Some(&example())).unwrap();
        assert_eq!(
            db.handoff(|| {
                assert!(!scratch.path().join("oodi.db-wal").exists());
                "exec failed".into()
            })
            .unwrap(),
            "exec failed"
        );
        db.save(&Saved::default()).unwrap();
        assert!(inspect(scratch.path()).unwrap().unwrap() == Saved::default());
    }
}
