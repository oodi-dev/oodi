//! Converts a `tasks.json` from before workspaces, whose tasks kept their
//! repository, branch, worktree, window, and session themselves: each such
//! task gets a workspace holding them. Can go a few releases on.

use std::collections::HashMap;

use serde::Deserialize;
use uuid::Uuid;

use super::{Task, TaskId};
use crate::workspaces::{Saved, Workspace, WorkspacePhase};

/// A task's place as saved before workspaces.
#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub(crate) struct OldPlace {
    id: TaskId,
    repo_root: Option<String>,
    repo_name: Option<String>,
    base_commit: Option<String>,
    branch: Option<String>,
    worktree: Option<String>,
    session_id: Option<Uuid>,
    created_session: bool,
    window_id: Option<Uuid>,
    shell_pane: Option<Uuid>,
    cleaned_up: bool,
}

impl OldPlace {
    /// Whether setup got anywhere, or the task was cleaned up without it.
    /// A draft's or blocked task's base is only asked for.
    fn is_set(&self) -> bool {
        self.cleaned_up
            || self.repo_root.is_some()
            || self.base_commit.is_some()
            || self.branch.is_some()
            || self.worktree.is_some()
            || self.session_id.is_some()
            || self.window_id.is_some()
            || self.shell_pane.is_some()
    }
}

/// Renames the fields of tasks in `raw`, the saved file, that `Task`
/// names differently now.
pub(super) fn rename_fields(raw: &mut serde_json::Value) {
    let Some(tasks) = raw.get_mut("tasks").and_then(|t| t.as_array_mut()) else {
        return;
    };
    for task in tasks.iter_mut().filter_map(|t| t.as_object_mut()) {
        if !task.contains_key("requested_base") {
            if let Some(base) = task.remove("base") {
                task.insert("requested_base".into(), base);
            }
        }
    }
}

/// Interpret interrupted legacy promotions, releases and setup only at import.
pub(super) fn ownership(saved: &mut super::Saved, places: &mut Saved, complete: bool) {
    use crate::workspaces::Owner;
    for t in &saved.tasks {
        if let Some(w) = t.workspace.and_then(|id| places.get_mut(id)) {
            w.owner.get_or_insert(Owner::Task(t.id));
        }
    }
    for w in &mut places.workspaces {
        let Some(id) = w.owner.and_then(Owner::task) else {
            continue;
        };
        if let Some(t) = saved.tasks.iter_mut().find(|t| t.id == id) {
            if t.released_workspace == Some(w.id) {
                w.owner = None;
            } else {
                t.workspace.get_or_insert(w.id);
                // Old servers wrote the cleaned workspace before finishing the task.
                if w.cleaned_up() && matches!(t.phase, super::Phase::Ready | super::Phase::Merged) {
                    super::Tasks::finish_cleanup(t, w.cleaned_up_at);
                }
            }
        } else if complete && id >= saved.next_id && w.phase == WorkspacePhase::Active {
            w.owner = None;
        }
    }
}

/// Validate embedded workspace fields before accepting the task file.
/// Ignoring a malformed place would lose the worktree on import.
pub(super) fn places(raw: &serde_json::Value) -> serde_json::Result<HashMap<TaskId, OldPlace>> {
    let mut places = HashMap::new();
    if let Some(tasks) = raw.get("tasks").and_then(|t| t.as_array()) {
        for task in tasks.iter().filter(|t| t["workspace"].is_null()) {
            let place = OldPlace::deserialize(task)?;
            if place.is_set() {
                places.insert(place.id, place);
            }
        }
    }
    Ok(places)
}

/// Give tasks from before workspaces a place.
pub(super) fn convert(
    mut places: HashMap<TaskId, OldPlace>,
    tasks: &mut [Task],
    workspaces: &mut Saved,
) {
    for task in tasks.iter_mut().filter(|t| t.workspace.is_none()) {
        let Some(place) = places.remove(&task.id) else {
            continue;
        };
        let phase = if place.cleaned_up {
            WorkspacePhase::CleanedUp
        } else if place.worktree.is_some() {
            WorkspacePhase::Active
        } else {
            WorkspacePhase::Setup
        };
        let id = workspaces.insert(|id| Workspace {
            repo_root: place.repo_root,
            repo_name: place.repo_name,
            // Setup set the task's base to the one it resolved.
            base: task.requested_base.clone(),
            base_commit: place.base_commit,
            branch: place.branch,
            worktree: place.worktree,
            session_id: place.session_id,
            created_session: place.created_session,
            window_id: place.window_id,
            shell_pane: place.shell_pane,
            phase,
            created_at: task.created_at,
            cleaned_up_at: place
                .cleaned_up
                .then(|| task.finished_at.unwrap_or(task.created_at)),
            ..Workspace::new(
                id,
                task.title.clone(),
                task.repo.clone(),
                Some(crate::workspaces::Owner::Task(task.id)),
            )
        });
        task.workspace = Some(id);
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{loaded_from, manager, spec};
    use super::super::*;
    use crate::workspaces::{WorkspacePhase, FILE_NAME};

    struct Old {
        dir: std::path::PathBuf,
        drafts: TaskId,
        blocked: TaskId,
        running: TaskId,
        cleaned: TaskId,
        kept: TaskId,
        unplaced: TaskId,
        window: Uuid,
        shell: Uuid,
        session: Uuid,
    }

    /// A `tasks.json` as saved before workspaces, with a task of each kind.
    fn old_file() -> Old {
        let dir = std::env::temp_dir().join(format!("oodi-migrate-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mgr = manager();
        let drafts = create_draft(&mgr, TaskRequest::Explicit(spec())).unwrap();
        let blocked = create(&mgr, spec()).unwrap();
        let running = create(&mgr, spec()).unwrap();
        let cleaned = create(&mgr, spec()).unwrap();
        let kept = create(&mgr, spec()).unwrap();
        let unplaced = create(&mgr, spec()).unwrap();
        let (window, shell, session) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let mut file = serde_json::json!({
            "next_id": 7,
            "tasks": mgr.tasks.list(),
        });
        for task in file["tasks"].as_array_mut().unwrap() {
            let task = task.as_object_mut().unwrap();
            task.remove("workspace");
            let base = task.remove("requested_base").unwrap();
            task.insert("base".into(), base);
            let id = task["id"].as_u64().unwrap();
            let old = |set: &[(&str, serde_json::Value)]| {
                let mut fields = serde_json::json!({
                    "repo_root": null, "base_commit": null, "session_id": null,
                    "window_id": null, "shell_pane": null, "worktree": null,
                    "branch": null, "created_session": false, "cleaned_up": false,
                });
                for (key, value) in set {
                    fields[*key] = value.clone();
                }
                fields
            };
            let place = if id == drafts {
                old(&[("base", "dev".into())])
            } else if id == blocked {
                task.insert("phase".into(), "blocked".into());
                old(&[])
            } else if id == unplaced {
                // Canceled while blocked, then cleaned up.
                task.insert("phase".into(), "canceled".into());
                old(&[("cleaned_up", true.into())])
            } else {
                let mut place = old(&[
                    ("repo_root", "/src/repo".into()),
                    ("repo_name", "repo".into()),
                    ("base", "main".into()),
                    ("base_commit", "abc123".into()),
                    ("branch", format!("task-{id}").into()),
                    ("worktree", format!("/src/repo-task-{id}").into()),
                    ("session_id", session.to_string().into()),
                    ("created_session", true.into()),
                    ("window_id", window.to_string().into()),
                    ("shell_pane", shell.to_string().into()),
                ]);
                let phase = if id == running { "running" } else { "canceled" };
                task.insert("phase".into(), phase.into());
                if id != running {
                    task.insert("finished_at".into(), 1234.into());
                }
                if id == cleaned {
                    place["cleaned_up"] = true.into();
                }
                place
            };
            for (key, value) in place.as_object().unwrap() {
                task.insert(key.clone(), value.clone());
            }
        }
        std::fs::write(
            dir.join("tasks.json"),
            serde_json::to_vec_pretty(&file).unwrap(),
        )
        .unwrap();
        Old {
            dir,
            drafts,
            blocked,
            running,
            cleaned,
            kept,
            unplaced,
            window,
            shell,
            session,
        }
    }

    #[test]
    fn gives_old_tasks_their_workspaces() {
        let old = old_file();
        let mgr = loaded_from(&old.dir);
        let placed = |id| mgr.tasks.placed(id).unwrap();

        // Drafts and blocked tasks have no place yet, and keep what they asked for.
        let draft = placed(old.drafts);
        assert_eq!(draft.phase, Phase::Draft);
        assert_eq!(draft.workspace, None);
        assert_eq!(draft.task.requested_base.as_deref(), Some("dev"));
        assert_eq!(placed(old.blocked).workspace, None);

        // A running task keeps its worktree, branch, session, window, and shell.
        let running = placed(old.running);
        let ws = running.workspace.clone().unwrap();
        assert_eq!(ws.phase, WorkspacePhase::Active);
        assert_eq!(ws.owner, Some(crate::workspaces::Owner::Task(old.running)));
        assert_eq!(ws.title, running.title);
        assert_eq!(ws.repo_root.as_deref(), Some("/src/repo"));
        assert_eq!(ws.repo_name.as_deref(), Some("repo"));
        assert_eq!(running.base(), Some("main"));
        assert_eq!(running.base_commit(), Some("abc123"));
        let branch = format!("task-{}", old.running);
        assert_eq!(running.branch(), Some(branch.as_str()));
        let worktree = format!("/src/repo-task-{}", old.running);
        assert_eq!(running.worktree(), Some(worktree.as_str()));
        assert_eq!(ws.session_id, Some(old.session));
        assert!(ws.created_session);
        assert_eq!(running.window_id(), Some(old.window));
        assert_eq!(running.shell_pane(), Some(old.shell));

        // A cleaned-up one still shows its repository, branch, and base.
        let cleaned = placed(old.cleaned);
        let ws = cleaned.workspace.clone().unwrap();
        assert_eq!(ws.phase, WorkspacePhase::CleanedUp);
        assert!(cleaned.cleaned_up());
        assert_eq!(ws.cleaned_up_at, Some(1234));
        assert_eq!(cleaned.base(), Some("main"));
        assert!(cleaned.branch().is_some());

        // A finished one whose worktree was kept can still be cleaned up.
        let kept = placed(old.kept);
        assert_eq!(kept.phase, Phase::Canceled);
        assert_eq!(
            kept.workspace.as_ref().unwrap().phase,
            WorkspacePhase::Active
        );
        assert!(!kept.cleaned_up());

        // One cleaned up before it had a place stays cleaned up.
        let unplaced = placed(old.unplaced);
        assert!(unplaced.cleaned_up());
        assert_eq!(unplaced.branch(), None);

        // Ids carry over; workspaces count from 1.
        let mut ids: Vec<_> = mgr.workspaces.list().iter().map(|w| w.id).collect();
        ids.sort();
        assert_eq!(ids, [1, 2, 3, 4]);
        assert_eq!(create(&mgr, spec()).unwrap(), 7);

        assert!(old.dir.join("tasks.json.imported").is_file());
        let tasks = serde_json::to_value(
            crate::database::inspect(&old.dir)
                .unwrap()
                .unwrap()
                .1
                .unwrap()
                .tasks,
        )
        .unwrap();
        let first = &tasks["tasks"][old.running as usize - 1];
        assert!(first.get("worktree").is_none() && first.get("cleaned_up").is_none());
        let again = loaded_from(&old.dir);
        assert_eq!(again.workspaces.list(), mgr.workspaces.list());
        assert_eq!(again.tasks.list(), mgr.tasks.list());
        std::fs::remove_dir_all(old.dir).unwrap();
    }

    #[test]
    fn reuses_workspaces_written_before_a_crash() {
        let old = old_file();
        let tasks_json = std::fs::read(old.dir.join("tasks.json")).unwrap();
        let first = loaded_from(&old.dir);
        let workspaces = first.workspaces.list();
        let places = crate::database::inspect(&old.dir)
            .unwrap()
            .unwrap()
            .1
            .unwrap()
            .places;
        let legacy = crate::epics::Scratch::new();
        std::fs::write(legacy.path().join("tasks.json"), tasks_json).unwrap();
        std::fs::write(
            legacy.path().join(FILE_NAME),
            serde_json::to_vec(&places).unwrap(),
        )
        .unwrap();

        let again = loaded_from(legacy.path());
        assert_eq!(again.workspaces.list(), workspaces);
        for id in [old.running, old.cleaned, old.kept, old.unplaced] {
            assert_eq!(
                again.tasks.get(id).unwrap().workspace,
                first.tasks.get(id).unwrap().workspace
            );
        }
        assert_eq!(again.workspaces.list().len(), 4);
        std::fs::remove_dir_all(old.dir).unwrap();
    }

    #[test]
    fn keeps_the_old_file_until_workspaces_are_saved() {
        let old = old_file();
        let tasks_json = old.dir.join("tasks.json");
        let before = std::fs::read(&tasks_json).unwrap();
        let blocker = old.dir.join(FILE_NAME);
        std::fs::create_dir(&blocker).unwrap();
        let mgr = loaded_from(&old.dir);
        assert!(mgr.tasks.placed(old.kept).unwrap().worktree().is_some());
        assert!(create(&mgr, spec()).is_err());
        mgr.tasks.stop();
        assert_eq!(std::fs::read(&tasks_json).unwrap(), before);
        assert!(!old.dir.join("oodi.db").exists());
        std::fs::remove_dir(&blocker).unwrap();
        let again = loaded_from(&old.dir);
        let kept = again.tasks.placed(old.kept).unwrap();
        let worktree = format!("/src/repo-task-{}", old.kept);
        assert_eq!(kept.worktree(), Some(worktree.as_str()));
        assert!(old.dir.join("tasks.json.imported").exists());
        std::fs::remove_dir_all(old.dir).unwrap();
    }

    #[test]
    fn import_detects_a_damaged_embedded_workspace() {
        let old = old_file();
        let path = old.dir.join("tasks.json");
        let mut file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        file["tasks"][old.running as usize - 1]["window_id"] = "bad uuid".into();
        let bytes = serde_json::to_vec(&file).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let error = crate::saved_state::check_upgrade(&old.dir, false).unwrap_err();
        assert!(error.contains("tasks.json"));
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        let loaded = crate::saved_state::load(&old.dir);
        assert!(!loaded.tasks.complete);
        assert_eq!(std::fs::read(&loaded.report.kept[0]).unwrap(), bytes);
        drop(loaded);
        std::fs::remove_dir_all(old.dir).unwrap();
    }
}
