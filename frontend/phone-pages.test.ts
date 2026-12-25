import { describe, expect, test } from 'bun:test';
import { stepReport, taskBar, taskFixes, taskSince } from './src/components/phone/taskPage';
import { confirmAcceptReport, confirmRetry, stepAbilities, taskAbilities } from './src/components/tasks/taskActions';
import type { AttentionReason, EpicView, SessionSnapshot, Step, TaskView as Task } from './src/generated/protocol';
import { lastWords } from './src/lib/chat/lastWords';
import type { ChatView, Row } from './src/lib/chat/model';
import type { LadderState } from './src/lib/ladder';
import { nextNeed } from './src/lib/phoneNext';
import { placeAbove, placeName, placesAbove, subpage, subpagePath } from './src/lib/phonePlaces';
import { plain } from './src/lib/plain';

const REPORT = { type: 'report', accept: 'manual' } as const;
const task = (id: number, more: object = {}) =>
  ({
    id,
    title: `Task ${id}`,
    phase: 'running',
    readiness: null,
    outcome: { type: 'pull_request', merge: 'manual' },
    dependencies: [],
    steps: [],
    stages: [],
    check_rounds: [],
    attention: null,
    pr: null,
    epic: null,
    accepted: false,
    merge_requested_at: null,
    implementer_pane: null,
    planner_pane: null,
    workspace: null,
    ...more,
  }) as unknown as Task;
const step = (more: object = {}) =>
  ({ kind: 'implement', stage: null, launched: true, started_at: 10, ended_at: null, report: null, pane_id: 'p', ...more }) as Step;
const done = (summary: string, ended_at = 20) =>
  step({ ended_at, report: { kind: 'done', summary, findings: null, by_user: false } });
const pr = (more: object = {}) => ({ forge: 'github', number: 7, status: 'open', failed: [], ...more });
const stopped = (reason: AttentionReason, more: object = {}) =>
  task(1, { attention: { reason, message: null, pane_id: null, since: 5 }, steps: [step()], ...more });
const abilities = (item: Task) => ({
  can: taskAbilities(item, null, false),
  step: stepAbilities(item, null, () => false, []),
});
const barOf = (item: Task, { asks = false, agent = true } = {}) =>
  taskBar(item, abilities(item).can, { asks, agent });

describe('the bar', () => {
  test('has the one action that fits the state', () => {
    const ready = { phase: 'ready', steps: [done('Done')] };
    const merge = task(1, { ...ready, readiness: 'mergeable', pr: pr() });
    expect(barOf(merge)).toBe('merge');
    expect(barOf(task(1, { ...ready, readiness: 'report', outcome: REPORT }))).toBe('accept');
    expect(barOf(task(1, { phase: 'draft' }))).toBe('start');
    expect(barOf(task(1))).toBe('message');
    // Merging before the checks pass is in the menu.
    expect(barOf(task(1, { ...ready, readiness: 'checks_running', pr: pr() }))).toBe('message');
    expect(barOf(merge, { asks: true })).toBeNull();
    expect(barOf(task(1), { agent: false })).toBeNull();
    expect(barOf(task(1, { phase: 'done' }))).toBeNull();
  });

  test("doesn't start a draft of a closed epic", () => {
    const draft = task(1, { phase: 'draft', epic: 3 });
    expect(taskBar(draft, taskAbilities(draft, null, true), { asks: false, agent: false })).toBeNull();
  });
});

describe('what a stop offers', () => {
  const fixes = (item: Task) => {
    const { can, step } = abilities(item);
    return taskFixes(item, can, step);
  };
  const ready = { phase: 'ready', steps: [done('Done')], readiness: 'checks_failed' };
  test('fits its reason', () => {
    expect(fixes(stopped('question'))).toEqual(['nudge', 'restart_step', 'mark_done']);
    expect(fixes(stopped('agent_exited'))).toEqual(['restart_step', 'mark_done']);
    expect(fixes(stopped('checks_failed', { ...ready, pr: pr({ checks: 'failure' }) }))).toEqual([
      'fix_checks',
      'pull_request',
    ]);
    expect(fixes(stopped('conflicts', { ...ready, pr: pr({ conflicts: true }) }))).toEqual([
      'resolve_conflicts',
      'pull_request',
    ]);
    expect(fixes(stopped('missing'))).toEqual(['retry']);
    expect(fixes(task(1, { ...ready, readiness: 'draft', pr: pr({ status: 'draft' }) }))).toEqual(['pull_request']);
  });

  test('says what retrying and accepting do', () => {
    expect(confirmRetry(stopped('pr_closed')).description).toContain('looks at the pull request again');
    const accepted = task(1, { phase: 'ready', readiness: 'report', outcome: REPORT, steps: [done('Done')] });
    const waits = task(2, { phase: 'blocked', dependencies: [{ task: 1, on_cancel: 'cancel' }] });
    expect(confirmAcceptReport(accepted, [accepted, waits]).description).toContain('T2 no longer waits for it.');
  });
});

describe('Next', () => {
  const pane = (id: string) => ({ id, agent_status: { state: 'blocked' } });
  const state = (tasks: Task[], panes: string[] = [], epics: object[] = []) =>
    ({
      tasks,
      epics: epics as EpicView[],
      workspaces: [],
      agentPanes: new Set(),
      allSessions: [
        { id: 's', name: 's', windows: panes.map((id) => ({ id: `w-${id}`, name: `window ${id}`, panes: [pane(id)] })) },
      ] as unknown as SessionSnapshot[],
    }) as LadderState;
  const ready = task(2, { phase: 'ready', readiness: 'mergeable', pr: pr() });

  test('follows the overview: questions, then decisions, then agents without a task', () => {
    const asks = task(5, { steps: [step({ pane_id: 'a' })] });
    const all = state([ready, asks, task(6)], ['a', 'plan', 'loose'], [{ id: 3, planner_pane: 'plan' }]);
    expect(nextNeed(all, '/tasks/2')).toEqual({ label: 'T5', path: '/tasks/5' });
    expect(nextNeed(all, '/tasks/5')).toEqual({ label: 'T2', path: '/tasks/2' });
    const agents = state([ready], ['plan', 'loose'], [{ id: 3, planner_pane: 'plan' }]);
    expect(nextNeed(agents, '/tasks/2')).toEqual({ label: 'E3', path: '/epics/3' });
    expect(nextNeed(state([], ['loose']), '/epics/3')).toEqual({ label: 'window loose', pane: 'loose' });
  });

  test('is nothing once only this one is left', () => {
    expect(nextNeed(state([ready]), '/tasks/2')).toBeNull();
  });
});

describe('what a page opens', () => {
  const state = { tasks: [task(12, { epic: 3 })], epics: [], workspaces: [], allSessions: [], agentPanes: new Set() };
  const ladder = state as unknown as LadderState;
  const doc = subpagePath('/epics/3', 'doc', 'phone/a & b.md');

  test('is a place of its own, below the page', () => {
    const { pathname, search } = new URL(doc, 'http://oodi');
    expect(subpage(pathname, search)).toEqual({ name: 'doc', value: 'phone/a & b.md' });
    expect(subpage('/tasks/12', '?report')).toEqual({ name: 'report', value: '' });
    // Only where they belong.
    expect(subpage('/epics/3', '?report')).toBeNull();
    expect(subpage('/tasks', '?report')).toBeNull();
    expect(placesAbove(doc, ladder)).toEqual(['/', '/epics/3', '/epics/3?docs']);
    expect(placesAbove('/tasks/12?report=2', ladder)).toEqual(['/', '/epics/3', '/tasks/12']);
    expect(placeAbove('/tasks/12?terminal', ladder)).toBe('/tasks/12');
  });

  test('has a name for Back', () => {
    expect(placeName(doc, '/epics/3', ladder)).toBe('a & b.md');
    expect(placeName('/tasks/12?changes', '/tasks/12', ladder)).toBe('Changes');
    expect(placeName('/tasks/12', '/tasks/12?changes', ladder)).toBe('T12');
  });
});

describe('what was said last', () => {
  const view = (...rows: object[]) => ({ rows: rows as Row[] }) as ChatView;
  const says = (text: string) => ({ kind: 'assistant', text });

  test("is the agent's last words, or what it does now", () => {
    expect(lastWords(view(says('Read it.\n\nThe **filter** loses `text`.\n')))).toBe('The filter loses text.');
    expect(lastWords(view(says('Hm.'), { kind: 'tool', status: 'running', title: 'cargo test' }))).toBe(
      'Now: cargo test',
    );
    expect(lastWords(view(says('Hm.'), { kind: 'tool', status: 'completed', title: 'ls' }))).toBe('Hm.');
    expect(lastWords(view(says('Hm.'), { kind: 'user', text: 'Go on' }))).toBe('You: Go on');
    const start = { kind: 'user', text: 'You are the implementer for oodi task T12: Do it' };
    expect(lastWords(view(says('Hm.'), start))).toBeNull();
    expect(lastWords(view())).toBeNull();
  });

  test('is plain text', () => {
    expect(plain('# Title')).toBe('Title');
    expect(plain('# Title\n\nWhat was found:\n\n| a | b |\n| --- | --- |')).toBe('What was found:');
    expect(plain('## Title\n\n- [one](a.md)\n- `__init__`\n\n```ts\nx\n```')).toBe('Title one __init__ x');
  });

  test("is a task's newest report, or a step's", () => {
    const item = task(1, { steps: [done('First'), done('Second'), step()] });
    expect(stepReport(item)?.report.summary).toBe('Second');
    expect(stepReport(item, 0)?.report.summary).toBe('First');
    expect(stepReport(item, 2)).toBeNull();
    expect(stepReport(item, 9)).toBeNull();
  });

  test('has its age by its state', () => {
    const running = task(1, { steps: [done('First'), step({ started_at: 30 })] });
    expect(taskSince(running, null)).toBe(30);
    expect(taskSince(running, 40)).toBe(40);
    expect(taskSince(stopped('question'), null)).toBe(5);
    expect(taskSince(task(1, { phase: 'ready', readiness: 'report', steps: [done('First', 25)] }), null)).toBe(25);
    expect(taskSince(task(1, { phase: 'done', finished_at: 50 }), null)).toBe(50);
    expect(taskSince(task(1, { phase: 'draft' }), null)).toBeNull();
  });
});
