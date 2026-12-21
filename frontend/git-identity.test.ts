// Run with `just test-frontend` (bun test).
import { expect, test } from 'bun:test';
import { windowWorktrees, worktreeLabel } from './src/lib/gitIdentity';
import { gitIndicators } from './src/lib/gitStatus';
import type { PaneGit } from './src/state/types';

const main: PaneGit = {
  repo_id: '/src/proj/.git',
  repo_name: 'proj',
  worktree_root: '/src/proj',
  branch: 'main',
  main_worktree: true,
};
const feat: PaneGit = { ...main, worktree_root: '/src/proj-feat', branch: 'feat', main_worktree: false };

const pane = (git: PaneGit | null) => ({ git });
const win = (gits: (PaneGit | null)[], active_pane = 0) => ({ panes: gits.map(pane), active_pane });

test('window worktrees are distinct, active pane first, ignoring panes outside repos', () => {
  expect(windowWorktrees(win([main, null, main]))).toEqual([main]);
  expect(windowWorktrees(win([main, feat], 1))).toEqual([feat, main]);
  expect(windowWorktrees(win([null]))).toEqual([]);
});

test('labels', () => {
  expect(worktreeLabel(feat)).toBe('feat');
  expect(worktreeLabel({ ...feat, branch: null })).toBe('proj-feat');
});

test('status indicators', () => {
  const clean = { ahead: 0, behind: 0, staged: 0, changed: 0, untracked: 0 };
  expect(gitIndicators(clean)).toEqual([]);
  const a = { ...clean, ahead: 2, changed: 1 };
  expect(gitIndicators(a).map((i) => i.symbol)).toEqual(['↑', '~']);
  expect(gitIndicators({ ...a, behind: 1, changed: 4, untracked: 1 }).map((i) => i.label)).toContain('4 changed');
});
