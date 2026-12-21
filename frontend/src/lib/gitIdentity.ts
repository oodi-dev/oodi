import type { PaneGit } from '../state/types';

type GitPane = { git: PaneGit | null };
type GitWindow = { panes: GitPane[]; active_pane: number };

// Windows and sessions have no git identity of their own: it's derived from
// their panes' (`PaneSnapshot.git`), ignoring panes outside a repo.

/** The distinct worktrees of a window's panes, the active pane's first. */
export function windowWorktrees(win: GitWindow): PaneGit[] {
  const active = win.panes[win.active_pane];
  const panes = active ? [active, ...win.panes.filter((p) => p !== active)] : win.panes;
  return distinct(panes, worktreeKey);
}

/** The worktree's branch, or its folder when HEAD is detached. */
export function worktreeLabel(git: PaneGit): string {
  return git.branch ?? basename(git.worktree_root);
}

function worktreeKey(git: PaneGit): string {
  return `${git.repo_id}\0${git.worktree_root}`;
}

function distinct(panes: GitPane[], key: (git: PaneGit) => string): PaneGit[] {
  const seen = new Map<string, PaneGit>();
  for (const { git } of panes) {
    if (git && !seen.has(key(git))) seen.set(key(git), git);
  }
  return [...seen.values()];
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
