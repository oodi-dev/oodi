//! Task and workspace rows. Only legacy damage can leave a reference
//! without its target. Keep that number in JSON and the indexed link NULL.
use super::Result;
use crate::{
    tasks::{Saved, Task},
    workspaces::{self, Owner, Workspace},
};
use rusqlite::{params, Connection, Transaction};
use std::collections::{HashMap, HashSet};

pub(super) const SCHEMA: &str = "
INSERT INTO counters VALUES ('tasks',0),('workspaces',0);
CREATE TABLE runner (id INTEGER PRIMARY KEY CHECK(id=1), stopped_at INTEGER) STRICT;
INSERT INTO runner VALUES(1,NULL);
CREATE TABLE tasks (
 id INTEGER PRIMARY KEY, workspace INTEGER UNIQUE,
 record TEXT NOT NULL CHECK(json_valid(record)),
 epic INTEGER REFERENCES epics(id) DEFERRABLE INITIALLY DEFERRED,
 UNIQUE(id,workspace),
 FOREIGN KEY(workspace,id) REFERENCES workspaces(id,task) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE workspaces (
 id INTEGER PRIMARY KEY, task INTEGER UNIQUE,
 record TEXT NOT NULL CHECK(json_valid(record)),
 epic INTEGER REFERENCES epics(id) DEFERRABLE INITIALLY DEFERRED,
 CHECK(task IS NULL OR epic IS NULL),
 UNIQUE(id,task),
 FOREIGN KEY(task,id) REFERENCES tasks(id,workspace) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX tasks_epic ON tasks(epic);
CREATE INDEX workspaces_epic ON workspaces(epic);
CREATE UNIQUE INDEX planner_workspace ON workspaces(epic)
 WHERE epic IS NOT NULL AND json_extract(record, '$.phase') <> 'cleaned_up';
CREATE TABLE task_steps (
 task INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 position INTEGER NOT NULL CHECK(position>=0),
 record TEXT NOT NULL CHECK(json_valid(record)),
 PRIMARY KEY(task,position)
) STRICT, WITHOUT ROWID;";

#[derive(Default, Clone, PartialEq)]
pub(crate) struct Pair {
    pub tasks: Saved,
    pub places: workspaces::Saved,
}

fn counter(db: &Connection, name: &str) -> Result<u64> {
    Ok(
        db.query_row("SELECT next_id FROM counters WHERE name=?", [name], |r| {
            r.get(0)
        })?,
    )
}

pub(super) fn read(db: &Connection) -> Result<Pair> {
    if db.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err("broken database reference".into());
    }
    let mut pair = Pair::default();
    pair.tasks.next_id = counter(db, "tasks")?;
    pair.tasks.stopped_at =
        db.query_row("SELECT stopped_at FROM runner WHERE id=1", [], |r| r.get(0))?;
    pair.places.next_id = counter(db, "workspaces")?;
    let epics = db
        .prepare("SELECT id FROM epics")?
        .query_map([], |r| r.get::<_, u64>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    let mut ids = HashMap::new();
    let mut missing = HashSet::new();
    let mut stmt = db.prepare("SELECT id,workspace,record,epic FROM tasks ORDER BY id")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let t: Task = serde_json::from_str(r.get_ref(2)?.as_str()?)?;
        let link: Option<u64> = r.get(1)?;
        if t.id != r.get::<_, u64>(0)?
            || t.epic.filter(|id| epics.contains(id)) != r.get(3)?
            || !t.steps.is_empty()
            || link.is_some() && link != t.workspace
        {
            return Err("invalid task row".into());
        }
        if link.is_none() {
            missing.extend(t.workspace);
        }
        ids.insert(t.id, pair.tasks.tasks.len());
        pair.tasks.tasks.push(t);
    }
    let mut stmt =
        db.prepare("SELECT task,position,record FROM task_steps ORDER BY task,position")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let index = ids.get(&r.get::<_, u64>(0)?).ok_or("unknown step task")?;
        let steps = &mut pair.tasks.tasks[*index].steps;
        if steps.len() != r.get::<_, usize>(1)? {
            return Err("invalid step order".into());
        }
        steps.push(serde_json::from_str(r.get_ref(2)?.as_str()?)?);
    }
    let mut stmt = db.prepare("SELECT id,task,record,epic FROM workspaces ORDER BY id")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let w: Workspace = serde_json::from_str(r.get_ref(2)?.as_str()?)?;
        let owner = w
            .owner
            .and_then(Owner::task)
            .filter(|id| ids.contains_key(id));
        if w.id != r.get::<_, u64>(0)?
            || w.owner
                .and_then(Owner::epic)
                .filter(|id| epics.contains(id))
                != r.get(3)?
            || missing.contains(&w.id)
            || owner != r.get::<_, Option<u64>>(1)?
        {
            return Err("invalid workspace row".into());
        }
        pair.places.workspaces.push(w);
    }
    Ok(pair)
}

fn update_counter(tx: &Transaction, name: &str, old: u64, new: u64) -> Result<()> {
    if old != new
        && tx.execute(
            "UPDATE counters SET next_id=? WHERE name=? AND next_id<=?",
            params![new, name, new],
        )? != 1
    {
        return Err(format!("invalid {name} counter").into());
    }
    Ok(())
}

/// A legacy reference may outlive an unreadable epic. New links must resolve.
fn epic_link(tx: &Transaction, id: Option<u64>, legacy: bool) -> Result<Option<u64>> {
    if legacy && id.is_some() {
        return Ok(
            tx.query_row("SELECT (SELECT id FROM epics WHERE id=?)", [id], |r| {
                r.get(0)
            })?,
        );
    }
    Ok(id)
}

fn header(t: &Task) -> Result<String> {
    let mut task = t.clone();
    task.steps.clear();
    Ok(serde_json::to_string(&task)?)
}

impl Pair {
    pub(super) fn write(
        &self,
        tx: &Transaction,
        tasks: Option<&Saved>,
        places: Option<&workspaces::Saved>,
        import: bool,
    ) -> Result<()> {
        if let Some(saved) = tasks {
            update_counter(tx, "tasks", self.tasks.next_id, saved.next_id)?;
            if self.tasks.stopped_at != saved.stopped_at {
                tx.execute("UPDATE runner SET stopped_at=?", [saved.stopped_at])?;
            }
            let mut old: HashMap<_, _> = self.tasks.tasks.iter().map(|t| (t.id, t)).collect();
            for t in &saved.tasks {
                let before = old.remove(&t.id);
                if before == Some(t) {
                    continue;
                }
                let record = header(t)?;
                if before.map(header).transpose()?.as_ref() != Some(&record) {
                    let link = t.workspace.filter(|id| {
                        if import {
                            places.is_some_and(|p| p.get(*id).is_some())
                        } else {
                            !(before.is_some_and(|b| b.workspace == Some(*id))
                                && self.places.get(*id).is_none())
                        }
                    });
                    let epic = epic_link(
                        tx,
                        t.epic,
                        import || before.is_some_and(|b| b.epic == t.epic),
                    )?;
                    let sql = if before.is_some() {
                        "UPDATE tasks SET workspace=?2,record=?3,epic=?4 WHERE id=?1"
                    } else {
                        "INSERT INTO tasks VALUES(?1,?2,?3,?4)"
                    };
                    if tx.execute(sql, params![t.id, link, record, epic])? != 1 {
                        return Err("missing task".into());
                    }
                }
                let steps = before.map_or(&[][..], |b| b.steps.as_slice());
                if steps.len() > t.steps.len() {
                    tx.execute(
                        "DELETE FROM task_steps WHERE task=? AND position>=?",
                        params![t.id, t.steps.len()],
                    )?;
                }
                for (pos, step) in t.steps.iter().enumerate() {
                    if steps.get(pos) != Some(step) {
                        // Model request counts are transient.
                        let record = serde_json::to_string(step)?;
                        if steps
                            .get(pos)
                            .map(serde_json::to_string)
                            .transpose()?
                            .as_ref()
                            != Some(&record)
                        {
                            tx.execute(
                                "INSERT INTO task_steps VALUES(?,?,?) ON CONFLICT(task,position)
                                 DO UPDATE SET record=excluded.record",
                                params![t.id, pos, record],
                            )?;
                        }
                    }
                }
            }
            for id in old.keys() {
                tx.execute("DELETE FROM tasks WHERE id=?", [id])?;
            }
        }
        if let Some(saved) = places {
            update_counter(tx, "workspaces", self.places.next_id, saved.next_id)?;
            let mut old: HashMap<_, _> = self.places.workspaces.iter().map(|w| (w.id, w)).collect();
            for w in &saved.workspaces {
                let before = old.remove(&w.id);
                if before == Some(w) {
                    continue;
                }
                let link = w.owner.and_then(Owner::task).filter(|id| {
                    if import {
                        tasks.is_some_and(|s| s.tasks.iter().any(|t| t.id == *id))
                    } else {
                        !(before.is_some_and(|b| b.owner == w.owner)
                            && !self.tasks.tasks.iter().any(|t| t.id == *id))
                    }
                });
                let epic = epic_link(
                    tx,
                    w.owner.and_then(Owner::epic),
                    import || before.is_some_and(|b| b.owner == w.owner),
                )?;
                let sql = if before.is_some() {
                    "UPDATE workspaces SET task=?2,record=?3,epic=?4 WHERE id=?1"
                } else {
                    "INSERT INTO workspaces VALUES(?1,?2,?3,?4)"
                };
                if tx.execute(sql, params![w.id, link, serde_json::to_string(w)?, epic])? != 1 {
                    return Err("missing workspace".into());
                }
            }
            for id in old.keys() {
                tx.execute("DELETE FROM workspaces WHERE id=?", [id])?;
            }
        }
        Ok(())
    }

    pub(super) fn committed(&mut self, tasks: Option<&Saved>, places: Option<&workspaces::Saved>) {
        if let Some(saved) = tasks {
            self.tasks.next_id = saved.next_id;
            self.tasks.stopped_at = saved.stopped_at;
            let cache = &mut self.tasks.tasks;
            cache.truncate(saved.tasks.len());
            for (index, t) in saved.tasks.iter().enumerate() {
                match cache.get_mut(index) {
                    Some(old) if old != t => old.clone_from(t),
                    None => cache.push(t.clone()),
                    _ => (),
                }
            }
        }
        if let Some(saved) = places {
            if self.places != *saved {
                self.places.clone_from(saved);
            }
        }
    }
}
