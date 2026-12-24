import { recentPlaces, recentRows, type RecentItem } from './src/lib/recent';
import { windowCrumbs } from './src/lib/location';
import { describe, expect, test } from 'bun:test';
import { createLadder, type LadderState } from './src/lib/ladder';
import {
  childScope,
  fuzzyMatch,
  goToList,
  parentScope,
  parseQuery,
  placeOfPath,
  rank,
  RESULT_LIMIT,
  type GoToData,
  type GoToEntry,
  type GoToScope,
} from './src/lib/goTo';
import type { EpicView, Layout, SessionSnapshot, TaskView, Workspace } from './src/generated/protocol';

const epic = (id: number, title: string) => ({ id, title, state: 'open', closed_at: null }) as unknown as EpicView;

const task = (id: number, title: string, epicId: number | null, phase = 'running', attention: string | null = null) =>
  ({
    id,
    title,
    epic: epicId,
    workspace: null,
    phase,
    attention,
    readiness: null,
    steps: [],
    check_rounds: [],
    created_at: id,
  }) as unknown as TaskView;

const workspace = (id: number, title: string, owner: Workspace['owner'], window: string | null, branch: string) =>
  ({
    id,
    title,
    owner,
    session_id: 's-oodi',
    window_id: window,
    phase: 'active',
    created_at: id,
    branch,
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

const win = (id: string, name: string, panes: object[]) => ({
  id,
  name,
  panes,
  active_pane: 0,
  layout: (panes as { id: string }[]).map((p) => leaf(p.id)).reduceRight((right, left) => vsplit(left, right)),
});

const session = (id: string, name: string, windows: ReturnType<typeof win>[], owner: unknown = null) =>
  ({ id, name, windows, active_window: 0, owner }) as unknown as SessionSnapshot;

const state: LadderState = {
  epics: [epic(38, 'Revamp UI navigation'), epic(31, 'Keyboard everywhere')],
  tasks: [
    task(264, 'Unified navigation frame', 38),
    task(266, 'Go to: switch across levels', 38, 'running', 'plan_review'),
    task(212, 'Keyboard nav in Epics', 31, 'done'),
    task(270, 'Loose task', null, 'draft'),
  ],
  workspaces: [
    workspace(280, 'epic-38-planner', { epic: 38 }, 'w-planner', 'epic-38'),
    workspace(281, 'Unified navigation frame', { task: 264 }, 'w-264', 'task-264'),
    workspace(290, 'Try parser', null, null, 'try-parser'),
  ],
  allSessions: [
    session('s-oodi', 'oodi', [
      win('w-planner', 'epic-38-planner', [pane('p-plan', 'claude', 'working', 'claude')]),
      win('w-264', 'task-264', [pane('p-264', 'claude', 'working', 'claude'), pane('p-264-shell', 'zsh')]),
      win('w-scratch', 'scratch', [pane('p-scratch', 'zsh')]),
    ]),
    session('s-sandbox', 'sandbox', [
      win('w-nav', 'nav-demo', [
        {
          ...pane('p-nav0', 'zsh'),
          owner: 'u-bob',
          git: {
            repo_id: '/src/demo/.git',
            repo_name: 'demo',
            worktree_root: '/src/demo-feat',
            branch: 'feat-x',
            main_worktree: false,
          },
        },
        pane('p-nav1', 'codex', 'blocked', 'codex'),
      ]),
    ]),
    session('s-docs', 'epic-38', [win('w-docs', 'docs', [pane('p-docs')])], { type: 'epic', id: 38 }),
  ],
  agentPanes: new Set(['p-plan', 'p-264', 'p-nav1']),
};

const ladder = createLadder(state);
const data: GoToData = { ...state, sessions: state.allSessions, memberNames: new Map([['u-bob', 'Bob']]) };
const list = (query: string, scope: GoToScope = null, recent: RecentItem[] = []) =>
  goToList(ladder, data, recent, scope, query);
const ids = (query: string, scope: GoToScope = null) => list(query, scope).results.map((r) => r.entry.id);

describe('query', () => {
  test('a letter and a space narrow to one kind', () => {
    expect(parseQuery('t nav')).toEqual({ kind: 'task', text: 'nav' });
    expect(parseQuery('s ')).toEqual({ kind: 'session', text: '' });
    expect(parseQuery('tnav')).toEqual({ kind: null, text: 'tnav' });
    expect(parseQuery('x nav')).toEqual({ kind: null, text: 'x nav' });
  });

  test('fuzzy matches score substrings and word starts first', () => {
    expect(fuzzyMatch('nav', 'Revamp UI navigation')?.hits).toEqual([10, 11, 12]);
    expect(fuzzyMatch('ufr', 'Unified navigation frame')?.hits).toEqual([0, 19, 20]);
    expect(fuzzyMatch('zz', 'navigation')).toBeNull();
    // Smart case: an uppercase letter matches case.
    expect(fuzzyMatch('Nav', 'navigation')).toBeNull();
    const word = fuzzyMatch('nf', 'Unified navigation frame')!;
    const inner = fuzzyMatch('nf', 'conifer')!;
    expect(word.score).toBeGreaterThan(inner.score);
  });
});

test('positions are code points of the text, whatever folding does', () => {
  // `İ` lowercases to two code points; matching neither overruns nor shifts.
  expect(fuzzyMatch('a', 'İstanbul agenda')?.hits).toEqual([9]);
  expect(fuzzyMatch('ia', 'İstanbul agenda')?.hits).toEqual([0, 9]);
  expect(fuzzyMatch('ag', 'İstanbul agenda')?.hits).toEqual([9, 10]);
  // After an astral character, as `Highlighted` counts them.
  expect(fuzzyMatch('nav', 'Fix 🔎navigation')?.hits).toEqual([5, 6, 7]);
  const unicode = createLadder({ ...state, tasks: [task(300, 'İstanbul agenda', null)] });
  const found = goToList(unicode, { ...data, tasks: [task(300, 'İstanbul agenda', null)] }, [], null, 't a');
  expect(found.results.map((r) => [r.entry.id, r.titleHits])).toEqual([['task:300', [9]]]);
});

test('a level lists every place, past the search limit', () => {
  const many = Array.from({ length: 60 }, (_, i) =>
    session(`s-${i}`, `ses${i}`, [win(`w-${i}`, `win${i}`, [pane(`p-${i}`)])]),
  );
  const big: LadderState = { ...state, allSessions: many };
  const bigLadder = createLadder(big);
  const bigData = { ...data, sessions: many };
  expect(goToList(bigLadder, bigData, [], null, 's ').results).toHaveLength(120);
  // Up from ses59's window: every session, ses59 among them.
  const up = parentScope(bigLadder, { kind: 'window', id: 'w-59' })!;
  expect(up.select).toEqual({ kind: 'session', id: 's-59' });
  expect(parentScope(bigLadder, up.select)).toEqual(up);
  const level = goToList(bigLadder, bigData, [], up.scope, '').results.map((r) => r.entry.id);
  expect(level).toHaveLength(60);
  expect(level).toContain('session:s-59');
  // A search stays capped.
  expect(goToList(bigLadder, bigData, [], null, 'ses').results.length).toBe(RESULT_LIMIT);
});

describe('results', () => {
  test('one query searches every kind, with paths up the ladder and states', () => {
    const { results, context, heading } = list('nav');
    expect(context).toBe('all kinds');
    expect(heading).toBeNull();
    const byId = new Map(results.map((r) => [r.entry.id, r]));
    expect([...byId.keys()]).toEqual(
      expect.arrayContaining(['epic:38', 'task:264', 'task:212', 'window:w-nav', 'pane:p-nav1']),
    );
    const t264 = byId.get('task:264')!;
    expect([t264.entry.kindLabel, t264.entry.title, t264.entry.path]).toEqual([
      'T264',
      'Unified navigation frame',
      'E38',
    ]);
    expect(t264.titleHits).toEqual([8, 9, 10]);
    expect(t264.entry.state).toEqual({ shape: 'working', label: 'Running' });
    expect(byId.get('epic:38')!.entry.path).toBe('epic · 2 tasks · 2 open');
    // Needs you is amber; an epic with a task that needs you is too.
    expect(byId.get('epic:38')!.entry.state?.shape).toBe('attention');
    expect(byId.get('task:212')!.entry.state).toEqual({ shape: 'done', label: 'Finished' });
    const window = byId.get('window:w-nav')!.entry;
    // Its branch and, in team mode, its panes' owners.
    expect([window.kindLabel, window.title, window.path]).toEqual([
      ':nav-demo',
      'sandbox:nav-demo',
      '2 panes · feat-x · Bob',
    ]);
    // A branch, repo, or worktree folder finds it.
    expect(ids('s feat-x')).toEqual(['window:w-nav']);
    expect(ids('s demo-feat')).toEqual(['window:w-nav']);
    expect(list('p zsh').results.find((r) => r.entry.id === 'pane:p-nav0')?.entry.path).toBe('zsh · feat-x · Bob');
    const agent = byId.get('pane:p-nav1')!.entry;
    expect([agent.kindLabel, agent.title, agent.path]).toEqual([':nav-demo.1', 'sandbox:nav-demo.1', 'Codex · codex']);
    expect(agent.state).toEqual({ shape: 'attention', label: 'Blocked' });
    // Plain shells aren't searched without `p `.
    expect(byId.has('pane:p-nav0')).toBe(false);
  });

  test("a workspace's window is the workspace, under its task", () => {
    const { results } = list('w task-264');
    expect(results.map((r) => r.entry.id)).toEqual(['workspace:281']);
    expect([results[0].entry.title, results[0].entry.path]).toEqual(['Unified navigation frame', 'E38 › T264 · oodi:task-264 · task-264']);
    // Not a plain window too.
    expect(ids('s task-264')).toEqual([]);
    expect(ids('p task-264')).toEqual(['pane:p-264', 'pane:p-264-shell']);
    expect(list('p task-264').results[0].entry.path).toBe('E38 › T264 › W281 · Claude Code · claude');
  });

  test('workspace labels follow renames, live windows and windowless fallbacks', () => {
    const place = { kind: 'workspace', id: 281 } as const;
    for (const [title, window_id, expected] of [
      ['Changed title', 'w-264', 'Changed title'],
      ['', 'w-264', 'oodi:task-264'],
      ['Changed title', null, 'Changed title'],
      [' ', null, 'task-264'],
    ] as const) {
      const workspaces = [{ ...state.workspaces[1], title, window_id }];
      const tree = createLadder({ ...state, workspaces });
      const snapshot = { ...data, workspaces };
      const recent = recentRows([place], tree, snapshot)[0];
      expect(recent.name).toBe(`W281 ${expected}`);
      expect(recent.route).toBe(window_id ? '/s/oodi/w/task-264' : '/workspaces/281');
      for (const query of ['', 'w W281', `w ${expected}`, ...(window_id ? ['w oodi:task-264'] : [])]) {
        const { results } = goToList(tree, snapshot, [place], null, query);
        expect(results.map(({ entry }) => [entry.id, entry.title, entry.step.route])).toEqual([
          ['workspace:281', expected, recent.route],
        ]);
      }
    }
  });

  test('pane titles omit exact parents and keep distinct shell and directory names', () => {
    const sessions = [session('s', 'demo', [win('w', 'ui.2', [
      pane('a', 'demo'), pane('b', 'ui.2'), pane('c', 'Demo'),
      { ...pane('d'), cwd: '/src/client' }, { ...pane('e'), cwd: '/src/demo' },
    ])])];
    const tree = createLadder({ ...state, allSessions: sessions });
    const snapshot = { ...data, sessions };
    const places = tree.children({ kind: 'window', id: 'w' }).map((s) => s.place);
    const titles = ['', '', 'Demo', 'client', ''];
    expect(places.map(({ id }) => windowCrumbs(tree, String(id)).at(-1)?.title)).toEqual(titles);
    const { results } = goToList(tree, snapshot, [], null, 'p demo:ui.2');
    expect(results.map(({ entry }) => entry.path)).toEqual(titles);
    expect(results[1].entry.kindLabel).toBe(':ui.2.1');
  });

  test('window endings ignore repeated pane numbers and keep code point matches', () => {
    const prefix = 'storybook.📚-long-common-';
    const sessions = [session('s', 'alpha', ['dashboard', 'reports'].map((ending) =>
      win(ending, prefix + ending, [pane(ending + '0'), pane(ending + '1')]),
    ))];
    const tree = createLadder({ ...state, allSessions: sessions });
    const query = (text: string) => goToList(tree, { ...data, sessions }, [], null, text).results;
    for (const text of ['p ', 'p .1', 's ']) {
      const rows = query(text).filter(({ entry }) => entry.step.place.kind !== 'session');
      expect(rows.map((row) => row.sharedPrefix)).toEqual(Array(text === 'p ' ? 4 : 2).fill('alpha:' + prefix));
    }
    const [match] = query('p dashboard.1');
    expect(match.sharedPrefix).toBeUndefined();
    expect(match.labelHits.map((i) => [...match.entry.kindLabel!][i]).join('')).toBe('dashboard.1');
  });

  test('a window that prefixes another still keeps its ending beside a third window', () => {
    const prefix = 'storybook.v2-long-common-';
    const endings = ['dashboard', 'dashboard-preview', 'dashboard-staging', 'reports'];
    const sessions = [session('s', 'alpha', endings.map((end) => win(end, prefix + end, [pane(end)])))];
    const tree = createLadder({ ...state, allSessions: sessions });
    const snapshot = { ...data, sessions };
    const places = endings.map((id) => ({ kind: 'window' as const, id }));
    const recent = recentRows(places, tree, snapshot);
    const { results } = goToList(tree, snapshot, places, null, '');
    const expected = ['dashboard', 'preview', 'staging', 'reports'];
    expect(recent.map((row) => row.title.slice(row.sharedPrefix?.length))).toEqual(expected);
    expect(results.map((row) => row.entry.title.slice(row.sharedPrefix?.length))).toEqual(expected);
  });

  test('Recent keeps the group when similar windows repeat the same endings', () => {
    const prefix = 'customer-onboarding-preview-';
    const endings = ['api-logs', 'api-tests', 'web-logs', 'web-tests'];
    const sessions = [
      session('s', 'store', endings.map((end) => win(end, prefix + end, [pane(end)]))),
      session('t', 'other', ['logs', 'tests'].map((end) => win(end, prefix + end, [pane(end)]))),
    ];
    const tree = createLadder({ ...state, allSessions: sessions });
    const snapshot = { ...data, sessions };
    const expected = [...endings, 'logs', 'tests'];
    const places = expected.map((id) => ({ kind: 'window' as const, id }));
    const rows = recentRows(places, tree, snapshot);
    const { results } = goToList(tree, snapshot, places, null, '');
    expect(rows.map((row) => row.title.slice(row.sharedPrefix?.length))).toEqual(expected);
    expect(results.map((row) => row.entry.title.slice(row.sharedPrefix?.length))).toEqual(expected);
  });

  test('a prefix alone lists its kind, named at the input’s end', () => {
    const tasks = list('t ');
    expect(tasks.context).toBe('tasks');
    expect(tasks.heading).toBe('Tasks');
    // As on the Tasks page: needs you, running, drafts, finished.
    expect(tasks.results.map((r) => r.entry.id)).toEqual(['task:266', 'task:264', 'task:270', 'task:212']);
    expect(ids('s ')).toEqual(['session:s-oodi', 'window:w-scratch', 'session:s-sandbox', 'window:w-nav', 'session:s-docs', 'window:w-docs']);
    const sandbox = list('s sandbox').results.find((r) => r.entry.id === 'session:s-sandbox')!.entry;
    expect([sandbox.kindLabel, sandbox.title, sandbox.path]).toEqual([null, 'sandbox', 'session · 1 window']);
    expect(list('s epic-38').results[0].entry.path).toBe('session · 1 window · system');
    expect(ids('e ')).toEqual(['epic:38', 'epic:31']);
    expect(ids('w ')).toEqual(['workspace:290', 'workspace:281', 'workspace:280']);
  });

  test('an empty query lists Recent', () => {
    const recent = list('', null, recentPlaces([
      { kind: 'session', id: 's-sandbox' },
      { kind: 'pane', id: 'p-nav0' },
      { kind: 'window', id: 'w-nav' },
      { kind: 'task', id: 212 },
      { kind: 'task', id: 999 },
      { kind: 'epic', id: 38 },
    ], ladder, state.workspaces));
    expect(recent.heading).toBe('Recent');
    expect(recent.results.map((r) => r.entry.id)).toEqual(['window:w-nav', 'task:212', 'epic:38']);
    expect(recent.results[0].entry).toMatchObject({ title: 'sandbox:nav-demo', kindLabel: null });
    expect(list('').results).toEqual([]);
  });
});

test('a match on shown text ranks above one on a branch or repo', () => {
  const entry = (id: string, title: string, extra: string[]) =>
    ({ id, title, kindLabel: null, extra, step: { place: { kind: 'window', id } } }) as unknown as GoToEntry;
  const ranked = rank([entry('a', 'flaky-tests:codex', ['acme-api']), entry('b', 'orders-api', [])], 'api');
  expect(ranked.map((r) => r.entry.id)).toEqual(['b', 'a']);
  // Nothing to highlight in a hidden match.
  expect(ranked[1].titleHits).toEqual([]);
});

describe('levels', () => {
  test('Tab lists children, filtered by the query', () => {
    expect(childScope(ladder, { kind: 'pane', id: 'p-264' })).toBeNull();
    const scope = childScope(ladder, { kind: 'epic', id: 38 })!;
    const epicChildren = list('', scope);
    expect(epicChildren.heading).toBe('E38 Revamp UI navigation');
    expect(epicChildren.context).toBe('in E38');
    expect(epicChildren.results.map((r) => r.entry.id)).toEqual(['task:264', 'task:266', 'workspace:280']);
    expect(ids('unif', scope)).toEqual(['task:264']);
    expect(list('t ', scope).context).toBe('tasks in E38');
    const oodi = list('', childScope(ladder, { kind: 'session', id: 's-oodi' }));
    expect([oodi.heading, oodi.context]).toEqual(['oodi', 'in oodi']);
    expect(oodi.results.map((r) => r.entry.id)).toEqual(['window:w-scratch']);
    const scratch = list('', childScope(ladder, { kind: 'window', id: 'w-scratch' }));
    expect([scratch.heading, scratch.context]).toEqual(['oodi:scratch', 'in oodi:scratch']);
    const ws = list('', childScope(ladder, { kind: 'workspace', id: 281 }));
    expect([ws.heading, ws.context]).toEqual(['W281 Unified navigation frame', 'in W281']);
    expect(ws.results.map((r) => r.entry.id)).toEqual(['pane:p-264', 'pane:p-264-shell']);
  });

  test('the Sessions level follows session-sort and outlives its original session', () => {
    const scope = parentScope(ladder, { kind: 'session', id: 's-oodi' })!.scope;
    const [oodi, sandbox, docs] = state.allSessions;
    const sorted = goToList(ladder, { ...data, sessions: [sandbox, oodi, docs] }, [], scope, '');
    expect(sorted.results.map((r) => r.entry.id)).toEqual(['session:s-sandbox', 'session:s-oodi', 'session:s-docs']);
    const sessions = [sandbox, docs];
    const after = goToList(createLadder({ ...state, allSessions: sessions }), { ...data, sessions }, [], scope, '');
    expect(after.results.map((r) => r.entry.id)).toEqual(['session:s-sandbox', 'session:s-docs']);
  });

  test("Shift+Tab goes to the parent's level, with the parent selected", () => {
    expect(parentScope(ladder, { kind: 'pane', id: 'p-264' })).toEqual({
      scope: { children: { kind: 'task', id: 264 } },
      select: { kind: 'workspace', id: 281 },
    });
    expect(parentScope(ladder, { kind: 'task', id: 264 })).toEqual({
      scope: { top: { kind: 'epic', id: 38 } },
      select: { kind: 'epic', id: 38 },
    });
    // A first step goes to its kind's first steps.
    const top = parentScope(ladder, { kind: 'epic', id: 38 })!;
    expect(top).toEqual({ scope: { top: { kind: 'epic', id: 38 } }, select: { kind: 'epic', id: 38 } });
    const epics = list('', top.scope);
    expect(epics.heading).toBe('Epics');
    expect(epics.context).toBe('in Epics');
    expect(epics.results.map((r) => r.entry.id)).toEqual(['epic:38', 'epic:31']);
    expect(parentScope(ladder, { kind: 'window', id: 'w-scratch' })).toEqual({
      scope: { top: { kind: 'session', id: 's-oodi' } },
      select: { kind: 'session', id: 's-oodi' },
    });
    const sandbox = { kind: 'session', id: 's-sandbox' } as const;
    const sessions = parentScope(ladder, sandbox)!;
    expect(sessions).toEqual({ scope: { top: sandbox }, select: sandbox });
    const level = list('', sessions.scope);
    expect(level.heading).toBe('Sessions');
    expect(level.results.map((r) => r.entry.id)).toEqual(['session:s-oodi', 'session:s-sandbox', 'session:s-docs']);
    expect(parentScope(ladder, { kind: 'session', id: 'gone' })).toBeNull();
  });
});

test('the URL names the place to select on opening', () => {
  const sessions = state.allSessions;
  expect(placeOfPath('/tasks/264', sessions)).toEqual({ kind: 'task', id: 264 });
  expect(placeOfPath('/epics/38', sessions)).toEqual({ kind: 'epic', id: 38 });
  expect(placeOfPath('/s/oodi/w/task-264', sessions)).toEqual({ kind: 'window', id: 'w-264' });
  expect(placeOfPath('/s/sandbox', sessions)).toEqual({ kind: 'window', id: 'w-nav' });
  expect(placeOfPath('/s/gone', sessions)).toBeNull();
  expect(placeOfPath('/usage', sessions)).toBeNull();
  expect(placeOfPath('/sessions/oodi', sessions)).toBeNull();
  expect(placeOfPath('/sessions/gone', sessions)).toBeNull();
  expect(placeOfPath('/agents/tasks/264', sessions)).toBeNull();
});
