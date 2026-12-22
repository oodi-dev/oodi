import type { GitStatusResult } from '../protocol/file-messages';

/** How a worktree differs from its upstream (commits) and HEAD (files). */
export interface GitCounts {
  ahead: number;
  behind: number;
  staged: number;
  changed: number;
  untracked: number;
}

export function gitCounts(status: GitStatusResult): GitCounts {
  return {
    ahead: status.head.ahead,
    behind: status.head.behind,
    staged: status.staged.length,
    changed: status.unstaged.length,
    untracked: status.untracked.length,
  };
}

export interface GitIndicator {
  symbol: string;
  label: string;
  className: string;
}

export function gitIndicators(counts: GitCounts): GitIndicator[] {
  const indicators: GitIndicator[] = [];
  if (counts.ahead > 0) {
    indicators.push({ symbol: '↑', label: `${counts.ahead} ahead`, className: 'text-green-vivid' });
  }
  if (counts.behind > 0) {
    indicators.push({ symbol: '↓', label: `${counts.behind} behind`, className: 'text-yellow-vivid' });
  }
  if (counts.staged > 0) {
    indicators.push({ symbol: '+', label: `${counts.staged} staged`, className: 'text-green-vivid' });
  }
  if (counts.changed > 0) {
    indicators.push({ symbol: '~', label: `${counts.changed} changed`, className: 'text-yellow-vivid' });
  }
  if (counts.untracked > 0) {
    indicators.push({ symbol: '?', label: `${counts.untracked} untracked`, className: 'text-secondary' });
  }
  return indicators;
}

export function canPull(status: GitStatusResult) {
  return status.has_remotes || status.head.has_upstream;
}

export function cleanStatus(status: GitStatusResult, path: string) {
  return status.is_repo_root ? 'Working tree clean' : `No changes in ${path.split('/').filter(Boolean).pop()}/`;
}

/** Index the parent scan once. A file can have both staged and working changes. */
export function fileCounts(status: GitStatusResult) {
  const files = new Map<string, GitCounts>();
  if (!status.is_repo) return files;
  const mark = (path: string, kind: 'staged' | 'changed' | 'untracked') => {
    if (!path.startsWith(status.prefix)) return;
    const name = path.slice(status.prefix.length);
    if (name.includes('/')) return;
    const counts = files.get(name) ?? { ahead: 0, behind: 0, staged: 0, changed: 0, untracked: 0 };
    counts[kind] = 1;
    files.set(name, counts);
  };
  for (const entry of status.staged) mark(entry.path, 'staged');
  for (const entry of status.unstaged) mark(entry.path, 'changed');
  for (const path of status.untracked) mark(path, 'untracked');
  return files;
}
