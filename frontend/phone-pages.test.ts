import { describe, expect, test } from 'bun:test';
import { retryPending, stepReport, taskBar, taskFixes, taskSince } from './src/components/phone/taskPage';
import { confirmAcceptReport, confirmAutoAccept, confirmAutoMerge, confirmMergeNow, confirmRetry, stepAbilities, taskAbilities } from './src/components/tasks/taskActions';
import type { AttentionReason, EpicView, SessionSnapshot, Step, TaskView as Task } from './src/generated/protocol';
import { lastWords } from './src/lib/chat/lastWords';
import type { ChatView, Row } from './src/lib/chat/model';
import type { LadderState } from './src/lib/ladder';
import { nextNeed } from './src/lib/phoneNext';
import { agentState, placeAbove, placeName, placesAbove, subpage, subpagePath } from './src/lib/phonePlaces';
import { promptState } from './src/lib/chat/prompt';
import { plain } from './src/lib/plain';
import { reportStep, reportText, taskOutcome } from './src/lib/tasks';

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

test('task agents and planners distinguish waiting on work from waiting on the user', () => {
  expect(agentState('blocked')).toEqual({ shape: 'attention', label: 'Waiting for an answer' });
  expect(agentState('working')).toEqual({ shape: 'working', label: 'Working' });
  expect(agentState('waiting')).toEqual({ shape: 'pending', label: 'Waiting' });
  for (const state of ['done', 'idle', 'unknown'] as const)
    expect(agentState(state)).toEqual({ shape: 'done', label: 'Idle' });
});

describe('a retry receipt follows the work that failed', () => {
  test('setup and launch end before the agent works', () => {
    const setup = retryPending(stopped('error', { phase: 'setup', steps: [] }));
    const starting = task(1, { steps: [step({ launched: false })] });
    expect(setup(task(1, { phase: 'setup' }))).toBe(true);
    expect(setup(starting)).toBe(false);
    const launch = retryPending(stopped('error', { steps: starting.steps }));
    expect(launch(starting)).toBe(true);
    expect(launch(task(1, { steps: [step()] }))).toBe(false);
    // Waiting for a slot, its own status says so.
    expect(launch(task(1, { steps: starting.steps, queued: { since: 1, recovery: 'conflicts' } }))).toBe(false);
    expect(launch(task(1, { steps: [done('Done'), step({ launched: false })] }))).toBe(false);
  });

  test('a merge retry ends at a decision or delivery, cleanup has its own retry', () => {
    const ready = (readiness: string) => task(1, { phase: 'ready', readiness, steps: [done('Done')] });
    const merging = retryPending(ready('merge_failed'));
    expect(merging(ready('checks_running'))).toBe(true);
    expect(merging(ready('merging'))).toBe(true);
    expect(merging(ready('mergeable'))).toBe(false);
    expect(merging(ready('merged'))).toBe(false);
    const merged = task(1, { phase: 'merged', steps: [done('Done')] });
    expect(merging(merged)).toBe(false);
    const blocked = stopped('error', { phase: 'merged', steps: merged.steps });
    const cleanup = retryPending(blocked);
    expect(cleanup(blocked)).toBe(false);
    expect(cleanup(merged)).toBe(true);
    expect(cleanup({ ...merged, phase: 'done' })).toBe(false);
  });
});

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

test('having oodi merge or accept says what that does', () => {
  const unchecked = confirmAutoMerge(task(1), 'auto_unchecked');
  expect(unchecked.description).toContain('Checks may fail after the merge');
  expect(unchecked.subject).not.toBe(confirmAutoMerge(task(1), 'auto').subject);
  for (const { description } of [unchecked, confirmAutoMerge(task(1), 'auto'), confirmAutoAccept(task(1))]) {
    expect(description).toContain('can be right away');
    expect(description).toContain('worktree, window, and branch');
  }
});

test('merging before the checks passed says so', () => {
  const merge = (readiness: string, more: object) => confirmMergeNow(task(1, { readiness, pr: pr(more) }));
  const ready = merge('mergeable', { checks: 'success' });
  expect(ready.actionLabel).toBe('Merge');
  expect(ready.description).not.toContain('checks');
  const running = merge('checks_running', { checks: 'pending' });
  expect(running.description).toContain('Its checks haven’t passed yet.');
  expect(running.actionLabel).toBe('Merge anyway');
  const failed = merge('checks_failed', { checks: 'failure', conflicts: true });
  expect(failed.description).toContain('It conflicts with its base. Its checks failed.');
  // It is about the checks as they were.
  expect(new Set([ready, running, failed].map((spec) => spec.subject)).size).toBe(3);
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

  test('is the report that accepting delivers, on a task for one', () => {
    const research = done('Complete research');
    const review = (summary: string, by_user = false) =>
      step({ kind: 'review', stage: 0, report: { kind: 'done', summary, findings: null, by_user } });
    const of = (steps: Step[], fixer = 'implementer') => task(1, { outcome: REPORT, stages: [{ fixer }], steps });
    for (const last of [review('Looks good'), review('Marked done by the user.', true)]) {
      const item = of([research, last]);
      expect(stepReport(item)?.report.summary).toBe('Complete research');
      expect(stepReport(item)?.report.summary).toBe(reportText(item)!);
      // The review stays readable from its step.
      expect(stepReport(item, 1)?.report.summary).toBe(last.report!.summary);
    }
    const skipped = { ...research, report: { ...research.report!, summary: 'Marked done by the user.', by_user: true } };
    expect(stepReport(of([research, skipped]))?.index).toBe(0);
    expect(stepReport(of([research, review('Rewritten')], 'reviewer'))?.report.summary).toBe('Rewritten');
    // Before there is one, the newest.
    expect(reportStep(of([review('Looks good')]))).toBeUndefined();
    expect(stepReport(of([review('Looks good')]))?.report.summary).toBe('Looks good');
  });

  test('is how it ended', () => {
    const ended = { phase: 'done', outcome: REPORT };
    expect(taskOutcome(task(1, { ...ended, accepted: true }))).toBe('Accepted');
    expect(taskOutcome(task(1, ended))).toBe('Ended without acceptance');
    expect(taskOutcome(task(1, { phase: 'canceled', cancel_reason: 'Canceled because T2 was' }))).toBe('Canceled');
    expect(taskOutcome(task(1, { phase: 'done', pr: pr({ status: 'merged' }) }))).toBe('Merged');
    expect(taskOutcome(task(1, { phase: 'done', pr: pr({ status: 'closed' }) }))).toBe('Ended without a merge');
    expect(taskOutcome(task(1))).toBeNull();
  });

  test('has its age by its state', () => {
    const running = task(1, { steps: [done('First'), step({ started_at: 30 })] });
    expect(taskSince(running, null)).toBe(30);
    expect(taskSince(running, 40)).toBe(40);
    expect(taskSince(stopped('question'), null)).toBe(5);
    expect(taskSince({ ...running, queued: { since: 45, recovery: null } }, null)).toBe(45);
    expect(taskSince(task(1, { phase: 'ready', readiness: 'report', steps: [done('First', 25)] }), null)).toBe(25);
    expect(taskSince(task(1, { phase: 'done', finished_at: 50 }), null)).toBe(50);
    expect(taskSince(task(1, { phase: 'draft' }), null)).toBeNull();
  });
});

test('words to an agent are on their way until they arrive or fail', () => {
  const sent = { text: 'Go on', seq: 4 };
  const user = (key: string, text = 'Go on') => ({ key, kind: 'user', text });
  const state = (rows: object[], { prompted = false, connected = true } = {}) =>
    promptState({ view: { rows, prompted } as unknown as ChatView, connected }, sent);
  expect(state([user('3')], { prompted: true })).toBe('sending');
  expect(state([user('5')])).toBe('arrived');
  // An error of the turn it started.
  expect(state([user('5'), { key: '6', kind: 'error' }])).toBe('arrived');
  // Refused by the server, by the agent's host, and lost with the connection, before and after it is back.
  expect(state([user('3')])).toBe('failed');
  expect(state([{ key: '5', kind: 'error' }], { prompted: true })).toBe('failed');
  expect(state([], { prompted: true, connected: false })).toBe('failed');
  expect(state([user('5', 'From another device')])).toBe('failed');
  // Its echo can come with the reconnect.
  expect(state([user('5')], { connected: false })).toBe('arrived');
});
