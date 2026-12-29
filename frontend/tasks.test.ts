// Run with `just test-frontend` (bun test).
import { expect, spyOn, test } from 'bun:test';
import { additionalRequests, attentionDescription, confirmAccept, confirmCleanUp, confirmRestart, showsAttention, stepAbilities, taskAbilities } from './src/components/tasks/taskActions';
import { cliLabel, CHAT_AGENTS, TASK_AGENTS } from './src/lib/agents';
import { AGENT_CLIS, type AttentionReason, type Readiness, type SessionSnapshot, type TaskView as Task, type Workspace } from './src/generated/protocol';
import {
  ATTENTION_LABELS,
  agentLabel,
  applyProfile,
  applyTasks,
  cancelEffects,
  capFinished,
  canChangeStages,
  checksSummary,
  mergeSummary,
  deadDependencies,
  dependencyStatus,
  dependents,
  dependencyLinks,
  emptySpec,
  focusPane,
  followsUp,
  formatDuration,
  formatStepUsage,
  formatTimeSpent,
  groupTasks,
  loadTaskDetails,
  matchesTaskFilter,
  paneRole,
  pendingTaskAgents,
  queueStatus,
  plannedSteps,
  profileOf,
  reportText,
  rowTiming,
  stepAgent,
  stepRows,
  stepShape,
  stepStage,
  stepTime,
  stagesStarted,
  taskAgentPane,
  taskFailed,
  taskGroup,
  taskIsActive,
  taskCounts,
  taskStage,
  taskRows,
  taskProgress,
  taskState,
  taskStatus,
  taskTime,
  waitingCount,
  waitingSummary,
  waitsOnUser,
} from './src/lib/tasks';
import { stepCount } from './src/ui/TaskProgress';
import { blockedAgentRows, needsYouByEpic, needsYouItems, paneOwner } from './src/lib/needsYou';
import { recentResults } from './src/lib/goTo';
import { recentRows, type RecentItem } from './src/lib/recent';
import { createLadder } from './src/lib/ladder';
import type { EpicView } from './src/generated/protocol';

test('agent choices follow the protocol capabilities in order', () => {
  for (const [choices, capability] of [[CHAT_AGENTS, 'chat'], [TASK_AGENTS, 'tasks']] as const) {
    expect(choices.map((agent) => agent.value)).toEqual(
      AGENT_CLIS.flatMap((agent) => agent[capability] ? [agent.value] : []),
    );
  }
});

test('agent labels keep CLI names and unknown detection IDs', () => {
  expect(cliLabel('agy')).toBe('Antigravity CLI');
  expect(cliLabel('grok')).toBe('Grok Build');
  expect(cliLabel('other')).toBe('other');
});

function task(id: number, change: Partial<Task> = {}): Task {
  const spec = emptySpec();
  return {
    id,
    title: `Task T${id}`,
    detail_version: 'initial',
    report_step: null,
    repo: '/r',
    repo_name: null,
    readiness: null,
    requested_base: 'main',
    plan: null,
    implementer: spec.implementer!,
    planner_implements: false,
    stages: spec.stages,
    accepted: false,
    outcome: { type: 'pull_request', merge: 'manual' },
    planner_questions: spec.planner_questions,
    implementer_questions: spec.implementer_questions,
    reviewer_questions: spec.reviewer_questions,
    interface: 'tui',
    permissions: 'auto',
    blocked: null,
    released_workspace: null,
    epic: null,
    owner: null,
    limit_wait: null,
    created_at: 0,
    finished_at: null,
    phase: 'running',
    steps: [],
    workspace: 1,
    planner_pane: null,
    implementer_pane: null,
    pr: null,
    merge_requested_at: null,
    merge_duration: null,
    marked_ready: false,
    attention: null,
    waits: [],
    usage: null,
    check_rounds: [],
    request: null,
    dependencies: [],
    cancel_reason: null,
    queued: null,
    queue_position: null,
    ...change,
  };
}

test('task updates preserve unchanged views and follow the server order through additions and deletions', () => {
  const update = { type: 'tasks' as const, replace: false, order: null, slots: null, tasks: [] };
  const first = task(3);
  const second = task(1);
  const added = task(4);
  const changed = task(1, { title: 'Edited' });
  const initial = applyTasks([task(8)], { ...update, replace: true, tasks: [first, second] });
  expect(initial).toEqual([first, second]);
  const edited = applyTasks(initial, { ...update, tasks: [changed] });
  expect(edited).toEqual([first, changed]);
  expect(edited[0]).toBe(first);
  expect(initial[1]).toBe(second);
  const next = applyTasks(edited, { ...update, tasks: [added], order: [4, 1] });
  expect(next).toEqual([added, changed]);
  expect(applyTasks(next, { ...update, slots: { active: 1, limit: 2 } })).toBe(next);
  expect(applyTasks(next, { ...update, order: [1, 4] })).toEqual([changed, added]);
  expect(applyTasks(next, { ...update, order: [] })).toEqual([]);
  expect(applyTasks(next, { ...update, replace: true })).toEqual([]);
});

function workspace(change: Partial<Workspace> = {}): Workspace {
  return {
    id: 1,
    title: 'Task T1',
    repo: '/r',
    repo_root: '/r',
    repo_name: 'r',
    base: 'main',
    base_commit: null,
    branch: null,
    worktree: '/r-task',
    session_id: null,
    created_session: false,
    window_id: null,
    shell_pane: 'shell',
    owner: { task: 1 },
    phase: 'active',
    error: null,
    created_at: 0,
    cleaned_up_at: null,
    ...change,
  };
}

const attention = { reason: 'question' as const, message: null, pane_id: 'agent', since: 5 };

test('tasks needing the user come first, newest first in each group', () => {
  const groups = groupTasks([
    task(1, { phase: 'done' }),
    task(2),
    task(3, { attention }),
    task(4),
    task(5, { phase: 'ready', readiness: 'no_pr' }),
    task(6, { phase: 'canceled', attention }),
  ]);
  expect(groups.map(([group, members]) => [group, members.map((t) => t.id)])).toEqual([
    ['attention', [3]],
    ['running', [4, 2]],
    ['cleanup', [5]],
    ['finished', [6, 1]],
  ]);
  const oldest = groupTasks([task(4), task(1, { phase: 'done' }), task(2), task(3, { phase: 'canceled' })], {
    order: 'oldest',
  });
  expect(oldest.map(([group, members]) => [group, members.map((t) => t.id)])).toEqual([
    ['running', [2, 4]],
    ['finished', [1, 3]],
  ]);
  expect(needsYouItems([task(1, { attention }), task(2), task(3, { phase: 'done', attention })], []).count).toBe(1);
});

test('groups follow their need for attention, with drafts just above finished', () => {
  const tasks = [
    task(1, { phase: 'done' }),
    task(2, { phase: 'draft' }),
    task(3, { phase: 'ready', readiness: 'no_pr' }),
    task(4, { phase: 'blocked' }),
    task(5),
    task(6, { phase: 'ready', readiness: 'checks_running' }),
    task(7, { phase: 'ready', readiness: 'merging' }),
    task(8, {
      phase: 'ready',
      readiness: 'report',
      outcome: { type: 'report' },
      report_step: 0, steps: [{ ...step('implement'), report_id: 'a' }],
    }),
    task(9, { phase: 'ready', readiness: 'mergeable' }),
    task(10, { attention }),
  ];
  const order = ['attention', 'ready', 'accept', 'merging', 'checks', 'running', 'blocked', 'cleanup', 'draft', 'finished'];
  expect(groupTasks(tasks).map(([group]) => group)).toEqual(order);
  expect(groupTasks(tasks, { order: 'oldest' }).map(([group]) => group)).toEqual(order);
});

test('caps the finished group, keeping the selected task', () => {
  const groups = groupTasks([
    task(1),
    ...Array.from({ length: 5 }, (_, i) => task(10 + i, { phase: i % 2 ? 'done' : 'canceled' })),
  ]);
  const ids = (capped: ReturnType<typeof capFinished>) =>
    capped.groups.map(([group, members]) => [group, members.map((t) => t.id)]);
  const first = capFinished(groups, 2, null);
  expect(ids(first)).toEqual([
    ['running', [1]],
    ['finished', [14, 13]],
  ]);
  expect([first.limit, first.hidden]).toEqual([2, 3]);
  // Active tasks are never capped, and a selected one changes nothing.
  expect(ids(capFinished(groups, 0, 1))).toEqual([
    ['running', [1]],
    ['finished', []],
  ]);
  // A selected finished task past the limit grows it.
  const kept = capFinished(groups, 2, 11);
  expect(ids(kept)[1]).toEqual(['finished', [14, 13, 12, 11]]);
  expect([kept.limit, kept.hidden]).toEqual([4, 1]);
  const all = capFinished(groups, 20, null);
  expect([all.limit, all.hidden]).toEqual([20, 0]);
  expect(all.groups[1][1]).toHaveLength(5);
  expect(capFinished(groupTasks([task(1)]), 2, 99).hidden).toBe(0);
});

test('plans a fix after each stage whose findings go to the implementer', () => {
  const steps = plannedSteps({
    plan: null,
    stages: [
      { reviewer: emptySpec().implementer, fixer: 'implementer' },
      { reviewer: emptySpec().implementer, fixer: 'reviewer' },
      { reviewer: null, fixer: 'implementer' },
    ],
  });
  expect(steps).toEqual([
    { kind: 'implement', stage: null },
    { kind: 'review', stage: 0 },
    { kind: 'fix', stage: 0 },
    { kind: 'review', stage: 1 },
    { kind: 'self_review', stage: 2 },
  ]);
});

test('only live blocked task agents need an answer, even after review', () => {
  const ready = task(1, {
    phase: 'ready',
    readiness: 'report',
    implementer_pane: 'researcher',
    planner_pane: 'planner',
    outcome: { type: 'report', accept: 'manual' },
    report_step: 0, steps: [
      { ...step('implement'), report_id: 'a' },
      { ...step('review'), pane_id: 'reviewer' },
    ],
  });
  const panes = ['unrelated', 'researcher', 'reviewer', 'planner'].map((id) => ({
    id, agent_status: { state: id === 'researcher' ? 'waiting' : 'blocked', message: 'Which color?' },
  }));
  const sessions = [{ windows: [{ panes }] }] as SessionSnapshot[];
  const items = needsYouItems([ready], sessions);
  expect(items.count).toBe(2);
  expect(items.tasks).toEqual([ready]);
  expect(items.agents.map(({ pane }) => pane.id)).toEqual(['unrelated']);
  const running = { ...ready, phase: 'running' as const, readiness: null };
  const duringReview = needsYouItems([running], sessions);
  expect(duringReview.tasks).toEqual([running]);
  expect(duringReview.count).toBe(2);
  expect(needsYouItems([running], []).count).toBe(0);
  const requests = pendingTaskAgents(ready, sessions);
  expect(requests.map((pane) => pane.id)).toEqual(['reviewer', 'planner']);
  expect(additionalRequests(requests)).toContain('1 more agent');
  expect(confirmAccept(ready, requests).description).toContain('1 more agent');
  expect(additionalRequests(requests.slice(0, 1))).toBe('');
  for (const reason of ['question', 'blocked'] as const) {
    expect(showsAttention({ ...attention, reason, pane_id: 'reviewer' }, requests[0])).toBe(false);
    expect(showsAttention({ ...attention, reason, pane_id: 'planner' }, requests[0])).toBe(true);
  }
  expect(pendingTaskAgents({ ...ready, phase: 'done' }, sessions)).toEqual([]);
  expect(pendingTaskAgents(ready, [])).toEqual([]);
  expect(taskGroup(ready)).toBe('accept');

  // oodi accepts this one, so only its requests need the user.
  const auto = { ...ready, outcome: { type: 'report' as const, accept: 'auto' as const } };
  expect(taskGroup(auto)).toBe('accepting');
  expect(taskStatus(auto)).toBe('Accepting the report');
  expect(taskIsActive(auto)).toBe(true);
  expect(needsYouItems([auto], sessions).tasks).toEqual([auto]);
  expect(needsYouItems([auto], []).count).toBe(0);
  // Unless it couldn't, or there's no report.
  expect(taskGroup({ ...auto, attention: { ...attention, reason: 'error' } })).toBe('attention');
  expect(taskGroup({ ...auto, steps: [] })).toBe('attention');
});

test('Needs you counts a merged task once through cleanup without extending chat restrictions', () => {
  const merged = task(1, { phase: 'merged', attention: { ...attention, reason: 'error' }, implementer_pane: 'agent' });
  const pane = { id: 'agent', agent_status: { state: 'blocked' } };
  const sessions = [{ windows: [{ panes: [pane] }] }] as SessionSnapshot[];
  expect(needsYouItems([merged], sessions)).toEqual({ tasks: [merged], agents: [], count: 1 });
  expect(pendingTaskAgents(merged, sessions)).toEqual([pane]);
  const agent = sessions[0].windows[0].panes[0];
  const ws = workspace({ owner: { task: 1 } });
  expect(paneOwner(agent, ws, [], [merged]).owner).toBe('T1');
  expect(paneOwner(agent, ws, [], [{ ...merged, phase: 'done' }]).owner).toBe('W1');
  expect(taskAgentPane([merged], pane.id)).toBe(false);
  expect(taskAgentPane([{ ...merged, phase: 'ready' }], pane.id)).toBe(true);
});

test('Needs you distinguishes a planner from a blocked shell in the same workspace', () => {
  const panes = ['shell', 'planner', 'background'].map((id) => ({
    id, owner: 'member', agent_status: { state: id === 'background' ? 'waiting' : 'blocked', message: 'About T1?' },
  }));
  const leaf = (pane_id: string) => ({ type: 'leaf', pane_id });
  const layout = { type: 'v_split', left: leaf('planner'), right: leaf('shell') };
  const sessions = [{ name: 'dev', windows: [{ id: 'w', name: 'build', layout, panes }] }] as SessionSnapshot[];
  const ws = workspace({ window_id: 'w', owner: { epic: 3 }, title: 'Research' });
  const epics = [{ id: 3, title: 'Release', planner_pane: 'planner' }] as EpicView[];
  const { agents, count } = needsYouItems([], sessions);
  const rows = (filter: string) => blockedAgentRows(agents, [ws], epics, new Map([['member', 'Bob']]), filter);
  expect(count).toBe(2);
  expect(rows('W1 bob').map((r) => [r.owner, r.location])).toEqual([
    ['W1', 'dev:build.1'], ['E3 planner', 'dev:build.0'],
  ]);
  expect(rows('E3 release').map((r) => r.pane.id)).toEqual(['planner']);
  expect(rows('T1')).toEqual([]);
  expect(rows('1')).toHaveLength(2);
  expect(needsYouItems([], []).count).toBe(0);
});

test("an epic's count matches what its filter lists on Needs you", () => {
  const panes = ['reviewer', 'planner', 'shell'].map((id) => ({ id, agent_status: { state: 'blocked', message: 'E3?' } }));
  const leaf = (pane_id: string) => ({ type: 'leaf', pane_id });
  const layout = { type: 'v_split', left: leaf('planner'), right: leaf('shell') };
  const sessions = [{ name: 'dev', windows: [{ id: 'w', name: 'build', layout, panes }] }] as SessionSnapshot[];
  const ws = workspace({ window_id: 'w', owner: { epic: 3 }, title: 'Research' });
  const epics = [{ id: 3, title: 'Release', planner_pane: 'planner' }, { id: 4, title: 'E3 again' }] as EpicView[];
  const tasks = [
    task(1, { epic: 3, attention }),
    // Its step runs while its reviewer asks.
    task(2, { epic: 3, phase: 'running', steps: [{ ...step('review'), pane_id: 'reviewer' }] }),
    task(3, { epic: 3, phase: 'draft' }),
    task(4, { epic: 4, attention, title: 'Follow up on E3' }),
    task(5, { attention, title: 'E3' }),
  ];
  expect([...needsYouByEpic(tasks, sessions, [ws], epics)]).toEqual([[3, 3], [4, 1]]);
  const items = needsYouItems(tasks, sessions);
  expect(items.count).toBe(6);
  expect(items.tasks.filter((t) => matchesTaskFilter(t, null, 'E3')).map((t) => t.id)).toEqual([1, 2]);
  expect(blockedAgentRows(items.agents, [ws], epics, new Map(), 'E3').map((r) => r.pane.id)).toEqual(['planner']);
});

test('bare numbers match a session or a question on Needs you', () => {
  const pane = { id: 'p', agent_status: { state: 'blocked', message: 'Delete port 3456 data?' } };
  const layout = { type: 'v_split', left: { type: 'leaf', pane_id: 'shell' }, right: { type: 'leaf', pane_id: pane.id } };
  const window = { id: 'w', name: 'sh', layout, panes: [{ id: 'shell', agent_status: { state: 'idle' } }, pane] };
  const sessions = [{ name: '0', windows: [window] }] as SessionSnapshot[];
  const { agents } = needsYouItems([], sessions);
  const rows = (query: string) => blockedAgentRows(agents, [], [], new Map(), query);
  expect(rows('0')).toHaveLength(1);
  expect(rows('3456')).toHaveLength(1);
  expect(rows('T3456')).toHaveLength(0);
});

test('stopped agent details preserve failures without duplicating the heading', () => {
  const error = { ...attention, reason: 'agent_error' as const };
  expect(attentionDescription({ ...error, message: 'The turn failed' })).toBe('The turn failed');
  expect(attentionDescription({ ...error, message: 'The agent stopped on an error: Timeout.' })).toBe('Timeout.');
});

test('goes to the pane the task waits in, else the current agent, else the shell', () => {
  expect(focusPane(task(1, { attention }), workspace())).toBe('agent');
  const review = { ...step('review', false), stage: 0, pane_id: 'reviewer' };
  expect(focusPane(task(1, { steps: [review], implementer_pane: 'impl' }), workspace())).toBe('reviewer');
  expect(focusPane(task(1, { phase: 'ready', implementer_pane: 'impl' }), workspace())).toBe('impl');
  expect(focusPane(task(1), workspace())).toBe('shell');
  expect(taskStatus(task(1, { steps: [review] }))).toBe('Review 1: working');
  expect(taskStatus(task(1, { attention }))).toBe('Waiting for an answer');
  const pr = {
    number: 7,
    url: 'u',
    status: 'open' as const,
    checks: 'success' as const,
    failed: [],
    head: 'a',
    auto_merge: false,
  };
  const passed = [
    { after: 0, head: 'a', started_at: 0, ended_at: 1, state: 'passed' as const, done: 1, total: 1, failed: [] },
  ];
  expect(taskStatus(task(1, { phase: 'ready', pr, check_rounds: passed, readiness: 'mergeable' }))).toBe(
    'Ready to merge',
  );
  expect(
    taskStatus(task(1, { phase: 'ready', pr, merge_requested_at: 5, check_rounds: passed, readiness: 'merging' })),
  ).toBe('Merging');
});

test('steps a task never ran are not shown as done', () => {
  const progress = (t: Task) => taskRows(t).map((r) => r.progress);
  expect(progress(task(1, { phase: 'setup' }))).toEqual(['planned', 'planned']);
  expect(progress(task(1, { phase: 'canceled', steps: [step('implement', false)] }))).toEqual(['planned', 'planned']);
  expect(progress(task(1, { steps: [step('implement', false)] }))).toEqual(['active', 'planned']);
  expect(progress(task(1, { phase: 'ready', stages: [], steps: [step('implement')] }))).toEqual(['done']);
});

const codex = { cli: 'codex' as const, model: null, effort: null };
const agy = { cli: 'agy' as const, model: null, effort: null };

function step(kind: Task['steps'][number]['kind'], ended = true): Task['steps'][number] {
  return {
    kind,
    stage: null,
    agent: codex,
    pane_id: null,
    launched: true,
    started_at: 0,
    ended_at: ended ? 1 : null,
    report_id: null,
    report_preview: null,
    head: null,
    changes_from: null,
    changes_base: null,
    restarted: false,
    reminded: false,
    dismissed: false,
    adopted: false,
    models: [],
    chat: null,
    usage: null,
    attempts: [],
    waits: [],
  };
}

test('plans come first, reviewed and revised when the task says', () => {
  const plan = { planner: agy, review: { reviewer: codex, reviser: 'planner' as const } };
  const planned = task(1, { plan, stages: [] });
  expect(plannedSteps(planned).map((s) => s.kind)).toEqual(['plan', 'plan_review', 'revise', 'implement']);
  expect(plannedSteps({ ...planned, plan: { ...plan, review: { ...plan.review, reviser: 'reviewer' } } })).toEqual([
    { kind: 'plan', stage: null },
    { kind: 'plan_review', stage: null },
    { kind: 'implement', stage: null },
  ]);
  // A plan review that found nothing skips the revision.
  const reviewed = task(1, { plan, stages: [], steps: [step('plan'), step('plan_review'), step('implement', false)] });
  expect(stepRows(reviewed).map((s) => s.kind)).toEqual(['plan', 'plan_review', 'implement']);
  const rows = stepRows(task(1, { plan, stages: [] }));
  expect(rows.map((s) => stepAgent(planned, s)?.cli)).toEqual(['agy', 'codex', 'agy', 'claude']);
  expect(rows.map((s) => stepStage(s.kind))).toEqual(['plan', 'plan', 'plan', 'implement']);
  expect(stepStage('fix')).toBe('review');
  expect(stepStage('fix_checks')).toBe('merge');
});

test('the planner implementing gets the implementation in its session', () => {
  expect(followsUp(task(1), 'implement')).toBe(false);
  expect(followsUp(task(1, { planner_implements: true }), 'implement')).toBe(true);
  expect(followsUp(task(1), 'revise')).toBe(true);
  expect(followsUp(task(1), 'plan_review')).toBe(false);
});

test('only tasks agents work on are animated', () => {
  expect(taskIsActive(task(1, { steps: [step('plan', false)] }))).toBe(true);
  expect(taskIsActive(task(1, { steps: [step('plan', false)], attention }))).toBe(false);
  expect(taskIsActive(task(1, { steps: [{ ...step('plan', false), launched: false }] }))).toBe(false);
  expect(taskIsActive(task(1, { phase: 'setup' }))).toBe(true);
  expect(taskIsActive(task(1, { phase: 'done' }))).toBe(false);
  const pr = {
    number: 7,
    url: 'u',
    status: 'open' as const,
    checks: 'pending' as const,
    failed: [],
    head: 'a',
    auto_merge: false,
    conflicts: false,
    base: null,
  };
  expect(taskIsActive(task(1, { phase: 'ready', pr, readiness: 'checks_running' }))).toBe(true);
  const passed = [
    { after: 0, head: 'a', started_at: 0, ended_at: 1, state: 'passed' as const, done: 1, total: 1, failed: [] },
  ];
  expect(
    taskIsActive(
      task(1, { phase: 'ready', pr: { ...pr, checks: 'success' }, check_rounds: passed, readiness: 'mergeable' }),
    ),
  ).toBe(false);
});

test('the Tasks count: a stage for started, unfinished tasks, moving while agents work', () => {
  const plan = { planner: agy, review: null };
  const pr = { ...openPr, status: 'open' as const };
  expect(taskStage(task(1, { phase: 'draft' }))).toBeNull();
  expect(taskStage(task(1, { phase: 'merged' }))).toBeNull();
  expect(taskStage(task(1, { phase: 'done' }))).toBeNull();
  expect(taskStage(task(1, { phase: 'canceled' }))).toBeNull();
  const mergedPr = task(1, { phase: 'ready', pr: { ...pr, status: 'merged' } });
  expect(taskStage(mergedPr)).toBeNull();
  expect(taskCounts([mergedPr]).summary).toBe('0 started');
  // Before the steps, the stage it starts in.
  expect(taskStage(task(1, { phase: 'blocked' }))).toBe('implement');
  expect(taskStage(task(1, { phase: 'blocked', plan }))).toBe('plan');
  expect(taskStage(task(1, { phase: 'setup', plan }))).toBe('plan');
  expect(taskStage(task(1, { steps: [step('implement'), step('review', false)] }))).toBe('review');
  expect(taskStage(task(1, { steps: [step('fix_checks', false)] }))).toBe('merge');
  expect(taskStage(task(1, { steps: [step('resolve_conflicts', false)] }))).toBe('merge');
  expect(taskStage(task(1, { phase: 'ready' }))).toBe('merge');
  expect(taskStage(task(1, { phase: 'ready', pr }))).toBe('merge');
  // Attention keeps the stage.
  expect(taskStage(task(1, { steps: [step('plan', false)], attention }))).toBe('plan');
});

test('the Tasks count: started tasks with a stage breakdown, then drafts', () => {
  const plan = { planner: agy, review: null };
  const counts = taskCounts([
    task(1, { phase: 'blocked' }),
    task(2, { steps: [step('review', false)] }),
    task(3, { phase: 'draft' }),
    task(4, { phase: 'blocked', plan }),
    task(5, { steps: [step('implement', false)] }),
    task(6, { phase: 'done' }),
    task(7, { steps: [step('review', false)], attention }),
    task(8, { phase: 'ready', readiness: 'mergeable' }),
  ]);
  expect(counts).toEqual({
    started: 6,
    summary: '6 started, 1 implementing, 2 in review, 1 at the pull request, 2 blocked, 1 draft',
  });
  expect(taskCounts([]).summary).toBe('0 started');
  const drafts = [task(1, { phase: 'draft' }), task(2, { phase: 'draft' })];
  expect(taskCounts(drafts)).toEqual({ started: 0, summary: '0 started, 2 drafts' });
  expect(taskCounts(Array.from({ length: 20 }, (_, i) => task(i, { phase: 'blocked' }))).summary)
    .toBe('20 started, 20 blocked');
});

test('a queued task says what it waits for, is not at work, and needs no one', () => {
  const start = task(1, { phase: 'setup', workspace: null, queued: { since: 40, recovery: null }, queue_position: 3 });
  const fix = task(2, {
    steps: [step('implement'), step('fix_checks', false)],
    waits: [{ since: 0, until: 10, reason: 'task_limit' }],
    queued: { since: 40, recovery: 'failed_checks' },
    queue_position: 1,
  });
  expect(taskStatus(start)).toBe('Waiting for a task slot · 3rd in line');
  expect(taskStatus(fix)).toBe('Waiting for a task slot to fix checks · 1st in line');
  const places = [2, 11, 12, 13, 21, 22].map((queue_position) => queueStatus({ ...fix, queue_position })!.split(' · ')[1]);
  expect(places).toEqual(['2nd in line', '11th in line', '12th in line', '13th in line', '21st in line', '22nd in line']);
  expect(queueStatus({ ...fix, queue_position: null, queued: { since: 1, recovery: 'conflicts' } }))
    .toBe('Waiting for a task slot to resolve conflicts');
  for (const queued of [start, fix]) {
    expect(taskGroup(queued)).toBe('queued');
    expect(taskState(queued)).toEqual({ shape: 'pending', label: 'Queued' });
    expect([taskIsActive(queued), waitsOnUser(queued)]).toEqual([false, false]);
  }
  expect(needsYouItems([start, fix], []).tasks).toEqual([]);
  expect(taskCounts([start, fix, task(3)]).summary).toBe('3 started, 1 implementing, 2 queued');
  const groups = groupTasks([task(4, { phase: 'blocked' }), start, fix, task(3)]).map(([group]) => group);
  expect(groups).toEqual(['running', 'queued', 'blocked']);
  for (const order of ['newest', 'oldest'] as const)
    expect(groupTasks([start, fix], { order })).toEqual([['queued', [fix, start]]]);
  // Its step is still to come.
  expect(taskRows(fix).map(({ progress }) => progress).slice(0, 2)).toEqual(['done', 'planned']);
  expect(taskProgress(fix, taskRows(fix), false).map(({ kind }) => kind)).not.toContain('running');
  // What needs the user comes first.
  expect(taskGroup({ ...fix, attention })).toBe('attention');
  expect(taskStatus({ ...fix, attention })).toBe('Waiting for an answer');
  expect(taskTime(fix, 100)!.waiting).toBe(70);

  // Unstarted, it can only be a draft again or be canceled; a step can't restart before it has begun.
  expect([canChangeStages(start), canChangeStages(fix)]).toEqual([false, true]);
  expect([taskAbilities(start, null, false).backToDraft, taskAbilities(fix, null, false).backToDraft]).toEqual([true, false]);
  expect(taskAbilities(start, null, false).cancel).toBe(true);
  expect(stepAbilities(fix, null, () => false, []).restart).toBe(false);
  expect(stepAbilities({ ...fix, queued: null }, null, () => false, []).restart).toBe(true);
});

const openPr = {
  number: 7,
  url: 'u',
  status: 'open' as const,
  checks: 'pending' as const,
  failed: [],
  head: 'a',
  auto_merge: false,
  conflicts: false,
  base: null,
  checks_done: 1,
  checks_total: 3,
};

function round(after: number, state: Task['check_rounds'][number]['state'], change = {}) {
  return {
    after,
    head: 'a',
    started_at: 0,
    ended_at: state === 'waiting' || state === 'running' ? null : 1,
    state,
    done: 1,
    total: 3,
    failed: [],
    ...change,
  };
}

test('report restarts distinguish new agents from follow-ups', () => {
  const report = task(1, { outcome: { type: 'report' } });
  for (const kind of ['implement', 'review'] as const) {
    const prompt = confirmRestart(report, step(kind));
    expect(prompt.description).toContain('stopping its agent');
    expect(prompt.description).not.toContain('committed');
  }
  for (const kind of ['self_review', 'fix'] as const) {
    const prompt = confirmRestart(report, step(kind));
    expect(prompt.description).toContain('to the researcher again');
  }
  report.planner_implements = true;
  expect(confirmRestart(report, step('implement')).description).toContain('request to research');
  expect(confirmRestart(task(2), step('implement')).description).toContain('Changes it committed stay.');
});

test('loading task details rejects failures and wrong tasks and can retry after a revision', async () => {
  const { signal } = new AbortController();
  const view = task(3, { report_step: 0, steps: [{ ...step('implement'), report_id: 'a' }] });
  const detail = { id: 3, body: 'Description', steps: [{ report: { summary: 'Original' } }] };
  const request = spyOn(globalThis, 'fetch');
  try {
    request.mockResolvedValueOnce(Response.json(detail));
    const first = await loadTaskDetails(3, signal);
    expect(request).toHaveBeenCalledWith('/api/tasks/3', { signal, cache: 'no-store' });
    expect(reportText(view, first)).toBe('Original');
    expect(view).not.toHaveProperty('body');
    expect(view.steps[0]).not.toHaveProperty('report');
    request.mockResolvedValueOnce(new Response('', { status: 503 }));
    expect(await loadTaskDetails(3, signal)).toBeNull();
    request.mockResolvedValueOnce(Response.json({ ...detail, id: 4 }));
    expect(await loadTaskDetails(3, signal)).toBeNull();
    request.mockRejectedValueOnce(new Error('offline'));
    expect(await loadTaskDetails(3, signal)).toBeNull();
    detail.steps[0].report.summary = 'Revised';
    request.mockResolvedValueOnce(Response.json(detail));
    expect(reportText(view, await loadTaskDetails(3, signal))).toBe('Revised');
  } finally {
    request.mockRestore();
  }
});

test('lists use the delivered report ID while details read its original Markdown', () => {
  const draft = '    code\r\n';
  const t = task(1, {
    outcome: { type: 'report' }, phase: 'ready', readiness: 'report',
    report_step: 0,
    stages: [{ reviewer: codex, fixer: 'implementer' }, { reviewer: codex, fixer: 'reviewer' }],
    steps: [{ ...step('implement'), report_id: 'a' }, { ...step('review'), stage: 0, report_id: 'b' },
      { ...step('fix'), report_id: 'c' }],
  });
  const data = { steps: [draft, 'Looks good', 'Marked done by the user.', 'Revised'].map(summary => ({ report: { summary } })) } as import('./src/generated/protocol').Task;
  expect(reportText(t, undefined)).toBeNull();
  expect(reportText(t, data)).toBe(draft);
  expect(taskGroup(t)).toBe('accept');
  expect(needsYouItems([t], []).count).toBe(1);
  expect(taskStage(t)).toBe('report');
  t.steps.push({ ...step('review'), stage: 1, report_id: 'd' });
  t.report_step = 3;
  expect(reportText(t, data)).toBe('Revised');
  const accepted = { ...t, phase: 'done' as const, accepted: true };
  expect(taskAbilities(t, null, false).createFromReport).toBe(true);
  expect(taskAbilities(accepted, null, true).createFromReport).toBe(true);
  for (const phase of ['running', 'canceled', 'done'] as const) {
    expect(taskAbilities({ ...t, phase }, null, false).createFromReport).toBe(false);
  }
  expect(taskStatus(accepted)).toBe('Accepted');
  expect(needsYouItems([accepted], []).count).toBe(0);
  t.steps = t.steps.slice(1, 3);
  t.report_step = null;
  expect(reportText(t, data)).toBeNull();
  expect(taskGroup(t)).toBe('attention');
  expect(taskAbilities(t, null, false).accept).toBe(false);
  expect(taskAbilities(t, null, false).createFromReport).toBe(false);
  expect(taskCounts([t, { ...t, id: 2, report_step: 0, steps: [ { ...step('implement'), report_id: 'a' } ] }]).summary)
    .toBe('2 started, 1 awaiting acceptance, 1 missing a report');
  expect(confirmCleanUp(t, [], null).description).not.toContain('Choose Accept');
  expect(taskStatus(t)).toContain('add a review');
  t.stages = Array(8).fill(t.stages[0]);
  expect(taskStatus(t)).not.toContain('add a review');
});

// The server judges readiness (`Task::readiness`); its tests cover the rules.
test('ready tasks group and read as the server judges them', () => {
  const ready = (readiness: Readiness, change: Partial<Task> = {}) =>
    task(1, { phase: 'ready', steps: [step('implement')], pr: openPr, readiness, ...change });
  const cases: [Readiness, string, string][] = [
    ['no_pr', 'cleanup', 'Done; no pull request'],
    ['merged', 'merging', 'Merged · cleaning up'],
    ['closed', 'attention', 'Pull request closed'],
    ['conflicts', 'running', 'Resolving pull request conflicts'],
    ['checks_failed', 'running', 'Checks failed'],
    ['checks_stopped', 'running', 'Checks stopped'],
    ['checks_running', 'checks', 'Checks running: 1 of 3 done'],
    ['checks_waiting', 'checks', 'Waiting for checks to start'],
    ['draft', 'attention', 'Pull request is a draft'],
    ['merging', 'merging', 'Merging'],
    ['merge_failed', 'attention', 'Merge failed'],
    ['mergeable', 'ready', 'Ready to merge'],
    ['unreachable', 'attention', 'Can’t reach the pull request'],
  ];
  for (const [readiness, group, status] of cases) {
    const t = ready(readiness, { check_rounds: [round(1, 'running')] });
    expect([readiness, taskGroup(t), taskStatus(t)]).toEqual([readiness, group, status]);
  }
  expect(taskGroup(task(1, { phase: 'merged', pr: openPr }))).toBe('merging');
  expect(taskGroup(ready('checks_failed', { attention: { ...attention, reason: 'checks_failed' } }))).toBe('attention');
  expect(taskIsActive(ready('checks_running'))).toBe(true);
  expect(taskIsActive(ready('mergeable'))).toBe(false);
});

const progressOf = (t: Task, requesting = false) => taskProgress(t, taskRows(t), requesting);

test('task progress counts scheduled work, adding fixes only when assigned', () => {
  const t = task(1, {
    phase: 'draft',
    plan: { planner: agy, review: { reviewer: codex, reviser: 'planner' } },
    stages: [{ reviewer: codex, fixer: 'implementer' }],
  });
  expect(progressOf(t).map(s => s.label)).toEqual(['Plan', 'Review plan', 'Implement', 'Review 1', 'Checks', 'Merge']);
  expect(progressOf(t).every(s => s.kind === 'remaining')).toBeTrue();
  expect(progressOf({ ...t, phase: 'canceled' })).toEqual([]);
  t.phase = 'running';
  t.steps = [step('plan'), step('plan_review'), step('implement'), { ...step('review', false), stage: 0 }];
  t.pr = openPr;
  expect(stepCount(progressOf(t))).toBe('3 of 6 steps done');
  expect(progressOf(t).map(s => s.kind)).toEqual(['finished', 'finished', 'finished', 'running', 'remaining', 'remaining']);
  expect(progressOf(t, true)[3]).toEqual({ label: 'Review 1', kind: 'needs' });
  t.steps[3].ended_at = 2;
  t.steps.push({ ...step('fix', false), stage: 0, restarted: true });
  expect(progressOf(t)[4]).toEqual({ label: 'Fix review 1', kind: 'running' });
  expect(stepCount(progressOf(t))).toBe('4 of 7 steps done');
  t.stages.push({ reviewer: null, fixer: 'reviewer' });
  expect(stepCount(progressOf(t))).toBe('4 of 8 steps done');
});

test('PR progress includes the planned delivery until the task ends without a pull request', () => {
  const t = task(1, { stages: [], steps: [step('implement', false)] });
  expect(progressOf(t)).toEqual([
    { label: 'Implement', kind: 'running' },
    { label: 'Checks', kind: 'remaining' },
    { label: 'Merge', kind: 'remaining' },
  ]);
  expect(progressOf({ ...t, outcome: { type: 'pull_request', merge: 'auto_unchecked' } }).map(s => s.label))
    .toEqual(['Implement', 'Merge']);
  expect(progressOf({ ...t, phase: 'ready', readiness: 'no_pr', steps: [step('implement')] }))
    .toEqual([{ label: 'Implement', kind: 'finished' }]);
});

test('cancellation keeps completed steps and drops interrupted ones', () => {
  const t = task(1, { phase: 'canceled', steps: [step('implement', false)] });
  expect(progressOf(t)).toEqual([]);
  expect(progressOf({ ...t, steps: [step('implement'), { ...step('review', false), stage: 0 }] }))
    .toEqual([{ label: 'Implement', kind: 'finished' }]);
});

test('a decision without an active step marks the first remaining step', () => {
  const setup = task(1, { phase: 'setup', attention: { ...attention, reason: 'error' } });
  expect(progressOf(setup).map(s => s.kind)).toEqual(['needs', 'remaining', 'remaining', 'remaining']);
  const ready = task(2, {
    phase: 'ready', stages: [], steps: [step('implement')], check_rounds: [round(1, 'passed')],
    readiness: 'conflicts', pr: { ...openPr, conflicts: true }, attention: { ...attention, reason: 'conflicts' },
  });
  const waiting = [
    { label: 'Implement', kind: 'finished' },
    { label: 'Checks', kind: 'finished' },
    { label: 'Merge', kind: 'needs' },
  ];
  expect(progressOf(ready)).toEqual(waiting);
  expect(progressOf({ ...ready, check_rounds: [round(1, 'stopped')] })).toEqual([
    { label: 'Implement', kind: 'finished' },
    { label: 'Merge', kind: 'needs' },
  ]);
  expect(progressOf({ ...ready, readiness: 'closed', pr: { ...openPr, status: 'closed' }, attention: null }))
    .toEqual(waiting);
  expect(progressOf({ ...ready, readiness: 'merged', pr: { ...openPr, status: 'merged' } }).map(s => s.kind))
    .toEqual(['finished', 'finished', 'finished']);
});

test('a report ends in acceptance, including automatic acceptance', () => {
  const research = { ...step('implement'), report_id: 'a' };
  const t = task(1, {
    phase: 'ready', readiness: 'report', outcome: { type: 'report', accept: 'manual' }, stages: [], report_step: 0, steps: [research],
  });
  expect(progressOf(t)).toEqual([{ label: 'Research', kind: 'finished' }, { label: 'Accept report', kind: 'needs' }]);
  t.outcome = { type: 'report', accept: 'auto' };
  expect(progressOf(t).at(-1)?.kind).toBe('running');
  expect(progressOf(t, true).at(-1)?.kind).toBe('needs');
  expect(stepCount(progressOf({ ...t, phase: 'done', accepted: true }))).toBe('2 of 2 steps done');
  expect(stepCount(progressOf({ ...t, phase: 'done' }))).toBe('1 of 1 step done');
});

test('a missing report needs attention before acceptance is available', () => {
  const t = task(1, {
    phase: 'ready', readiness: 'report', outcome: { type: 'report', accept: 'auto' }, stages: [],
    steps: [{
      ...step('implement'),
      report_id: 'skipped',
    }],
  });
  expect(taskAbilities(t, null, false).accept).toBeFalse();
  expect(progressOf(t)).toEqual([{ label: 'Research', kind: 'finished' }, { label: 'Report', kind: 'needs' }]);
});

test('an unchecked merge does not complete the checks it interrupted', () => {
  const t = task(1, {
    phase: 'done', stages: [], steps: [step('implement')], pr: { ...openPr, status: 'merged' },
    outcome: { type: 'pull_request', merge: 'auto_unchecked' }, check_rounds: [round(1, 'stopped')],
  });
  expect(progressOf(t)).toEqual([
    { label: 'Implement', kind: 'finished' },
    { label: 'Merge', kind: 'finished' },
  ]);
});

test('task progress retains previous check rounds across retries and marks a merge once', () => {
  const t = task(1, {
    phase: 'ready', readiness: 'checks_failed', attention: { ...attention, reason: 'checks_failed' },
    steps: [step('implement')], stages: [], pr: openPr, check_rounds: [round(1, 'failed')],
  });
  expect(progressOf(t)[1]).toEqual({ label: 'Checks', kind: 'needs' });
  t.attention = null;
  t.steps.push(step('fix_checks'));
  t.check_rounds.push(round(2, 'passed'));
  t.readiness = 'mergeable';
  expect(progressOf(t).map(s => s.label)).toEqual(['Implement', 'Checks', 'Fix checks', 'Checks', 'Merge']);
  expect(progressOf(t).at(-1)?.kind).toBe('needs');
  expect(stepCount(progressOf(t))).toBe('4 of 5 steps done');
  expect(stepCount(progressOf({ ...t, phase: 'merged', pr: { ...openPr, status: 'merged' }, attention })))
    .toBe('5 of 5 steps done');
  const unchecked = { ...t, check_rounds: [], readiness: 'merging' as const, outcome: { type: 'pull_request', merge: 'auto_unchecked' } as const };
  for (const rounds of [[], [round(2, 'waiting')], [round(2, 'running')]]) {
    expect(progressOf({ ...unchecked, check_rounds: rounds })).toEqual([
      { label: 'Implement', kind: 'finished' },
      { label: 'Fix checks', kind: 'finished' },
      { label: 'Merge', kind: 'running' },
    ]);
  }
});

test('checks and the merge follow the steps that pushed', () => {
  const failed = round(1, 'failed', { failed: [{ name: 'CI / test', url: null }] });
  const rows = (t: Task) =>
    taskRows(t).map(({ row, progress }) => `${row.type === 'step' ? row.step.kind : row.type}:${progress}`);
  // Planned once there's a pull request.
  expect(rows(task(1, { stages: [], steps: [step('implement', false)] }))).toEqual(['implement:active']);
  expect(rows(task(1, { stages: [], steps: [step('implement', false)], pr: openPr }))).toEqual([
    'implement:active',
    'checks:planned',
    'merge:planned',
  ]);
  // Failed, fixed, and checked again.
  const fixing = task(1, {
    stages: [],
    steps: [step('implement'), step('fix_checks', false)],
    pr: openPr,
    check_rounds: [failed],
  });
  expect(rows(fixing)).toEqual([
    'implement:done',
    'checks:done',
    'fix_checks:active',
    'checks:planned',
    'merge:planned',
  ]);
  const checking = { ...fixing, phase: 'ready' as const, steps: [step('implement'), step('fix_checks')] };
  expect(rows({ ...checking, check_rounds: [failed, round(2, 'running')] })).toEqual([
    'implement:done',
    'checks:done',
    'fix_checks:done',
    'checks:active',
    'merge:planned',
  ]);
  // Just ready: about to be recorded.
  expect(rows(checking).slice(-2)).toEqual(['checks:active', 'merge:planned']);
  expect(rows({ ...checking, check_rounds: [failed, round(2, 'passed')] }).slice(-2)).toEqual([
    'checks:done',
    'merge:active',
  ]);
  // Failed checks the user decides on stay underway.
  expect(rows({ ...checking, check_rounds: [failed, round(2, 'failed')] }).slice(-2)).toEqual([
    'checks:active',
    'merge:planned',
  ]);
  const done = { ...checking, phase: 'done' as const, pr: { ...openPr, status: 'merged' as const } };
  expect(rows({ ...done, check_rounds: [failed, round(2, 'passed')] }).slice(-2)).toEqual([
    'checks:done',
    'merge:done',
  ]);
  expect(rows({ ...checking, phase: 'canceled' })).toEqual(['implement:done', 'checks:done', 'fix_checks:done']);
  expect(rows({ ...checking, pr: { ...openPr, status: 'closed' } })).toEqual([
    'implement:done',
    'checks:done',
    'fix_checks:done',
  ]);
  expect(checksSummary(failed)).toBe('1 of 3 failed');
  expect(checksSummary(round(1, 'running', { done: 3 }))).toBe('3 done · Checks pending');
  expect(checksSummary(round(1, 'running', { done: 0, total: 0 }))).toBe('Checks pending');
  expect(checksSummary(round(1, 'passed', { total: 0 }))).toBe('None ran');
  expect(checksSummary(null)).toBe('Waiting for checks to start');
  // Not waiting for checks, the merge is underway whatever they say.
  const unchecked: Task = {
    ...checking,
    readiness: 'merging',
    outcome: { type: 'pull_request', merge: 'auto_unchecked' },
  };
  for (const rounds of [[failed], ...(['waiting', 'running', 'failed'] as const).map((s) => [failed, round(2, s)])]) {
    const task = { ...unchecked, check_rounds: rounds };
    expect(rows(task).slice(-2)).toEqual(['checks:done', 'merge:active']);
    expect(mergeSummary(task)).toBe('Merging');
    expect(taskStatus(task)).toBe('Merging');
  }
  expect(mergeSummary({ ...unchecked, phase: 'running' })).toBe('Automatic, without waiting for checks');
  expect(checksSummary(null, false)).toBe('Not waited for');
  expect(checksSummary(round(1, 'running'), false)).toBe('1 of 3 done · Not waited for');
  expect(checksSummary(failed, false)).toBe('1 of 3 failed');
});

test('rows take the time from launch, checks, or a merge request until they end', () => {
  const times = (t: Task) => taskRows(t).map(({ row }) => rowTiming(t, row));
  const launched = { ...step('implement'), started_at: 10, ended_at: 25 };
  const starting = { ...step('implement', false), launched: false };
  expect(times(task(1, { stages: [], steps: [launched] }))).toEqual([{ seconds: 15 }]);
  const active = { ...launched, ended_at: null };
  expect(times(task(1, { stages: [], steps: [active] }))).toEqual([{ startedAt: 10 }]);
  expect(times(task(1, { phase: 'canceled', stages: [], steps: [active], finished_at: 27 }))).toEqual([
    { seconds: 17 },
  ]);
  expect(times(task(1, { stages: [], steps: [starting] }))).toEqual([null]);
  // Planned steps and checks have none; a requested merge counts while it waits.
  const checks = { ...round(1, 'running'), started_at: 30, ended_at: null };
  expect(times(task(1, { steps: [launched] }))).toEqual([{ seconds: 15 }, null]);
  expect(times(task(1, { phase: 'ready', stages: [], steps: [launched], pr: openPr, check_rounds: [checks] }))).toEqual(
    [{ seconds: 15 }, { startedAt: 30 }, null],
  );
  expect(
    times(task(1, { phase: 'ready', stages: [], steps: [launched], pr: openPr, merge_requested_at: 40 })).at(-1),
  ).toEqual({ startedAt: 40 });
  const merged = task(1, { phase: 'done', pr: { ...openPr, status: 'merged' }, merge_duration: 0 });
  expect(times(merged).at(-1)).toEqual({ seconds: 0 });
});

test('durations are to the second under an hour', () => {
  expect(formatDuration(0)).toBe('0s');
  expect(formatDuration(-3)).toBe('0s');
  expect(formatDuration(45.9)).toBe('45s');
  expect(formatDuration(60)).toBe('1m 0s');
  expect(formatDuration(12 * 60 + 5)).toBe('12m 5s');
  expect(formatDuration(3600 + 5 * 60 + 59)).toBe('1h 5m');
  expect(formatDuration(2 * 86400 + 3 * 3600 + 1)).toBe('2d 3h');
});

test('steps name the model the agent used, else the one asked for', () => {
  expect(agentLabel(codex)).toBe('Codex · default model');
  expect(agentLabel(codex, [], true)).toBe('Codex · model unknown');
  expect(agentLabel(codex, ['first', 'second'], true)).toBe('Codex · first, second');
  expect(agentLabel(codex, ['gpt-9'], true)).toBe('Codex · gpt-9');
  expect(agentLabel({ cli: 'claude', model: 'opus', effort: 'high' }, ['claude-opus-9'], true)).toBe(
    'Claude Code · claude-opus-9 · high effort',
  );
  expect(agentLabel({ cli: 'claude', model: 'opus', effort: null })).toBe('Claude Code · opus');
  expect(agentLabel({ cli: 'claude', model: 'opus', effort: null }, [], true)).toBe('Claude Code · opus requested');
});

test('review stages change only where they have not started, until the task ends', () => {
  const step = (kind: Task['steps'][number]['kind'], stage: number | null) =>
    ({ kind, stage }) as Task['steps'][number];
  expect(stagesStarted(task(1))).toBe(0);
  expect(stagesStarted(task(1, { steps: [step('plan', null), step('implement', null)] }))).toBe(0);
  expect(stagesStarted(task(1, { steps: [step('implement', null), step('review', 0), step('fix', 0)] }))).toBe(1);
  expect(stagesStarted(task(1, { steps: [step('review', 0), step('self_review', 1), step('fix_checks', null)] }))).toBe(
    2,
  );
  expect(canChangeStages(task(1, { phase: 'ready' }))).toBe(true);
  for (const phase of ['draft', 'blocked', 'merged', 'done', 'canceled'] as const)
    expect(canChangeStages(task(1, { phase }))).toBe(false);
});

test('profiles keep settings, and a repository only when asked', () => {
  const spec = {
    ...emptySpec(),
    title: 'T',
    body: 'B',
    repo: ' /r ',
    base: 'dev',
    outcome: { type: 'pull_request', merge: 'auto' } as const,
    stages: [],
  };
  expect(profileOf(' P ', spec, false)).toMatchObject({ name: 'P', repo: null, base: null, outcome: { type: 'pull_request', merge: 'auto' }, stages: [] });
  expect(profileOf('P', spec, true)).toMatchObject({ repo: '/r', base: 'dev' });

  const other = { ...emptySpec(), title: 'Mine', repo: '/mine', base: 'release' };
  const withoutRepo = applyProfile(other, profileOf('P', spec, false));
  expect(withoutRepo).toMatchObject({ title: 'Mine', repo: '/mine', base: 'release', outcome: { type: 'pull_request', merge: 'auto' }, stages: [] });
  expect(applyProfile(other, profileOf('P', spec, true))).toMatchObject({ repo: '/r', base: 'dev' });
  expect(applyProfile(other, profileOf('P', { ...spec, base: null }, true))).toMatchObject({
    repo: '/r',
    base: null,
  });
  expect(applyProfile(other, profileOf('P', { ...spec, repo: '' }, true))).toMatchObject({
    repo: '/mine',
    base: 'dev',
  });
});

test('step time counts every attempt and splits off waiting', () => {
  const usage = (input: number, cost: number | null = null) => ({
    input_tokens: input,
    output_tokens: 10,
    cached_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
    requests: 1,
    tool_calls: 2,
    duration_ms: 0,
    cost_usd: cost,
  });
  const restarted = {
    ...step('implement'),
    started_at: 100,
    ended_at: 200,
    attempts: [{ agent: null, started_at: 10, ended_at: 70, pane_id: null, usage: usage(5), model_window: null }],
    waits: [
      { since: 40, until: 60, reason: 'question' as const },
      { since: 150, until: null, reason: 'blocked' as const },
    ],
    usage: usage(1500, 0.5),
  };
  const t = task(1, { steps: [restarted], waits: [{ since: 300, until: 330, reason: 'checks_failed' }] });
  // 60s + 100s, of which 20s and 50s (to the step's end) waiting.
  expect(stepTime(t, restarted, 1000)).toEqual({ total: 160, waiting: 70 });
  expect(formatTimeSpent({ total: 160, waiting: 70 })).toBe('1m 30s active · 1m 10s waiting');
  expect(formatTimeSpent({ total: 5, waiting: 0 })).toBe('5s active');
  expect(taskTime(t, 1000)).toEqual({ total: 190, waiting: 100 });
  expect(stepTime(t, { ...step('review'), launched: false }, 1000)).toBeNull();
  // A running step counts to now.
  const running = { ...restarted, attempts: [], waits: [], ended_at: null };
  expect(stepTime(task(1, { steps: [running] }), running, 130)).toEqual({ total: 30, waiting: 0 });

  // A wait between attempts, before the next launched, is time spent waiting.
  const relaunched = { ...restarted, waits: [...restarted.waits, { since: 80, until: 90, reason: 'error' as const }] };
  expect(stepTime(t, relaunched, 1000)).toEqual({ total: 170, waiting: 80 });
  // Canceled after a restart, before the new attempt launched.
  const stopped = {
    ...restarted,
    launched: false,
    ended_at: null,
    waits: [{ since: 75, until: 95, reason: 'agent_exited' as const }],
  };
  const canceled = task(1, { phase: 'canceled', finished_at: 120, steps: [stopped] });
  expect(stepTime(canceled, stopped, 1000)).toEqual({ total: 80, waiting: 20 });

  expect(formatStepUsage(null)).toBe('—');
  expect(formatStepUsage(usage(1500, 0.5))).toMatch(/^1\.5K in \/ 10 out · \$0\.50 · 2 tool calls$/);
  expect(formatStepUsage(usage(1500))).not.toContain('$');
});

const mergedPr = (status: 'merged' | 'open') => ({
  forge: 'github' as const,
  number: 1,
  url: '',
  status,
  checks: null,
  failed: [],
  head: null,
  auto_merge: false,
  conflicts: false,
  base: null,
  checks_done: 0,
  checks_total: 0,
});

const after = (id: number, on_cancel: 'cancel' | 'unblock' = 'cancel') => ({ task: id, on_cancel });

test('dependencies are met once merged, and dead once canceled unless they unblock', () => {
  const tasks = [
    task(1, { phase: 'done', pr: mergedPr('merged') }),
    task(2, { phase: 'done' }),
    task(3, { phase: 'canceled' }),
    task(4, { phase: 'draft' }),
  ];
  const states = (deps: { task: number; on_cancel: 'cancel' | 'unblock' }[]) =>
    dependencyLinks({ dependencies: deps }, tasks).map((link) => link.state);
  expect(states([after(1), after(2), after(3, 'unblock'), after(4), after(9)])).toEqual([
    'met',
    'dead',
    'met',
    'waiting',
    'dead',
  ]);
  const blocked = task(5, { phase: 'blocked', dependencies: [after(4), after(1)] });
  expect(waitingSummary(blocked, [...tasks, blocked])).toBe('Blocked by T4 (T4 not started)');
  expect(taskGroup(blocked)).toBe('blocked');
  const dead = task(6, { phase: 'draft', dependencies: [after(9)] });
  expect(waitingSummary(dead, tasks)).toBe('T9 deleted: remove it, or start anyway, to start');
  expect(waitingSummary(task(7), tasks)).toBeNull();
  expect(deadDependencies(dead, tasks)).toBe('T9 deleted: remove it, or start anyway, to start');
  expect(deadDependencies(blocked, tasks)).toBeNull();
  expect(waitingCount(blocked, [...tasks, blocked])).toBe(1);
  expect(waitingCount(task(8, { dependencies: [after(4)] }), tasks)).toBe(0);
});

test("a dependency's status is its upstream's group while live, else how it ended", () => {
  const tasks = [
    task(1, { phase: 'done', pr: mergedPr('merged') }),
    task(2, { phase: 'done' }),
    task(3, { phase: 'canceled' }),
    task(4, { phase: 'draft' }),
    task(5),
  ];
  const status = (deps: { task: number; on_cancel: 'cancel' | 'unblock' }[]) =>
    dependencyLinks({ dependencies: deps }, tasks).map(dependencyStatus);
  expect(
    status([
      after(1),
      after(1, 'unblock'),
      after(2),
      after(2, 'unblock'),
      after(3),
      after(3, 'unblock'),
      after(4),
      after(5),
      after(9),
      after(9, 'unblock'),
    ]),
  ).toEqual([
    { label: 'Merged', shape: 'done' },
    { label: 'Merged', shape: 'done' },
    { label: 'Ended without a merge', shape: 'error' },
    { label: 'Ended without a merge', shape: 'done' },
    { label: 'Canceled', shape: 'error' },
    { label: 'Canceled', shape: 'done' },
    { label: 'Draft', shape: 'pending' },
    { label: 'Running', shape: 'working' },
    { label: 'Deleted', shape: 'error' },
    { label: 'Deleted', shape: 'error' },
  ]);
  // The warning names each dead link's outcome as its row does.
  const mixed = task(6, { phase: 'draft', dependencies: [after(3), after(9), after(2), after(8)] });
  expect(deadDependencies(mixed, tasks)).toBe(
    'T3 canceled, T9, T8 deleted, T2 ended without a merge: remove them, or start anyway, to start',
  );
});

test('only pending tasks block others', () => {
  const draft = task(2, { phase: 'draft', dependencies: [after(1)] });
  for (const upstream of [
    task(1, { phase: 'merged', pr: mergedPr('merged') }),
    task(1, { phase: 'done', pr: mergedPr('merged') }),
    task(1, { phase: 'canceled' }),
  ])
    expect(dependents(upstream, [upstream, draft])).toEqual([]);
  const running = task(1);
  expect(dependents(running, [running, draft]).map((t) => t.id)).toEqual([2]);
});

test('a cancellation carries along cancel links, as the server settles it', () => {
  const tasks = [
    task(1),
    task(2, { phase: 'blocked', dependencies: [after(1)] }),
    task(3, { phase: 'blocked', dependencies: [after(2)] }),
    task(4, { phase: 'blocked', dependencies: [after(2, 'unblock')] }),
    task(5, { phase: 'draft', dependencies: [after(3)] }),
    task(6, { phase: 'blocked', dependencies: [after(1, 'unblock'), after(3)] }),
  ];
  expect(cancelEffects(tasks[0], tasks)).toEqual({ canceled: [2, 3, 6], drafts: [5], unblocked: [4] });
  const merged = task(1, { phase: 'merged', pr: mergedPr('merged') });
  expect(cancelEffects(merged, [merged, ...tasks.slice(1)])).toEqual({ canceled: [], drafts: [], unblocked: [] });
});

test('names the agent in a pane by its last step there', () => {
  const plan = { planner: agy, review: null };
  const at = (kind: Task['steps'][number]['kind'], pane: string) => ({ ...step(kind), pane_id: pane });
  // The planner implements in its own pane, so the pane is both.
  const both = { plan, planner_implements: true, planner_pane: 'p', implementer_pane: 'p' };
  expect(paneRole(task(1, { ...both, steps: [at('plan', 'p')] }), null, 'p').role).toBe('Planner');
  for (const kind of ['implement', 'self_review', 'fix', 'fix_checks', 'resolve_conflicts'] as const) {
    expect(paneRole(task(1, { ...both, steps: [at('plan', 'p'), at(kind, 'p')] }), null, 'p').role).toBe('Implementer');
  }
  expect(paneRole(task(1, { ...both, steps: [at('plan', 'p'), at('revise', 'p')] }), null, 'p').role).toBe('Planner');
  expect(paneRole(task(1, { steps: [at('plan_review', 'r')] }), null, 'r').role).toBe('Plan reviewer');
  expect(paneRole(task(1, { steps: [at('review', 'r')] }), null, 'r')).toEqual({
    role: 'Reviewer',
    agent: agentLabel(codex, [], true),
  });
  // Without a step there: the implementer's pane first, with the planner's agent if it implements.
  expect(paneRole(task(1, { ...both, phase: 'ready' }), null, 'p')).toEqual({
    role: 'Implementer',
    agent: agentLabel(agy),
  });
  expect(paneRole(task(1, { plan, planner_pane: 'p' }), null, 'p')).toEqual({
    role: 'Planner',
    agent: agentLabel(agy),
  });
  expect(paneRole(task(1, { implementer_pane: 'i' }), null, 'i')).toEqual({
    role: 'Implementer',
    agent: agentLabel(emptySpec().implementer!),
  });
  expect(paneRole(task(1, { implementer_pane: 'shell' }), workspace(), 'shell').role).toBe('Implementer');
  expect(paneRole(task(1, { steps: [at('review', 'shell')] }), workspace(), 'shell').role).toBe('Reviewer');
  expect(paneRole(task(1), workspace(), 'shell')).toEqual({ role: 'Shell', agent: null });
});

test("a task's state: merged is a ring, merging still works, and needs you comes first", () => {
  expect(taskState(task(1, { phase: 'merged' }))).toEqual({ shape: 'done', label: 'Merged' });
  expect(taskState(task(2, { phase: 'ready', readiness: 'merged' }))).toEqual({ shape: 'done', label: 'Merged' });
  expect(taskState(task(3, { phase: 'ready', readiness: 'merging' }))).toEqual({ shape: 'working', label: 'Merging' });
  expect(taskState(task(4, { phase: 'merged', attention }))).toEqual({ shape: 'attention', label: 'Needs you' });
});

test('every reason in Needs you has the same severity on the task, active step and problem card', () => {
  const shapes = {
    question: 'attention', agent_error: 'error', blocked: 'attention', agent_exited: 'error',
    pane_closed: 'error', error: 'error', checks_blocked: 'attention', checks_failed: 'error',
    conflicts: 'error', forge_unreachable: 'attention', pr_closed: 'attention', missing: 'error',
    usage_limit: 'attention', task_limit: 'attention',
  } satisfies Record<AttentionReason, 'attention' | 'error'>;
  for (const reason of Object.keys(ATTENTION_LABELS) as AttentionReason[]) {
    const item = task(1, { attention: { ...attention, reason } });
    const shape = shapes[reason];
    expect(taskGroup(item)).toBe('attention');
    expect(taskFailed(item)).toBe(shape === 'error');
    expect(taskState(item)).toEqual({ shape, label: shape === 'error' ? ATTENTION_LABELS[reason] : 'Needs you' });
    expect(stepShape(item, { type: 'step', step: step('implement', false) }, 'active')).toBe(shape);
  }
});

test('questions and failures share a group but keep their own task and step marks', () => {
  const question = task(1, { attention });
  const failed = task(2, { attention: { ...attention, reason: 'agent_error' } });
  const cleanup = task(3, { phase: 'merged', attention: { ...attention, reason: 'error' } });
  expect(groupTasks([question, failed, cleanup])).toEqual([['attention', [cleanup, failed, question]]]);
  expect(taskState(failed)).toEqual({ shape: 'error', label: 'Agent error' });
  expect(taskState(cleanup)).toEqual({ shape: 'error', label: 'Error' });
  expect(taskState(task(4, { phase: 'ready', readiness: 'merge_failed' }))).toEqual({ shape: 'error', label: 'Merge failed' });
  const row = { type: 'step' as const, step: step('implement', false) };
  expect(stepShape(question, row, 'active')).toBe('attention');
  expect(stepShape(failed, row, 'active')).toBe('error');
  expect(stepShape(failed, row, 'planned')).toBe('pending');
  expect(stepShape(failed, { type: 'checks', round: round(1, 'failed') }, 'done')).toBe('error');
  const ready = task(5, { phase: 'ready', readiness: 'mergeable' });
  expect(stepShape(ready, { type: 'merge' }, 'active')).toBe('ready');
});

test('a confirmed merge stays done through cleanup, even when the task needs help', () => {
  const error = { ...attention, reason: 'error' as const };
  const merged = task(1, { phase: 'merged', pr: mergedPr('merged') });
  const blocked = { ...merged, attention: error };
  const done = { ...merged, phase: 'done' as const };
  for (const item of [merged, blocked, done, { ...merged, phase: 'ready' as const, readiness: 'merged' as const }]) {
    const { row, progress } = taskRows(item).at(-1)!;
    expect(row.type).toBe('merge');
    expect(progress).toBe('done');
    expect(stepShape(item, row, progress)).toBe('done');
  }
  expect(mergeSummary(merged)).toBe('Merged · cleaning up');
  expect(mergeSummary(blocked)).toBe('Merged · cleanup blocked');
  expect(taskState(blocked).shape).toBe('error');
  expect(mergeSummary(done)).toBe('Merged');

  const refused = task(2, {
    phase: 'ready', readiness: 'merge_failed', attention: error, pr: openPr,
    steps: [step('implement')], check_rounds: [round(1, 'passed')],
  });
  const { row, progress } = taskRows(refused).at(-1)!;
  expect(row.type).toBe('merge');
  expect(stepShape(refused, row, progress)).toBe('error');
  expect(mergeSummary(refused)).toBe('Waiting for you');
});

test('recent rows name their state, also where two share a shape', () => {
  const epic = (id: number, state: 'open' | 'closed') => ({ id, title: `Epic ${id}`, state }) as EpicView;
  const tasks = [task(1, { phase: 'draft' }), task(2, { phase: 'blocked' }), task(3, { epic: 1 })];
  const state = {
    epics: [epic(1, 'open'), epic(2, 'open'), epic(3, 'closed')],
    tasks,
    workspaces: [],
    allSessions: [],
    agentPanes: new Set<string>(),
  };
  const places: RecentItem[] = [
    { kind: 'task', id: 1 },
    { kind: 'task', id: 2 },
    { kind: 'task', id: 9 },
    { kind: 'epic', id: 1 },
    { kind: 'epic', id: 2 },
    { kind: 'epic', id: 3 },
  ];
  const ladder = createLadder(state);
  const data = { ...state, sessions: [], memberNames: new Map() };
  expect(recentRows(places, ladder, data).map(row => row.name)).toEqual([
    'T1 Task T1, Draft',
    'T2 Task T2, Blocked',
    'E1 Epic 1, Open',
    'E2 Epic 2, Idle',
    'E3 Epic 3, Closed',
  ]);
  const results = recentResults(ladder, data, places);
  expect(results.map(({ entry }) => [entry.kindLabel, entry.state?.shape, entry.state?.label])).toEqual([
    ['T1', 'pending', 'Draft'],
    ['T2', 'pending', 'Blocked'],
    ['E1', 'working', 'Open'],
    ['E2', 'done', 'Idle'],
    ['E3', 'done', 'Closed'],
  ]);
});
