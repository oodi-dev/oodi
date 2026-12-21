// Run with `just test-frontend` (bun test).
import { expect, test } from 'bun:test';
import type { Workspace } from './src/generated/protocol';
import type { SessionState } from './src/state/types';
import {
  cardBelow,
  formatAgo,
  groupSessions,
  cardWindows,
  windowCount,
  workspaceWindows,
} from './src/lib/sessionsPage';
import { parsePagePath } from './src/lib/views';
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

test('buttons keep the selection and active window in display order without changing previews', () => {
  const ordered = ['a', 'b', 'c', 'd', 'e', 'f'].map(win);
  const [a, b, c, d, e, f] = ordered;
  const thumbnails = [a, b, c, f];
  expect(cardWindows(ordered, 'f', 'f')).toEqual({ thumbnails, buttons: [a, b, f], overflow: [c, d, e] });
  expect(cardWindows(ordered, 'f', 'd')).toEqual({ thumbnails, buttons: [a, d, f], overflow: [b, c, e] });
  expect(cardWindows(ordered, 'b', 'e')).toEqual({ thumbnails: [a, b, c, d], buttons: [a, b, e], overflow: [c, d, f] });
  expect(cardWindows(ordered, 'a', 'b', 'f')).toEqual(cardWindows(ordered, 'a', 'f'));
  expect(cardWindows(ordered, 'c', 'c', 'f')).toEqual(cardWindows(ordered, 'c', 'f'));
  expect(cardWindows(thumbnails, 'f', null)).toEqual({ thumbnails, buttons: thumbnails, overflow: [] });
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
  expect(parsePagePath('/sessions')?.sessionName ?? null).toBeNull();
  expect(parsePagePath('/sessions/two%20words')).toMatchObject({ page: 'sessions', sessionName: 'two words' });
  expect(parsePagePath('/sessions/%E0')).toBeNull();
  expect(parsePagePath('/sessions/a/b')).toBeNull();
});

test('the ladder’s way up from a session opens it here', () => {
  const step = { place: { kind: 'session', id: 's1' }, label: 'two words/€' } as Step;
  expect(parsePagePath(pageRoute('sessions', step))).toMatchObject({ page: 'sessions', sessionName: 'two words/€' });
});
