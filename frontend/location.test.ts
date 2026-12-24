import { describe, expect, test } from 'bun:test';
import { createLadder, type LadderState } from './src/lib/ladder';
import { parentRoute, windowLinks } from './src/lib/location';
import type { EpicView, Layout, SessionSnapshot, TaskView, Workspace } from './src/generated/protocol';

const epic = (id: number, title: string) => ({ id, title, state: 'open', closed_at: null }) as unknown as EpicView;
const task = (id: number, title: string, epicId: number | null, phase = 'running') =>
  ({
    id,
    title,
    epic: epicId,
    workspace: null,
    phase,
    attention: null,
    readiness: null,
    steps: [],
    check_rounds: [],
  }) as unknown as TaskView;
const workspace = (id: number, title: string, owner: Workspace['owner'], window: string | null) =>
  ({ id, title, owner, session_id: 's-oodi', window_id: window, phase: 'active', created_at: id }) as unknown as Workspace;
const leaf = (pane_id: string): Layout => ({ type: 'leaf', pane_id });
const win = (id: string, name: string, panes: string[]) => ({
  id,
  name,
  panes: panes.map((p) => ({ id: p, title: p === 'p-264' ? 'claude' : null, cwd: null })),
  active_pane: 0,
  layout: panes.length === 1 ? leaf(panes[0]) : { type: 'v_split', id: 's', ratio: 0.5, left: leaf(panes[0]), right: leaf(panes[1]) },
});
const session = (id: string, name: string, windows: ReturnType<typeof win>[]) =>
  ({ id, name, windows, active_window: 0, owner: null }) as unknown as SessionSnapshot;

const state: LadderState = {
  epics: [epic(38, 'Revamp UI navigation')],
  tasks: [task(264, 'Unified navigation frame', 38), task(265, 'Location bar', 38), task(12, 'Loose', null, 'draft')],
  workspaces: [
    workspace(280, 'planner', { epic: 38 }, 'w-planner'),
    workspace(281, 'frame', { task: 264 }, 'w-264'),
    workspace(282, 'loose', { task: 12 }, 'w-12'),
    workspace(283, '', null, 'w-solo'),
    { ...workspace(284, 'old', { task: 265 }, 'w-scratch'), phase: 'cleaned_up' },
  ],
  allSessions: [
    session('s-oodi', 'oodi', [
      win('w-planner', 'epic-38-planner', ['p-plan']),
      win('w-264', 'task-264', ['p-264', 'p-264b']),
      win('w-12', 'task-12', ['p-12']),
      win('w-solo', 'solo', ['p-solo']),
      win('w-scratch', 'scratch', ['p-scratch']),
    ]),
    session('s-api', 'acme-api', [win('w-dev', 'dev', ['p-dev0', 'p-dev1']), win('w-logs', 'logs', ['p-logs'])]),
  ],
  agentPanes: new Set(['p-264']),
};
const ladder = createLadder(state);

describe('window links', () => {
  test('all owners in order, with page routes and full titles', () => {
    expect(windowLinks(ladder, 'w-264')).toEqual([
      { label: 'E38', title: 'Revamp UI navigation', route: '/epics/38' },
      { label: 'T264', title: 'Unified navigation frame', route: '/tasks/264' },
      { label: 'W281', title: 'frame', route: '/workspaces/281' },
    ]);
    expect(ladder.step({ kind: 'workspace', id: 281 })?.route).toBe('/s/oodi/w/task-264');
  });

  test('planner, task without an epic, standalone, cleaned up, and plain', () => {
    const labels = (id: string) => windowLinks(ladder, id).map((link) => link.label);
    expect(labels('w-planner')).toEqual(['E38', 'W280']);
    expect(labels('w-12')).toEqual(['T12', 'W282']);
    expect(windowLinks(ladder, 'w-solo')).toEqual([
      { label: 'W283', title: 'oodi:solo', route: '/workspaces/283' },
    ]);
    expect(labels('w-scratch')).toEqual([]);
    expect(labels('w-dev')).toEqual([]);
    expect(labels('gone')).toEqual([]);
  });
});

describe('up a level', () => {
  test('a window opens its task, planner epic or standalone workspace page', () => {
    expect(parentRoute(ladder, null, 'p-264')).toBe('/tasks/264');
    expect(parentRoute(ladder, null, 'p-264b')).toBe('/tasks/264');
    expect(parentRoute(ladder, null, 'p-plan')).toBe('/epics/38');
    expect(parentRoute(ladder, null, 'p-solo')).toBe('/workspaces/283');
    expect(parentRoute(ladder, null, 'p-scratch')).toBeNull();
    expect(parentRoute(ladder, null, 'p-dev1')).toBeNull();
    expect(parentRoute(ladder, null, null)).toBeNull();
  });

  test('a detail opens its owner or its own list, a page root stays put', () => {
    expect(parentRoute(ladder, { page: 'workspaces', taskId: null, workspaceId: 281 }, null)).toBe('/tasks/264');
    expect(parentRoute(ladder, { page: 'tasks', taskId: 264 }, null)).toBe('/epics/38');
    expect(parentRoute(ladder, { page: 'epics', taskId: null, epicId: 38 }, null)).toBe('/epics');
    expect(parentRoute(ladder, { page: 'needs-you', taskId: 12 }, null)).toBe('/needs-you');
    expect(parentRoute(ladder, { page: 'tasks', taskId: null }, 'p-264')).toBeNull();
    expect(parentRoute(ladder, { page: 'usage', taskId: null }, null)).toBeNull();
  });
});
