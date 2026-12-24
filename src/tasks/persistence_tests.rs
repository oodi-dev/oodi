use super::tests::{agent, loaded_from, manager, spec};
use super::*;
use crate::{database, epics::Scratch, saved_state};

fn history(count: u64) -> Saved {
    let mgr = manager();
    let id = create(&mgr, spec()).unwrap();
    let mut task = mgr.tasks.get(id).unwrap();
    task.phase = Phase::Ready;
    task.owner = Some(Uuid::new_v4());
    for kind in [StepKind::Implement, StepKind::Review, StepKind::Fix] {
        let mut step = Step::new(kind, None, agent());
        step.launched = true;
        step.pane_id = Some(Uuid::new_v4());
        step.usage = Some(AgentUsage {
            input_tokens: 127.0,
            output_tokens: 92.0,
            ..Default::default()
        });
        step.restart();
        step.launched = true;
        step.pane_id = Some(Uuid::new_v4());
        step.chat = Some(crate::chat::store::PaneChat {
            id: Uuid::new_v4(),
            agent: step.agent.cli,
            session_id: Some("session".into()),
            limit: None,
        });
        step.waits.push(Wait {
            since: 100,
            until: Some(102),
            reason: AttentionReason::Question,
        });
        step.models.push("opus".into());
        step.report = Some(Report {
            kind: ReportKind::Done,
            summary: "A detailed report. ".repeat(30),
            findings: None,
            by_user: false,
        });
        step.reported_at = Some(now());
        step.ended_at = Some(now());
        step.head = Some("1234567".into());
        task.steps.push(step);
    }
    Saved {
        next_id: count + 10,
        stopped_at: Some(now()),
        tasks: (1..=count).map(|id| Task { id, ..task.clone() }).collect(),
    }
}

#[test]
fn imports_all_history_and_only_changes_affected_rows() {
    for existing in [false, true] {
        let dir = Scratch::new();
        let path = dir.path();
        if existing {
            database::schema_one(path, &Default::default());
        }
        let mut saved = history(3);
        saved.tasks[1].workspace = Some(6);
        let ws = Workspace::new(6, "A".into(), "/repo".into(), Some(Owner::Task(2)));
        let places = crate::workspaces::Saved {
            next_id: 15,
            workspaces: vec![ws],
        };
        let json = serde_json::to_vec_pretty(&saved).unwrap();
        std::fs::write(path.join(FILE_NAME), &json).unwrap();
        std::fs::write(
            path.join(crate::workspaces::FILE_NAME),
            serde_json::to_vec(&places).unwrap(),
        )
        .unwrap();
        saved_state::check_upgrade(path, false).unwrap();
        assert!(path.join(FILE_NAME).exists());
        let mgr = loaded_from(path);
        assert_eq!(
            std::fs::read(path.join("tasks.json.imported")).unwrap(),
            json
        );
        assert!(path.join("workspaces.json.imported").exists());
        let disk = || database::inspect(path).unwrap().unwrap().1.unwrap();
        let pair = disk();
        assert!(pair.tasks == saved && pair.places == places);
        assert_eq!(mgr.tasks.list(), saved.tasks);
        let db = mgr.tasks.inner.lock().unwrap().saver.database().unwrap();
        let count = || db.lock().unwrap().changes();
        let start = count();
        mgr.tasks.update(2, |t| t.phase = Phase::Merged);
        assert_eq!(count() - start, 1);
        mgr.tasks
            .update(2, |t| t.steps[2].usage.as_mut().unwrap().input_tokens += 1.);
        assert_eq!(count() - start, 2);
        mgr.workspaces.update(6, |w| w.title = "B".into());
        assert_eq!(count() - start, 3);
        assert_eq!(disk().tasks.tasks, mgr.tasks.list());
        assert!(mgr
            .tasks
            .try_update(1, |t| {
                t.workspace = Some(6);
                Ok::<_, String>(())
            })
            .is_err());
        assert!(mgr
            .workspaces
            .try_update(6, |w| {
                w.owner = None;
                Ok(())
            })
            .is_err());
        assert_eq!(disk().tasks.tasks, mgr.tasks.list());
        assert_eq!(disk().places.workspaces, mgr.workspaces.list());
        assert_eq!(create(&mgr, spec()).unwrap(), 13);
        assert_eq!(mgr.tasks.own_workspace(13).unwrap(), 15);
    }
}

#[test]
#[ignore = "release timing comparison, excludes broadcasting"]
fn benchmark_task_save() {
    let dir = Scratch::new();
    let path = dir.path().join(FILE_NAME);
    let mut saved = history(1000);
    std::fs::write(&path, serde_json::to_vec_pretty(&saved).unwrap()).unwrap();
    let mgr = loaded_from(dir.path());
    let mut inner = mgr.tasks.inner.lock().unwrap();
    for legacy in [true, false] {
        let mut times = Vec::new();
        for n in 0..31 {
            let phase = if n % 2 == 0 {
                Phase::Merged
            } else {
                Phase::Ready
            };
            saved.tasks[500].phase = phase;
            inner.saved.tasks[500].phase = phase;
            let start = std::time::Instant::now();
            if legacy {
                crate::persistence::write_private(
                    &path,
                    &serde_json::to_vec_pretty(&saved).unwrap(),
                )
                .unwrap();
            } else {
                mgr.tasks.try_save(&mut inner).unwrap();
            }
            times.push(start.elapsed());
        }
        times.sort();
        eprintln!(
            "legacy={legacy}, median {:?}, p95 {:?}",
            times[15], times[29]
        );
    }
}

// A separate process dies after each SQLite statement, including COMMIT.
// Never run recovery in the writer before inspecting the result.
#[cfg(unix)]
#[test]
fn kill_between_statements() {
    use std::os::unix::process::ExitStatusExt;
    const CHILD: &str = "OODI_TEST_SQLITE_KILL_DIR";
    if let Some(dir) = std::env::var_os(CHILD) {
        let mgr = loaded_from(Path::new(&dir));
        let db = mgr.tasks.inner.lock().unwrap().saver.database().unwrap();
        db.lock()
            .unwrap()
            .kill_after(std::env::var("KILL_AT").unwrap().parse().unwrap());
        match std::env::var("CHANGE").unwrap().as_str() {
            "create" => {
                create(&mgr, spec()).unwrap();
            }
            "attach" => {
                mgr.tasks.own_workspace(1).unwrap();
            }
            "start" => mgr
                .tasks
                .workspace_transition(1, 1, false, |w| w.phase = WorkspacePhase::Active)
                .unwrap(),
            "promote" => {
                mgr.tasks
                    .adopt(
                        1,
                        |id| Task {
                            id,
                            promoted: true,
                            ..history(1).tasks.remove(0)
                        },
                        |_| {},
                    )
                    .unwrap();
            }
            "cleanup" => mgr
                .tasks
                .workspace_transition(1, 1, false, |w| w.phase = WorkspacePhase::CleanedUp)
                .unwrap(),
            "release" => mgr
                .tasks
                .cancel(1, true, |t| {
                    t.phase = Phase::Canceled;
                    Ok(())
                })
                .unwrap()
                .unwrap(),
            "delete" => mgr.tasks.remove(1).unwrap(),
            _ => unreachable!(),
        }
        return;
    }
    for op in [
        "create", "attach", "start", "promote", "cleanup", "release", "delete",
    ] {
        for n in 1..20 {
            let dir = Scratch::new();
            let path = dir.path();
            let mgr = loaded_from(path);
            match op {
                "create" => {}
                "promote" => {
                    mgr.workspaces.transact(|s| {
                        s.insert(|id| Workspace {
                            phase: WorkspacePhase::Active,
                            ..Workspace::new(id, "W".into(), "/repo".into(), None)
                        })
                    });
                }
                _ => {
                    create(&mgr, spec()).unwrap();
                    if op == "start" {
                        mgr.tasks.own_workspace(1).unwrap();
                    } else if op != "attach" {
                        mgr.tasks.set_workspace(1, |_| {});
                        mgr.tasks.update(1, |t| {
                            t.phase = if op == "delete" {
                                Phase::Canceled
                            } else {
                                Phase::Ready
                            };
                            t.steps = vec![t.first_step()];
                        });
                    }
                }
            }
            drop(mgr);
            let disk = || database::inspect(path).unwrap().unwrap().1.unwrap();
            let before = disk();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "tasks::persistence_tests::kill_between_statements",
                ])
                .env(CHILD, path)
                .env("KILL_AT", n.to_string())
                .env("CHANGE", op)
                .output()
                .unwrap();
            let after = disk();
            if status.status.success() {
                assert!(n > 3 && after != before, "{op} at {n}");
                break;
            }
            assert_eq!(
                status.status.signal(),
                Some(libc::SIGKILL),
                "{op} at {n}: {}",
                String::from_utf8_lossy(&status.stdout)
            );
            assert!(n < 19);
            if before == after {
                continue;
            }
            let tasks = &after.tasks.tasks;
            let places = &after.places.workspaces;
            match op {
                "create" => assert!(tasks.len() == 1 && after.tasks.next_id == 2),
                "attach" => assert!(tasks[0].workspace == Some(1) && after.places.next_id == 2),
                "start" => assert!(
                    tasks[0].phase == Phase::Running
                        && tasks[0].steps.len() == 1
                        && places[0].phase == WorkspacePhase::Active
                ),
                "promote" => assert!(
                    tasks[0].steps.len() == 3
                        && places[0].owner == Some(Owner::Task(1))
                        && after.tasks.next_id == 2
                ),
                "cleanup" => assert!(tasks[0].phase == Phase::Done && places[0].cleaned_up()),
                "release" => {
                    assert!(tasks[0].released_workspace == Some(1) && places[0].owner.is_none())
                }
                "delete" => assert!(tasks.is_empty() && places.is_empty()),
                _ => unreachable!(),
            }
        }
    }
}

#[test]
fn a_workspace_save_retries_the_whole_cleanup() {
    let dir = Scratch::new();
    let mgr = loaded_from(dir.path());
    let id = create(&mgr, spec()).unwrap();
    let ws = mgr.tasks.set_workspace(id, |_| {});
    mgr.tasks.update(id, |t| t.phase = Phase::Merged);
    let writer = database::block(dir.path());
    mgr.tasks
        .workspace_transition(id, ws, false, |w| w.phase = WorkspacePhase::CleanedUp)
        .unwrap();
    drop(writer);
    let disk = || database::inspect(dir.path()).unwrap().unwrap().1.unwrap();
    assert_eq!(disk().tasks.tasks[0].phase, Phase::Merged);
    assert_eq!(disk().places.workspaces[0].phase, WorkspacePhase::Active);
    mgr.workspaces.update(ws, |w| w.title = "Updated".into());
    let after = disk();
    assert_eq!(after.tasks.tasks[0].phase, Phase::Done);
    assert!(after.places.workspaces[0].cleaned_up());
    assert_eq!(after.places.workspaces[0].title, "Updated");
    mgr.save_pending().unwrap();
    assert!(mgr.saving().failures.is_empty());
}

#[tokio::test]
async fn a_failed_schema_one_import_keeps_both_files_authoritative() {
    let dir = Scratch::new();
    let path = dir.path();
    database::schema_one(path, &Default::default());
    let mut saved = history(2);
    saved.tasks[1].workspace = Some(1);
    let bad = Workspace::new(1, "W".into(), "/repo".into(), Some(Owner::Task(1)));
    let mut places = crate::workspaces::Saved {
        next_id: 2,
        workspaces: vec![bad],
    };
    let files = [
        (FILE_NAME, serde_json::to_vec(&saved).unwrap()),
        (
            crate::workspaces::FILE_NAME,
            serde_json::to_vec(&places).unwrap(),
        ),
    ];
    for (name, bytes) in &files {
        std::fs::write(path.join(name), bytes).unwrap();
    }
    assert!(saved_state::check_upgrade(path, false).is_err());
    let mut mgr = manager();
    saved_state::load(path).restore(&mut mgr, path);
    assert!(mgr.automation.paused());
    assert!(mgr.automation.check().unwrap_err().contains("restart"));
    assert!(tokio::time::timeout(
        std::time::Duration::from_millis(10),
        mgr.automation.resumed()
    )
    .await
    .is_err());
    assert!(create(&mgr, spec()).is_err());
    assert!(database::inspect(path).unwrap().unwrap().1.is_none());
    for (name, bytes) in &files {
        assert_eq!(&std::fs::read(path.join(name)).unwrap(), bytes);
    }
    places.workspaces[0].owner = Some(Owner::Task(2));
    std::fs::write(
        path.join(crate::workspaces::FILE_NAME),
        serde_json::to_vec(&places).unwrap(),
    )
    .unwrap();
    saved_state::check_upgrade(path, false).unwrap();
    mgr.save_pending().unwrap();
    mgr.tasks.update(1, |t| t.phase = Phase::Merged);
    assert!(mgr.save_pending().unwrap_err().contains("oodi.db"));
    assert_eq!(mgr.tasks.get(1).unwrap().phase, Phase::Merged);
    let mut restarted = manager();
    saved_state::load(path).restore(&mut restarted, path);
    assert!(restarted.automation.check().is_ok());
    assert_eq!(restarted.tasks.list(), saved.tasks);
    assert!(database::inspect(path).unwrap().unwrap().1.is_some());
}

#[test]
fn import_finishes_interrupted_cleanup() {
    let dir = Scratch::new();
    let mut saved = history(3);
    saved.tasks[1].phase = Phase::Merged;
    saved.tasks[2].outcome = Outcome::REPORT;
    let mut places = crate::workspaces::Saved::default();
    for task in &mut saved.tasks {
        task.waits.push(Wait {
            since: 1200,
            until: None,
            reason: AttentionReason::Question,
        });
        task.check_rounds.push(ChecksRound {
            after: task.steps.len(),
            head: None,
            started_at: 1190,
            ended_at: None,
            state: ChecksState::Running,
            done: 0,
            total: 1,
            failed: vec![],
        });
        task.workspace = Some(places.insert(|id| Workspace {
            phase: WorkspacePhase::CleanedUp,
            cleaned_up_at: Some(1234),
            ..Workspace::new(id, "W".into(), "/repo".into(), Some(Owner::Task(task.id)))
        }));
    }
    std::fs::write(
        dir.path().join(FILE_NAME),
        serde_json::to_vec(&saved).unwrap(),
    )
    .unwrap();
    std::fs::write(
        dir.path().join(crate::workspaces::FILE_NAME),
        serde_json::to_vec(&places).unwrap(),
    )
    .unwrap();
    saved_state::check_upgrade(dir.path(), false).unwrap();
    let mgr = loaded_from(dir.path());
    for task in mgr.tasks.list() {
        assert_eq!(task.phase, Phase::Done);
        assert_eq!(task.finished_at, Some(1234));
        assert!(!task.accepted);
        assert_eq!(task.waits[0].until, task.finished_at);
        assert_eq!(task.check_rounds[0].ended_at, task.finished_at);
        assert_eq!(task.steps, saved.tasks[0].steps);
    }
    assert_eq!(loaded_from(dir.path()).tasks.list(), mgr.tasks.list());
}
