//! Removing a member: their tasks, epics, and standalone workspaces pass to
//! whoever removes them, their panes (and popups over them) close, and
//! their home moves to `<homes>/.archived/<handle>-<date>`.

use serde::Serialize;
use webauthn_rs::prelude::Uuid;

use super::MemberName;
use crate::session::manager::SessionManager;

/// What removing a member affects, or did.
#[derive(Serialize, Debug, Default, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct MemberRemoval {
    /// Their panes, which close with the popups over them; running task
    /// steps among them stop, and restart as the new owner.
    pub panes: usize,
    pub tasks: usize,
    pub epics: usize,
    /// Standalone workspaces they created.
    pub workspaces: usize,
    /// Who their tasks, epics, and workspaces pass to; `null`: the server.
    pub to: Option<MemberName>,
    /// Their home, if it exists, which is archived.
    pub home: Option<String>,
    /// Where their home was archived to (once removed).
    pub archived: Option<String>,
    /// Why their home couldn't be archived (once removed).
    pub archive_error: Option<String>,
}

/// The panes `member` owns.
pub fn owned_panes(mgr: &SessionManager, member: Uuid) -> Vec<Uuid> {
    mgr.sessions
        .iter()
        .flat_map(|s| &s.windows)
        .flat_map(|w| &w.panes)
        .filter(|p| p.owner == Some(member))
        .map(|p| p.id)
        .collect()
}

/// Counts `member`'s panes, tasks, epics, and workspaces into `removal`.
pub fn count(mgr: &SessionManager, member: Uuid, removal: &mut MemberRemoval) {
    let mine = Some(member);
    removal.panes = owned_panes(mgr, member).len();
    removal.tasks = mgr.tasks.list().iter().filter(|t| t.owner == mine).count();
    removal.epics = mgr.epics.list().iter().filter(|e| e.owner == mine).count();
    removal.workspaces = mgr
        .workspaces
        .list()
        .iter()
        .filter(|w| w.created_by == mine)
        .count();
}

/// Passes `from`'s tasks, epics, and workspaces to `to`; returns how many
/// of each. Work already running keeps going; what starts next acts as `to`.
pub fn hand_over(mgr: &SessionManager, from: Uuid, to: Option<Uuid>) -> (usize, usize, usize) {
    let from = Some(from);
    let tasks = mgr
        .tasks
        .list()
        .into_iter()
        .filter(|t| t.owner == from)
        .filter_map(|t| {
            mgr.tasks
                .update(t.id, |t| (t.owner == from).then(|| t.owner = to))
                .flatten()
        })
        .count();
    let epics = mgr
        .epics
        .list()
        .into_iter()
        .filter(|e| e.owner == from)
        .filter_map(|e| {
            mgr.epics
                .update(e.id, |e| (e.owner == from).then(|| e.owner = to))
                .flatten()
        })
        .count();
    let workspaces = mgr
        .workspaces
        .list()
        .into_iter()
        .filter(|w| w.created_by == from)
        .filter_map(|w| {
            mgr.workspaces
                .update(w.id, |w| (w.created_by == from).then(|| w.created_by = to))
                .flatten()
        })
        .count();
    (tasks, epics, workspaces)
}

/// Closes `member`'s panes; returns how many.
pub async fn close_panes(mgr: &mut SessionManager, member: Uuid) -> usize {
    let panes = owned_panes(mgr, member);
    for &pane in &panes {
        mgr.close_pane(pane).await;
    }
    if !panes.is_empty() {
        crate::ws::control::broadcast_state(mgr);
    }
    panes.len()
}

/// Today's date, as archived homes are named.
pub fn today() -> String {
    jiff::Zoned::now().date().to_string()
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::tasks::tests::{manager, spec};
    use crate::team::users::Role;

    #[tokio::test]
    async fn removing_a_member_hands_over_their_work_and_archives_their_home() {
        let dir = std::env::temp_dir().join(format!("oodi-removal-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let team = Arc::new(
            crate::team::Team::new("http://localhost:5173", &dir.join("state.json"), "t").unwrap(),
        );
        let (ada, _) = team.add_test_member(Role::Admin);
        let (bob, _) = team.add_test_member(Role::Member);
        let handle = format!("bob-{}", Uuid::new_v4().simple());
        team.set_test_handle(bob, &handle);
        let home = crate::team::homes::home_of(&handle).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("notes"), "Bob's").unwrap();

        let mut mgr = manager();
        let task = |owner| {
            let id =
                crate::tasks::submit(&mgr, crate::tasks::TaskRequest::Explicit(spec()), &[], true)
                    .unwrap();
            mgr.tasks.update(id, |t| t.owner = owner);
            id
        };
        let (his, hers, nobodys) = (task(Some(bob)), task(Some(ada)), task(None));
        let epic = mgr.epics.insert(|id| crate::epics::Epic {
            owner: Some(bob),
            ..crate::epics::new_epic(id, "Epic".into(), None)
        });
        let workspace = mgr.workspaces.transact(|saved| {
            saved.insert(|id| crate::workspaces::Workspace {
                created_by: Some(bob),
                ..crate::workspaces::Workspace::new(id, "W".into(), "/r".into(), None)
            })
        });
        let unowned = mgr.create_session(None).await;
        crate::team::acting(Some(bob), async {
            mgr.create_session(None).await;
            mgr.create_session(None).await;
        })
        .await;
        let events = mgr.events().clone();
        let state: crate::AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        team.set_state(state.clone(), events);

        // Previewed, nothing changes.
        let ada_name = Some(MemberName {
            id: ada,
            name: "Test".into(),
        });
        let planned = MemberRemoval {
            panes: 2,
            tasks: 1,
            epics: 1,
            workspaces: 1,
            to: ada_name.clone(),
            home: Some(home.display().to_string()),
            archived: None,
            archive_error: None,
        };
        assert_eq!(team.removal(bob, None).await.unwrap(), planned);
        assert_eq!(owned_panes(&*state.read().await, bob).len(), 2);

        // With the access token: to the first enabled admin.
        let removed = team.remove_member(bob, None, None).await.unwrap();
        let archived = home
            .parent()
            .unwrap()
            .join(".archived")
            .join(format!("{handle}-{}", today()));
        assert_eq!(
            removed,
            MemberRemoval {
                archived: Some(archived.display().to_string()),
                ..planned
            }
        );
        let mgr = state.read().await;
        let owner = |id| mgr.tasks.get(id).unwrap().owner;
        assert_eq!(
            [owner(his), owner(hers), owner(nobodys)],
            [Some(ada), Some(ada), None]
        );
        assert_eq!(mgr.epics.get(epic).unwrap().owner, Some(ada));
        assert_eq!(mgr.workspaces.get(workspace).unwrap().created_by, Some(ada));
        assert!(owned_panes(&mgr, bob).is_empty());
        assert!(mgr.snapshot_by_id(unowned).is_some());
        // Archived, never deleted.
        assert!(!home.exists());
        assert_eq!(
            std::fs::read_to_string(archived.join("notes")).unwrap(),
            "Bob's"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
