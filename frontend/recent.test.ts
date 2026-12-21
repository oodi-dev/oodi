import { describe, expect, test } from 'bun:test';
import { createLadder, type LadderState, type Place } from './src/lib/ladder';
import {
  currentPlaces,
  navPlaces,
  openedSession,
  openedSessionShows,
  recentPlaces,
  recentRows,
  recentWindowName,
  visitedPlace,
  visitRecorder,
  withCurrent,
  RECENT_SHOWN,
  SETTLE_MS,
  type Shown,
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
    expect(visitedPlace(ladder, { kind: 'pane', id: 'p-264-shell' })).toEqual({ kind: 'pane', id: 'p-264-shell' });
    expect(visitedPlace(ladder, { kind: 'window', id: 'w-gone' })).toBeNull();
  });

  test('a URL is its page’s place, or its window’s with its active pane first and its session last', () => {
    expect(currentPlaces(ladder, '/tasks/264', state.allSessions)).toEqual({
      candidates: [{ kind: 'task', id: 264 }],
      here: { kind: 'task', id: 264 },
    });
    expect(currentPlaces(ladder, '/sessions/acme-api', state.allSessions).here).toEqual({ kind: 'session', id: 's-api' });
    // A task's window: the task, or its session if opened as such.
    expect(currentPlaces(ladder, '/s/oodi/w/task-264', state.allSessions).candidates).toEqual([
      { kind: 'pane', id: 'p-264' },
      { kind: 'task', id: 264 },
      { kind: 'session', id: 's-oodi' },
    ]);
    expect(currentPlaces(ladder, '/s/acme-api/w/dev', state.allSessions).candidates).toEqual([
      { kind: 'pane', id: 'p-dev1' },
      { kind: 'window', id: 'w-dev' },
      { kind: 'session', id: 's-api' },
    ]);
    expect(currentPlaces(ladder, '/usage', state.allSessions)).toEqual({ candidates: [], here: null });
  });

  test('malformed escapes name nothing; escaped names resolve', () => {
    expect(placeOfPath('/s/acme-api/w/%', state.allSessions)).toBeNull();
    expect(placeOfPath('/s/%E0%A4%A/w/dev', state.allSessions)).toBeNull();
    expect(placeOfPath('/s/a%20b/w/x%2Fy', state.allSessions)).toEqual({ kind: 'window', id: 'w-esc' });
    expect(currentPlaces(ladder, '/s/acme-api/w/%', state.allSessions).here).toBeNull();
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

  test('the nav selects the most recent of the window’s place, its pane, and its session, and keeps it among 7', () => {
    const task264: Place = { kind: 'task', id: 264 };
    const shell: Place = { kind: 'pane', id: 'p-264-shell' };
    const current = currentPlaces(ladder, '/s/oodi/w/task-264', state.allSessions);
    expect(navPlaces([task264, shell], current).selected).toEqual(task264);
    // The window's active pane, focused since.
    const focused: Place = { kind: 'pane', id: 'p-264' };
    expect(navPlaces([focused, task264], current).selected).toEqual(focused);
    // A session opened as such stands for its plain window, until the window is visited.
    const dev = currentPlaces(ladder, '/s/acme-api/w/dev', state.allSessions);
    const api: Place = { kind: 'session', id: 's-api' };
    const devWindow: Place = { kind: 'window', id: 'w-dev' };
    expect(navPlaces([api, devWindow], dev).selected).toEqual(api);
    expect(navPlaces([devWindow, api], dev).selected).toEqual(devWindow);
    // Never recorded: listed first.
    const fillers: Place[] = Array.from({ length: 10 }, (_, i) => ({ kind: 'epic', id: 100 + i }));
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
    expect(navPlaces(fillers, { candidates: [], here: null }).selected).toBeNull();
  });
});

describe('opened sessions', () => {
  test('only the window a session opened stands for it, once', () => {
    openedSession('s-api', 'w-dev');
    // Another window of it, picked directly, is itself.
    expect(openedSessionShows('w-long')).toBe(false);
    expect(openedSessionShows('w-dev')).toBe(false);
    openedSession('s-api', 'w-dev');
    expect(openedSessionShows('w-dev')).toBe(true);
    expect(openedSessionShows('w-dev')).toBe(false);
    openedSession('s-api', null);
    expect(openedSessionShows(null)).toBe(false);
  });
});

describe('recorder', () => {
  const setup = (exists = (_id: string) => true) => {
    let now = 0;
    const pending = new Map<number, { at: number; run: () => void }>();
    let next = 0;
    const recorded: Place[] = [];
    const recorder = visitRecorder((place) => recorded.push(place), exists, {
      set: (run, ms) => {
        pending.set(++next, { at: now + ms, run });
        return next;
      },
      clear: (id) => pending.delete(id as number),
    });
    const advance = (ms: number) => {
      now += ms;
      for (const [id, timer] of [...pending].sort((a, b) => a[1].at - b[1].at))
        if (timer.at <= now) {
          pending.delete(id);
          timer.run();
        }
    };
    return { recorder, recorded, advance };
  };
  const win = (id: string, pane: string, visible = true): Shown => ({
    visit: { kind: 'window', id },
    window: id,
    pane,
    visible,
  });

  test('a place counts once it has stayed; a pane once focused in the window shown', () => {
    const { recorder, recorded, advance } = setup();
    recorder.update(win('a', 'a0'));
    advance(SETTLE_MS - 1);
    // Passed through.
    recorder.update(win('b', 'b0'));
    advance(SETTLE_MS);
    expect(recorded).toEqual([{ kind: 'window', id: 'b' }]);
    recorder.update(win('b', 'b1'));
    advance(SETTLE_MS);
    expect(recorded[recorded.length - 1]).toEqual({ kind: 'pane', id: 'b1' });
    // Arriving on a window's last pane is the window alone.
    recorder.update(win('a', 'a1'));
    advance(SETTLE_MS);
    expect(recorded[recorded.length - 1]).toEqual({ kind: 'window', id: 'a' });
    expect(recorded).toHaveLength(3);
  });

  test('a pane its focus fell to, as the one it left closed, isn’t a visit', () => {
    const { recorder, recorded, advance } = setup((id) => id !== 'a1');
    recorder.update(win('a', 'a1'));
    advance(SETTLE_MS);
    recorder.update(win('a', 'a0'));
    advance(SETTLE_MS);
    expect(recorded).toEqual([{ kind: 'window', id: 'a' }]);
  });

  test('a hidden tab records nothing, cancels what’s pending, and records its place on return', () => {
    const { recorder, recorded, advance } = setup();
    recorder.update(win('a', 'a0'));
    advance(SETTLE_MS);
    // Hidden while a pane's focus is pending.
    recorder.update(win('a', 'a1'));
    recorder.update(win('a', 'a1', false));
    advance(SETTLE_MS);
    // Another client switches the window, and its pane, while hidden.
    recorder.update(win('b', 'b0', false));
    recorder.update(win('b', 'b1', false));
    advance(SETTLE_MS * 3);
    expect(recorded).toEqual([{ kind: 'window', id: 'a' }]);
    // Shown again: its place, not the pane focused while hidden.
    recorder.update(win('b', 'b1'));
    advance(SETTLE_MS);
    expect(recorded).toEqual([
      { kind: 'window', id: 'a' },
      { kind: 'window', id: 'b' },
    ]);
    recorder.dispose();
  });
});

describe('rows', () => {
  test('shared prefixes compare window names without pane numbers', () => {
    const sessions = [session('s', 'project', [
      win('w1', 'project.1-dashboard', [pane('p1')]),
      win('w2', 'project.1-reports', [pane('p2')]),
    ])];
    const ladder = createLadder({ ...state, allSessions: sessions });
    const places: Place[] = [{ kind: 'window', id: 'w1' }, { kind: 'pane', id: 'p1' }, { kind: 'pane', id: 'p2' }];
    const rows = recentRows(places, ladder, { ...data, sessions });
    expect(rows.map(recentWindowName)).toEqual([':project.1-dashboard', ':project.1-dashboard', ':project.1-reports']);
    expect(rows.map((row) => row.sharedPrefix)).toEqual(Array(3).fill(':project.1-'));
    expect(recentRows(places.slice(0, 2), ladder, { ...data, sessions }).every((row) => !row.sharedPrefix)).toBe(true);
  });

  test('window and pane names lead their session context', () => {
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
      [null, ':dev', true],
      [null, ':dev.1', true],
      [null, ':task-264.0', true],
    ]);
    // Names end with the state, if any: amber's needs you included, though no dot shows it.
    expect(rows[0].name).toBe('E38 Revamp UI navigation, Needs you');
    expect(rows[1].name).toMatch(/^T264 Unified navigation frame, \S/);
    expect(rows[3].name).toBe('acme-api session');
    expect(rows.slice(4).map((row) => row.context)).toEqual(['acme-api', 'acme-api · claude', 'oodi · claude']);
    expect(rows[4].name).toBe(':dev acme-api');
    expect(rows[6].state?.shape).toBe('working');
    expect(recentRows([{ kind: 'task', id: 266 }], ladder, data)[0].name).toBe('T266 Go to, Needs you');
    // A pane's route is its window's.
    expect(rows[5].route).toBe('/s/acme-api/w/dev');
  });
});
