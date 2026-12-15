//! Team records. A retired handle keeps its row with no member or credentials.
use super::Result;
use crate::team::tokens::PersonalToken;
use crate::team::users::{
    code_hash, Invite, Member, MemberSession, SignInMethod, Store, LEGACY_LIMIT,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::HashMap;
use std::path::Path;

pub(super) const SCHEMA: &str = "
CREATE TABLE team (singleton INTEGER PRIMARY KEY CHECK(singleton=1), rp_id TEXT NOT NULL, imported_hash TEXT) STRICT;
CREATE TABLE members (
    handle TEXT PRIMARY KEY CHECK(handle <> ''),
    id TEXT UNIQUE,
    record TEXT CHECK(json_valid(record)),
    CHECK((id IS NULL) = (record IS NULL))
) STRICT;
CREATE TABLE sign_in_methods (
    member TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    record TEXT NOT NULL CHECK(json_valid(record)),
    issuer TEXT GENERATED ALWAYS AS (json_extract(record,'$.issuer')),
    subject TEXT GENERATED ALWAYS AS (json_extract(record,'$.subject')),
    PRIMARY KEY(member,key),
    UNIQUE(issuer,subject)
) STRICT;
CREATE TABLE member_sessions (
    member TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    key TEXT PRIMARY KEY,
    record TEXT NOT NULL CHECK(json_valid(record))
) STRICT;
CREATE TABLE personal_tokens (
    member TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    key TEXT PRIMARY KEY,
    record TEXT NOT NULL CHECK(json_valid(record))
) STRICT;
CREATE INDEX sessions_by_member ON member_sessions(member);
CREATE INDEX tokens_by_member ON personal_tokens(member);
CREATE TABLE invites (
    key TEXT PRIMARY KEY,
    record TEXT NOT NULL CHECK(json_valid(record))
) STRICT;";

fn decode<T: serde::de::DeserializeOwned>(json: &str) -> Result<T> {
    // Serde errors can quote the input.
    serde_json::from_str(json).map_err(|_| "invalid team record".into())
}

pub(super) fn source(dir: &Path, team: bool) -> Result<Option<std::path::PathBuf>> {
    let path = dir.join("state.users");
    if team && !super::members_imported(dir)? && super::exists(&path)? {
        Ok(Some(path))
    } else {
        Ok(None)
    }
}

pub(super) fn import(tx: &Transaction, path: &Path) -> Result<String> {
    let json = crate::discovery::read_private_file(path, LEGACY_LIMIT).map_err(|e| {
        format!(
            "state.users: {e}. Check ownership and permissions or move the file somewhere private"
        )
    })?;
    let mut store: Store = decode(&json).map_err(|_| {
        "state.users: invalid member store. Repair it, restore a backup or move it somewhere private"
    })?;
    store.assign_handles();
    write(tx, None, &store).map_err(|e| format!("state.users: {e}"))?;
    if serde_json::to_vec(&read(tx)?)? != serde_json::to_vec(&store)? {
        return Err("state.users: import verification failed".into());
    }
    tx.execute("UPDATE team SET imported_hash=?1", [code_hash(&json)])?;
    Ok(json)
}

// A crash can leave both files. Only unlink the source we verified.
pub(super) fn cleanup(db: &Connection, dir: &Path, check_only: bool) -> Result<()> {
    let path = dir.join("state.users");
    let Some(hash) = db
        .query_row(
            "SELECT imported_hash FROM team WHERE imported_hash IS NOT NULL",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    else {
        return Ok(());
    };
    let present = super::exists(&path)?;
    if present {
        let json = crate::discovery::read_private_file(&path, LEGACY_LIMIT)
            .map_err(|e| format!("cannot verify state.users after import: {e}"))?;
        if code_hash(&json) != hash {
            return Err("state.users changed after import. Move it to a secure location".into());
        }
    }
    if check_only {
        return Ok(());
    }
    if present {
        std::fs::remove_file(&path).map_err(|e| format!("cannot remove state.users: {e}"))?;
    }
    super::sync_dir(&path)?;
    db.execute("UPDATE team SET imported_hash=NULL", [])?;
    Ok(())
}

fn method_key(method: &SignInMethod) -> String {
    match method {
        SignInMethod::Passkey(p) => p.id.clone(),
        SignInMethod::Sso(s) => serde_json::json!([s.issuer, s.subject]).to_string(),
    }
}

fn children<T: serde::de::DeserializeOwned>(
    db: &Connection,
    table: &str,
    member: &str,
    key: impl Fn(&T) -> String,
) -> Result<Vec<T>> {
    let mut stmt = db.prepare_cached(&format!(
        "SELECT key,record FROM {table} WHERE member=?1 ORDER BY rowid"
    ))?;
    let mut rows = stmt.query([member])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let item = decode(row.get_ref(1)?.as_str()?)?;
        if key(&item) != row.get_ref(0)?.as_str()? {
            return Err("team record key mismatch".into());
        }
        result.push(item);
    }
    Ok(result)
}

pub(super) fn read(db: &Connection) -> Result<Option<Store>> {
    let rp: Option<String> = db
        .query_row("SELECT rp_id FROM team WHERE singleton=1", [], |r| r.get(0))
        .optional()?;
    let mut store = Store::empty(rp.as_deref().unwrap_or_default());
    let mut stmt = db.prepare("SELECT handle,id,record FROM members ORDER BY rowid")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let handle: String = row.get(0)?;
        let Some(id) = row.get::<_, Option<String>>(1)? else {
            store.retired_handles.push(handle);
            continue;
        };
        let mut m: Member = decode(row.get_ref(2)?.as_str()?)?;
        if m.id.to_string() != id
            || m.handle != handle
            || !m.sign_in.is_empty()
            || !m.sessions.is_empty()
            || !m.tokens.is_empty()
        {
            return Err("invalid member row".into());
        }
        m.sign_in = children(db, "sign_in_methods", &id, method_key)?;
        m.sessions = children(db, "member_sessions", &id, |s: &MemberSession| s.id.clone())?;
        m.tokens = children(db, "personal_tokens", &id, |t: &PersonalToken| {
            t.id.to_string()
        })?;
        store.members.push(m);
    }
    let mut stmt = db.prepare("SELECT key,record FROM invites ORDER BY rowid")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let invite: Invite = decode(row.get_ref(1)?.as_str()?)?;
        if invite.code_hash != row.get_ref(0)?.as_str()? {
            return Err("invalid invite row".into());
        }
        store.invites.push(invite);
    }
    if rp.is_none()
        && !(store.members.is_empty()
            && store.retired_handles.is_empty()
            && store.invites.is_empty())
    {
        return Err("missing team settings".into());
    }
    Ok(rp.map(|_| store))
}

// Collections append new records. Updates preserve insertion order, including
// the oldest session and the first admin in the line of succession.
fn sync<T: serde::Serialize>(
    tx: &Transaction,
    table: &str,
    member: Option<&str>,
    before: &[T],
    after: &[T],
    key: impl Fn(&T) -> String,
) -> Result<()> {
    let mut old: HashMap<_, _> = before.iter().map(|item| (key(item), item)).collect();
    let filter = if member.is_some() {
        "key=?1 AND member=?2"
    } else {
        "key=?1"
    };
    for item in after {
        let id = key(item);
        let json = serde_json::to_string(item)?;
        if let Some(previous) = old.remove(&id) {
            if serde_json::to_string(previous)? == json {
                continue;
            }
            let sql = format!("UPDATE {table} SET record=?3 WHERE {filter}");
            if tx.execute(&sql, params![id, member, json])? != 1 {
                return Err("missing team record".into());
            }
        } else if let Some(owner) = member {
            tx.execute(
                &format!("INSERT INTO {table}(member,key,record) VALUES(?1,?2,?3)"),
                params![owner, id, json],
            )?;
        } else {
            tx.execute("INSERT INTO invites VALUES(?1,?2)", params![id, json])?;
        }
    }
    for id in old.keys() {
        let sql = format!("DELETE FROM {table} WHERE {filter}");
        let count = match member {
            Some(owner) => tx.execute(&sql, params![id, owner])?,
            None => tx.execute(&sql, [id])?,
        };
        if count != 1 {
            return Err("missing team record".into());
        }
    }
    Ok(())
}

fn record(m: &Member) -> Result<String> {
    let mut value = serde_json::to_value(m)?;
    let fields = value.as_object_mut().unwrap();
    for name in ["sign_in", "sessions", "tokens"] {
        fields.remove(name);
    }
    Ok(serde_json::to_string(&value)?)
}

pub(super) fn write(tx: &Transaction, before: Option<&Store>, store: &Store) -> Result<()> {
    if before.is_none_or(|s| s.rp_id != store.rp_id) {
        tx.execute("INSERT INTO team(singleton,rp_id) VALUES(1,?1) ON CONFLICT(singleton) DO UPDATE SET rp_id=excluded.rp_id", [&store.rp_id])?;
    }
    let empty = Store::empty("");
    let before = before.unwrap_or(&empty);
    let mut old: HashMap<_, _> = before.members.iter().map(|m| (m.id, m)).collect();
    for m in &store.members {
        let previous = old.remove(&m.id);
        let id = m.id.to_string();
        let json = record(m)?;
        if let Some(prev) = previous {
            if record(prev)? != json
                && tx.execute(
                    "UPDATE members SET handle=?1,record=?2 WHERE id=?3",
                    params![m.handle, json, id],
                )? != 1
            {
                return Err("missing member".into());
            }
        } else {
            tx.execute(
                "INSERT INTO members VALUES(?1,?2,?3)",
                params![m.handle, id, json],
            )?;
        }
        sync(
            tx,
            "sign_in_methods",
            Some(&id),
            previous.map_or(&[][..], |m| &m.sign_in),
            &m.sign_in,
            method_key,
        )?;
        sync(
            tx,
            "member_sessions",
            Some(&id),
            previous.map_or(&[][..], |m| &m.sessions),
            &m.sessions,
            |s| s.id.clone(),
        )?;
        sync(
            tx,
            "personal_tokens",
            Some(&id),
            previous.map_or(&[][..], |m| &m.tokens),
            &m.tokens,
            |t| t.id.to_string(),
        )?;
    }
    for id in old.keys() {
        if tx.execute("DELETE FROM members WHERE id=?1", [id.to_string()])? != 1 {
            return Err("missing member".into());
        }
    }
    let added = store
        .retired_handles
        .strip_prefix(before.retired_handles.as_slice())
        .ok_or("retired handles changed")?;
    for handle in added {
        tx.execute("INSERT INTO members(handle) VALUES(?1)", [handle])?;
    }
    sync(tx, "invites", None, &before.invites, &store.invites, |i| {
        i.code_hash.clone()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        database::{self, Database, Pair, NAME},
        epics::Scratch,
        saved_state,
    };
    use std::fs;
    use uuid::Uuid;

    fn example() -> Store {
        serde_json::from_value(serde_json::json!({
            "rp_id":"example.org", "retired_handles":["ada"],
            "members":[
                {"id":Uuid::new_v4(),"name":"Ada","role":"admin","created":1,
                 "photo":"version",
                 "sign_in":[{"kind":"sso","issuer":"company","subject":"account",
                             "created":1,"refresh_token":"private","client_id":"client","checked":2}],
                 "sessions":[{"id":"browser","sso":{"issuer":"company","subject":"account"},"created":2,"expires":9}],
                 "tokens":[{"id":Uuid::new_v4(),"hash":"hashed","label":"pc","created":2,"expires":8}]},
                {"id":Uuid::new_v4(),"name":"Bob","handle":"bob","role":"member","created":2}
            ],
            "invites":[{"code_hash":"digest","role":"member","created":3,"expires":8}]
        })).unwrap()
    }

    #[test]
    fn revoking_a_token_leaves_an_invalid_workspace_queued() {
        use crate::workspaces::{Owner, Workspace};
        let dir = Scratch::new();
        let mut pair = Pair::default();
        let mut db = Database::open(dir.path(), Some(&Default::default()), &pair, false).unwrap();
        let mut store = example();
        store.assign_handles();
        db.commit_with_members(None, None, None, Some(&store))
            .unwrap();
        pair.places.insert(|id| {
            Workspace::new(id, "Planner".into(), "/repo".into(), Some(Owner::Epic(42)))
        });
        assert!(db
            .keep(Some(&pair.tasks), None, Some(&pair.places))
            .is_err());
        store.members[0].tokens.clear();
        db.commit_with_members(None, None, None, Some(&store))
            .unwrap();
        assert!(db
            .pending
            .as_ref()
            .is_some_and(|(queued, _)| queued == &pair));
        let disk = Connection::open(dir.path().join(NAME)).unwrap();
        assert!(read(&disk).unwrap().unwrap().members[0].tokens.is_empty());
        assert!(db.commit(None, None, None).is_err());
    }

    #[test]
    fn removed_credentials_are_erased_from_the_database_and_new_backups() {
        let dir = Scratch::new();
        let copy = Scratch::new();
        let pair = Pair::default();
        let mut db = Database::open(dir.path(), Some(&Default::default()), &pair, false).unwrap();
        let mut store = example();
        store.assign_handles();
        let secret = "removed-refresh-credential".repeat(500);
        store.members[0]
            .identities_mut()
            .next()
            .unwrap()
            .refresh_token = Some(secret.clone());
        db.commit_with_members(None, None, None, Some(&store))
            .unwrap();
        let contains = |dir: &Path| {
            fs::read(dir.join(NAME))
                .unwrap()
                .windows(128)
                .any(|w| w == &secret.as_bytes()[..128])
        };
        drop(db);
        assert!(contains(dir.path()));
        let mut db = Database::open(dir.path(), None, &pair, false).unwrap();
        store.remove(store.members[0].id).unwrap();
        db.commit_with_members(None, None, None, Some(&store))
            .unwrap();
        db.backup(copy.path(), &pair.tasks, db.saved(), &pair.places)
            .unwrap();
        drop(db);
        assert!(!contains(copy.path()));
        assert!(!contains(dir.path()));
    }

    #[test]
    fn personal_start_defers_a_damaged_member_file_until_team_start() {
        for version in [0, 2] {
            let fixture = || {
                let dir = Scratch::new();
                if version == 2 {
                    database::legacy_schema(dir.path(), &Default::default(), version);
                }
                dir
            };
            let dir = fixture();
            crate::persistence::write_private(&dir.path().join("state.users"), b"{").unwrap();
            check_deferred(dir.path());

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let dir = fixture();
                let path = dir.path().join("state.users");
                example().save(&path).unwrap();
                fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
                check_deferred(dir.path());
            }
        }
    }

    fn check_deferred(root: &Path) {
        let path = root.join("state.users");
        saved_state::check_upgrade(root, false).unwrap();
        let original = fs::read(&path).unwrap();
        let loaded = saved_state::Files::read(root)
            .unwrap()
            .load(root, false)
            .unwrap();
        let db = loaded.database().unwrap();
        db.lock().unwrap().commit(None, None, None).unwrap();
        drop(db);
        drop(loaded);
        assert!(!database::members_imported(root).unwrap());
        let files = saved_state::Files::read(root).unwrap();
        assert!(files.check().unwrap_err().contains("state.users"));
        assert!(files.load(root, true).is_err());
        assert!(fs::read(&path).unwrap() == original);
        example().save(&path).unwrap();
        let loaded = saved_state::Files::read(root)
            .unwrap()
            .load(root, true)
            .unwrap();
        let db = loaded.database().unwrap();
        assert_eq!(db.lock().unwrap().members().unwrap().members.len(), 2);
        assert!(!path.exists());
    }

    #[test]
    fn upgrade_checks_interrupted_cleanup_without_removing_the_file() {
        let dir = Scratch::new();
        let root = dir.path();
        let path = root.join("state.users");
        database::legacy_schema(root, &Default::default(), 2);
        example().save(&path).unwrap();
        drop(database::connect(&root.join(NAME), &Pair::default(), Some(&path)).unwrap());
        saved_state::check_upgrade(root, true).unwrap();
        assert!(path.exists());
        example().save(&path).unwrap();
        saved_state::check_upgrade(root, false).unwrap();
        assert!(saved_state::check_upgrade(root, true)
            .unwrap_err()
            .contains("state.users changed"));
        assert!(saved_state::Files::read(root)
            .unwrap()
            .load(root, true)
            .is_err());
        assert!(path.exists());
    }

    #[test]
    fn imports_once_and_finishes_interrupted_cleanup() {
        for version in 0..=2 {
            let dir = Scratch::new();
            let root = dir.path();
            let path = root.join("state.users");
            let mut expected = example();
            expected.save(&path).unwrap();
            expected.assign_handles();
            if version > 0 {
                database::legacy_schema(root, &Default::default(), version);
            }
            saved_state::check_upgrade(root, true).unwrap();
            assert!(path.exists());
            assert!(!database::members_imported(root).unwrap());
            if version == 2 {
                // Migration committed, process died before removing the file.
                drop(database::connect(&root.join(NAME), &Pair::default(), Some(&path)).unwrap());
                assert!(path.exists());
            }
            let loaded = saved_state::Files::read(root)
                .unwrap()
                .load(root, true)
                .unwrap();
            assert!(!path.exists() && !root.join("state.users.imported").exists());
            assert!(database::team_was_on(&root.join("state.json")));
            let db = loaded.database().unwrap();
            let mut db = db.lock().unwrap();
            let mut seen = db.members().unwrap();
            assert!(serde_json::to_vec(&seen).unwrap() == serde_json::to_vec(&expected).unwrap());
            assert_eq!(seen.members[0].handle, "ada-2");
            let changes = db.changes();
            seen.members[0].tokens[0].last_used = Some(4);
            db.commit_with_members(None, None, None, Some(&seen))
                .unwrap();
            assert_eq!(db.changes() - changes, 1);
            drop(db);
            // An old file must never undo a revocation or a later change.
            expected.save(&path).unwrap();
            let again = saved_state::Files::read(root)
                .unwrap()
                .load(root, true)
                .unwrap()
                .database()
                .unwrap();
            assert_eq!(
                again.lock().unwrap().members().unwrap().members[0].tokens[0].last_used,
                Some(4)
            );
        }
    }

    #[test]
    fn rejected_import_keeps_schema_and_source_without_disclosing_input() {
        let dir = Scratch::new();
        let dir = dir.path();
        database::legacy_schema(dir, &Default::default(), 2);
        let path = dir.join("state.users");
        let mut store = example();
        store.members[1].sign_in = store.members[0].sign_in.clone();
        store.save(&path).unwrap();
        let original = fs::read(&path).unwrap();
        assert!(saved_state::check_upgrade(dir, true)
            .unwrap_err()
            .contains("state.users"));
        assert!(Database::open(dir, None, &Pair::default(), true).is_err());
        assert!(!database::members_imported(dir).unwrap());
        assert!(fs::read(&path).unwrap() == original);
        crate::persistence::write_private(
            &path,
            br#"{"rp_id":"example.org","members":"must-never-be-quoted"}"#,
        )
        .unwrap();
        assert!(!saved_state::check_upgrade(dir, true)
            .unwrap_err()
            .contains("must-never-be-quoted"));
    }

    #[test]
    fn active_and_retired_handles_share_one_namespace() {
        for duplicate in ["ada", "bob"] {
            let dir = Scratch::new();
            let mut db = Database::open(
                dir.path(),
                Some(&Default::default()),
                &Pair::default(),
                false,
            )
            .unwrap();
            let mut store = example();
            store.members[0].handle = duplicate.into();
            assert!(db
                .commit_with_members(None, None, None, Some(&store))
                .is_err());
            assert!(db.members().is_none());
        }
    }

    #[test]
    fn issuer_and_subject_identify_one_member() {
        let dir = Scratch::new();
        let mut db = Database::open(
            dir.path(),
            Some(&Default::default()),
            &Pair::default(),
            false,
        )
        .unwrap();
        let mut store = example();
        store.assign_handles();
        store.members[1].sign_in = store.members[0].sign_in.clone();
        assert!(db
            .commit_with_members(None, None, None, Some(&store))
            .is_err());
        store.members[1].identities_mut().next().unwrap().issuer = "other".into();
        db.commit_with_members(None, None, None, Some(&store))
            .unwrap();
    }
}
