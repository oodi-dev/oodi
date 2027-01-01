import { describe, expect, test } from 'bun:test';
import { KeyboardMeter } from './src/ui/keyboard';
import { Trail, type TrailHistory } from './src/lib/trail';
import {
  findPath,
  findWords,
  phoneRoute,
  isPhonePlace,
  placeAbove,
  placeName,
  placesAbove,
  windowPlace,
  workspacePane,
  workspacePlace,
  paneParts,
  terminalPath,
} from './src/lib/phonePlaces';
import { createLadder, type LadderState } from './src/lib/ladder';
import { phoneGoTo } from './src/lib/phoneGoTo';
import { findPlaces } from './src/lib/phoneFind';

describe('the keyboard', () => {
  const portrait = { width: 390, page: 800, visible: 800, field: false };

  test('covers the page on iOS and shrinks it on Android', () => {
    for (const page of [800, 500]) {
      const meter = new KeyboardMeter();
      expect(meter.measure(portrait)).toBe(false);
      expect(meter.measure({ ...portrait, field: true })).toBe(false);
      expect(meter.measure({ ...portrait, page, visible: 500, field: true })).toBe(true);
      expect(meter.measure({ ...portrait, field: true })).toBe(false);
    }
  });

  test("isn't a browser's own bars, or a smaller window without a field", () => {
    const meter = new KeyboardMeter();
    meter.measure(portrait);
    expect(meter.measure({ ...portrait, page: 720, visible: 720, field: true })).toBe(false);
    expect(meter.measure({ ...portrait, page: 400, visible: 400 })).toBe(false);
  });

  test('stays open through a turn', () => {
    const meter = new KeyboardMeter();
    meter.measure(portrait);
    meter.measure({ ...portrait, page: 500, visible: 500, field: true });
    const wide = { width: 800, page: 190, visible: 190, field: true };
    expect(meter.measure(wide)).toBe(true);
    expect(meter.measure({ ...wide, page: 390, visible: 390 })).toBe(false);
  });

  test("isn't the square that a turning phone is for a moment", () => {
    const meter = new KeyboardMeter();
    meter.measure({ ...portrait, field: true });
    expect(meter.measure({ width: 800, page: 800, visible: 800, field: true })).toBe(false);
    const wide = { width: 800, page: 390, visible: 390, field: true };
    expect(meter.measure(wide)).toBe(false);
    meter.settle(wide);
    meter.measure(wide);
    expect(meter.measure({ ...wide, visible: 190 })).toBe(true);
  });

  test('goes on its side, though the focus stays and the phone is a square for a moment', () => {
    for (const settles of [false, true]) {
      const meter = new KeyboardMeter();
      const see = (width: number, height: number) => {
        const now = { width, page: height, visible: height, field: true };
        const open = meter.measure(now);
        return settles ? meter.settle(now) : open;
      };
      meter.measure({ width: 390, page: 844, visible: 844, field: false });
      expect(see(390, 500)).toBe(true);
      see(844, 844);
      expect(see(844, 190)).toBe(true);
      expect(see(844, 390)).toBe(false);
      expect(see(844, 190)).toBe(true);
      see(390, 390);
      expect(see(390, 500)).toBe(true);
      expect(see(390, 844)).toBe(false);
    }
  });

  test('goes upright, where the height was never seen and a browser has more bars', () => {
    const meter = new KeyboardMeter();
    const see = (width: number, height: number, field = true) =>
      meter.measure({ width, page: height, visible: height, field });
    see(844, 340, false);
    expect(see(844, 150)).toBe(true);
    expect(see(390, 374)).toBe(true);
    expect(see(390, 664)).toBe(false);
    meter.settle({ width: 390, page: 664, visible: 664, field: true });
    expect(see(390, 374)).toBe(true);
  });

  test('is known right after a turn', () => {
    for (const from of [portrait, { width: 568, page: 320, visible: 320, field: false }]) {
      const meter = new KeyboardMeter();
      meter.measure(from);
      const now = { width: 320, page: 568, visible: 568 };
      meter.measure({ ...now, field: false });
      expect(meter.measure({ ...now, field: true })).toBe(false);
      expect(meter.measure({ width: 320, page: 288, visible: 288, field: true })).toBe(true);
      expect(meter.settle({ width: 320, page: 288, visible: 288, field: true })).toBe(true);
      expect(meter.measure({ ...now, field: true })).toBe(false);
    }
  });

  test('is measured from the new height once a split screen has settled', () => {
    const meter = new KeyboardMeter();
    meter.measure(portrait);
    const split = { ...portrait, page: 400, visible: 400 };
    meter.measure(split);
    meter.settle(split);
    expect(meter.measure({ ...split, field: true })).toBe(false);
    expect(meter.measure({ ...split, visible: 250, field: true })).toBe(true);
  });
});

/** A browser's history, as the router and `Trail` use it. */
class FakeHistory implements TrailHistory {
  entries: { state: unknown; url: string }[];
  index = 0;
  constructor(url: string) {
    // The router gives the entry a tab opens with no key, and calls it `default`.
    this.entries = [{ state: { idx: 0 }, url }];
  }
  get state() {
    return this.entries[this.index].state;
  }
  replaceState(state: unknown, _: string, url: string) {
    this.entries[this.index] = { state, url };
  }
  pushState(state: unknown, _: string, url: string) {
    this.entries.length = ++this.index;
    this.entries.push({ state, url });
  }
  push(url: string) {
    this.pushState({ usr: null, key: url, idx: this.index + 1 }, '', url);
  }
}

const memory = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
};

describe('the trail', () => {
  test('knows where Back goes, also after a reload', () => {
    const history = new FakeHistory('/');
    const storage = memory();
    const trail = new Trail(storage, history);
    trail.record('/', false);
    expect(trail.previous()).toBeNull();
    history.push('/epics/44');
    trail.record('/epics/44', true);
    history.push('/tasks/464');
    trail.record('/tasks/464', true);
    expect(trail.stepsBackTo((path) => path === '/')).toBe(2);
    expect(trail.stepsBackTo((path) => path === '/find')).toBe(0);
    expect(trail.previous()?.path).toBe('/epics/44');
    expect(new Trail(storage, history).previous()?.path).toBe('/epics/44');
    history.index = 0;
    trail.record('/', false);
    history.push('/more');
    trail.record('/more', true);
    expect(trail.previous()?.path).toBe('/');
    history.push('/usage');
    // Not yet noted.
    expect(trail.previous()?.path).toBe('/more');
  });

  test("keeps each window's pane, also after a reload", () => {
    const history = new FakeHistory('/s/a/w/b');
    const storage = memory();
    const trail = new Trail(storage, history);
    trail.record('/s/a/w/b', false);
    trail.pane = 'chat';
    history.push('/s/a/w/b?terminal');
    trail.record('/s/a/w/b?terminal', true);
    expect(trail.pane).toBeUndefined();
    trail.pane = 'shell';
    expect(trail.previous()).toEqual({ path: '/s/a/w/b', pane: 'chat' });
    history.index = 0;
    const again = new Trail(storage, history);
    again.record('/s/a/w/b', false);
    expect(again.pane).toBe('chat');
    // Another window in its place.
    again.record('/s/a/w/c', false);
    expect(again.pane).toBeUndefined();
  });

  test('puts the levels above a deep link under it, once, keeping its entry', () => {
    const history = new FakeHistory('/tasks/464');
    const trail = new Trail(memory(), history);
    trail.record('/tasks/464', false);
    trail.seed(['/', '/epics/44'], '/tasks/464');
    expect(history.entries.map(({ url }) => url)).toEqual(['/', '/epics/44', '/tasks/464']);
    expect(history.entries.map(({ state }) => (state as { idx: number }).idx)).toEqual([0, 1, 2]);
    expect((history.state as { key: string }).key).toBe('default');
    expect(trail.previous()?.path).toBe('/epics/44');
    trail.seed(['/'], '/tasks/464');
    expect(history.entries).toHaveLength(3);
  });

  test("keeps a deep link's pane as the levels come under it", () => {
    const history = new FakeHistory('/s/a/w/b');
    const storage = memory();
    const trail = new Trail(storage, history);
    trail.record('/s/a/w/b', false);
    trail.pane = 'chat';
    trail.seed(['/', '/tasks/464'], '/s/a/w/b');
    expect(trail.pane).toBe('chat');
    expect(trail.previous()).toEqual({ path: '/tasks/464' });
    expect(new Trail(storage, history).pane).toBe('chat');
  });

  test('survives a storage it cannot read', () => {
    const history = new FakeHistory('/');
    history.push('/more');
    const broken = {
      getItem: () => '{',
      setItem: () => {
        throw new Error('full');
      },
    };
    const trail = new Trail(broken, history);
    trail.record('/more', true);
    expect(trail.previous()).toBeNull();
  });
});

const pane = (id: string, chat = false) => ({
  id,
  title: null,
  cwd: null,
  chat: chat ? {} : null,
  agent_status: { state: null, agent: null },
});
const win = (id: string, name: string, ...panes: ReturnType<typeof pane>[]) => ({
  id,
  name,
  panes,
  active_pane: 0,
  zoomed_pane: null,
  layout: { type: 'leaf', pane_id: panes[0].id },
});
const state = {
  epics: [{ id: 44, title: 'Design system', state: 'open', closed_at: null }],
  tasks: [
    {
      id: 464,
      title: 'Phone frame',
      epic: 44,
      workspace: 1,
      phase: 'running',
      attention: null,
      readiness: null,
      steps: [],
      check_rounds: [],
    },
    {
      id: 7,
      title: 'Loose',
      epic: null,
      workspace: null,
      phase: 'draft',
      attention: null,
      readiness: null,
      steps: [],
      check_rounds: [],
    },
  ],
  workspaces: [
    {
      id: 1,
      title: 'Phone frame',
      owner: { task: 464 },
      session_id: 's',
      window_id: 'w-task',
      phase: 'active',
      created_at: 1,
    },
    {
      id: 9,
      title: 'Try WebGPU',
      owner: null,
      session_id: 's',
      window_id: 'w-try',
      shell_pane: 'p3',
      phase: 'active',
      created_at: 2,
    },
  ],
  allSessions: [
    {
      id: 's',
      name: 'oodi',
      owner: null,
      active_window: 0,
      windows: [win('w-task', 'task-464', pane('p1', true)), win('w-try', 'ws-9', pane('p3'))],
    },
    { id: 'h', name: 'home lab', owner: null, active_window: 0, windows: [win('w-main', 'main', pane('p2'))] },
  ],
  agentPanes: new Set<string>(),
} as unknown as LadderState;

describe('Go to on a phone', () => {
  const epic = { kind: 'epic', id: 44 } as const;
  const task = { kind: 'task', id: 464 } as const;
  const workspace = { kind: 'workspace', id: 9 } as const;

  test('a workspace visited on a computer counts as its task on the phone', () => {
    const recent = [{ kind: 'workspace', id: 1 } as const, workspace, task];
    expect(phoneGoTo('/tasks/464', '', state, recent).recent).toEqual([workspace]);
    expect(phoneGoTo('/epics/44', '', state, recent).recent).toEqual([task, workspace]);
    const other = { ...state, tasks: [...state.tasks, { ...state.tasks[0], id: 465, workspace: null }] };
    expect(phoneGoTo('/tasks/465', '', other, recent).recent).toEqual([workspace]);
  });

  test('an agent and its task share unfinished neighbors, with no repeats in Recent', () => {
    const tasks = [
      state.tasks[0],
      ...(['done', 'merged', 'canceled', 'draft', 'running', 'blocked', 'ready', 'draft'] as const)
        .map((phase, index) => ({ ...state.tasks[0], id: index + 1, phase })),
    ];
    const other = { ...state, tasks };
    const recent = [epic, task, { kind: 'window', id: 'w-task' } as const, { kind: 'task', id: 5 } as const, workspace];
    for (const [pathname, search] of [['/s/oodi/w/task-464', ''], ['/tasks/464', '?report'], ['/tasks/464', '?changes']]) {
      const sheet = phoneGoTo(pathname, search, other, recent);
      expect(sheet.above).toEqual([epic, task]);
      expect(sheet.beside.map(({ id }) => id)).toEqual([7, 5, 8, 6]);
      expect(sheet.recent).toEqual([workspace]);
    }
    expect(phoneGoTo('/tasks/464', '', other, []).above).toEqual([epic]);
    expect(phoneGoTo('/tasks/7', '', state, []).beside).toEqual([]);
  });

  test('needs you and running come before the closest drafts, even late in a long epic', () => {
    const tasks = [
      ...[1, 2, 3, 4, 5, 16, 32, 33].map((id) => ({ ...state.tasks[0], id, phase: 'draft' as const })),
      { ...state.tasks[0], id: 34 },
      { ...state.tasks[0], id: 35, phase: 'ready' as const, readiness: 'mergeable' as const },
    ];
    const sheet = phoneGoTo('/tasks/16', '', { ...state, tasks }, []);
    expect(sheet.beside.map(({ id }) => id)).toEqual([35, 34, 5, 32]);
  });

  test('docs, workspaces and windows link to their own pages', () => {
    expect(phoneGoTo('/epics/44', '?doc=notes', state, [])).toMatchObject({ above: [epic], docs: true });
    expect(phoneGoTo('/epics/44', '?docs', state, []).above).toEqual([epic]);
    expect(phoneGoTo('/s/oodi/w/ws-9', '', state, [workspace])).toMatchObject({ above: [workspace], recent: [] });
    expect(phoneGoTo('/workspaces/9', '', state, [workspace])).toMatchObject({ above: [], recent: [] });
    const home = state.allSessions[1];
    const windows = [...home.windows, { ...home.windows[0], id: 'logs', name: 'logs' }];
    const other = { ...state, allSessions: [{ ...home, windows }] };
    const sheet = phoneGoTo('/s/home%20lab/w/main', '', other, [{ kind: 'window', id: 'logs' }]);
    expect(sheet).toMatchObject({ title: 'Also in home lab', beside: [{ kind: 'window', id: 'logs' }], recent: [] });
  });
});

describe("a phone's places", () => {
  test('go up from the terminal to the overview', () => {
    const window = '/s/oodi/w/task-464';
    expect(placesAbove(terminalPath(window), state)).toEqual(['/', '/epics/44', '/tasks/464', window]);
    expect(placesAbove('/s/home%20lab/w/main', state)).toEqual(['/']);
    expect(placesAbove('/tasks/7', state)).toEqual(['/']);
    expect(placesAbove('/tasks/999', state)).toEqual(['/']);
    expect(placesAbove('/s/gone/w/main', state)).toEqual(['/']);
    expect(placesAbove('/workspaces/9', state)).toEqual(['/']);
    expect(placesAbove('/s/oodi/w/ws-9', state)).toEqual(['/', '/workspaces/9']);
    expect(placesAbove('/usage', state)).toEqual(['/', '/more']);
    expect(placesAbove('/find?words=test', state)).toEqual([]);
    expect(placesAbove('/live', state)).toEqual([]);
    expect(placesAbove('/terminals', state)).toEqual([]);
    expect(placeAbove('/', state)).toBeNull();
  });

  test('have names for Back', () => {
    const window = '/s/oodi/w/task-464';
    expect(placeName('/', '/more', state)).toBe('Now');
    expect(placeName('/live', window, state)).toBe('Agents');
    expect(placeName('/terminals', window, state)).toBe('Terminals');
    expect(placeName('/more', '/usage', state)).toBe('More');
    expect(placeName('/epics/44', '/tasks/464', state)).toBe('E44');
    expect(placeName('/tasks/464', window, state)).toBe('T464');
    expect(placeName(window, terminalPath(window), state)).toBe('Chat');
    expect(placeName(window, '/usage', state)).toBe('task-464');
    expect(placeName(findPath('frame'), '/tasks/464', state)).toBe('Find');
    expect(placeName('/s/home%20lab/w/main', '/usage', state)).toBe('main');
  });

  test('say what a window belongs to, or that it belongs to nothing', () => {
    const [work, lab] = state.allSessions;
    expect(windowPlace(work, work.windows[0], state)).toMatchObject({
      id: 'T464',
      context: 'in E44 Design system',
      title: 'Phone frame',
    });
    expect(windowPlace(lab, lab.windows[0], state)).toEqual({
      context: 'Not part of a task',
      title: 'Session home lab, window main',
      state: { shape: 'done', label: 'Shell' },
    });
    expect(paneParts(lab, lab.windows[0])).toEqual(['home lab', 'main', 'pane 0']);
    expect(workspacePlace(9, state)).toEqual({
      id: 'W9',
      context: 'Workspace, not part of a task',
      title: 'Try WebGPU',
      state: { shape: 'done', label: 'Shell' },
    });
    expect(workspacePlace(99, state)).toEqual({ id: 'W99', title: 'No such workspace' });
    const workspace = { ...state.workspaces[1], agent: { pane_id: 'p1' } } as (typeof state.workspaces)[0];
    const pane = (item: typeof workspace) => workspacePane(item, state.allSessions)?.id;
    expect(pane(workspace)).toBe('p1');
    expect(pane({ ...workspace, agent: { ...workspace.agent!, pane_id: 'closed' } })).toBe('p3');
    expect(pane({ ...workspace, agent: null, shell_pane: 'closed' })).toBeUndefined();
  });

  test('Work lists are roots shared with the wide pages', () => {
    for (const list of ['/tasks', '/epics', '/workspaces']) {
      expect(phoneRoute(list, '')).toBeNull();
      expect(phoneRoute(list, '?filter=')).toBeNull();
      expect(phoneRoute(list + '/', '')).toBe(list);
      expect(isPhonePlace(list)).toBeFalse();
      expect(placesAbove(list, state)).toEqual([]);
      expect(placeName(list, list + '/1', state)).toBe('Work');
    }
  });

  test('keep links to Needs you and filtered lists', () => {
    expect(phoneRoute('/needs-you', '')).toBe('/');
    // Not on phones.
    expect(phoneRoute('/resources', '')).toBe('/');
    expect(phoneRoute('/recent-windows', '')).toBe('/');
    expect(phoneRoute('/needs-you', '?filter=E44')).toBe('/epics/44');
    expect(phoneRoute('/tasks', '?filter=two+words')).toBe(findPath('two words'));
    expect(phoneRoute('/find/', '?words=alpha')).toBe('/find?words=alpha');
    expect(phoneRoute('/more/', '')).toBe('/more');
    // Else it would be another site's.
    expect(phoneRoute('//example.com/', '')).toBe('/example.com');
    expect(phoneRoute('/tasks/', '?filter=E44')).toBe('/epics/44');
    expect(phoneRoute('/tasks/464/', '?report')).toBe('/tasks/464?report');
    expect(findWords(new URL(findPath('two words'), 'http://oodi').search)).toBe('two words');
    expect(phoneRoute('/needs-you/464', '?report')).toBe('/tasks/464?report');
    for (const stays of ['/', '/find', '/tasks/464', '/epics/44', '/workspaces/9', '/usage', '/live', '/s/oodi/w/ws-9'])
      expect(phoneRoute(stays, '')).toBeNull();
  });
});

describe('Find', () => {
  const find = (words: string) =>
    findPlaces(createLadder(state), { ...state, sessions: state.allSessions, memberNames: new Map() }, words).map(
      ({ place }) => `${place.kind} ${place.id}`,
    );

  test('finds by number, title, or name', () => {
    expect(find('464')[0]).toBe('task 464');
    expect(find('#464')[0]).toBe('task 464');
    expect(find('t7')[0]).toBe('task 7');
    expect(find('e44')[0]).toBe('epic 44');
    expect(find('design sys')).toEqual(['epic 44']);
    expect(find('webgpu')).toEqual(['workspace 9']);
    expect(find('home lab')).toEqual(['window w-main']);
    expect(find(' ')).toEqual([]);
    expect(find('zzz')).toEqual([]);
  });

  test('finds an exact number among any number of better titles', () => {
    const [task] = state.tasks;
    const tasks = [
      ...Array.from({ length: 64 }, (_, i) => ({ ...task, id: 100 + i, title: '5 further task' })),
      { ...task, id: 5, title: 'anything' },
    ];
    const many = { ...state, tasks };
    const found = findPlaces(createLadder(many), { ...many, sessions: many.allSessions, memberNames: new Map() }, '5');
    expect(found[0].place).toEqual({ kind: 'task', id: 5 });
    expect(found.filter(({ place }) => place.kind === 'task').length).toBe(65);
  });

  test("leaves out a task's window and workspace, whose page has them", () => {
    expect(find('phone frame')).toEqual(['task 464']);
  });

  test('linked filters keep matches by workspace number, branch, and words across task fields', () => {
    const data = {
      ...state,
      tasks: [{ ...state.tasks[0], repo: '/src/oodi-staging' }],
      workspaces: [
        { ...state.workspaces[0], branch: 'better-labels', base: 'staging' },
        { ...state.workspaces[1], phase: 'cleaned_up' as const },
      ],
    };
    const linked = (words: string) =>
      findPlaces(createLadder(data), { ...data, sessions: data.allSessions, memberNames: new Map() }, words, { linked: true }).map(
        ({ label }) => label,
      );
    expect(linked('W1')[0]).toBe('W1');
    expect(linked('webgpu')).toEqual(['W9']);
    expect(linked('oodi labels')).toEqual(['T464']);
    expect(linked('phone frame')).toEqual(['T464']);
    expect(linked('DESIGN')).toEqual(['E44']);
    const byKind = (kind: 'workspace' | 'task', words = '') =>
      findPlaces(createLadder(data), { ...data, sessions: data.allSessions, memberNames: new Map() }, words, { linked: true, kind }).map(({ label }) => label);
    expect(byKind('workspace')).toEqual(['W9', 'W1']);
    expect(byKind('workspace', 'W9')).toEqual(['W9']);
    expect(byKind('task', 'W9')).toEqual([]);
    expect(byKind('task', 'oodi labels')).toEqual(['T464']);
    expect(linked('staging')).toEqual(['T464']);
    expect(byKind('workspace', 'staging')).toEqual(['W1']);
  });
});
