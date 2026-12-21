// Run with `just test-frontend` (bun test).
import { expect, test } from 'bun:test';
import type { Workspace } from './src/generated/protocol';
import type { SessionState } from './src/state/types';
import {
  cardBelow,
  formatAgo,
  groupSessions,
  thumbnailWindows,
  windowCount,
  workspaceWindows,
} from './src/lib/sessionsPage';
import { parseAgentsPath } from './src/lib/views';
import { pageRoute, type Step } from './src/lib/ladder';

const win = (id: string) => ({ id, name: id }) as SessionState['windows'][number];
const session = (id: string, windows: string[], owner: SessionState['owner'] = null) =>
  ({ id, name: id, owner, windows: windows.map(win), active_window: 0 }) as unknown as SessionState;
const workspace = (id: number, window_id: string | null, phase: Workspace['phase'] = 'active') =>
  ({ id, window_id, phase }) as Workspace;

test('sessions group by owner and workspace windows, in sort order', () => {
  const sessions = [
    session('b', ['b0']),
    session('epic-1', ['p0'], { type: 'epic', id: 1 }),
    session('repo', ['r0', 'r1']),
    session('a', ['a0']),
    session('old', ['o0']),
  ];
  const windows = workspaceWindows([workspace(3, 'r1'), workspace(4, 'o0', 'cleaned_up'), workspace(5, null)]);
  expect([...windows]).toEqual([['r1', 3]]);
  const groups = groupSessions(sessions, windows, 'alphabetical');
  expect(groups.map(([group, members]) => [group, members.map((s) => s.id)])).toEqual([
    ['yours', ['a', 'b', 'old']],
    ['workspaces', ['repo']],
    ['system', ['epic-1']],
  ]);
  expect(groupSessions([session('a', ['a0'])], windows, 'created').map(([group]) => group)).toEqual(['yours']);
});

test('up and down keep the column, across groups', () => {
  // Groups of 5, 1, and 3 cards in 3 columns.
  const sizes = [5, 1, 3];
  expect(cardBelow(sizes, 3, { group: 0, index: 1 }, true)).toEqual({ group: 0, index: 4 });
  // A shorter last row: its last card.
  expect(cardBelow(sizes, 3, { group: 0, index: 2 }, true)).toEqual({ group: 0, index: 4 });
  expect(cardBelow(sizes, 3, { group: 0, index: 4 }, true)).toEqual({ group: 1, index: 0 });
  expect(cardBelow(sizes, 3, { group: 1, index: 0 }, true)).toEqual({ group: 2, index: 0 });
  expect(cardBelow(sizes, 3, { group: 2, index: 2 }, true)).toBeNull();
  expect(cardBelow(sizes, 3, { group: 2, index: 2 }, false)).toEqual({ group: 1, index: 0 });
  expect(cardBelow(sizes, 3, { group: 1, index: 0 }, false)).toEqual({ group: 0, index: 3 });
  expect(cardBelow(sizes, 3, { group: 0, index: 4 }, false)).toEqual({ group: 0, index: 1 });
  expect(cardBelow(sizes, 3, { group: 0, index: 0 }, false)).toBeNull();
  // One column.
  expect(cardBelow([2, 2], 1, { group: 0, index: 1 }, true)).toEqual({ group: 1, index: 0 });
});

test('thumbnails keep the active window', () => {
  const ordered = ['0', '1', '2', '3', '4', '5'].map((id) => ({ id }));
  expect(thumbnailWindows(ordered, '1', 4).map((w) => w.id)).toEqual(['0', '1', '2', '3']);
  expect(thumbnailWindows(ordered, '5', 4).map((w) => w.id)).toEqual(['0', '1', '2', '5']);
  expect(thumbnailWindows(ordered.slice(0, 2), null, 4).map((w) => w.id)).toEqual(['0', '1']);
});

test('counts and times read briefly', () => {
  expect(windowCount(1)).toBe('1 window');
  expect(windowCount(3)).toBe('3 windows');
  const now = 10 * 86_400_000;
  expect(formatAgo(now - 30_000, now)).toBe('now');
  expect(formatAgo(now - 5 * 60_000, now)).toBe('5m');
  expect(formatAgo(now - 3 * 3_600_000, now)).toBe('3h');
  expect(formatAgo(now - 2 * 86_400_000, now)).toBe('2d');
});

test('the page’s route may name a session', () => {
  expect(parseAgentsPath('/agents/sessions')?.sessionName ?? null).toBeNull();
  expect(parseAgentsPath('/agents/sessions/two%20words')).toMatchObject({ tab: 'sessions', sessionName: 'two words' });
  expect(parseAgentsPath('/agents/sessions/%E0')).toBeNull();
  expect(parseAgentsPath('/agents/sessions/a/b')).toBeNull();
});

test('the ladder’s way up from a session opens it here', () => {
  const step = { place: { kind: 'session', id: 's1' }, label: 'two words/€' } as Step;
  expect(parseAgentsPath(pageRoute('sessions', step))).toMatchObject({ tab: 'sessions', sessionName: 'two words/€' });
});
