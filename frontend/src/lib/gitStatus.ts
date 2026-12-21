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
