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

/// Records transferred with the removal.
#[derive(Default)]
pub struct Handed {
    pub tasks: Vec<crate::tasks::TaskId>,
    pub epics: Vec<crate::epics::EpicId>,
    pub workspaces: Vec<crate::workspaces::WorkspaceId>,
}

/// Closes `member`'s panes as the successor, who owns any replacement session.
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
    jiff::ZonedDateTime::now().date().to_string()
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
        /// Last, so the database in it closes first.
        dir: crate::epics::Scratch,
    }

    /// Ada (admin) and Bob, who has a task, an epic, a standalone and a
    /// promoted workspace, two panes, and (on Unix) a home; saved to disk.
    async fn fixture() -> Fixture {
        let dir = crate::epics::Scratch::new();
        let saved = crate::saved_state::load(&dir);
        let team = Arc::new(
            Team::open(
                "http://localhost:5173",
                &dir.join("state.json"),
                "t",
                saved.database().unwrap(),
            )
            .unwrap(),
        );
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
        mgr.tasks.restore(&dir, saved.tasks, saved.workspaces);
        mgr.epics.restore(&dir, saved.epics);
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
        let promoted = mgr.tasks.set_workspace(his, |w| w.created_by = Some(bob));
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
        let reloaded = crate::saved_state::load(&f.dir).database().unwrap();
        let members = reloaded.lock().unwrap().members().unwrap();
        assert!(members.member(bob).is_none());
        assert_eq!(members.retired_handles.len(), 1);
        drop(reloaded);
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
    }

    #[tokio::test]
    async fn audit_retains_identity_filters_pages_and_omits_private_data() {
        use crate::{
            audit::{request, Filter},
            auth::Principal,
            tasks::Phase,
            team::tokens::NewToken,
        };
        let f = fixture().await;
        let page = |filter: Filter| {
            f.team
                .database()
                .lock()
                .unwrap()
                .audit_page(&filter)
                .unwrap()
        };
        let token = request(Some(Principal::Member(f.bob)), async {
            f.team
                .create_token(
                    f.bob,
                    &NewToken {
                        label: "secret label".into(),
                        days: None,
                    },
                )
                .unwrap()
        })
        .await;
        let invite = request(Some(Principal::Member(f.ada)), async {
            f.team.create_invite(Role::Member, Some(f.ada)).unwrap()
        })
        .await;
        let pane = Uuid::new_v4();
        request(Some(Principal::Pane { pane, owner: f.bob }), async {
            f.state
                .read()
                .await
                .tasks
                .update(f.his, |t| t.phase = Phase::Setup);
        })
        .await;
        crate::team::acting(Some(f.bob), async {
            f.state
                .read()
                .await
                .tasks
                .update(f.his, |t| t.phase = Phase::Merged);
        })
        .await;
        for _ in 0..5 {
            f.team.failed_sign_in(f.bob, "passkey");
        }
        request(
            Some(Principal::Member(f.ada)),
            f.team.remove_member(f.bob, Some(f.ada), None),
        )
        .await
        .unwrap();
        let all = page(Filter::default());
        let text = serde_json::to_string(&all).unwrap();
        for secret in [
            "secret label",
            "Details",
            "Fix it",
            &token.token,
            &invite.invite.id,
            invite.url.split_once('#').unwrap().1,
        ] {
            assert!(!text.contains(secret));
        }
        assert_eq!(
            all.entries
                .iter()
                .filter(|e| e.action == "sign_in.failed")
                .count(),
            1
        );
        assert!(all
            .entries
            .iter()
            .any(|e| e.action == "member.removed" && e.member == Some(f.ada)));
        let filter = Filter {
            actor: Some(f.bob.to_string()),
            subject: Some(format!("task:{}", f.his)),
            limit: Some(1),
            ..Default::default()
        };
        let first = page(filter.clone());
        let runner = &first.entries[0];
        assert_eq!(runner.action, "task.merged");
        assert_eq!(runner.actor, "server");
        assert_eq!(runner.name.as_deref(), Some("Test"));
        let second = page(Filter {
            before: Some(first.next.unwrap()),
            actor: runner.handle.clone(),
            ..filter.clone()
        });
        assert_eq!(second.entries[0].pane, Some(pane));
        assert_eq!(second.entries[0].actor, "pane");
        assert_eq!(second.next, None);
        assert!(page(Filter {
            // The earlier event's: they can fall in different seconds.
            until: Some(second.entries[0].time),
            ..filter
        })
        .entries
        .is_empty());
    }

    #[tokio::test]
    async fn audit_expires_old_events_and_bounds_failures_independently() {
        let f = fixture().await;
        let db = rusqlite::Connection::open(f.dir.join(crate::database::NAME)).unwrap();
        db.execute_batch(
            "INSERT INTO audit(time,actor,action,subject) VALUES(1,'local','restore','server');
            WITH RECURSIVE rows(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM rows WHERE i<10000)
            INSERT INTO audit(time,actor,action,subject)
            SELECT unixepoch(),'member','sign_in.failed','member:old' FROM rows;",
        )
        .unwrap();
        f.team.failed_sign_in(f.bob, "passkey");
        f.team.database().lock().unwrap().prune_audit().unwrap();
        let count = |action: &str| {
            db.query_row("SELECT count(*) FROM audit WHERE action=?", [action], |r| {
                r.get::<_, usize>(0)
            })
            .unwrap()
        };
        assert_eq!(count("restore"), 0);
        assert_eq!(count("sign_in.failed"), 10000);
        assert_eq!(count("sign_in"), 2);
        drop(db);
    }

    #[tokio::test]
    async fn audit_distinguishes_handles_and_kinds_and_records_back_to_draft() {
        use crate::{
            audit::{request, Filter},
            auth::Principal,
            tasks::Phase,
        };
        let f = fixture().await;
        f.team.set_test_handle(f.bob, "admin");
        f.team.create_invite(Role::Member, Some(f.ada)).unwrap();
        let mgr = f.state.read().await;
        request(Some(Principal::Member(f.bob)), async {
            mgr.tasks.update(f.his, |t| t.phase = Phase::Blocked);
            mgr.tasks.update(f.his, |t| t.phase = Phase::Draft);
        })
        .await;
        request(Some(Principal::Admin), async {
            mgr.tasks.update(f.his, |t| t.phase = Phase::Setup);
        })
        .await;
        let db = f.team.database().lock().unwrap();
        let page = db
            .audit_page(&Filter {
                actor: Some("admin".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[0].action, "task.returned_to_draft");
        assert_eq!(page.entries[1].action, "task.started");
        let page = db
            .audit_page(&Filter {
                kind: Some("admin".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(page.entries.len(), 1);
        assert_eq!(page.entries[0].actor, "admin");
        drop(db);
    }

    #[tokio::test]
    async fn audit_canceling_an_epic_draft_does_not_start_it() {
        let f = fixture().await;
        let mgr = f.state.read().await;
        mgr.tasks.cancel_draft(f.his, "Canceled with epic").unwrap();
        let page = f
            .team
            .database()
            .lock()
            .unwrap()
            .audit_page(&crate::audit::Filter {
                subject: Some(format!("task:{}", f.his)),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            page.entries
                .iter()
                .map(|e| e.action.as_str())
                .collect::<Vec<_>>(),
            ["task.canceled", "task.created"]
        );
    }

    #[tokio::test]
    async fn audit_retries_the_latest_task_with_a_pending_workspace() {
        let f = fixture().await;
        let mgr = f.state.read().await;
        mgr.tasks
            .update(f.his, |t| t.phase = crate::tasks::Phase::Setup);
        let writer = crate::database::block(&f.dir);
        mgr.tasks.set_workspace(f.hers, |_| {});
        mgr.tasks
            .update(f.his, |t| t.phase = crate::tasks::Phase::Canceled);
        drop(writer);

        // An unrelated save flushes the joint change before the retry timer.
        mgr.epics.check_saving().unwrap();
        mgr.tasks.check_saving().unwrap();
        let page = f
            .team
            .database()
            .lock()
            .unwrap()
            .audit_page(&crate::audit::Filter {
                subject: Some(format!("task:{}", f.his)),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            page.entries
                .iter()
                .map(|e| e.action.as_str())
                .collect::<Vec<_>>(),
            ["task.canceled", "task.started", "task.created"]
        );
    }

    #[tokio::test]
    async fn audit_records_report_acceptance_once_by_the_requesting_member() {
        use crate::{
            audit::{request, Filter},
            auth::Principal,
            tasks::{Outcome, Phase},
        };
        let f = fixture().await;
        let mgr = f.state.read().await;
        mgr.tasks.update(f.his, |task| {
            task.phase = Phase::Ready;
            task.outcome = Outcome::REPORT;
        });
        request(Some(Principal::Member(f.ada)), async {
            mgr.tasks
                .workspace_transition(f.his, f.promoted, true, |ws| {
                    ws.phase = crate::workspaces::WorkspacePhase::CleanedUp;
                })
                .unwrap();
        })
        .await;
        mgr.tasks.update(f.his, |t| t.title = "Later edit".into());
        let page = f
            .team
            .database()
            .lock()
            .unwrap()
            .audit_page(&Filter {
                subject: Some(format!("task:{}", f.his)),
                ..Default::default()
            })
            .unwrap();
        let accepted: Vec<_> = page
            .entries
            .iter()
            .filter(|e| e.action == "task.accepted")
            .collect();
        assert_eq!(accepted.len(), 1);
        assert_eq!(accepted[0].member, Some(f.ada));
        assert_eq!(accepted[0].actor, "member");
    }

    #[tokio::test]
    async fn audit_credits_the_server_with_automatic_acceptance() {
        use crate::tasks::{Outcome, Phase};
        let f = fixture().await;
        let mgr = f.state.read().await;
        mgr.tasks.update(f.his, |task| {
            task.phase = Phase::Ready;
            task.outcome = Outcome::AUTO_REPORT;
        });
        // As the runner works: for the owner, without a request.
        crate::team::acting(Some(f.bob), async {
            mgr.tasks
                .workspace_transition(f.his, f.promoted, true, |ws| {
                    ws.phase = crate::workspaces::WorkspacePhase::CleanedUp;
                })
                .unwrap();
        })
        .await;
        let page = f
            .team
            .database()
            .lock()
            .unwrap()
            .audit_page(&crate::audit::Filter {
                subject: Some(format!("task:{}", f.his)),
                ..Default::default()
            })
            .unwrap();
        let accepted = page
            .entries
            .iter()
            .find(|e| e.action == "task.accepted")
            .unwrap();
        assert_eq!(accepted.actor, "server");
        assert_eq!(accepted.member, Some(f.bob));
    }

    #[tokio::test]
    async fn audit_keeps_the_runner_on_retry_by_another_member() {
        use crate::{
            audit::{request, Filter},
            auth::Principal,
            tasks::Phase,
        };
        let f = fixture().await;
        let writer = crate::database::block(&f.dir);
        let mgr = f.state.read().await;
        crate::team::acting(Some(f.bob), async {
            mgr.tasks.update(f.his, |t| t.phase = Phase::Merged);
        })
        .await;
        drop(writer);
        request(Some(Principal::Member(f.ada)), async {
            mgr.tasks.update(f.hers, |t| t.phase = Phase::Canceled);
        })
        .await;
        mgr.tasks.check_saving().unwrap();
        let page = f
            .team
            .database()
            .lock()
            .unwrap()
            .audit_page(&Filter::default())
            .unwrap();
        let merged: Vec<_> = page
            .entries
            .iter()
            .filter(|e| e.action == "task.merged")
            .collect();
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].actor, "server");
        assert_eq!(merged[0].member, Some(f.bob));
        assert_eq!(page.entries[0].member, Some(f.ada));
    }

    #[tokio::test]
    async fn audit_rolls_back_with_a_refused_commit() {
        let f = fixture().await;
        let db = rusqlite::Connection::open(f.dir.join(crate::database::NAME)).unwrap();
        db.execute_batch(
            "CREATE TRIGGER refuse AFTER INSERT ON audit BEGIN SELECT RAISE(ABORT,'refused'); END",
        )
        .unwrap();
        assert!(f.team.create_invite(Role::Member, Some(f.ada)).is_err());
        for table in ["invites", "audit WHERE action='invite.created'"] {
            assert_eq!(
                db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, usize>(0))
                    .unwrap(),
                0
            );
        }
        assert!(f.team.store().invites.is_empty());
        drop(db);
    }

    /// A save that fails leaves everything as it was, on disk too.
    #[tokio::test]
    async fn a_failed_save_changes_nothing() {
        let f = fixture().await;
        let before = f.owners().await;
        let writer = rusqlite::Connection::open(f.dir.join(crate::database::NAME)).unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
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
        drop(writer);

        // Fail after the ownership updates, at the member deletion.
        let db = rusqlite::Connection::open(f.dir.join(crate::database::NAME)).unwrap();
        db.execute_batch("CREATE TRIGGER refuse BEFORE DELETE ON members BEGIN SELECT RAISE(ABORT,'refused'); END").unwrap();
        assert!(f.team.remove_member(f.bob, None, None).await.is_err());
        assert_eq!(f.owners().await, before);
        assert!(f.is_member(f.bob));
        assert_eq!(owned_panes(&*f.state.read().await, f.bob).len(), 2);
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM members WHERE id=?1",
                [f.bob.to_string()],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        drop(db);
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
    }
}
