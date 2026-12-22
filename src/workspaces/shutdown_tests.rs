use super::control::{self, Caller, NewWorkspace, WorkspaceAction};
use super::{git, Workspace, WorkspaceInterface, WorkspacePhase, Workspaces};
use crate::session::manager::SessionSnapshot;
use crate::{
    epics::Scratch, persistence, tasks::tests::loaded_from, ws::control::broadcast_state, AppState,
};
use std::{sync::Arc, time::Duration};
use tokio::sync::{Barrier, RwLock};

pub(crate) struct Pause {
    opened: bool,
    gate: Barrier,
}

impl Pause {
    pub(crate) async fn at(&self, opened: bool) {
        if self.opened == opened {
            self.gate.wait().await;
            self.gate.wait().await;
        }
    }
}

async fn finished(places: &Workspaces) -> Workspace {
    while places.busy(1) {
        tokio::task::yield_now().await;
    }
    places.get(1).unwrap()
}

fn check_tree(ws: &Workspace, sessions: &[SessionSnapshot], active: bool) {
    assert_eq!(sessions.len(), 1);
    let session = &sessions[0];
    assert_eq!(Some(session.id), ws.session_id);
    // The repository window and at most one workspace window.
    assert_eq!(session.windows.len(), 1 + usize::from(active));
    if active {
        assert_eq!(ws.phase, WorkspacePhase::Active);
        let window = &session.windows[1];
        assert_eq!(Some(window.id), ws.window_id);
        assert_eq!(window.panes.len(), 1);
        assert_eq!(Some(window.panes[0].id), ws.shell_pane);
        assert_eq!(window.panes[0].cwd, ws.worktree);
    } else {
        assert_eq!(ws.phase, WorkspacePhase::Setup);
        assert_eq!((ws.window_id, ws.shell_pane), (None, None));
    }
}

async fn race(retry: bool, opened: bool, interface: WorkspaceInterface) {
    let dir = Scratch::new();
    let path = dir.join("state.json");
    let repo = dir.join("proj");
    std::fs::create_dir(&repo).unwrap();
    git::git(&repo, &["init", "-q", "-b", "main"])
        .await
        .unwrap();
    git::git(
        &repo,
        &[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "--allow-empty",
            "-m",
            "a",
        ],
    )
    .await
    .unwrap();
    let checkout = dir.join("proj-ws-1");
    if retry {
        std::fs::create_dir(&checkout).unwrap();
    }
    let load = || {
        #[cfg(unix)]
        if interface == WorkspaceInterface::Terminal {
            return crate::tasks::tests::capturing_launches(&dir);
        }
        loaded_from(&dir)
    };
    let state: AppState = Arc::new(RwLock::new(load()));
    let places = state.read().await.workspaces.clone();
    let pause = places.setup_pause.get_or_init(|| Pause {
        opened,
        gate: Barrier::new(2),
    });
    let new = NewWorkspace {
        repo: repo.display().to_string(),
        interface: Some(interface),
        ..Default::default()
    };
    control::create(&state, Default::default(), new)
        .await
        .ok()
        .unwrap();
    if retry {
        assert_eq!(finished(&places).await.phase, WorkspacePhase::Error);
        std::fs::remove_dir(&checkout).unwrap();
        control::act(&state, 1, WorkspaceAction::Retry, Caller::default())
            .await
            .ok()
            .unwrap();
    }
    pause.gate.wait().await;
    let pending = places.get(1).unwrap();
    assert_eq!(pending.phase, WorkspacePhase::Setup);
    assert_eq!(pending.branch.as_deref(), Some("ws-1"));
    assert_eq!(pending.worktree.as_deref(), checkout.to_str());
    let git_file = std::fs::read(checkout.join(".git")).unwrap();
    let writes = tokio::sync::Mutex::new(());
    let shutdown = crate::save_on_shutdown(&state, &path, &writes);
    tokio::pin!(shutdown);
    if opened {
        // Shutdown must wait between window creation and recording its IDs.
        assert!(futures_util::poll!(&mut shutdown).is_pending());
        pause.gate.wait().await;
        shutdown.await;
    } else {
        shutdown.await;
        pause.gate.wait().await;
    }
    let outgoing = finished(&places).await;
    let saved = persistence::load(&path).unwrap();
    let mut mgr = load();
    let disk = mgr.workspaces.get(1).unwrap();
    assert_eq!(outgoing, disk);
    assert_eq!(disk.agent, pending.agent);
    check_tree(&disk, &saved, opened);
    check_tree(&outgoing, &state.read().await.all_snapshots(), opened);

    mgr.restore_from_snapshots(saved);
    let restarted = Arc::new(RwLock::new(mgr));
    control::resume(&restarted).await;
    let places = restarted.read().await.workspaces.clone();
    let live = finished(&places).await;
    let mgr = restarted.read().await;
    broadcast_state(&mgr);
    assert_eq!(places.get(1).unwrap(), live);
    check_tree(&live, &mgr.all_snapshots(), true);
    assert_eq!(live.session_id, pending.session_id);
    assert_eq!(live.worktree, pending.worktree);
    assert_eq!(live.branch, pending.branch);
    if interface == WorkspaceInterface::Terminal {
        let agent = live.agent.as_ref().unwrap();
        assert_eq!(agent.pane_id, disk.shell_pane);
        assert!(agent.launched_at.is_some());
        assert_eq!(agent.error, None);
        let pane = mgr.find_pane(agent.pane_id.unwrap()).unwrap();
        assert_eq!(pane.pty.input_tx.typed(), 1);
    } else if opened {
        assert_eq!(live, disk);
    }
    drop(mgr);
    assert_eq!(std::fs::read(checkout.join(".git")).unwrap(), git_file);
    assert_eq!(
        git::git(&checkout, &["branch", "--show-current"])
            .await
            .unwrap(),
        "ws-1"
    );
}

#[tokio::test]
async fn shutdown_before_activation() {
    for retry in [false, true] {
        tokio::time::timeout(
            Duration::from_secs(30),
            race(retry, false, WorkspaceInterface::None),
        )
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn shutdown_during_activation() {
    for retry in [false, true] {
        tokio::time::timeout(
            Duration::from_secs(30),
            race(retry, true, WorkspaceInterface::None),
        )
        .await
        .unwrap();
    }
}

#[cfg(unix)]
#[tokio::test]
async fn shutdown_between_activation_and_agent_launch() {
    tokio::time::timeout(
        Duration::from_secs(30),
        race(false, true, WorkspaceInterface::Terminal),
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn final_tree_outlasts_an_older_session_save() {
    let dir = Scratch::new();
    let path = dir.join("state.json");
    let state = Arc::new(RwLock::new(loaded_from(&dir)));
    let writes = Arc::new(tokio::sync::Mutex::new(()));
    let older = crate::prepare_session_save(&state, path.clone(), writes.clone())
        .await
        .unwrap();
    let id = state.write().await.create_session(Some("new".into())).await;
    let shutdown = crate::save_on_shutdown(&state, &path, &writes);
    tokio::pin!(shutdown);
    assert!(futures_util::poll!(&mut shutdown).is_pending());
    assert!(state.try_read().unwrap().shutting_down);
    older().unwrap();
    assert!(persistence::load(&path).unwrap().is_empty());
    shutdown.await;
    assert_eq!(persistence::load(&path).unwrap()[0].id, id);
    assert!(
        crate::prepare_session_save(&state, path.clone(), writes.clone())
            .await
            .is_none()
    );
}
