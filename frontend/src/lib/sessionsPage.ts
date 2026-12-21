import type { SessionSort, Workspace } from '../generated/protocol';
import type { SessionState } from '../state/types';
import { sortSessions } from '../state/sessionMru';

/** The Sessions page's groups, in order. */
export type SessionGroup = 'yours' | 'workspaces' | 'system';

export const SESSION_GROUP_LABELS: Record<SessionGroup, string> = {
  yours: 'Yours',
  workspaces: 'Tasks and workspaces',
  system: 'System',
};

/** Each workspace window's workspace number, of those not cleaned up. */
export function workspaceWindows(workspaces: readonly Workspace[]): Map<string, number> {
  const windows = new Map<string, number>();
  for (const ws of workspaces) if (ws.window_id && ws.phase !== 'cleaned_up') windows.set(ws.window_id, ws.id);
  return windows;
}

/** The group a session goes in: owned ones are the system's, those with a workspace window go with workspaces. */
export function sessionGroup(session: SessionState, windows: ReadonlyMap<string, number>): SessionGroup {
  if (session.owner) return 'system';
  return session.windows.some((win) => windows.has(win.id)) ? 'workspaces' : 'yours';
}

/** Sessions by group in `sort` order; empty groups left out. */
export function groupSessions(
  sessions: SessionState[],
  windows: ReadonlyMap<string, number>,
  sort: SessionSort,
): [SessionGroup, SessionState[]][] {
  const groups = new Map<SessionGroup, SessionState[]>();
  for (const session of sortSessions(sessions, sort)) {
    const group = sessionGroup(session, windows);
    groups.set(group, [...(groups.get(group) ?? []), session]);
  }
  return (Object.keys(SESSION_GROUP_LABELS) as SessionGroup[])
    .filter((group) => groups.has(group))
    .map((group) => [group, groups.get(group)!]);
}

/** Where a card is: its group's index and its index in the group. */
export interface CardAt {
  group: number;
  index: number;
}

/**
 * The card above or below in grids of `cols` columns, one grid per group
 * (`sizes` cards each): the same column, else the row's last card, and
 * across groups at their ends. Null past the first or last row.
 */
export function cardBelow(sizes: readonly number[], cols: number, at: CardAt, down: boolean): CardAt | null {
  const col = at.index % cols;
  const row = Math.floor(at.index / cols);
  const lastRow = Math.floor((sizes[at.group] - 1) / cols);
  if (down ? row < lastRow : row > 0)
    return { group: at.group, index: Math.min(at.index + (down ? cols : -cols), sizes[at.group] - 1) };
  for (let group = at.group + (down ? 1 : -1); group >= 0 && group < sizes.length; group += down ? 1 : -1) {
    const size = sizes[group];
    if (size === 0) continue;
    const row = down ? 0 : Math.floor((size - 1) / cols);
    return { group, index: Math.min(row * cols + col, size - 1) };
  }
  return null;
}

/** "3 windows", "1 window". */
export const windowCount = (n: number) => (n === 1 ? '1 window' : `${n} windows`);

/** How long ago, briefly: "now", "5m", "3h", "2d". */
export function formatAgo(ms: number, nowMs: number): string {
  const minutes = Math.floor(Math.max(0, nowMs - ms) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export const CARD_WINDOW_LIMIT = 4;

/** Keep the active preview stable as focus moves through overflow windows. */
export function cardWindows<W extends { id: string }>(
  ordered: W[],
  activeId: string | null,
  selectedId: string | null,
  retainedId?: string,
) {
  if (ordered.length <= CARD_WINDOW_LIMIT) return { thumbnails: ordered, buttons: ordered, overflow: [] };
  const first = (limit: number, ...keep: (string | null | undefined)[]) => {
    const shown = new Set(ordered.filter((win) => keep.includes(win.id)));
    for (const win of ordered) {
      if (shown.size === limit) break;
      shown.add(win);
    }
    return ordered.filter((win) => shown.has(win));
  };
  const buttons = first(CARD_WINDOW_LIMIT - 1, activeId, selectedId, retainedId);
  return {
    thumbnails: first(CARD_WINDOW_LIMIT, activeId),
    buttons,
    overflow: ordered.filter((win) => !buttons.includes(win)),
  };
}
