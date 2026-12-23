import { describe, expect, test } from 'bun:test';
import { createLadder, ladderOf, type LadderState, type Place, type Step } from './src/lib/ladder';
import type { EpicView, Layout, SessionSnapshot, TaskView, Workspace } from './src/generated/protocol';

const epic = (id: number, title: string) => ({ id, title, state: 'open', closed_at: null }) as unknown as EpicView;

const task = (id: number, title: string, epicId: number | null, workspace: number | null, phase = 'running') =>
  ({
    id,
    title,
    epic: epicId,
    workspace,
    phase,
    attention: null,
    readiness: null,
    steps: [],
    check_rounds: [],
  }) as unknown as TaskView;

const workspace = (id: number, title: string, owner: Workspace['owner'], session: string, window: string | null) =>
  ({
    id,
    title,
    owner,
    session_id: session,
    window_id: window,
    phase: 'active',
    created_at: id,
  }) as unknown as Workspace;

const pane = (id: string, title: string | null = null, cwd: string | null = null) => ({ id, title, cwd });

const leaf = (pane_id: string): Layout => ({ type: 'leaf', pane_id });
const vsplit = (left: Layout, right: Layout): Layout => ({ type: 'v_split', id: 'split', ratio: 0.5, left, right });

/** Panes laid out left to right in storage order, unless `layout` says otherwise. */
const win = (id: string, name: string, panes: ReturnType<typeof pane>[], layout?: Layout) => ({
  id,
  name,
  panes,
  active_pane: 0,
  layout: layout ?? panes.map((p) => leaf(p.id)).reduceRight((right, left) => vsplit(left, right)),
});

const session = (id: string, name: string, windows: ReturnType<typeof win>[], active_window = 0) =>
  ({ id, name, windows, active_window, owner: null }) as unknown as SessionSnapshot;

// oodi: a repo session holding task, planner, and standalone workspace windows, a pane split into a task's
// window, and a window the user opened there.
const state: LadderState = {
  epics: [epic(38, 'Revamp UI navigation'), epic(36, 'Team server')],
  tasks: [
    task(264, 'Unified navigation frame', 38, 281),
    task(265, 'Location bar', 38, 282),
    task(259, 'Ask before shutting down VS Code', null, 283, 'done'),
    task(260, 'Loose task', null, null, 'draft'),
  ],
  workspaces: [
    workspace(280, 'epic-38-planner', { epic: 38 }, 's-oodi', 'w-planner'),
    workspace(281, 'Unified navigation frame', { task: 264 }, 's-oodi', 'w-264'),
    workspace(282, 'Location bar', { task: 265 }, 's-oodi', 'w-265'),
    { ...workspace(283, 'Ask before shutting down', { task: 259 }, 's-oodi', null), phase: 'cleaned_up' } as Workspace,
    workspace(290, 'Try parser', null, 's-oodi', 'w-parser'),
  ],
  allSessions: [
    session(
      's-oodi',
      'oodi',
      [
        win('w-planner', 'epic-38-planner', [pane('p-plan', 'claude')]),
        win('w-264', 'task-264', [pane('p-264', 'claude'), pane('p-264-split', null, '/repos/oodi-task-264/')]),
        win('w-265', 'task-265', [pane('p-265', 'codex')]),
        win('w-parser', 'try-parser', [pane('p-parser')]),
        win('w-scratch', 'scratch', [pane('p-scratch', 'zsh')]),
      ],
      1,
    ),
    session('s-api', 'acme-api', [
      win('w-dev', 'dev', [pane('p-dev0', 'zsh'), pane('p-dev1', 'claude')]),
      // A left split: stored last, laid out first.
      win('w-logs', 'logs', [pane('p-logs'), pane('p-left')], vsplit(leaf('p-left'), leaf('p-logs'))),
    ]),
  ],
  agentPanes: new Set(['p-264', 'p-dev1']),
};

const ladder = createLadder(state);
const labels = (steps: Step[]) => steps.map((s) => s.label);
const path = (place: Place) => labels(ladder.path(place));

describe('ladder paths', () => {
  test("a task's workspace and window are one step, under its epic", () => {
    expect(path({ kind: 'pane', id: 'p-264' })).toEqual(['E38', 'T264', 'W281', ':task-264.0']);
    const steps = ladder.path({ kind: 'window', id: 'w-264' });
    expect(steps.map((s) => [s.label, s.title])).toEqual([
      ['E38', 'Revamp UI navigation'],
      ['T264', 'Unified navigation frame'],
      ['W281', 'Unified navigation frame'],
    ]);
    expect(steps[2].place).toEqual({ kind: 'workspace', id: 281 });
    expect(steps[2].route).toBe('/s/oodi/w/task-264');
  });

  test('a path starts at its highest step', () => {
    expect(path({ kind: 'epic', id: 38 })).toEqual(['E38']);
    expect(path({ kind: 'task', id: 264 })).toEqual(['E38', 'T264']);
    expect(path({ kind: 'task', id: 259 })).toEqual(['T259']);
    expect(path({ kind: 'workspace', id: 283 })).toEqual(['T259', 'W283']);
    expect(path({ kind: 'pane', id: 'p-parser' })).toEqual(['W290', ':try-parser.0']);
    expect(path({ kind: 'session', id: 's-api' })).toEqual(['acme-api']);
    expect(path({ kind: 'pane', id: 'p-dev1' })).toEqual(['acme-api', ':dev', ':dev.1']);
  });

  test("an epic's planner workspace sits under the epic", () => {
    expect(path({ kind: 'pane', id: 'p-plan' })).toEqual(['E38', 'W280', ':epic-38-planner.0']);
  });

  test("a window opened in a repo session is plain, and a pane split into a task's window stays there", () => {
    expect(path({ kind: 'pane', id: 'p-scratch' })).toEqual(['oodi', ':scratch', ':scratch.0']);
    expect(path({ kind: 'pane', id: 'p-264-split' })).toEqual(['E38', 'T264', 'W281', ':task-264.1']);
  });

  test("a task or workspace whose owner is gone starts the path", () => {
    const orphans = createLadder({ ...state, epics: [], tasks: state.tasks.filter((t) => t.id !== 265) });
    expect(labels(orphans.path({ kind: 'task', id: 264 }))).toEqual(['T264']);
    expect(labels(orphans.path({ kind: 'pane', id: 'p-265' }))).toEqual(['W282', ':task-265.0']);
    expect(labels(orphans.path({ kind: 'pane', id: 'p-plan' }))).toEqual(['W280', ':epic-38-planner.0']);
  });

  test('a missing epic has no children; its tasks start their paths', () => {
    const noEpics = createLadder({ ...state, epics: [] });
    expect(noEpics.children({ kind: 'epic', id: 38 })).toEqual([]);
    expect(labels(noEpics.siblings({ kind: 'task', id: 264 }).steps)).toContain('T264');
    expect(noEpics.siblings({ kind: 'task', id: 264 }).all?.page).toBe('tasks');
  });

  test('children follow the workspace owner while slices arrive apart', () => {
    // Released: the workspace lost its owner before the task update dropped `workspace`.
    const released = createLadder({
      ...state,
      workspaces: state.workspaces.map((ws) => (ws.id === 281 ? { ...ws, owner: null } : ws)),
    });
    expect(labels(released.path({ kind: 'pane', id: 'p-264' }))).toEqual(['W281', ':task-264.0']);
    expect(released.children({ kind: 'task', id: 264 })).toEqual([]);
    expect(labels(released.siblings({ kind: 'workspace', id: 281 }).steps)).toEqual(['W290', 'W281']);
    // Adopted: the workspace names its task before the task names it.
    const adopted = createLadder({
      ...state,
      tasks: state.tasks.map((t) => (t.id === 264 ? { ...t, workspace: null } : t)),
    });
    expect(labels(adopted.path({ kind: 'window', id: 'w-264' }))).toEqual(['E38', 'T264', 'W281']);
    expect(labels(adopted.children({ kind: 'task', id: 264 }))).toEqual(['W281']);
  });

  test('a place that is gone has no path, siblings, or parent', () => {
    expect(ladder.path({ kind: 'pane', id: 'nope' })).toEqual([]);
    expect(ladder.siblings({ kind: 'task', id: 1 })).toEqual({ steps: [], all: null });
    expect(ladder.parent({ kind: 'epic', id: 1 })).toBeNull();
  });
});

describe('ladder labels', () => {
  test('monochrome tags and titles', () => {
    const pick = (place: Place) => {
      const s = ladder.step(place)!;
      return [s.label, s.title, s.mono];
    };
    expect(pick({ kind: 'epic', id: 38 })).toEqual(['E38', 'Revamp UI navigation', false]);
    expect(pick({ kind: 'task', id: 264 })).toEqual(['T264', 'Unified navigation frame', false]);
    expect(pick({ kind: 'workspace', id: 280 })).toEqual(['W280', 'epic-38-planner', false]);
    expect(pick({ kind: 'workspace', id: 283 })).toEqual(['W283', 'Ask before shutting down', false]);
    expect(pick({ kind: 'window', id: 'w-dev' })).toEqual([':dev', 'acme-api', true]);
    expect(pick({ kind: 'pane', id: 'p-dev1' })).toEqual([':dev.1', 'claude', true]);
    expect(pick({ kind: 'pane', id: 'p-264-split' })).toEqual([':task-264.1', 'oodi-task-264', true]);
    expect(pick({ kind: 'session', id: 's-api' })).toEqual(['acme-api', '', true]);
  });

  test('panes are numbered in layout order, not storage order', () => {
    expect(path({ kind: 'pane', id: 'p-left' })).toEqual(['acme-api', ':logs', ':logs.0']);
    expect(labels(ladder.siblings({ kind: 'pane', id: 'p-logs' }).steps)).toEqual([':logs.0', ':logs.1']);
    expect(ladder.siblings({ kind: 'pane', id: 'p-logs' }).steps.map((s) => s.place.id)).toEqual(['p-left', 'p-logs']);
  });

  test('tasks carry their state, panes whether an agent runs', () => {
    expect(ladder.step({ kind: 'task', id: 260 })!.state).toBe('draft');
    expect(ladder.step({ kind: 'pane', id: 'p-dev1' })!.agent).toBe(true);
    expect(ladder.step({ kind: 'pane', id: 'p-dev0' })!.agent).toBe(false);
  });
});

describe('ladder siblings', () => {
  test("a task under an epic lists the epic's tasks, then its planner workspace", () => {
    const { steps, all } = ladder.siblings({ kind: 'task', id: 265 });
    expect(steps.map((s) => [s.label, s.state ?? null])).toEqual([
      ['T264', 'running'],
      ['T265', 'running'],
      ['W280', null],
    ]);
    expect(all).toBeNull();
  });

  test('first steps list places of the same kind and standing, and their page', () => {
    expect(labels(ladder.siblings({ kind: 'epic', id: 38 }).steps)).toEqual(['E38', 'E36']);
    expect(ladder.siblings({ kind: 'epic', id: 38 }).all).toEqual({ page: 'epics', route: '/epics' });
    expect(labels(ladder.siblings({ kind: 'task', id: 259 }).steps)).toEqual(['T260', 'T259']);
    expect(labels(ladder.siblings({ kind: 'session', id: 's-api' }).steps)).toEqual(['oodi', 'acme-api']);
    expect(ladder.siblings({ kind: 'session', id: 's-api' }).all?.route).toBe('/sessions');
    expect(labels(ladder.siblings({ kind: 'workspace', id: 290 }).steps)).toEqual(['W290']);
  });

  test("tasks outside epics follow the Tasks page's groups", () => {
    const tasks = [
      task(1, 'Finished', null, null, 'done'),
      task(2, 'Running', null, null),
      task(3, 'Blocked', null, null, 'blocked'),
      task(4, 'Draft', null, null, 'draft'),
    ];
    const loose = createLadder({ ...state, tasks });
    expect(labels(loose.siblings({ kind: 'task', id: 4 }).steps)).toEqual(['T2', 'T3', 'T4', 'T1']);
  });

  test("a session's window siblings are its plain windows only", () => {
    expect(labels(ladder.siblings({ kind: 'window', id: 'w-scratch' }).steps)).toEqual([':scratch']);
    expect(labels(ladder.plainWindows('s-oodi'))).toEqual([':scratch']);
    expect(labels(ladder.children({ kind: 'session', id: 's-api' }))).toEqual([':dev', ':logs']);
  });

  test("a pane's siblings are its window's panes", () => {
    expect(labels(ladder.siblings({ kind: 'pane', id: 'p-264' }).steps)).toEqual([':task-264.0', ':task-264.1']);
    expect(labels(ladder.siblings({ kind: 'pane', id: 'p-dev0' }).steps)).toEqual([':dev.0', ':dev.1']);
  });

  test('the current step is in its menu, even a cleaned-up workspace', () => {
    expect(ladder.siblings({ kind: 'workspace', id: 283 })).toMatchObject({ all: null });
    expect(labels(ladder.siblings({ kind: 'workspace', id: 283 }).steps)).toEqual(['W283']);
    expect(ladder.children({ kind: 'task', id: 259 })).toEqual([]);
  });

  test("a task's children are its live workspace", () => {
    expect(labels(ladder.children({ kind: 'task', id: 264 }))).toEqual(['W281']);
    expect(ladder.children({ kind: 'task', id: 259 })).toEqual([]);
    expect(labels(ladder.children({ kind: 'epic', id: 38 }))).toEqual(['T264', 'T265', 'W280']);
  });
});

describe('ladder parents and routes', () => {
  test('up a level is the step above', () => {
    const parent = ladder.parent({ kind: 'pane', id: 'p-264' });
    expect(parent && 'step' in parent && parent.step.label).toBe('W281');
    const task = ladder.parent({ kind: 'window', id: 'w-264' });
    expect(task && 'step' in task && task.step.route).toBe('/tasks/264');
  });

  test("up from a first step is its kind's list page, with it selected", () => {
    expect(ladder.parent({ kind: 'epic', id: 38 })).toEqual({
      page: 'epics',
      selected: { kind: 'epic', id: 38 },
      route: '/epics/38',
    });
    expect(ladder.parent({ kind: 'task', id: 259 })).toMatchObject({ page: 'tasks', route: '/tasks/259' });
    expect(ladder.parent({ kind: 'workspace', id: 290 })).toMatchObject({
      page: 'workspaces',
      route: '/workspaces/290',
    });
    expect(ladder.parent({ kind: 'session', id: 's-api' })).toMatchObject({
      page: 'sessions',
      route: '/sessions/acme-api',
    });
  });

  test("routes: pages for epics and tasks, windows for the rest; a session's plain window", () => {
    expect(ladder.step({ kind: 'epic', id: 38 })!.route).toBe('/epics/38');
    expect(ladder.step({ kind: 'workspace', id: 283 })!.route).toBe('/workspaces/283');
    expect(ladder.step({ kind: 'pane', id: 'p-dev1' })!.route).toBe('/s/acme-api/w/dev');
    // oodi's active window is a task's, so its step opens its plain window.
    expect(ladder.step({ kind: 'session', id: 's-oodi' })!.route).toBe('/s/oodi/w/scratch');
  });

  test('ladderOf reuses the ladder while the slices are the same', () => {
    expect(ladderOf(state)).toBe(ladderOf({ ...state }));
    expect(ladderOf(state)).not.toBe(ladderOf({ ...state, tasks: [...state.tasks] }));
  });
});
