import { expect, test } from 'bun:test';
import type { EpicView, SessionSnapshot, TaskView as Task } from './src/generated/protocol';
import { canStart, workProgress, epicProgressCounts, phoneOverview, progressLine, sinceLabel } from './src/lib/phoneOverview';
import { windowTitle } from './src/lib/phonePlaces';
import { repositories } from './src/lib/phoneWork';
import { delivered } from './src/lib/tasks';

const epic = { id: 2, state: 'open' } as EpicView;
const closed = { id: 1, state: 'closed' } as EpicView;
const request: Task['request'] = { profile: null, repo: null, fallback_repo: null, base: null, permissions: null };
const defaults: Partial<Task> = { request, steps: [], dependencies: [], epic: 2, detail_version: 'initial', report_step: null };
const task = (id: number, phase: Task['phase'], fields: object = {}) =>
  ({ ...defaults, id, phase, ...fields }) as Task;
const ids = (tasks: Task[]) => tasks.map((t) => t.id);

test('questions take precedence over decisions and each pane belongs to at most one row', () => {
  const sessions = [
    {
      windows: [
        {
          layout: { type: 'leaf', pane_id: 'c' },
          panes: ['a', 'b', 'c', 'd'].map((id) => ({ id, agent_status: { state: 'blocked' } })),
        },
      ],
    },
  ] as SessionSnapshot[];
  const tasks = [
    task(1, 'ready', { readiness: 'mergeable' }),
    task(4, 'running', { steps: [{ pane_id: 'a' }], implementer_pane: 'b' }),
    task(3, 'ready', { readiness: 'merge_failed' }),
    task(5, 'ready', { readiness: 'checks_running' }),
    task(2, 'ready', {
      readiness: 'report',
      outcome: { type: 'report' },
      report_step: 0, steps: [{ kind: 'implement', report_id: 'a' }],
    }),
    task(6, 'ready', { readiness: 'merging' }),
    task(7, 'draft'),
    task(8, 'setup', { epic: null }),
    task(9, 'ready', { readiness: 'mergeable', implementer_pane: 'd', epic: null }),
  ];
  const result = phoneOverview(tasks, sessions, [epic], { at: 5 });
  expect(ids(result.needs.tasks)).toEqual([3, 4, 9, 1, 2]);
  expect(ids([...result.needs.requesting])).toEqual([4, 9]);
  expect(result.needs.agents.map((a) => a.pane.id)).toEqual(['c']);
  expect(result.needs.count).toBe(6);
  expect(ids(result.running)).toEqual([8, 6, 5]);
  const counts = epicProgressCounts(tasks.filter(t => t.epic === 2), sessions);
  expect(counts).toEqual({ total: 7, finished: 0, needs: 4, running: 2 });
  const progress = workProgress([epic], tasks, sessions, []).get(2)!;
  expect(progress).toEqual(counts);
  expect(progressLine(progress)).toBe('0 of 7 finished · 2 running · 4 need you · 1 remaining');
});

test('delivery is news once, even through cleanup, late pushes and a closed epic', () => {
  const tasks = [
    task(1, 'done', { pr: { status: 'merged' }, finished_at: 10 }),
    task(2, 'done', { accepted: true, finished_at: 20 }),
    task(3, 'merged', { merge_requested_at: 17, merge_duration: 2 }),
    task(4, 'canceled', { finished_at: 30, epic: null }),
    task(5, 'done', { finished_at: 40, epic: null }),
    task(6, 'merged', { epic: 1 }),
  ];
  const first = phoneOverview(tasks, [], [epic, closed], { at: 15 });
  expect(ids(first.news)).toEqual([6, 2, 3]);
  expect(first.finished).toEqual([1, 2, 3, 6]);
  const next = phoneOverview(
    [
      ...tasks.slice(0, 5),
      task(6, 'done', { epic: 1, pr: { status: 'merged' }, finished_at: 40 }),
      task(7, 'done', { accepted: true, finished_at: 30, epic: null }),
    ],
    [],
    [epic, closed],
    { at: 30, finished: new Set(first.finished) },
  );
  expect(ids(next.news)).toEqual([7]);
});

test('draft starts require open epics, a present profile and satisfied dependencies', () => {
  const after = (id: number, upstream: number) =>
    task(id, 'draft', { dependencies: [{ task: upstream, on_cancel: 'cancel' }] });
  const tasks = [
    task(1, 'done', { accepted: true, finished_at: 10 }),
    task(2, 'draft', { epic: 1 }),
    task(3, 'draft', { request: { ...request, profile: 'missing' } }),
    task(4, 'blocked', { epic: null }),
    task(5, 'draft', { epic: null }),
    after(6, 1),
    after(7, 2),
    after(8, 90),
    task(9, 'draft', { request: null }),
  ];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const epics = new Map([epic, closed].map((e) => [e.id, e]));
  expect(ids(tasks.filter((t) => canStart(t, byId, epics, [])))).toEqual([5, 6]);
});

test('since uses local time and names the day across midnight', () => {
  const at = new Date(2026, 6, 3, 13, 10).getTime() / 1000;
  expect(sinceLabel(at, at + 10)).toBe('13:10');
  expect(sinceLabel(at, at + 86400)).toBe('Jul 3 at 13:10');
});

test('epic progress excludes cancellations and discarded reports', () => {
  const tasks = [
    task(1, 'done', { accepted: true, finished_at: 1 }),
    task(2, 'done', { outcome: { type: 'report' } }),
    task(3, 'canceled'),
    task(4, 'ready', { readiness: 'merged', pr: { status: 'merged' } }),
  ];
  const result = phoneOverview(tasks, [], [epic], { at: 2 });
  expect(epicProgressCounts(tasks, [])).toEqual({ total: 2, finished: 2, running: 0, needs: 0 });
  expect(epicProgressCounts(tasks.slice(1, 3), [])).toEqual({ total: 0, finished: 0, running: 0, needs: 0 });
  expect(delivered(tasks[3])).toBeFalse();
  expect(ids(result.news)).toEqual([4]);
  expect(progressLine(workProgress([epic], tasks, [], []).get(2)!)).toBe('All 2 finished');
});

test('a blocked planner changes the words without adding a task to the bar', () => {
  const pane = { id: 'plan', owner: 'member', agent_status: { state: 'blocked' } };
  const sessions = [
    { name: 'dev', windows: [{ name: 'build', layout: { type: 'leaf', pane_id: pane.id }, panes: [pane] }] },
  ] as SessionSnapshot[];
  const result = phoneOverview(
    [task(1, 'draft')],
    sessions,
    [{ ...epic, planner_pane: pane.id }],
    { at: 5 },
    [],
    new Map([['member', 'Ada']]),
  );
  expect(result.needs.count).toBe(1);
  const [agent] = result.agents;
  expect(agent.context).toBe('Ada');
  expect(windowTitle(agent.session, agent.window, agent.index)).toBe('Session dev, window build');
  const counts = workProgress([{ ...epic, planner_pane: pane.id }], [task(1, 'draft')], sessions, []).get(2)!;
  expect(counts).toMatchObject({ total: 1, needs: 0, running: 0 });
  expect(progressLine(counts)).toBe('0 of 1 finished · 1 remaining · planner needs you');
});

test('a merge counts once even when cleanup needs the user', () => {
  const stuck = task(1, 'merged', {
    merge_requested_at: 9,
    merge_duration: 1,
    pr: { status: 'merged' },
    attention: { reason: 'error', since: 11 },
  });
  const result = phoneOverview([stuck], [], [epic], { at: 5 });
  expect(epicProgressCounts([stuck], [])).toEqual({ total: 1, finished: 1, running: 0, needs: 0 });
  expect(ids(result.needs.tasks)).toEqual([1]);
  expect(ids(result.news)).toEqual([1]);
  expect(result.finished).toEqual([1]);
  const counts = workProgress([epic], [stuck], [], []).get(2)!;
  expect(counts.finished + counts.running + counts.needs).toBe(counts.total);
  expect(progressLine(counts)).toBe('1 finished · 1 needs you after merging');
  const next = phoneOverview([{ ...stuck, phase: 'done', attention: null, finished_at: 15 }], [], [epic], {
    at: 12,
    finished: new Set(result.finished),
  });
  expect(next.news).toEqual([]);
});

test('repository choices combine worktrees, distinguish same-named roots and omit unassigned epics', () => {
  const main = { repo: '/repo', repo_root: '/repo', repo_name: 'repo' };
  const linked = { ...main, repo: '/repo-task-1' };
  const workspaces = [main, linked];
  expect(repositories(workspaces, workspaces, '').choices).toEqual([{ value: '/repo', label: 'repo' }]);
  const items = [
    { repo: '/one/app' },
    { repo: '/two/app' },
    { repo: '/one/app' },
    { repo: null },
    { repo: '/repo-task-1' },
    { repo: '/repo' },
    { repo: 'https://example.org/team/site.git' },
  ];
  const { choices, matches, repo } = repositories(items, workspaces, linked.repo);
  expect(choices).toEqual([
    { value: '/one/app', label: '/one/app' },
    { value: '/two/app', label: '/two/app' },
    { value: '/repo', label: 'repo' },
    { value: 'https://example.org/team/site.git', label: 'site' },
  ]);
  expect(repo).toBe('/repo');
  expect(items.filter(matches)).toEqual([{ repo: '/repo-task-1' }, { repo: '/repo' }]);
});
