//! Git and forge CLI commands the runner needs, run off the lock.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

use super::{PrStatus, TaskPr};
use crate::forge::{gitea, github, gitlab, Cli, Forge, Hosts, Repo, Viewed};
use crate::shell::Dialect;
pub use crate::workspaces::git::{branch, clone_name, git, has_origin, holds_branch, is_url};

/// `origin`'s repository on a forge, from its configured URL, before any
/// `insteadOf` rewrite.
pub async fn forge_repo(repo: &Path, hosts: &Hosts) -> Option<Repo> {
    let url = git(repo, &["config", "--get", "remote.origin.url"])
        .await
        .ok()?;
    crate::forge::parse_remote_url(&url, hosts)
}

pub async fn head(worktree: &Path) -> Result<String, String> {
    git(worktree, &["rev-parse", "HEAD"]).await
}

/// Checks the forge's exact commits without changing refs or the worktree.
pub(crate) async fn merge_conflicts(dir: &Path, base: &str, head: &str) -> Option<bool> {
    for sha in [base, head] {
        if !matches!(sha.len(), 40 | 64) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        if git(dir, &["cat-file", "-e", &format!("{sha}^{{commit}}")])
            .await
            .is_err()
        {
            git(
                dir,
                &[
                    "fetch",
                    "--no-tags",
                    "--no-write-fetch-head",
                    "--no-recurse-submodules",
                    "--refmap=",
                    "origin",
                    "--",
                    sha,
                ],
            )
            .await
            .ok()?;
        }
    }
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(dir)
        .args(["merge-tree", "--write-tree", base, head])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::team::RunAs::apply_actor(&mut command).await.ok()?;
    match command.status().await.ok()?.code()? {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    }
}

/// Commits whatever the agent left uncommitted. Returns whether it did.
pub async fn commit_leftovers(worktree: &Path, message: &str) -> Result<bool, String> {
    if git(worktree, &["status", "--porcelain"]).await?.is_empty() {
        return Ok(false);
    }
    // `add -A` would take conflict markers as resolved.
    let unmerged = git(worktree, &["diff", "--name-only", "--diff-filter=U"]).await?;
    if !unmerged.is_empty() {
        let files = unmerged.lines().collect::<Vec<_>>().join(", ");
        return Err(format!(
            "The worktree has unresolved conflicts ({files}), so nothing was committed or \
pushed. Resolve and commit them, then retry."
        ));
    }
    git(worktree, &["add", "-A"]).await?;
    git(worktree, &["commit", "-m", message]).await?;
    Ok(true)
}

/// Refuses a worktree left mid-rebase, whose HEAD isn't the branch's. One
/// Git can't read is left to `branch` to refuse.
pub async fn not_rebasing(worktree: &Path) -> Result<(), String> {
    for dir in ["rebase-merge", "rebase-apply"] {
        let path = ["rev-parse", "--path-format=absolute", "--git-path", dir];
        let Ok(path) = git(worktree, &path).await else {
            return Ok(());
        };
        if Path::new(&path).exists() {
            return Err(
                "The worktree is in the middle of a rebase, so nothing was committed or \
pushed. Finish it with `git rebase --continue`, or undo it with `git rebase --abort`, then retry."
                    .into(),
            );
        }
    }
    Ok(())
}

/// Pushes `commit` to `branch`. Without `lease`, as on the first push, only
/// as a fast-forward. With it, the commit oodi last pushed there, only over
/// that, or as a fast-forward from a tip someone else pushed and the worktree
/// merged since: never over anyone else's push, nor bringing back commits
/// they dropped.
pub async fn push(
    worktree: &Path,
    branch: &str,
    commit: &str,
    lease: Option<&str>,
    dialect: Dialect,
) -> Result<(), String> {
    let refname = format!("refs/heads/{branch}");
    let changed = || {
        let quoted = dialect.quote(&refname);
        format!(
            "The remote's {branch} has commits that oodi didn't push, as when someone else \
pushes to it, so oodi didn't overwrite them. Fetch and merge them in the worktree with \
`git pull --no-rebase origin {quoted}`, then retry."
        )
    };
    let lease = match (push_over(worktree, &refname, commit, lease).await, lease) {
        (Ok(()), _) => return track(worktree, branch).await,
        (Err(e), _) if !rejected(&e) => return Err(e),
        (Err(_), None) => return Err(changed()),
        (Err(_), Some(lease)) => lease,
    };
    let listed = git(worktree, &["ls-remote", "origin", &refname]).await?;
    let tip = listed.lines().find_map(|line| {
        let (sha, name) = line.split_once('\t')?;
        (name == refname).then_some(sha)
    });
    let Some(tip) = tip else {
        return Err(format!(
            "The remote's {branch} was deleted since oodi pushed it, so oodi didn't push it \
again. Push the branch yourself to go on, then retry, or cancel the task."
        ));
    };
    if tip == commit {
        return track(worktree, branch).await;
    }
    if is_ancestor(worktree, tip, lease).await {
        return Err(format!(
            "The remote's {branch} was moved back to an older commit since oodi pushed it, so \
oodi didn't push the dropped commits again. To go on from there, reset the worktree with \
`git reset --keep {tip}`, or push the branch yourself, then retry."
        ));
    }
    if !is_ancestor(worktree, tip, commit).await {
        return Err(changed());
    }
    // Merged here: a fast-forward, leased in case the tip moves again.
    match push_over(worktree, &refname, commit, Some(tip)).await {
        Ok(()) => track(worktree, branch).await,
        Err(e) if rejected(&e) => Err(changed()),
        Err(e) => Err(e),
    }
}

/// The exact commit, as HEAD may have moved since it was recorded.
async fn push_over(
    worktree: &Path,
    refname: &str,
    commit: &str,
    lease: Option<&str>,
) -> Result<(), String> {
    let lease = lease.map(|lease| format!("--force-with-lease={refname}:{lease}"));
    let dest = format!("{commit}:{refname}");
    let mut args = vec!["push"];
    args.extend(lease.as_deref());
    args.extend(["origin", dest.as_str()]);
    git(worktree, &args).await.map(|_| ())
}

/// Sets the branch's upstream, which pushing a commit rather than HEAD can't.
async fn track(worktree: &Path, branch: &str) -> Result<(), String> {
    let remote = format!("branch.{branch}.remote");
    let merge = format!("branch.{branch}.merge");
    git(worktree, &["config", &remote, "origin"]).await?;
    git(
        worktree,
        &["config", &merge, &format!("refs/heads/{branch}")],
    )
    .await?;
    Ok(())
}

async fn is_ancestor(worktree: &Path, commit: &str, of: &str) -> bool {
    git(worktree, &["merge-base", "--is-ancestor", commit, of])
        .await
        .is_ok()
}

/// The remote has commits the push would drop: not a fast-forward, or not
/// the lease's commit.
fn rejected(error: &str) -> bool {
    error.contains("! [rejected]")
}

/// A forge's CLI, found as the forge status finds it.
async fn cli(shell: &str, forge: Forge) -> Result<Cli, String> {
    crate::forge::cli(shell, forge).await.ok_or_else(|| {
        format!(
            "The {} CLI ({}) isn't installed",
            forge.name(),
            forge.program()
        )
    })
}

/// The pull request at `url` on `forge`.
pub async fn pr_view(
    shell: &str,
    dir: &Path,
    forge: Forge,
    url: &str,
) -> Result<Option<TaskPr>, String> {
    Ok(view(shell, dir, forge, url).await?.map(|viewed| viewed.pr))
}

/// `pr_view`, and whether the forge has worked out if it conflicts.
pub async fn pr_view_conflicts(
    shell: &str,
    dir: &Path,
    forge: Forge,
    url: &str,
) -> Result<Option<(TaskPr, bool)>, String> {
    let viewed = view(shell, dir, forge, url).await?;
    Ok(viewed.map(|viewed| (viewed.pr, viewed.mergeable_known)))
}

pub(crate) async fn workflow_runs(
    shell: &str,
    dir: &Path,
    pr: &TaskPr,
    branch: Option<&str>,
    approvals: &mut github::ApprovalWaits,
) -> Result<github::Workflows, String> {
    github::workflow_runs(
        &cli(shell, Forge::Github).await?,
        dir,
        pr,
        branch,
        super::now(),
        approvals,
    )
    .await
}

async fn view(shell: &str, dir: &Path, forge: Forge, url: &str) -> Result<Option<Viewed>, String> {
    let cli = cli(shell, forge).await?;
    match forge {
        Forge::Github => github::view(&cli, dir, url).await,
        Forge::Gitlab => gitlab::view(&cli, dir, url).await,
        Forge::Gitea => gitea::view(&cli, dir, url).await,
    }
}

/// Views at most this many times while the forge works out mergeability.
const MERGEABLE_TRIES: u32 = 6;
/// Between those views.
const MERGEABLE_WAIT: Duration = Duration::from_secs(3);

/// The pull request at `url` once the forge knows whether it conflicts, or as
/// last seen if it doesn't after a while. Forges work that out in the
/// background, as after a refused merge.
pub async fn pr_view_mergeable(
    shell: &str,
    dir: &Path,
    forge: Forge,
    url: &str,
) -> Result<Option<TaskPr>, String> {
    let mut tries = 1;
    loop {
        let viewed = view(shell, dir, forge, url).await?;
        let known = viewed.as_ref().is_none_or(|viewed| viewed.mergeable_known);
        if known || tries >= MERGEABLE_TRIES {
            return Ok(viewed.map(|viewed| viewed.pr));
        }
        tries += 1;
        tokio::time::sleep(crate::test_timers::delay(MERGEABLE_WAIT, 200)).await;
    }
}

/// The pull request of `branch` in `repo`.
async fn pr_view_branch(
    cli: &Cli,
    dir: &Path,
    repo: &Repo,
    branch: &str,
) -> Result<Option<TaskPr>, String> {
    let viewed = match repo.forge {
        Forge::Github => github::view_branch(cli, dir, repo, branch).await,
        Forge::Gitlab => gitlab::view_branch(cli, dir, repo, branch).await,
        Forge::Gitea => gitea::view_branch(cli, dir, repo, branch).await,
    };
    Ok(viewed?.map(|viewed| viewed.pr))
}

/// Opens a draft pull request for `branch` in `repo`, or finds the one already open.
pub async fn pr_create(
    shell: &str,
    worktree: &Path,
    repo: &Repo,
    branch: &str,
    base: &str,
    title: &str,
    body: &str,
) -> Result<TaskPr, String> {
    let cli = cli(shell, repo.forge).await?;
    if let Some(pr) = pr_view_branch(&cli, worktree, repo, branch).await? {
        if matches!(pr.status, PrStatus::Draft | PrStatus::Open) {
            return Ok(pr);
        }
    }
    let dir = worktree;
    match repo.forge {
        Forge::Github => github::create(&cli, dir, repo, branch, base, title, body).await,
        Forge::Gitlab => gitlab::create(&cli, dir, repo, branch, base, title, body).await,
        Forge::Gitea => gitea::create(&cli, dir, repo, branch, base, title, body).await,
    }?;
    pr_view_branch(&cli, worktree, repo, branch)
        .await?
        .ok_or_else(|| format!("{} created no {}", cli.forge.program(), repo.forge.change()))
}

/// Marks the draft ready.
pub async fn pr_ready(shell: &str, dir: &Path, forge: Forge, url: &str) -> Result<(), String> {
    let cli = cli(shell, forge).await?;
    match forge {
        Forge::Github => github::ready(&cli, dir, url).await,
        Forge::Gitlab => gitlab::ready(&cli, dir, url).await,
        Forge::Gitea => gitea::ready(&cli, dir, url).await,
    }
}

/// Converts the pull request back to a draft.
pub async fn pr_draft(shell: &str, dir: &Path, forge: Forge, url: &str) -> Result<(), String> {
    let cli = cli(shell, forge).await?;
    match forge {
        Forge::Github => github::draft(&cli, dir, url).await,
        Forge::Gitlab => gitlab::draft(&cli, dir, url).await,
        Forge::Gitea => gitea::draft(&cli, dir, url).await,
    }
}

/// Asks the forge to merge the pull request, only if its head is still
/// `head`. It may only queue it or turn on auto-merge, so it isn't merged yet.
/// Without `wait_for_checks`, only checks the forge requires hold it.
pub async fn pr_merge(
    shell: &str,
    dir: &Path,
    forge: Forge,
    url: &str,
    method: crate::config::MergeMethod,
    head: Option<&str>,
    wait_for_checks: bool,
) -> Result<(), String> {
    let cli = cli(shell, forge).await?;
    match forge {
        Forge::Github => github::merge(&cli, dir, url, method, head).await,
        Forge::Gitlab => gitlab::merge(&cli, dir, url, method, head, wait_for_checks).await,
        Forge::Gitea => gitea::merge(&cli, dir, url, method, head).await,
    }
}

/// Whether the forge still means to merge the open pull request, in a merge
/// queue or train, or `None` if it's no longer open.
pub async fn pr_queued(
    shell: &str,
    dir: &Path,
    forge: Forge,
    url: &str,
) -> Result<Option<bool>, String> {
    let cli = cli(shell, forge).await?;
    match forge {
        Forge::Github => github::queued(&cli, dir, url).await,
        Forge::Gitlab => gitlab::queued(&cli, dir, url).await,
        Forge::Gitea => gitea::queued(&cli, dir, url).await,
    }
}

/// Takes an open pull request out of GitHub's merge queue if it is still
/// there. Elsewhere a queued merge is auto-merge, which `pr_disable_auto` ends.
pub async fn pr_dequeue(shell: &str, dir: &Path, forge: Forge, url: &str) -> Result<(), String> {
    if forge != Forge::Github {
        return Ok(());
    }
    github::dequeue(&cli(shell, forge).await?, dir, url).await
}

/// Turns off auto-merge that a merge request turned on.
pub async fn pr_disable_auto(
    shell: &str,
    dir: &Path,
    forge: Forge,
    url: &str,
) -> Result<(), String> {
    let cli = cli(shell, forge).await?;
    match forge {
        Forge::Github => github::disable_auto(&cli, dir, url).await,
        Forge::Gitlab => gitlab::disable_auto(&cli, dir, url).await,
        Forge::Gitea => gitea::disable_auto(&cli, dir, url).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn leftovers_with_conflicts_are_not_committed() {
        let dir = std::env::temp_dir().join(format!("oodi-task-git-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let commit = |name: &'static str, text: &'static str| {
            let dir = dir.clone();
            async move {
                std::fs::write(dir.join("a.txt"), text).unwrap();
                git(&dir, &["add", "a.txt"]).await.unwrap();
                git(
                    &dir,
                    &[
                        "-c",
                        "user.name=t",
                        "-c",
                        "user.email=t@t",
                        "commit",
                        "-qm",
                        name,
                    ],
                )
                .await
                .unwrap();
            }
        };
        git(&dir, &["init", "-q", "-b", "main"]).await.unwrap();
        commit("a", "a\n").await;
        git(&dir, &["switch", "-qc", "task"]).await.unwrap();
        commit("b", "b\n").await;
        git(&dir, &["switch", "-q", "main"]).await.unwrap();
        commit("c", "c\n").await;
        let base = head(&dir).await.unwrap();
        git(&dir, &["switch", "-q", "task"]).await.unwrap();
        let before = head(&dir).await.unwrap();
        assert_eq!(merge_conflicts(&dir, &base, &before).await, Some(true));
        assert_eq!(merge_conflicts(&dir, &base, &base).await, Some(false));
        assert!(git(&dir, &["status", "--porcelain"])
            .await
            .unwrap()
            .is_empty());
        let merge = [
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "merge",
            "-q",
            "main",
        ];
        assert!(git(&dir, &merge).await.is_err());
        let error = commit_leftovers(&dir, "Task T1").await.unwrap_err();
        assert!(error.contains("unresolved conflicts (a.txt)"), "{error}");
        assert_eq!(head(&dir).await.unwrap(), before, "nothing committed");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A clone of a bare remote on `branch`, holding one pushed commit.
    async fn pushed(branch: &str) -> (crate::epics::Scratch, std::path::PathBuf, String) {
        let dir = crate::epics::Scratch::new();
        let (remote, work) = (dir.join("remote.git"), dir.join("work"));
        git(&dir, &["init", "-q", "--bare", remote.to_str().unwrap()])
            .await
            .unwrap();
        git(
            &dir,
            &[
                "clone",
                "-q",
                remote.to_str().unwrap(),
                work.to_str().unwrap(),
            ],
        )
        .await
        .unwrap();
        for args in [
            &["config", "user.name", "t"][..],
            &["config", "user.email", "t@t"],
            &["commit", "-q", "--allow-empty", "-m", "base"],
            &["switch", "-q", "-c", branch],
            &["commit", "-q", "--allow-empty", "-m", "a"],
        ] {
            git(&work, args).await.unwrap();
        }
        let a = head(&work).await.unwrap();
        push(&work, branch, &a, None, Dialect::Posix).await.unwrap();
        (dir, work, a)
    }

    async fn tip(work: &Path, branch: &str) -> String {
        git(
            work,
            &["ls-remote", "origin", &format!("refs/heads/{branch}")],
        )
        .await
        .unwrap()
        .split('\t')
        .next()
        .unwrap()
        .to_owned()
    }

    async fn commit(work: &Path, message: &str) -> String {
        git(work, &["commit", "-q", "--allow-empty", "-m", message])
            .await
            .unwrap();
        head(work).await.unwrap()
    }

    #[tokio::test]
    async fn pushes_the_recorded_commit_and_tracks_the_branch() {
        let (_dir, work, a) = pushed("292-x").await;
        // HEAD moves after oodi recorded the commit to push.
        let b = commit(&work, "b").await;
        let c = commit(&work, "c").await;
        git(&work, &["reset", "-q", "--hard", &b]).await.unwrap();
        push(&work, "292-x", &b, Some(&a), Dialect::Posix)
            .await
            .unwrap();
        git(&work, &["reset", "-q", "--hard", &c]).await.unwrap();
        push(&work, "292-x", &b, Some(&b), Dialect::Posix)
            .await
            .unwrap();
        assert_eq!(tip(&work, "292-x").await, b);
        let upstream = ["rev-parse", "--symbolic-full-name", "@{upstream}"];
        assert_eq!(
            git(&work, &upstream).await.unwrap(),
            "refs/remotes/origin/292-x"
        );
    }

    #[tokio::test]
    async fn never_undoes_a_deletion_or_rewind() {
        // Deleted on the remote.
        let (_dir, work, a) = pushed("292-x").await;
        let b = commit(&work, "b").await;
        git(&work, &["push", "-q", "origin", "--delete", "292-x"])
            .await
            .unwrap();
        let error = push(&work, "292-x", &b, Some(&a), Dialect::Posix)
            .await
            .unwrap_err();
        assert!(error.contains("was deleted"), "{error}");
        assert_eq!(tip(&work, "292-x").await, "");
        // Moved back to an ancestor of oodi's push.
        git(
            &work,
            &["push", "-q", "origin", &format!("{a}:refs/heads/292-x")],
        )
        .await
        .unwrap();
        let error = push(&work, "292-x", &b, Some(&b), Dialect::Posix)
            .await
            .unwrap_err();
        assert!(
            error.contains("moved back") && error.contains(&format!("git reset --keep {a}")),
            "{error}"
        );
        assert_eq!(tip(&work, "292-x").await, a);
        // Reset to it, as the message says, and on from there.
        git(&work, &["reset", "-q", "--keep", &a]).await.unwrap();
        push(&work, "292-x", &a, Some(&b), Dialect::Posix)
            .await
            .unwrap();
        let c = commit(&work, "c").await;
        push(&work, "292-x", &c, Some(&a), Dialect::Posix)
            .await
            .unwrap();
        assert_eq!(tip(&work, "292-x").await, c);
    }

    /// POSIX quoting, run through `sh`.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_recovery_command_quotes_the_branch() {
        let branch = "292-fix-$HOME'x";
        let (dir, work, a) = pushed(branch).await;
        let other = dir.join("other");
        git(
            &dir,
            &[
                "clone",
                "-q",
                "-b",
                branch,
                dir.join("remote.git").to_str().unwrap(),
                other.to_str().unwrap(),
            ],
        )
        .await
        .unwrap();
        let theirs = [
            "-c",
            "user.name=u",
            "-c",
            "user.email=u@u",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "theirs",
        ];
        git(&other, &theirs).await.unwrap();
        git(&other, &["push", "-q", "origin", "HEAD"])
            .await
            .unwrap();
        let theirs = head(&other).await.unwrap();
        git(
            &work,
            &["commit", "-q", "--amend", "--allow-empty", "-m", "a2"],
        )
        .await
        .unwrap();
        let rewritten = head(&work).await.unwrap();
        let error = push(&work, branch, &rewritten, Some(&a), Dialect::Posix)
            .await
            .unwrap_err();
        assert_eq!(tip(&work, branch).await, theirs);
        let command = error.split('`').nth(1).unwrap();
        assert_eq!(
            command,
            "git pull --no-rebase origin 'refs/heads/292-fix-$HOME'\\''x'"
        );
        let run = tokio::process::Command::new("sh")
            .arg("-c")
            .arg(format!("{command} -q --no-edit"))
            .current_dir(&work)
            .status()
            .await
            .unwrap();
        assert!(run.success());
        let merged = head(&work).await.unwrap();
        push(&work, branch, &merged, Some(&a), Dialect::Posix)
            .await
            .unwrap();
        assert_eq!(tip(&work, branch).await, merged);
    }
}
