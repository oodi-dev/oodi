import { describe, expect, test } from 'bun:test';
import { createLadder, type LadderState, type Place } from './src/lib/ladder';
import { currentPlaces, navPlaces, recentPlaces, recentRows, visitedPlace, RECENT_SHOWN } from './src/lib/recent';
import type { EpicView, Layout, SessionSnapshot, TaskView, Workspace } from './src/generated/protocol';
import type { GoToData } from './src/lib/goTo';

const epic = (id: number, title: string) => ({ id, title, state: 'open', closed_at: null }) as unknown as EpicView;

const task = (id: number, title: string, epicId: number | null) =>
  ({
    id,
    title,
    epic: epicId,
    workspace: null,
    phase: 'running',
    attention: null,
    readiness: null,
    steps: [],
    check_rounds: [],
    created_at: id,
  }) as unknown as TaskView;

const workspace = (id: number, title: string, owner: Workspace['owner'], window: string | null, phase = 'active') =>
  ({
    id,
    title,
    owner,
    session_id: 's-oodi',
    window_id: window,
    phase,
    created_at: id,
    branch: `b-${id}`,
    repo_name: 'oodi',
  }) as unknown as Workspace;

const pane = (id: string, title: string | null = null, state = 'unknown', agent: string | null = null) => ({
  id,
  title,
  cwd: null,
  git: null,
  agent_status: { state, agent, source: null, message: null, background: null },
});

const leaf = (pane_id: string): Layout => ({ type: 'leaf', pane_id });
const vsplit = (left: Layout, right: Layout): Layout => ({ type: 'v_split', id: 'split', ratio: 0.5, left, right });

const win = (id: string, name: string, panes: object[], active_pane = 0) => ({
  id,
  name,
  panes,
  active_pane,
  layout: (panes as { id: string }[]).map((p) => leaf(p.id)).reduceRight((right, left) => vsplit(left, right)),
});

const session = (id: string, name: string, windows: ReturnType<typeof win>[]) =>
  ({ id, name, windows, active_window: 0, owner: null }) as unknown as SessionSnapshot;

const state: LadderState = {
  epics: [epic(38, 'Revamp UI navigation')],
  tasks: [task(264, 'Unified navigation frame', 38)],
  workspaces: [
    workspace(280, 'epic-38-planner', { epic: 38 }, 'w-planner'),
    workspace(281, 'Unified navigation frame', { task: 264 }, 'w-264'),
    workspace(282, 'Old try', null, null, 'cleaned_up'),
  ],
  allSessions: [
    session('s-oodi', 'oodi', [
      win('w-planner', 'epic-38-planner', [pane('p-plan', 'claude', 'working', 'claude')]),
      win('w-264', 'task-264', [pane('p-264', 'claude', 'working', 'claude'), pane('p-264-shell', 'zsh')]),
    ]),
    session('s-api', 'acme-api', [win('w-dev', 'dev', [pane('p-dev0', 'zsh'), pane('p-dev1', 'claude')], 1)]),
  ],
  agentPanes: new Set(['p-plan', 'p-264']),
};
const ladder = createLadder(state);
const data: GoToData = { ...state, sessions: state.allSessions, memberNames: new Map() };

describe('visits', () => {
  test("a task's window is its task, another workspace's window the workspace, a plain window itself", () => {
    expect(visitedPlace(ladder, { kind: 'window', id: 'w-264' })).toEqual({ kind: 'task', id: 264 });
    expect(visitedPlace(ladder, { kind: 'window', id: 'w-planner' })).toEqual({ kind: 'workspace', id: 280 });
    expect(visitedPlace(ladder, { kind: 'window', id: 'w-dev' })).toEqual({ kind: 'window', id: 'w-dev' });
    expect(visitedPlace(ladder, { kind: 'pane', id: 'p-264-shell' })).toEqual({ kind: 'pane', id: 'p-264-shell' });
    expect(visitedPlace(ladder, { kind: 'window', id: 'w-gone' })).toBeNull();
  });

  test('a URL is its page’s place, or its window’s with its active pane first', () => {
    expect(currentPlaces(ladder, '/tasks/264', state.allSessions)).toEqual([{ kind: 'task', id: 264 }]);
    expect(currentPlaces(ladder, '/sessions/acme-api', state.allSessions)).toEqual([{ kind: 'session', id: 's-api' }]);
    expect(currentPlaces(ladder, '/s/oodi/w/task-264', state.allSessions)).toEqual([
      { kind: 'pane', id: 'p-264' },
      { kind: 'task', id: 264 },
    ]);
    expect(currentPlaces(ladder, '/usage', state.allSessions)).toEqual([]);
  });
});

describe('list', () => {
  test('drops gone and cleaned-up places and lists a window recorded before its task once', () => {
    const items: Place[] = [
      { kind: 'task', id: 999 },
      { kind: 'window', id: 'w-264' },
      { kind: 'workspace', id: 282 },
      { kind: 'pane', id: 'p-gone' },
      { kind: 'task', id: 264 },
      { kind: 'session', id: 's-api' },
    ];
    expect(recentPlaces(items, ladder, state.workspaces)).toEqual([
      { kind: 'task', id: 264 },
      { kind: 'session', id: 's-api' },
    ]);
  });

  test('the nav selects the most recent of the window’s place and its pane, and keeps it among 7', () => {
    const task264: Place = { kind: 'task', id: 264 };
    const shell: Place = { kind: 'pane', id: 'p-264-shell' };
    const current = currentPlaces(ladder, '/s/oodi/w/task-264', state.allSessions);
    expect(navPlaces([task264, shell], current).selected).toEqual(task264);
    // The window's active pane, focused since.
    const focused: Place = { kind: 'pane', id: 'p-264' };
    expect(navPlaces([focused, task264], current).selected).toEqual(focused);
    // Never recorded: listed first.
    const fillers: Place[] = Array.from({ length: 10 }, (_, i) => ({ kind: 'epic', id: 100 + i }));
    const listed = navPlaces(fillers, current);
    expect(listed.places).toHaveLength(RECENT_SHOWN);
    expect(listed.places[0]).toEqual(task264);
    // Listed past the 7th: kept, last.
    const late = navPlaces([...fillers, task264], current);
    expect(late.places).toHaveLength(RECENT_SHOWN);
    expect(late.places[RECENT_SHOWN - 1]).toEqual(task264);
    expect(navPlaces(fillers, []).selected).toBeNull();
  });
});

describe('rows', () => {
  test('a mono kind label and title per kind; sessions, windows, and panes in mono', () => {
    const rows = recentRows(
      [
        { kind: 'epic', id: 38 },
        { kind: 'task', id: 264 },
        { kind: 'workspace', id: 280 },
        { kind: 'session', id: 's-api' },
        { kind: 'window', id: 'w-dev' },
        { kind: 'pane', id: 'p-dev1' },
        { kind: 'pane', id: 'p-264' },
      ],
      ladder,
      data,
    );
    expect(rows.map((r) => [r.label, r.title, r.mono])).toEqual([
      ['E38', 'Revamp UI navigation', false],
      ['T264', 'Unified navigation frame', false],
      ['W280', 'epic-38-planner', false],
      [null, 'acme-api', true],
      [':dev', 'acme-api', true],
      [':dev.1', 'acme-api · claude', true],
      [':task-264.0', 'oodi · claude', true],
    ]);
    // Names end with the state, if any.
    expect(rows[1].name).toMatch(/^T264 Unified navigation frame, \S/);
    expect(rows[4].name).toBe(':dev acme-api');
    expect(rows[6].state?.shape).toBe('working');
    // A pane's route is its window's.
    expect(rows[5].route).toBe('/s/acme-api/w/dev');
  });
});
