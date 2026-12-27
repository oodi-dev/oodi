//! Commits people's and agents' edits to epics' folders once a folder has
//! been quiet for a while, and recounts its docs.

use std::collections::HashMap;
use std::path::{Component, Path};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};
use tokio::sync::mpsc;

use super::{folder, refresh, EpicId, Epics};
use crate::AppState;

/// How long a folder must be quiet before its edits are committed.
pub const QUIET: Duration = Duration::from_secs(10);

#[derive(Default)]
struct PendingEdits {
    last: HashMap<EpicId, Instant>,
}

impl PendingEdits {
    fn record(&mut self, id: EpicId, at: Instant) {
        self.last.insert(id, at);
    }

    fn take_quiet(&mut self, now: Instant) -> Vec<EpicId> {
        let quiet_for = crate::test_timers::delay(QUIET, 2000);
        self.last
            .extract_if(|_, at| now.duration_since(*at) >= quiet_for)
            .map(|(id, _)| id)
            .collect()
    }
}

pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        let epics = state.read().await.epics.clone();
        let Some(root) = epics.root() else { return };
        if let Err(error) = tokio::fs::create_dir_all(&root).await {
            tracing::warn!("cannot create {}: {error}", root.display());
            return;
        }
        let (tx, mut rx) = mpsc::unbounded_channel();
        // Events may name the root with symlinks resolved (macOS's /private).
        let roots = [
            root.clone(),
            std::fs::canonicalize(&root).unwrap_or(root.clone()),
        ];
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let Ok(event) = event else { return };
            if matches!(event.kind, notify::EventKind::Access(_)) {
                return;
            }
            for path in event.paths {
                if let Some(id) = roots.iter().find_map(|root| epic_of(root, &path)) {
                    let _ = tx.send(id);
                }
            }
        });
        let _watcher = match watcher.and_then(|mut w| {
            w.watch(&root, RecursiveMode::Recursive)?;
            Ok(w)
        }) {
            Ok(watcher) => Some(watcher),
            Err(error) => {
                tracing::warn!("cannot watch {}: {error}", root.display());
                None
            }
        };
        // Edits made while oodi wasn't running.
        for epic in epics.list() {
            commit_folder(&epics, epic.id, true).await;
            refresh(&epics, epic.id).await;
        }
        let mut edits = PendingEdits::default();
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        loop {
            tokio::select! {
                id = rx.recv() => {
                    let Some(id) = id else { return };
                    edits.record(id, Instant::now());
                }
                _ = tick.tick() => {
                    for id in edits.take_quiet(Instant::now()) {
                        commit_edits(&epics, id).await;
                    }
                }
            }
        }
    });
}

/// The epic whose folder `path` is in, unless it's in Git's own files or
/// the prompts oodi writes.
fn epic_of(root: &Path, path: &Path) -> Option<EpicId> {
    let mut parts = path.strip_prefix(root).ok()?.components();
    let Some(Component::Normal(id)) = parts.next() else {
        return None;
    };
    let id = id.to_str()?.parse().ok()?;
    match parts.next() {
        Some(Component::Normal(name)) if name == ".git" || name == folder::PROMPTS => None,
        _ => Some(id),
    }
}

/// Commits what changed in epic `id`'s folder, naming the files, then
/// recounts its docs.
pub async fn commit_edits(epics: &Epics, id: EpicId) {
    commit_pending(epics, id).await;
    refresh(epics, id).await;
}

/// Commits what changed in epic `id`'s folder; true if it made a commit.
/// Waits while a Git operation is in progress there.
pub async fn commit_pending(epics: &Epics, id: EpicId) -> bool {
    commit_folder(epics, id, false).await
}

async fn commit_folder(epics: &Epics, id: EpicId, startup: bool) -> bool {
    if epics.get(id).is_none() {
        return false;
    }
    let Some(dir) = epics.dir(id).filter(|dir| dir.join(".git").exists()) else {
        return false;
    };
    let _git = epics.git.lock().await;
    let committed = match folder::busy(&dir).await {
        Ok(Some(what)) => {
            tracing::debug!("epic E{id}: not committing edits during {what}");
            return false;
        }
        Ok(None) => match commit_changes(&dir).await {
            Ok(changed) if startup => super::log::migrate(&dir)
                .await
                .map(|migrated| migrated || changed),
            result => result,
        },
        Err(error) => Err(error),
    };
    committed.unwrap_or_else(|error| {
        tracing::warn!("epic E{id}: cannot commit edits: {error}");
        false
    })
}

/// Commits what changed in `dir`, naming the files; true if it made a
/// commit. Run under the folder's Git lock.
pub async fn commit_changes(dir: &Path) -> Result<bool, String> {
    let changed = folder::changed(dir).await?;
    if changed.is_empty() {
        return Ok(false);
    }
    folder::commit(dir, &message(&changed)).await
}

fn message(changed: &[String]) -> String {
    let mut names = changed
        .iter()
        .take(3)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    if changed.len() > 3 {
        names.push_str(&format!(" and {} more", changed.len() - 3));
    }
    format!("Edit {names}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_folder_waits_for_quiet_after_its_last_edit() {
        let mut edits = PendingEdits::default();
        let start = Instant::now();
        let later = start + Duration::from_secs(1);
        edits.record(1, start);
        edits.record(2, start);
        edits.record(1, later);

        assert_eq!(edits.take_quiet(start + QUIET), [2]);
        assert!(edits
            .take_quiet(later + QUIET - Duration::from_nanos(1))
            .is_empty());
        assert_eq!(edits.take_quiet(later + QUIET), [1]);
        assert!(edits.take_quiet(later + QUIET).is_empty());
    }

    #[test]
    fn edits_name_their_epic() {
        let root = Path::new("/state/epics");
        assert_eq!(epic_of(root, Path::new("/state/epics/3/index.md")), Some(3));
        assert_eq!(epic_of(root, Path::new("/state/epics/3/a/b.md")), Some(3));
        assert_eq!(epic_of(root, Path::new("/state/epics/3/.git/index")), None);
        assert_eq!(
            epic_of(root, Path::new("/state/epics/3/.prompts/p.md")),
            None
        );
        assert_eq!(epic_of(root, Path::new("/state/epics/x/a.md")), None);
        assert_eq!(epic_of(root, Path::new("/elsewhere/3/a.md")), None);
        assert_eq!(
            message(&["a.md".into(), "b.md".into(), "c.md".into(), "d.md".into()]),
            "Edit a.md, b.md, c.md and 1 more"
        );
    }

    #[tokio::test]
    async fn startup_commits_pending_edits_before_migrating_once() {
        let root = crate::epics::Scratch::new();
        let (events, _) = tokio::sync::broadcast::channel(16);
        let epics = Epics::new(events);
        epics.set_dir(root.path().to_path_buf());
        let id = epics.insert(|id| super::super::new_epic(id, "E".into(), None));
        let dir = epics.dir(id).unwrap();
        folder::create(&dir, "E", "").await.unwrap();
        let old = "## #5 Five: done\n";
        std::fs::write(dir.join(folder::LOG), old).unwrap();
        folder::commit(&dir, "Old log").await.unwrap();
        std::fs::write(dir.join("design.md"), "Pending edit").unwrap();

        assert!(commit_folder(&epics, id, true).await);
        assert!(!commit_folder(&epics, id, true).await);
        let history = crate::file_git::git_head_log(&dir, 10).await.unwrap();
        let commits = history.commits;
        assert_eq!(
            commits
                .iter()
                .map(|c| c.summary.as_str())
                .collect::<Vec<_>>(),
            [
                "Use T numbers in epic log headings",
                "Edit design.md",
                "Old log",
                "Create the epic"
            ]
        );
        let edited = folder::docs_at(&dir, &commits[1].id).await.unwrap();
        assert_eq!(edited["design.md"], "Pending edit");
        assert_eq!(edited[folder::LOG], old);
        let migrated = folder::docs_at(&dir, &commits[0].id).await.unwrap();
        assert_eq!(migrated[folder::LOG], "## T5 Five: done\n");
    }

    #[tokio::test]
    async fn commits_edits_and_recounts() {
        let root = crate::epics::Scratch::new();
        let (events, _) = tokio::sync::broadcast::channel(16);
        let epics = Epics::new(events);
        epics.set_dir(root.path().to_path_buf());
        let id = epics.insert(|id| super::super::new_epic(id, "E".into(), None));
        let dir = epics.dir(id).unwrap();
        let first = folder::create(&dir, "E", "Goal.").await.unwrap();
        refresh(&epics, id).await;
        assert_eq!(epics.head(id).as_deref(), Some(first.as_str()));
        let before = epics.view(epics.get(id).unwrap());
        assert_eq!(before.docs.len(), 2);
        std::fs::write(dir.join("design.md"), "x".repeat(400)).unwrap();
        commit_edits(&epics, id).await;
        let view = epics.view(epics.get(id).unwrap());
        assert_ne!(view.head.as_deref(), Some(first.as_str()));
        assert_eq!(view.tokens, before.tokens + 100);
        let design = view.docs.iter().find(|d| d.path == "design.md").unwrap();
        assert!(design.included);
    }
}
