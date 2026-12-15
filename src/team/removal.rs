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
    /// steps among them stop, and run as the new owner once restarted.
    pub panes: usize,
    pub tasks: usize,
    pub epics: usize,
    /// Standalone workspaces they created.
    pub workspaces: usize,
    /// Who their tasks, epics, and workspaces pass to; `null`: the server.
    pub to: Option<MemberName>,
    /// Their home, if it exists, which is archived.
    pub home: Option<String>,
    /// Whether the team signs in through an identity provider, so they can
    /// come back as a new member for as long as it lets them in.
    pub sso: bool,
    /// Whether they sign in through it, so disabling them keeps them out.
    pub linked: bool,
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

/// Counts `member`'s panes, tasks, epics, and standalone workspaces into
/// `removal`.
pub fn count(mgr: &SessionManager, member: Uuid, removal: &mut MemberRemoval) {
    let mine = Some(member);
    removal.panes = owned_panes(mgr, member).len();
    removal.tasks = mgr.tasks.list().iter().filter(|t| t.owner == mine).count();
    removal.epics = mgr.epics.list().iter().filter(|e| e.owner == mine).count();
    removal.workspaces = mgr
        .workspaces
        .list()
        .iter()
        .filter(|w| w.created_by == mine && w.owner.is_none())
        .count();
}

/// How many of `ids` are standalone workspaces.
pub fn standalone(mgr: &SessionManager, ids: &[crate::workspaces::WorkspaceId]) -> usize {
    ids.iter()
        .filter(|&&id| mgr.workspaces.get(id).is_some_and(|w| w.owner.is_none()))
        .count()
}

/// What `hand_over` changed, for `give_back`.
#[derive(Default)]
pub struct Handed {
    pub tasks: Vec<crate::tasks::TaskId>,
    pub epics: Vec<crate::epics::EpicId>,
    pub workspaces: Vec<crate::workspaces::WorkspaceId>,
}

/// Passes `from`'s tasks, epics, and workspaces (as their creator; a task's
/// or epic's workspace runs as its owner) to `to`, each list in one save.
/// All or nothing: what one failed save left changed is given back. Run
/// under the manager's write lock, so no pass of the runner comes between.
pub fn hand_over(mgr: &SessionManager, from: Uuid, to: Option<Uuid>) -> Result<Handed, String> {
    let mut handed = Handed::default();
    let result = (|| {
        // Workspaces first: tasks.json is saved only after them.
        handed.workspaces = mgr.workspaces.reassign(None, Some(from), to)?;
        handed.tasks = mgr.tasks.reassign(None, Some(from), to)?;
        handed.epics = mgr.epics.reassign(None, Some(from), to)?;
        Ok(())
    })();
    match result {
        Ok(()) => Ok(handed),
        Err(error) => {
            give_back(mgr, &handed, from, to);
            Err(error)
        }
    }
}

/// Undoes `hand_over`, as when removing the member then fails.
pub fn give_back(mgr: &SessionManager, handed: &Handed, from: Uuid, to: Option<Uuid>) {
    let results = [
        mgr.epics
            .reassign(Some(&handed.epics), to, Some(from))
            .map(drop),
        mgr.tasks
            .reassign(Some(&handed.tasks), to, Some(from))
            .map(drop),
        mgr.workspaces
            .reassign(Some(&handed.workspaces), to, Some(from))
            .map(drop),
    ];
    for error in results.into_iter().filter_map(Result::err) {
        tracing::warn!(member = %from, "team: giving back a removed member's work: {error}");
    }
}

/// Closes `member`'s panes; returns how many. As `to`, who owns the
/// session that replaces the last one, never the removed member.
pub async fn close_panes(mgr: &mut SessionManager, member: Uuid, to: Option<Uuid>) -> usize {
    let panes = owned_panes(mgr, member);
    super::acting(to, async {
        for &pane in &panes {
            mgr.close_pane(pane).await;
        }
    })
    .await;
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
    use crate::team::Team;
    use axum::http::StatusCode;

    struct Fixture {
        dir: std::path::PathBuf,
        team: Arc<Team>,
        state: crate::AppState,
        ada: Uuid,
        bob: Uuid,
        home: Option<std::path::PathBuf>,
        his: crate::tasks::TaskId,
        hers: crate::tasks::TaskId,
        nobodys: crate::tasks::TaskId,
        epic: crate::epics::EpicId,
        standalone: crate::workspaces::WorkspaceId,
        promoted: crate::workspaces::WorkspaceId,
        unowned: Uuid,
    }

    /// Ada (admin) and Bob, who has a task, an epic, a standalone and a
    /// promoted workspace, two panes, and (on Unix) a home; saved to disk.
    async fn fixture() -> Fixture {
        let dir = std::env::temp_dir().join(format!("oodi-removal-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let team =
            Arc::new(Team::new("http://localhost:5173", &dir.join("state.json"), "t").unwrap());
        let (ada, _) = team.add_test_member(Role::Admin);
        let (bob, _) = team.add_test_member(Role::Member);
        let handle = format!("bob-{}", Uuid::new_v4().simple());
        team.set_test_handle(bob, &handle);
        let home = crate::team::homes::home_of(&handle);
        if let Some(home) = &home {
            std::fs::create_dir_all(home).unwrap();
            std::fs::write(home.join("notes"), "Bob's").unwrap();
        }

        let mut mgr = manager();
        mgr.workspaces
            .set_loaded(dir.join("workspaces.json"), Default::default(), false);
        mgr.tasks.load(dir.join("tasks.json"));
        mgr.epics.load(dir.join("epics.json"));
        let task = |owner| {
            let request = crate::tasks::TaskRequest::Explicit(spec());
            let id = crate::tasks::submit(&mgr, request, &[], true).unwrap();
            mgr.tasks.update(id, |t| t.owner = owner);
            id
        };
        let (his, hers, nobodys) = (task(Some(bob)), task(Some(ada)), task(None));
        let epic = mgr.epics.insert(|id| crate::epics::Epic {
            owner: Some(bob),
            ..crate::epics::new_epic(id, "Epic".into(), None)
        });
        let workspace = |owner| {
            mgr.workspaces.transact(|saved| {
                saved.insert(|id| crate::workspaces::Workspace {
                    created_by: Some(bob),
                    ..crate::workspaces::Workspace::new(id, "W".into(), "/r".into(), owner)
                })
            })
        };
        let standalone = workspace(None);
        let promoted = workspace(Some(crate::workspaces::Owner::Task(his)));
        let unowned = mgr.create_session(None).await;
        crate::team::acting(Some(bob), async {
            mgr.create_session(None).await;
            mgr.create_session(None).await;
        })
        .await;
        let events = mgr.events().clone();
        let state: crate::AppState = Arc::new(tokio::sync::RwLock::new(mgr));
        team.set_state(state.clone(), events);
        Fixture {
            dir,
            team,
            state,
            ada,
            bob,
            home,
            his,
            hers,
            nobodys,
            epic,
            standalone,
            promoted,
            unowned,
        }
    }

    impl Fixture {
        /// Owners of Bob's task, Ada's, the unowned one, his epic, and his
        /// two workspaces, in memory and as reloaded from disk.
        async fn owners(&self) -> [Vec<Option<Uuid>>; 2] {
            let of = |mgr: &SessionManager| {
                vec![
                    mgr.tasks.get(self.his).unwrap().owner,
                    mgr.tasks.get(self.hers).unwrap().owner,
                    mgr.tasks.get(self.nobodys).unwrap().owner,
                    mgr.epics.get(self.epic).unwrap().owner,
                    mgr.workspaces.get(self.standalone).unwrap().created_by,
                    mgr.workspaces.get(self.promoted).unwrap().created_by,
                ]
            };
            let reloaded = manager();
            let saved = crate::workspaces::Saved::read(&self.dir.join("workspaces.json"));
            reloaded
                .workspaces
                .set_loaded(self.dir.join("x.json"), saved, false);
            reloaded.tasks.load(self.dir.join("tasks.json"));
            reloaded.epics.load(self.dir.join("epics.json"));
            [of(&*self.state.read().await), of(&reloaded)]
        }

        fn is_member(&self, id: Uuid) -> bool {
            self.team.members().iter().any(|m| m.id == id)
        }
    }

    #[tokio::test]
    async fn removing_a_member_hands_over_their_work_and_archives_their_home() {
        let f = fixture().await;
        let (ada, bob) = (f.ada, f.bob);
        // Previewed, nothing changes. A promoted workspace isn't counted:
        // it runs as its task's owner.
        let planned = MemberRemoval {
            sso: false,
            linked: false,
            panes: 2,
            tasks: 1,
            epics: 1,
            workspaces: 1,
            to: Some(MemberName {
                id: ada,
                name: "Test".into(),
                photo: None,
            }),
            home: f.home.as_ref().map(|h| h.display().to_string()),
            archived: None,
            archive_error: None,
        };
        assert_eq!(f.team.removal(bob, None).await.unwrap(), planned);
        assert_eq!(owned_panes(&*f.state.read().await, bob).len(), 2);

        // With the access token: to the first enabled admin.
        let removed = f.team.remove_member(bob, None, None).await.unwrap();
        let archived = f.home.as_ref().map(|home| {
            home.parent().unwrap().join(".archived").join(format!(
                "{}-{}",
                home.file_name().unwrap().to_string_lossy(),
                today()
            ))
        });
        assert_eq!(
            removed,
            MemberRemoval {
                archived: archived.as_ref().map(|a| a.display().to_string()),
                ..planned
            }
        );
        let ada = Some(ada);
        let expected = vec![ada, ada, None, ada, ada, ada];
        assert_eq!(f.owners().await, [expected.clone(), expected]);
        {
            let mgr = f.state.read().await;
            assert!(owned_panes(&mgr, bob).is_empty());
            assert!(mgr.snapshot_by_id(f.unowned).is_some());
        }
        // Archived, never deleted.
        if let (Some(home), Some(archived)) = (&f.home, &archived) {
            assert!(!home.exists());
            assert_eq!(
                std::fs::read_to_string(archived.join("notes")).unwrap(),
                "Bob's"
            );
        }
        std::fs::remove_dir_all(&f.dir).unwrap();
    }

    /// A save that fails leaves everything as it was, on disk too.
    #[tokio::test]
    async fn a_failed_save_changes_nothing() {
        let f = fixture().await;
        let before = f.owners().await;
        // epics.json can't be written: its temporary file's place is taken.
        std::fs::create_dir(f.dir.join("epics.json.tmp")).unwrap();
        let refused = f.team.remove_member(f.bob, None, None).await.unwrap_err();
        assert_eq!(
            refused.0,
            StatusCode::INTERNAL_SERVER_ERROR,
            "{}",
            refused.1
        );
        assert_eq!(f.owners().await, before);
        assert!(f.is_member(f.bob));
        assert_eq!(owned_panes(&*f.state.read().await, f.bob).len(), 2);
        std::fs::remove_dir(f.dir.join("epics.json.tmp")).unwrap();

        // Nor does a users store that can't be saved.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let users = f.dir.join("users");
            std::fs::create_dir(&users).unwrap();
            let team = Arc::new(
                Team::new("http://localhost:5173", &users.join("state.json"), "t").unwrap(),
            );
            let (_, _) = team.add_test_member(Role::Admin);
            let (cy, _) = team.add_test_member(Role::Member);
            team.set_state(f.state.clone(), f.state.read().await.events().clone());
            f.state
                .read()
                .await
                .tasks
                .update(f.hers, |t| t.owner = Some(cy));
            std::fs::set_permissions(&users, std::fs::Permissions::from_mode(0o500)).unwrap();
            let refused = team.remove_member(cy, None, None).await.unwrap_err();
            std::fs::set_permissions(&users, std::fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(
                refused.0,
                StatusCode::INTERNAL_SERVER_ERROR,
                "{}",
                refused.1
            );
            assert_eq!(f.owners().await[0][1], Some(cy));
            assert!(team.members().iter().any(|m| m.id == cy));
        }
        std::fs::remove_dir_all(&f.dir).unwrap();
    }

    /// Two admins removing Bob at once: one does, to themselves.
    #[tokio::test]
    async fn competing_removals_hand_over_once() {
        let f = fixture().await;
        let (cy, _) = f.team.add_test_member(Role::Admin);
        let (first, second) = tokio::join!(
            f.team.remove_member(f.bob, Some(f.ada), None),
            f.team.remove_member(f.bob, Some(cy), None),
        );
        let (won, lost) = match (first, second) {
            (Ok(won), Err(lost)) | (Err(lost), Ok(won)) => (won, lost),
            other => panic!("{other:?}"),
        };
        assert_eq!(lost.0, StatusCode::NOT_FOUND);
        let to = won.to.map(|to| to.id);
        assert_eq!(f.owners().await[0][0], to);
        assert_eq!(f.owners().await[0][3], to);
        std::fs::remove_dir_all(&f.dir).unwrap();
    }

    /// A request dropped while it waits for the manager still removes them
    /// completely.
    #[tokio::test]
    async fn removal_finishes_when_its_request_is_dropped() {
        let f = fixture().await;
        let reading = f.state.read().await;
        let request = f.team.remove_member(f.bob, Some(f.ada), None);
        let dropped = tokio::time::timeout(std::time::Duration::from_millis(50), request).await;
        assert!(dropped.is_err());
        drop(reading);
        let removed = async {
            while !owned_panes(&*f.state.read().await, f.bob).is_empty()
                || f.home.as_ref().is_some_and(|h| h.exists())
            {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(5), removed)
            .await
            .expect("the removal stopped with its request");
        assert!(!f.is_member(f.bob));
        assert_eq!(f.owners().await[0][0], Some(f.ada));
        std::fs::remove_dir_all(&f.dir).unwrap();
    }

    /// An admin removing themselves, who owns every pane: the session that
    /// replaces the last is their successor's.
    #[tokio::test]
    async fn the_last_sessions_replacement_is_the_successors() {
        let f = fixture().await;
        {
            let mut mgr = f.state.write().await;
            let pane = mgr.snapshot_by_id(f.unowned).unwrap().windows[0].panes[0].id;
            mgr.close_pane(pane).await;
        }
        f.team
            .change_member(
                f.bob,
                &crate::team::api::MemberChange {
                    role: Some(Role::Admin),
                    disabled: None,
                },
                None,
            )
            .unwrap();
        crate::team::acting(Some(f.bob), f.team.remove_member(f.bob, Some(f.bob), None))
            .await
            .unwrap();
        let mgr = f.state.read().await;
        let owners: Vec<_> = mgr
            .sessions
            .iter()
            .flat_map(|s| &s.windows)
            .flat_map(|w| &w.panes)
            .map(|p| p.owner)
            .collect();
        assert_eq!(owners, [Some(f.ada)]);
        drop(mgr);
        std::fs::remove_dir_all(&f.dir).unwrap();
    }

    /// Work published after the handover, for a member who's gone, is
    /// refused rather than left to them.
    #[tokio::test]
    async fn work_for_a_removed_member_is_refused() {
        let f = fixture().await;
        assert!(f.team.check_owner(Some(f.bob)).is_ok());
        f.team.remove_member(f.bob, None, None).await.unwrap();
        let refused = f.team.check_owner(Some(f.bob)).unwrap_err();
        assert!(refused.contains("removed"), "{refused}");
        assert!(f.team.check_owner(Some(f.ada)).is_ok());
        assert!(f.team.check_owner(None).is_ok());
        std::fs::remove_dir_all(&f.dir).unwrap();
    }
}
