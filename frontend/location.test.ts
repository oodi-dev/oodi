import { describe, expect, test } from 'bun:test';
import { pageNavPath, rememberPageRoute } from './src/lib/views';
import { createLadder, type LadderState } from './src/lib/ladder';
import { fitAncestors, titleSavings, crumbMenu, locationCrumbs, parentRoute, upOf, FIRST_STEPS_SHOWN, type Crumb } from './src/lib/location';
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
  workspaces: [workspace(280, 'planner', { epic: 38 }, 'w-planner'), workspace(281, 'frame', { task: 264 }, 'w-264')],
  allSessions: [
    session('s-oodi', 'oodi', [
      win('w-planner', 'epic-38-planner', ['p-plan']),
      win('w-264', 'task-264', ['p-264', 'p-264b']),
      win('w-scratch', 'scratch', ['p-scratch']),
    ]),
    session('s-api', 'acme-api', [win('w-dev', 'dev', ['p-dev0', 'p-dev1']), win('w-logs', 'logs', ['p-logs'])]),
  ],
  agentPanes: new Set(['p-264']),
};
const ladder = createLadder(state);
const show = (crumbs: Crumb[]) =>
  crumbs.map((c) => (c.kind === 'page' ? `[${c.title}]` : c.tabs ? '[tabs]' : `${c.tag} ${c.title}`.trim()));

describe('location trails', () => {
  test("a task's window: epic, task, workspace, then the pane by its number", () => {
    expect(show(locationCrumbs(ladder, null, 'p-264'))).toEqual([
      'E38 Revamp UI navigation',
      'T264 Unified navigation frame',
      'W281 oodi:task-264',
      '.0 claude',
    ]);
  });

  test('a plain window: its session, its window tabs, then the pane', () => {
    expect(show(locationCrumbs(ladder, null, 'p-dev1'))).toEqual(['acme-api', '[tabs]', '.1']);
    // A window opened in a repo session is plain too.
    expect(show(locationCrumbs(ladder, null, 'p-scratch'))).toEqual(['oodi', '[tabs]', '.0']);
  });

  test('a page, then its item down its path', () => {
    expect(show(locationCrumbs(ladder, { page: 'live', taskId: null }, 'p-264'))).toEqual(['[Live agents]']);
    expect(show(locationCrumbs(ladder, { page: 'epics', taskId: null, epicId: 38 }, null))).toEqual([
      '[Epics]',
      'E38 Revamp UI navigation',
    ]);
    expect(show(locationCrumbs(ladder, { page: 'tasks', taskId: 264 }, null))).toEqual([
      '[Tasks]',
      'E38 Revamp UI navigation',
      'T264 Unified navigation frame',
    ]);
    expect(show(locationCrumbs(ladder, { page: 'sessions', taskId: null, sessionName: 'oodi' }, null))).toEqual([
      '[Sessions]',
    ]);
  });
});

describe('up a level', () => {
  test("in a window: the nearest step that isn't this window, else the first step's list page", () => {
    expect(parentRoute(ladder, null, 'p-264')).toBe('/tasks/264');
    expect(parentRoute(ladder, null, 'p-plan')).toBe('/epics/38');
    expect(parentRoute(ladder, null, 'p-dev1')).toBe('/sessions/acme-api');
    const crumbs = locationCrumbs(ladder, null, 'p-264');
    expect(upOf(ladder, crumbs, 1)).toEqual({ tag: 'E38', label: 'Open the epic', route: '/epics/38' });
    expect(upOf(ladder, crumbs, 0)).toEqual({ tag: '', label: 'All epics', route: '/epics/38' });
  });

  test('on a page: the crumb before; nothing above the page', () => {
    const route = { page: 'tasks' as const, taskId: 264 };
    expect(parentRoute(ladder, route, null)).toBe('/epics/38');
    const crumbs = locationCrumbs(ladder, route, null);
    expect(upOf(ladder, crumbs, 1)?.route).toBe('/tasks');
    expect(upOf(ladder, crumbs, 0)).toBeNull();
    expect(parentRoute(ladder, { page: 'usage', taskId: null }, null)).toBeNull();
  });
});

describe('step menus', () => {
  test("a task's siblings are its epic's tasks and planner, headed by the epic", () => {
    const crumbs = locationCrumbs(ladder, null, 'p-264');
    const menu = crumbMenu(ladder, crumbs, 1)!;
    expect(menu.title).toBe('E38');
    expect(show(menu.items)).toEqual(['T264 Unified navigation frame', 'T265 Location bar', 'W280 oodi:epic-38-planner']);
    expect(menu.all).toBeNull();
    expect(menu.up?.route).toBe('/epics/38');
  });

  test("a pane's siblings are its window's panes", () => {
    const menu = crumbMenu(ladder, locationCrumbs(ladder, null, 'p-264'), 3)!;
    expect(menu.title).toBe('W281 · panes');
    expect(show(menu.items)).toEqual(['.0 claude', '.1']);
    expect(menu.up?.route).toBe('/tasks/264');
  });

  test('a first step lists its kind, up being its page; on a page, its kind page is a separate entry', () => {
    const sessions = crumbMenu(ladder, locationCrumbs(ladder, null, 'p-dev1'), 0)!;
    expect(sessions.title).toBe('Sessions');
    expect(show(sessions.items)).toEqual(['oodi', 'acme-api']);
    expect(sessions.all).toBeNull();
    expect(sessions.up?.label).toBe('All sessions');
    const onTasks = crumbMenu(ladder, locationCrumbs(ladder, { page: 'tasks', taskId: 264 }, null), 1)!;
    expect(onTasks.all).toEqual({ label: 'All epics', route: '/epics' });
    expect(onTasks.up?.route).toBe('/tasks');
  });

  test('the page has no menu and links to the list even when the sidebar remembers a detail', () => {
    const route = { page: 'tasks' as const, taskId: 264 };
    rememberPageRoute('/tasks/264', route);
    expect(pageNavPath('tasks')).toBe('/tasks/264');
    const crumbs = locationCrumbs(ladder, route, null);
    expect(crumbs[0]).toMatchObject({ kind: 'page', route: '/tasks' });
    expect(crumbMenu(ladder, crumbs, 0)).toBeNull();
    expect(crumbMenu(ladder, locationCrumbs(ladder, { page: 'tasks', taskId: null }, null), 0)).toBeNull();
  });

  test('long first-step lists are capped, keeping the current one', () => {
    const many = createLadder({
      ...state,
      allSessions: Array.from({ length: 20 }, (_, i) => session(`s${i}`, `s${i}`, [win(`w${i}`, 'w', [`p${i}`])])),
    });
    const menu = crumbMenu(many, locationCrumbs(many, null, 'p19'), 0)!;
    expect(menu.items).toHaveLength(FIRST_STEPS_SHOWN);
    expect(menu.items.at(-1)?.key).toBe('session:s19');
  });
});

describe('location title fitting', () => {
  const titles = [
    { kind: 'epic', width: 224, gap: 6 },
    { kind: 'task', width: 224, gap: 6 },
    { kind: 'workspace', width: 120, gap: 6 },
  ];

  test('compact before losing the task or the only workspace title', () => {
    expect(titleSavings(titles)).toEqual({ withTitle: 516, tagsOnly: 586 });
    expect(titleSavings([{ ...titles[2], width: 40 }])).toEqual({ withTitle: 0, tagsOnly: 46 });
    expect(titleSavings([titles[1], { ...titles[2], width: 24 }])).toEqual({ withTitle: 190, tagsOnly: 260 });
    expect(titleSavings([])).toEqual({ withTitle: 0, tagsOnly: 0 });
  });

  test('short titles give the remaining space to longer ones', () => {
    expect(fitAncestors(titles, 148)).toEqual({ epic: 150, task: 150, workspace: 120 });
    expect(fitAncestors([{ ...titles[0], width: 24 }, titles[1]], 120)).toEqual({ epic: 24, task: 104 });
  });

  test('drop the epic first and recover each gap before dropping the task', () => {
    expect(fitAncestors(titles, 400)).toEqual({ epic: 0, task: 87, workspace: 87 });
    expect(fitAncestors(titles, 516)).toEqual({ epic: 0, task: 64, workspace: 0 });
    expect(fitAncestors(titles, 517)).toEqual({ epic: 0, task: 0, workspace: 0 });
  });
});
