import { describe, expect, test } from 'bun:test';
import { createLadder, type LadderState, type Place } from './src/lib/ladder';
import {
  currentPlace,
  type RecentItem,
  navPlaces,
  recentPlaces,
  recentRows,
  visitedPlace,
  withCurrent,
  RECENT_SHOWN,
} from './src/lib/recent';
import { placeOfPath, type GoToData } from './src/lib/goTo';
import type { EpicView, Layout, SessionSnapshot, TaskView, Workspace } from './src/generated/protocol';

const epic = (id: number, title: string) => ({ id, title, state: 'open', closed_at: null }) as unknown as EpicView;

const task = (id: number, title: string, epicId: number | null, attention: string | null = null) =>
  ({
    id,
    title,
    epic: epicId,
    workspace: null,
    phase: 'running',
    attention,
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
  tasks: [task(264, 'Unified navigation frame', 38), task(266, 'Go to', 38, 'plan_review')],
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
    session('s-api', 'acme-api', [
      win('w-dev', 'dev', [pane('p-dev0', 'zsh'), pane('p-dev1', 'claude')], 1),
      win('w-long', 'a-long-window', [pane('p-long0', 'zsh'), pane('p-long1', 'zsh')]),
    ]),
    session('s-esc', 'a b', [win('w-esc', 'x/y', [pane('p-esc', 'zsh')])]),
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
    expect(visitedPlace(ladder, { kind: 'pane', id: 'p-264-shell' })).toEqual({ kind: 'task', id: 264 });
    expect(visitedPlace(ladder, { kind: 'pane', id: 'p-plan' })).toEqual({ kind: 'workspace', id: 280 });
    expect(visitedPlace(ladder, { kind: 'pane', id: 'p-dev0' })).toEqual({ kind: 'window', id: 'w-dev' });
    expect(visitedPlace(ladder, { kind: 'session', id: 's-api' })).toBeNull();
    expect(visitedPlace(ladder, { kind: 'workspace', id: 281 })).toEqual({ kind: 'workspace', id: 281 });
    expect(visitedPlace(ladder, { kind: 'window', id: 'w-gone' })).toBeNull();
  });

  test('the current place follows the window or page, including a session’s active window', () => {
    const at = (path: string) => currentPlace(ladder, path, state.allSessions);
    expect(at('/tasks/264')).toEqual({ kind: 'task', id: 264 });
    expect(at('/s/oodi/w/task-264')).toEqual({ kind: 'task', id: 264 });
    expect(at('/s/acme-api')).toEqual({ kind: 'window', id: 'w-dev' });
    expect(at('/s/acme-api/w/dev')).toEqual({ kind: 'window', id: 'w-dev' });
    expect(at('/s/acme-api/w/gone')).toBeNull();
    expect(at('/usage')).toBeNull();
  });

  test('malformed escapes name nothing; escaped names resolve', () => {
    expect(placeOfPath('/s/acme-api/w/%', state.allSessions)).toBeNull();
    expect(placeOfPath('/s/%E0%A4%A/w/dev', state.allSessions)).toBeNull();
    expect(placeOfPath('/s/a%20b/w/x%2Fy', state.allSessions)).toEqual({ kind: 'window', id: 'w-esc' });
    expect(currentPlace(ladder, '/s/acme-api/w/%', state.allSessions)).toBeNull();
  });
});

describe('list', () => {
  test('drops gone and cleaned-up places and lists a window recorded before its task once', () => {
    const items: Place[] = [
      { kind: 'session', id: 's-api' },
      { kind: 'pane', id: 'p-dev1' },
      { kind: 'pane', id: 'p-264' },
      { kind: 'pane', id: 'p-plan' },
      { kind: 'window', id: 'w-dev' },
      { kind: 'pane', id: 'p-dev0' },
      { kind: 'workspace', id: 280 },
      { kind: 'task', id: 999 },
      { kind: 'window', id: 'w-264' },
      { kind: 'workspace', id: 282 },
      { kind: 'pane', id: 'p-gone' },
      { kind: 'task', id: 264 },
      { kind: 'session', id: 's-api' },
    ];
    expect(recentPlaces(items, ladder, state.workspaces)).toEqual([
      { kind: 'window', id: 'w-dev' },
      { kind: 'task', id: 264 },
      { kind: 'workspace', id: 280 },
    ]);
  });

  test('the nav keeps the current place selected among seven', () => {
    const task264: RecentItem = { kind: 'task', id: 264 };
    const current = currentPlace(ladder, '/s/oodi/w/task-264', state.allSessions);
    expect(navPlaces([task264], current)).toEqual({ places: [task264], selected: task264 });
    // Never recorded: listed first.
    const fillers: RecentItem[] = Array.from({ length: 10 }, (_, i) => ({ kind: 'epic', id: 100 + i }));
    const listed = navPlaces(fillers, current);
    expect(listed.places).toHaveLength(RECENT_SHOWN);
    expect(listed.places[0]).toEqual(task264);
    // Go to's list is the same, uncapped.
    const all = withCurrent(fillers, current);
    expect(all.places).toHaveLength(11);
    expect(all.places[0]).toEqual(task264);
    expect(all.selected).toEqual(task264);
    // Listed past the 7th: kept, last.
    const late = navPlaces([...fillers, task264], current);
    expect(late.places).toHaveLength(RECENT_SHOWN);
    expect(late.places[RECENT_SHOWN - 1]).toEqual(task264);
    expect(navPlaces(fillers, null).selected).toBeNull();
  });
});

describe('rows', () => {
  test('shared prefixes keep distinct window endings', () => {
    const sessions = [session('s', 'project', [
      win('w1', 'project.1-dashboard', [pane('p1')]),
      win('w2', 'project.1-reports', [pane('p2')]),
    ])];
    const ladder = createLadder({ ...state, allSessions: sessions });
    const places: RecentItem[] = [{ kind: 'window', id: 'w1' }, { kind: 'window', id: 'w2' }];
    const rows = recentRows(places, ladder, { ...data, sessions });
    expect(rows.map((row) => row.title)).toEqual(['project:project.1-dashboard', 'project:project.1-reports']);
    expect(rows.map((row) => row.sharedPrefix)).toEqual(Array(2).fill('project:project.1-'));
    expect(recentRows(places.slice(0, 1), ladder, { ...data, sessions })[0].sharedPrefix).toBeUndefined();
  });

  test('windows have one session:window label alongside numbered places', () => {
    const rows = recentRows(
      [
        { kind: 'epic', id: 38 },
        { kind: 'task', id: 264 },
        { kind: 'workspace', id: 280 },
        { kind: 'window', id: 'w-dev' },
      ],
      ladder,
      data,
    );
    expect(rows.map((r) => [r.label, r.title, r.mono])).toEqual([
      ['E38', 'Revamp UI navigation', false],
      ['T264', 'Unified navigation frame', false],
      ['W280', 'epic-38-planner', false],
      [null, 'acme-api:dev', true],
    ]);
    // Names end with the state, if any: amber's needs you included, though no dot shows it.
    expect(rows[0].name).toBe('E38 Revamp UI navigation, Needs you');
    expect(rows[1].name).toMatch(/^T264 Unified navigation frame, \S/);
    expect(rows[3].name).toBe('acme-api:dev');
    expect(rows[3].route).toBe('/s/acme-api/w/dev');
    expect(recentRows([{ kind: 'task', id: 266 }], ladder, data)[0].name).toBe('T266 Go to, Needs you');
  });
});
