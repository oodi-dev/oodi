//! Only copy identifiers, display identity and fixed vocabulary into the log.
use super::{Database, Result};
use crate::{
    audit::{Entry, Filter, Page},
    auth::Principal,
    tasks::{Phase, PrStatus, Task},
    team::users::{Member, Role, SessionMethod, Store},
};
use rusqlite::{params, Transaction};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE automation_pause (id INTEGER PRIMARY KEY CHECK(id=1)) STRICT;
CREATE TABLE audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 time INTEGER NOT NULL, actor TEXT NOT NULL, member TEXT, handle TEXT, name TEXT, pane TEXT,
 action TEXT NOT NULL, subject TEXT NOT NULL, detail TEXT
) STRICT;
CREATE INDEX audit_time ON audit(time);
CREATE INDEX audit_subject ON audit(subject,id);
CREATE INDEX audit_handle ON audit(handle,id);
CREATE INDEX audit_failed ON audit(member,time) WHERE action='sign_in.failed';
CREATE INDEX audit_failures ON audit(id) WHERE action='sign_in.failed';
";

fn cutoff() -> u64 {
    crate::tasks::now().saturating_sub(crate::audit::days() * 86400)
}

pub(super) fn prune(db: &rusqlite::Connection) -> Result<()> {
    db.execute("DELETE FROM audit WHERE time < ?", [cutoff()])?;
    Ok(())
}

struct Actor<'a> {
    kind: &'static str,
    id: Option<Uuid>,
    member: Option<&'a Member>,
    pane: Option<Uuid>,
}

impl<'a> Actor<'a> {
    fn local() -> Self {
        Self {
            kind: "local",
            ..Self::server()
        }
    }
    fn server() -> Self {
        Self {
            kind: "server",
            id: None,
            member: None,
            pane: None,
        }
    }

    fn current(store: &'a Store, owner: Option<Uuid>) -> Self {
        Self::from_principal(store, crate::audit::principal(), owner)
    }

    fn from_principal(store: &'a Store, who: Option<Principal>, owner: Option<Uuid>) -> Self {
        let (kind, pane) = match who {
            Some(Principal::Member(_)) => ("member", None),
            Some(Principal::Pane { pane, .. }) => ("pane", Some(pane)),
            Some(Principal::Token { .. }) => ("token", None),
            Some(Principal::Admin) => ("admin", None),
            _ => ("server", None),
        };
        let id = match who {
            Some(p) => p.member(),
            None => crate::team::actor().or(owner),
        };
        Self {
            kind,
            id,
            pane,
            member: id.and_then(|id| store.member(id)),
        }
    }
    fn signed_in(m: &'a Member) -> Self {
        Self {
            kind: "member",
            id: Some(m.id),
            member: Some(m),
            pane: None,
        }
    }
    fn entry(&self, action: &str, subject: &str, detail: Option<&str>) -> Entry {
        Entry {
            id: 0,
            time: crate::tasks::now(),
            actor: self.kind.into(),
            member: self.id,
            handle: self.member.map(|m| m.handle.clone()),
            name: self.member.map(|m| m.name.clone()),
            pane: self.pane,
            action: action.into(),
            subject: subject.into(),
            detail: detail.map(str::to_owned),
        }
    }

    fn backup(&self) -> Entry {
        self.entry("backup", "server", Some(&Uuid::new_v4().to_string()))
    }

    fn append(
        &self,
        tx: &Transaction,
        action: &str,
        subject: &str,
        detail: Option<&str>,
    ) -> Result<()> {
        self.entry(action, subject, detail).insert(tx)
    }
}

impl Entry {
    fn insert(&self, tx: &Transaction) -> Result<()> {
        tx.execute(
            "INSERT INTO audit(time,actor,member,handle,name,pane,action,subject,detail)
             VALUES(?,?,?,?,?,?,?,?,?)",
            params![
                self.time,
                self.actor,
                self.member.map(|v| v.to_string()),
                self.handle,
                self.name,
                self.pane.map(|v| v.to_string()),
                self.action,
                self.subject,
                self.detail
            ],
        )?;
        Ok(())
    }
}

// Only retained changes get queued. Subsequent requests can commit them
// alongside their own changes, with the original identity and timestamp.
pub(super) struct Pending<S> {
    last: Option<S>,
    events: Vec<Entry>,
}

impl<S> Default for Pending<S> {
    fn default() -> Self {
        Self {
            last: None,
            events: Vec::new(),
        }
    }
}

impl<S: Clone> Pending<S> {
    fn retain(&mut self, store: &Store, old: &S, new: &S, diff: fn(&Store, &S, &S) -> Vec<Entry>) {
        let events = diff(store, self.last.as_ref().unwrap_or(old), new);
        if !events.is_empty() {
            self.events.extend(events);
            self.last = Some(new.clone());
        }
    }

    pub(super) fn write(
        &self,
        tx: &Transaction,
        store: &Store,
        old: &S,
        new: &S,
        diff: fn(&Store, &S, &S) -> Vec<Entry>,
    ) -> Result<()> {
        let events = diff(store, self.last.as_ref().unwrap_or(old), new);
        for event in self.events.iter().chain(&events) {
            event.insert(tx)?;
        }
        Ok(())
    }
}

impl Database {
    pub fn retain_provider(&mut self, next: &Store) {
        if let Some(store) = &self.members {
            self.member_log.retain(store, store, next, provider_events);
        }
    }

    pub fn retain_audit(
        &mut self,
        tasks: Option<&crate::tasks::Saved>,
        epics: Option<&crate::epics::Saved>,
    ) {
        let Some(store) = &self.members else { return };
        if let Some(saved) = tasks {
            self.task_log
                .retain(store, &self.pair.tasks, saved, self::tasks);
        }
        if let Some(saved) = epics {
            self.epic_log
                .retain(store, &self.committed, saved, self::epics);
        }
    }
}

// Capture can succeed when SQLite is read-only or busy. Persist a retry
// across CLI exit. A crash after commit can leave the same receipt on disk.
pub(super) struct Backups {
    path: Option<PathBuf>,
    entries: Vec<Entry>,
    persisted: bool,
}

impl Backups {
    pub(super) fn load(dir: &Path) -> Self {
        let path = dir.join(super::BACKUP_QUEUE);
        let loaded = match crate::discovery::read_private_bytes(&path, 16 * 1024 * 1024) {
            Ok(data) => serde_json::from_slice::<Vec<Entry>>(&data)
                .map_err(|_| "invalid backup audit queue".to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e.to_string()),
        };
        let (path, entries) = match loaded {
            Ok(entries) => (Some(path), entries),
            Err(error) => {
                tracing::warn!("cannot read backup audit queue: {error}");
                (None, Vec::new())
            }
        };
        Self {
            path,
            persisted: !entries.is_empty(),
            entries,
        }
    }

    pub(super) fn stopped(&mut self, db: Option<&mut rusqlite::Connection>) -> Result<()> {
        self.record(db, Actor::local().backup())
    }

    fn record(&mut self, db: Option<&mut rusqlite::Connection>, entry: Entry) -> Result<()> {
        self.entries.push(entry);
        if let Err(error) = self.flush(db) {
            let json = serde_json::to_vec(&self.entries)?;
            let path = self
                .path
                .as_ref()
                .ok_or_else(|| format!("{error}. Backup audit queue is unreadable"))?;
            if json.len() > 16 * 1024 * 1024 {
                return Err(format!("{error}. Backup audit queue is full").into());
            }
            crate::persistence::write_private(path, &json)
                .map_err(|e| format!("{error}. Could not persist the backup audit queue: {e}"))?;
            self.persisted = true;
            return Err(format!("{error}. Queued the backup audit entry for retry").into());
        }
        Ok(())
    }

    fn flush(&mut self, db: Option<&mut rusqlite::Connection>) -> Result<()> {
        if self.entries.is_empty() {
            return Ok(());
        }
        let tx = db.ok_or("database closed")?.transaction()?;
        for entry in &self.entries {
            if self.persisted
                && tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM audit
                 WHERE action='backup' AND time=? AND detail=?)",
                    params![entry.time, entry.detail],
                    |r| r.get::<_, bool>(0),
                )?
            {
                continue;
            }
            entry.insert(&tx)?;
        }
        tx.commit()?;
        self.entries.clear();
        if self.persisted {
            let path = self.path.as_ref().unwrap();
            if let Err(error) = std::fs::remove_file(path) {
                tracing::warn!("cannot remove committed backup audit queue: {error}");
            }
            self.persisted = false;
        }
        Ok(())
    }
}

pub(super) fn restore(tx: &Transaction, at: u64) -> Result<()> {
    tx.execute("INSERT OR IGNORE INTO automation_pause VALUES(1)", [])?;
    let mut entry = Actor::local().entry("restore", "server", None);
    entry.time = at;
    entry.insert(tx)
}

impl Database {
    pub fn prune_audit(&self) -> Result<()> {
        prune(self.connection.as_ref().ok_or("database closed")?)
    }

    // Import a legacy pause once. A crash after unlinking the file but
    // before committing a resume leaves the database guard in place.
    pub fn paused(&mut self, file: Option<crate::pause::AutomationPause>) -> Result<bool> {
        if self.members.is_none() {
            return Ok(file.is_some());
        }
        let tx = self
            .connection
            .as_mut()
            .ok_or("database closed")?
            .transaction()?;
        let guarded: bool =
            tx.query_row("SELECT EXISTS(SELECT 1 FROM automation_pause)", [], |r| {
                r.get(0)
            })?;
        if let Some(pause) = file.filter(|_| !guarded) {
            let at = pause
                .restored_at
                .filter(|&t| t <= i64::MAX as u64)
                .unwrap_or_else(crate::tasks::now);
            restore(&tx, at)?;
        }
        tx.commit()?;
        Ok(file.is_some() || guarded)
    }

    pub fn resume(
        &mut self,
        unlink: impl FnOnce() -> std::result::Result<(), String>,
    ) -> Result<()> {
        let Some(store) = self.members.as_ref() else {
            unlink()?;
            return Ok(());
        };
        let tx = self
            .connection
            .as_mut()
            .ok_or("database closed")?
            .transaction()?;
        tx.execute("DELETE FROM automation_pause", [])?;
        let actor = if crate::audit::principal().is_none() {
            Actor::local()
        } else {
            Actor::current(store, None)
        };
        actor.append(&tx, "automation.resumed", "server", None)?;
        unlink()?;
        tx.commit()?;
        Ok(())
    }

    pub fn backup_entry(&self, who: Option<Principal>) -> Option<Entry> {
        let store = self.members.as_ref()?;
        Some(Actor::from_principal(store, who, None).backup())
    }

    pub fn audit_backup(&mut self, entry: Entry) -> Result<()> {
        self.backups.record(self.connection.as_mut(), entry)
    }

    pub fn retry_backups(&mut self) {
        if let Err(error) = self.backups.flush(self.connection.as_mut()) {
            tracing::warn!("cannot save queued backup audit entries: {error}");
        }
    }

    pub fn failed_sign_in(&mut self, id: Uuid, method: &'static str) -> Result<()> {
        let Some(m) = self.members.as_ref().and_then(|s| s.member(id)) else {
            return Ok(());
        };
        let tx = self
            .connection
            .as_mut()
            .ok_or("database closed")?
            .transaction()?;
        let recent: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM audit
             WHERE action='sign_in.failed' AND member=? AND time>?)",
            params![id.to_string(), crate::tasks::now().saturating_sub(60)],
            |r| r.get(0),
        )?;
        if !recent {
            Actor::signed_in(m).append(
                &tx,
                "sign_in.failed",
                &format!("member:{}", m.handle),
                Some(method),
            )?;
            tx.execute(
                "DELETE FROM audit WHERE action='sign_in.failed' AND id <= (
                 SELECT id FROM audit WHERE action='sign_in.failed'
                 ORDER BY id DESC LIMIT 1 OFFSET 10000)",
                [],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn audit_page(&self, f: &Filter) -> Result<Page> {
        let db = self.connection.as_ref().ok_or("database closed")?;
        let limit = usize::from(f.limit.unwrap_or(50));
        let mut stmt = db.prepare(
            "SELECT id,time,actor,member,handle,name,pane,action,subject,detail FROM audit
            WHERE id < ?1 AND time >= ?2 AND time < ?3
            AND (?4 IS NULL OR handle=?4 OR member=?4) AND (?7 IS NULL OR actor=?7)
            AND (?5 IS NULL OR subject=?5) ORDER BY id DESC LIMIT ?6",
        )?;
        let bound = |v: Option<u64>| v.unwrap_or(i64::MAX as u64).min(i64::MAX as u64);
        let mut entries = stmt
            .query_map(
                params![
                    bound(f.before),
                    bound(Some(f.since.unwrap_or(0).max(cutoff()))),
                    bound(f.until),
                    f.actor,
                    f.subject,
                    limit + 1,
                    f.kind
                ],
                |r| {
                    let uuid = |i: usize| -> rusqlite::Result<Option<Uuid>> {
                        r.get::<_, Option<String>>(i)?
                            .map(|v| {
                                Uuid::parse_str(&v).map_err(|e| {
                                    rusqlite::Error::FromSqlConversionFailure(
                                        i,
                                        rusqlite::types::Type::Text,
                                        Box::new(e),
                                    )
                                })
                            })
                            .transpose()
                    };
                    Ok(Entry {
                        id: r.get(0)?,
                        time: r.get(1)?,
                        actor: r.get(2)?,
                        member: uuid(3)?,
                        handle: r.get(4)?,
                        name: r.get(5)?,
                        pane: uuid(6)?,
                        action: r.get(7)?,
                        subject: r.get(8)?,
                        detail: r.get(9)?,
                    })
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let next = if entries.len() > limit {
            entries.pop();
            entries.last().map(|e| e.id)
        } else {
            None
        };
        Ok(Page { entries, next })
    }
}

fn role(r: Role) -> &'static str {
    match r {
        Role::Member => "member",
        Role::Admin => "admin",
    }
}

pub(super) fn members(store: &Store, old: &Store, new: &Store) -> Vec<Entry> {
    let actor = if crate::audit::principal().is_some() {
        Actor::current(store, None)
    } else {
        Actor::server()
    };
    member_events(actor, old, new)
}

fn provider_events(_: &Store, old: &Store, new: &Store) -> Vec<Entry> {
    member_events(Actor::server(), old, new)
}

fn member_events(actor: Actor, old: &Store, new: &Store) -> Vec<Entry> {
    let mut events = Vec::new();
    let prior: HashMap<_, _> = old.members.iter().map(|m| (m.id, m)).collect();
    let current: HashMap<_, _> = new.members.iter().map(|m| (m.id, m)).collect();
    let mut joined = None;
    for m in &new.members {
        let before = prior.get(&m.id).copied();
        let subject = format!("member:{}", m.handle);
        let signed = Actor::signed_in(m);
        if before.is_none() {
            joined = Some(m);
            events.push(signed.entry("member.created", &subject, Some(role(m.role))));
        }
        for session in &m.sessions {
            if !before.is_some_and(|b| b.sessions.iter().any(|s| s.id == session.id)) {
                let method = match session.method {
                    SessionMethod::Passkey(_) => "passkey",
                    SessionMethod::Sso { .. } => "sso",
                };
                events.push(signed.entry("sign_in", &subject, Some(method)));
            }
        }
        if let Some(b) = before {
            if b.role != m.role {
                events.push(actor.entry("member.role", &subject, Some(role(m.role))));
            }
            if b.disabled != m.disabled {
                events.push(actor.entry(
                    if m.disabled {
                        "member.disabled"
                    } else {
                        "member.enabled"
                    },
                    &subject,
                    None,
                ));
            }
            if b.suspended != m.suspended && (m.suspended || m.active()) {
                events.push(Actor::server().entry(
                    if m.suspended {
                        "member.suspended"
                    } else {
                        "member.reinstated"
                    },
                    &subject,
                    None,
                ));
            }
        }
        for token in &m.tokens {
            if !before.is_some_and(|b| b.tokens.iter().any(|t| t.id == token.id)) {
                events.push(actor.entry("token.created", &subject, Some(&token.id.to_string())));
            }
        }
    }
    for m in &old.members {
        let after = current.get(&m.id).copied();
        let subject = format!("member:{}", m.handle);
        for token in &m.tokens {
            if !after.is_some_and(|a| a.tokens.iter().any(|t| t.id == token.id)) {
                events.push(actor.entry("token.revoked", &subject, Some(&token.id.to_string())));
            }
        }
        if after.is_none() {
            events.push(actor.entry("member.removed", &subject, None));
        }
    }
    let invite_subject =
        |id: Option<Uuid>| id.map_or_else(|| "invite".to_string(), |id| format!("invite:{id}"));
    for i in &new.invites {
        if !old.invites.iter().any(|b| b.code_hash == i.code_hash) {
            events.push(actor.entry(
                "invite.created",
                &invite_subject(i.audit_id),
                Some(role(i.role)),
            ));
        }
    }
    for i in &old.invites {
        if !new.invites.iter().any(|a| a.code_hash == i.code_hash) {
            if i.expires <= crate::tasks::now() {
                events.push(Actor::server().entry(
                    "invite.expired",
                    &invite_subject(i.audit_id),
                    Some(role(i.role)),
                ));
            } else if let Some(m) = joined {
                events.push(Actor::signed_in(m).entry(
                    "invite.accepted",
                    &invite_subject(i.audit_id),
                    Some(role(i.role)),
                ));
            } else {
                events.push(actor.entry(
                    "invite.revoked",
                    &invite_subject(i.audit_id),
                    Some(role(i.role)),
                ));
            }
        }
    }
    events
}

fn merged(t: &Task) -> bool {
    t.phase == Phase::Merged
        || t.pr
            .as_ref()
            .is_some_and(|pr| pr.status == PrStatus::Merged)
}

pub(super) fn tasks(
    store: &Store,
    old: &crate::tasks::Saved,
    new: &crate::tasks::Saved,
) -> Vec<Entry> {
    let mut events = Vec::new();
    let mut prior: HashMap<_, _> = old.tasks.iter().map(|t| (t.id, t)).collect();
    for t in &new.tasks {
        let before = prior.remove(&t.id);
        let mut log = |action| {
            events.push(Actor::current(store, t.owner).entry(
                action,
                &format!("task:{}", t.id),
                None,
            ))
        };
        if before.is_none() {
            log("task.created");
        }
        // Group cancellation can end a draft without starting it.
        if t.phase != Phase::Draft
            && before.is_none_or(|old| old.phase == Phase::Draft && t.phase != Phase::Canceled)
        {
            log("task.started");
        }
        if before.map(|t| t.phase) != Some(t.phase) {
            match t.phase {
                Phase::Draft if before.is_some() => log("task.returned_to_draft"),
                Phase::Setup if before.is_some_and(|t| t.phase == Phase::Blocked) => {
                    log("task.unblocked")
                }
                Phase::Canceled => log("task.canceled"),
                _ => {}
            }
        }
        if t.merge_requested_at.is_some()
            && before.and_then(|t| t.merge_requested_at) != t.merge_requested_at
        {
            log("task.merge_requested");
        }
        if t.accepted && !before.is_some_and(|old| old.accepted) {
            log("task.accepted");
        }
        if merged(t) && !before.is_some_and(merged) {
            log("task.merged");
        }
    }
    for t in prior.values() {
        events.push(Actor::current(store, t.owner).entry(
            "task.deleted",
            &format!("task:{}", t.id),
            None,
        ));
    }
    events
}

pub(super) fn epics(
    store: &Store,
    old: &crate::epics::Saved,
    new: &crate::epics::Saved,
) -> Vec<Entry> {
    let mut events = Vec::new();
    let mut prior: HashMap<_, _> = old.epics.iter().map(|e| (e.id, e)).collect();
    for e in &new.epics {
        let before = prior.remove(&e.id);
        let mut log = |action| {
            events.push(Actor::current(store, e.owner).entry(
                action,
                &format!("epic:{}", e.id),
                None,
            ))
        };
        if before.is_none() {
            log("epic.created");
        }
        if before.is_some_and(|b| b.state != e.state) {
            log(match e.state {
                crate::epics::EpicState::Closed => "epic.closed",
                crate::epics::EpicState::Open => "epic.reopened",
            });
        }
        if let Some(c) = &e.compaction {
            let old = before.and_then(|b| b.compaction.as_ref());
            if old.is_none() {
                log("epic.compaction_started");
            }
            let closing = crate::epics::compact::CompactionPhase::Closing;
            if c.phase == closing && old.is_none_or(|v| v.phase != closing) {
                log(if c.accepted {
                    "epic.compaction_merged"
                } else {
                    "epic.compaction_canceled"
                });
            }
        }
        if before.is_some_and(|b| b.planner.is_some()) != e.planner.is_some() {
            log(if e.planner.is_some() {
                "epic.started"
            } else {
                "epic.stopped"
            });
        }
    }
    for e in prior.values() {
        events.push(Actor::current(store, e.owner).entry(
            "epic.deleted",
            &format!("epic:{}", e.id),
            None,
        ));
    }
    events
}
