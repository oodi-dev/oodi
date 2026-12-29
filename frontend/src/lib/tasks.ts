import type {
  AcceptMode,
  AgentCli,
  AgentUsage,
  AgentSpec,
  AttentionReason,
  ChecksRound,
  Dependency,
  MergeMode,
  PaneSnapshot,
  Permissions,
  ProfileTaskSpec,
  Queued,
  Readiness,
  Recovery,
  ReviewStage,
  ServerMessage,
  Slots,
  SessionSnapshot,
  StepView as Step,
  StepKind,
  TaskView as Task,
  Task as TaskDetail,
  TaskProfile,
  TaskRequest,
  TaskSpec,
  Wait,
  Workspace,
} from '../generated/protocol';
import { cliLabel } from './agents';
import { FORGES } from './forges';
import { formatCost, formatTokens } from './agentUsage';
import type { ProgressStep } from '../ui/TaskProgress';
import type { StateShape } from '../ui/StateDot';

export function applyTasks(previous: Task[], message: Extract<ServerMessage, { type: 'tasks' }>): Task[] {
  const { tasks, replace, order } = message;
  if (replace) return tasks;
  const changed = new Map(tasks.map((task) => [task.id, task]));
  if (!order) return changed.size ? previous.map((task) => changed.get(task.id) ?? task) : previous;
  // The server lists all surviving IDs, including any additions in this update.
  const byId = new Map(previous.map((task) => [task.id, task]));
  return order.map((id) => changed.get(id) ?? byId.get(id)!);
}

/** The same authenticated detail that task show reads. */
export async function loadTaskDetails(id: number, signal: AbortSignal): Promise<TaskDetail | null> {
  try {
    const response = await fetch(`/api/tasks/${id}`, { signal, cache: 'no-store' });
    if (!response.ok) return null;
    const task: TaskDetail = await response.json();
    return task.id === id && typeof task.body === 'string' && Array.isArray(task.steps) ? task : null;
  } catch {
    return null;
  }
}

export type TaskGroup =
  | 'attention'
  | 'draft'
  | 'blocked'
  | 'running'
  | 'queued'
  | 'checks'
  | 'merging'
  | 'accepting'
  | 'ready'
  | 'accept'
  | 'cleanup'
  | 'finished';

export const TASK_GROUP_LABELS: Record<TaskGroup, string> = {
  attention: 'Needs you',
  draft: 'Drafts',
  blocked: 'Blocked',
  running: 'Running',
  queued: 'Queued',
  checks: 'Running checks',
  merging: 'Merging',
  accepting: 'Accepting',
  ready: 'Ready to merge',
  accept: 'Ready to accept',
  cleanup: 'Ready to clean up',
  finished: 'Finished',
};

/** Each group's state shape, also the nav's for recent tasks. */
export const GROUP_SHAPE: Record<TaskGroup, StateShape> = {
  attention: 'attention',
  draft: 'pending',
  blocked: 'pending',
  running: 'working',
  queued: 'pending',
  checks: 'working',
  merging: 'working',
  accepting: 'working',
  ready: 'ready',
  accept: 'ready',
  cleanup: 'done',
  finished: 'done',
};

const FAILURES = new Set<AttentionReason>([
  'error',
  'agent_error',
  'checks_failed',
  'conflicts',
  'agent_exited',
  'pane_closed',
  'missing',
]);

/** Whether a task in Needs you stopped on a failure. */
export function taskFailed(task: Task): boolean {
  return task.attention ? FAILURES.has(task.attention.reason) : task.readiness === 'merge_failed';
}

/** A task's state shape and what it's called, for one task rather than a group. */
export function taskState(task: Task): { shape: StateShape; label: string } {
  const group = taskGroup(task);
  if (group === 'attention' && taskFailed(task)) return { shape: 'error', label: taskStatus(task) };
  // Merged is done, though oodi still cleans up after it.
  if (group === 'merging' && (task.phase === 'merged' || task.readiness === 'merged'))
    return { shape: 'done', label: 'Merged' };
  return { shape: GROUP_SHAPE[group], label: group === 'draft' ? 'Draft' : TASK_GROUP_LABELS[group] };
}

/**
 * By need for attention: waiting for the user (`waitsOnUser`), going on by themselves (closest to done first),
 * queued for a slot, blocked, then what can wait.
 */
const GROUP_ORDER: TaskGroup[] = [
  'attention',
  'ready',
  'accept',
  'merging',
  'accepting',
  'checks',
  'running',
  'queued',
  'blocked',
  'cleanup',
  'draft',
  'finished',
];

/** How a pull request task can merge. */
export const MERGE_OPTIONS: { value: MergeMode; label: string }[] = [
  { value: 'manual', label: 'I merge the pull request' },
  { value: 'auto', label: 'Merge once checks pass' },
  { value: 'auto_unchecked', label: 'Merge without waiting for checks' },
];

export const MERGE_TIP =
  'Merge without waiting for checks: oodi merges as soon as the last step is done. CI still runs, but checks may fail after the merge, when the task is already cleaned up and nobody is assigned to fix it. Tasks that depend on this one start as soon as it merges. Rules on the forge, such as required checks, still apply.';

/** Who accepts a report. */
export const ACCEPT_OPTIONS: { value: AcceptMode; label: string }[] = [
  { value: 'manual', label: 'I accept the report' },
  { value: 'auto', label: 'Accept once the work is done' },
];

export const ACCEPT_TIP =
  'Accept once the work is done: oodi accepts the report after the last step and removes the worktree, so tasks that depend on it can start and an epic’s planner hears of it while you’re away. The report stays readable. If that would lose changes or commits, or stop a program, oodi leaves the report for you. It waits while an agent has a request for you.';

/** Whether oodi accepts the ready report by itself, as `Task::accepts_itself` judges it. */
const acceptsItself = (task: Task): boolean =>
  task.phase === 'ready' &&
  task.outcome?.type === 'report' &&
  task.outcome.accept === 'auto' &&
  !task.attention &&
  !!reportId(task);

/** Whether oodi waits for the pull request's checks, as `Outcome::waits_for_checks` judges it. */
export const waitsForChecks = (task: Pick<Task, 'outcome'>): boolean =>
  !(task.outcome?.type === 'pull_request' && task.outcome.merge === 'auto_unchecked');

/** The round of checks since the last step, as the server judges it. */
export function currentRound(task: Pick<Task, 'check_rounds' | 'steps'>): ChecksRound | null {
  const round = task.check_rounds[task.check_rounds.length - 1];
  return round?.after === task.steps.length ? round : null;
}

/** Whether the current pull request head passed its checks. */
function checksPassed(task: Task): boolean {
  const round = currentRound(task);
  return round?.state === 'passed' && round.head === task.pr?.head;
}

function mergeRequested(task: Task): boolean {
  return task.merge_requested_at != null || !!task.pr?.auto_merge;
}

/** Ready tasks' groups by the server's judgment. */
const READINESS_GROUPS: Record<Readiness, TaskGroup> = {
  // Without a pull request, the branch waits for the user.
  report: 'accept',
  no_pr: 'cleanup',
  merged: 'merging',
  closed: 'attention',
  // oodi works on these: a conflict or fix step comes.
  conflicts: 'running',
  checks_failed: 'running',
  checks_stopped: 'running',
  checks_running: 'checks',
  checks_waiting: 'checks',
  draft: 'attention',
  merging: 'merging',
  // Held with an error until the user retries.
  merge_failed: 'attention',
  mergeable: 'ready',
  // Attention says why: the forge can't find the pull request.
  unreachable: 'attention',
};

/** Whether a ready task is ready to merge or merging, as `Readiness::ready` judges it; else oodi still works on it. */
export const mergeable = (readiness: Readiness | null) =>
  readiness === 'report' ||
  readiness === 'no_pr' ||
  readiness === 'merged' ||
  readiness === 'merging' ||
  readiness === 'mergeable';

/** The server selects the latest complete delivery, skipping findings and marked-done steps. */
export const reportId = (task: Task): string | null =>
  task.report_step == null ? null : (task.steps[task.report_step]?.report_id ?? null);

export const reportText = (task: Task, detail: TaskDetail | null | undefined): string | null =>
  task.report_step == null ? null : (detail?.steps[task.report_step]?.report?.summary ?? null);

export function taskGroup(task: Task): TaskGroup {
  if (task.attention && task.phase !== 'done' && task.phase !== 'canceled') return 'attention';
  switch (task.phase) {
    case 'draft':
      return 'draft';
    case 'blocked':
      return 'blocked';
    case 'setup':
    case 'running':
      return task.queued ? 'queued' : 'running';
    case 'merged':
      return 'merging';
    case 'ready':
      if (task.readiness === 'report' && !reportId(task)) return 'attention';
      if (acceptsItself(task)) return 'accepting';
      return task.readiness ? READINESS_GROUPS[task.readiness] : 'checks';
    case 'done':
    case 'canceled':
      return 'finished';
  }
}

/**
 * Tasks by group in display order, skipping empty groups: newest first within a group,
 * or oldest first (`order: 'oldest'`), as an epic lists its plan. Queued ones are in line.
 */
export function groupTasks(
  tasks: Task[],
  { order = 'newest' }: { order?: 'newest' | 'oldest' } = {},
): [TaskGroup, Task[]][] {
  const groups = new Map<TaskGroup, Task[]>();
  const sign = order === 'newest' ? -1 : 1;
  for (const task of [...tasks].sort((a, b) => sign * (a.id - b.id))) {
    const group = taskGroup(task);
    groups.set(group, [...(groups.get(group) ?? []), task]);
  }
  const place = (task: Task) => task.queue_position ?? Infinity;
  groups.get('queued')?.sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
  return GROUP_ORDER.flatMap((group) => {
    const members = groups.get(group);
    return members ? [[group, members] as [TaskGroup, Task[]]] : [];
  });
}

/** How many more finished tasks the list renders at a time. */
export const FINISHED_BATCH = 20;

/**
 * `groups` with only the first `limit` finished tasks, more if `keep` comes later,
 * so a selected task is always shown. `limit` is the one applied, `hidden` the rest.
 */
export function capFinished(
  groups: [TaskGroup, Task[]][],
  limit: number,
  keep: number | null,
): { groups: [TaskGroup, Task[]][]; limit: number; hidden: number } {
  const finished = groups.find(([group]) => group === 'finished')?.[1] ?? [];
  const kept = keep === null ? -1 : finished.findIndex((task) => task.id === keep);
  const applied = Math.max(limit, kept + 1);
  return {
    groups: groups.map(([group, members]) => [group, group === 'finished' ? members.slice(0, applied) : members]),
    limit: applied,
    hidden: Math.max(0, finished.length - applied),
  };
}

/** Whether the task's state needs the user, independent of live agent requests. */
export function waitsOnUser(task: Task): boolean {
  const group = taskGroup(task);
  return group === 'attention' || group === 'ready' || group === 'accept';
}

/** Effort levels each CLI accepts; empty means its default. */
export const EFFORTS: Record<AgentCli, string[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  agy: ['low', 'medium', 'high', 'xhigh', 'max'],
  // Copilot forwards unsupported efforts to the provider. Only offer advertised levels.
  copilot: [],
  // What Grok models with an effort setting share; some have none.
  grok: ['low', 'medium', 'high'],
  // OpenCode exposes effort only in a live ACP session.
  opencode: [],
};

/** A task's approval modes, as `[tasks] permissions` names them. */
export const PERMISSION_OPTIONS: { value: Permissions; label: string }[] = [
  { value: 'ask', label: 'Ask' },
  { value: 'accept-edits', label: 'Accept edits' },
  { value: 'auto', label: 'Auto' },
  { value: 'bypass', label: 'Bypass' },
];

export const permissionsLabel = (permissions: Permissions) =>
  PERMISSION_OPTIONS.find((p) => p.value === permissions)?.label ?? permissions;

export const PERMISSIONS_TIP =
  "When the task's agents ask before acting, for every agent of the task. Ask: before edits and commands; each request is an attention notice that stalls the step until you answer. Accept edits: edits files without asking, asks before commands. Auto: the agent's own auto mode decides what needs approval. OpenCode approves everything except explicit denials. In terminals, Copilot uses its configured interactive default for both Ask and Auto. Bypass: never asks, and runs directly on this host with no sandbox (tasks never run in sandboxed sessions), so an agent can change or delete anything you can.";

/** The CLI, models reported by its requests (the most used first) or the model requested, and effort. */
export function agentLabel(agent: AgentSpec, used: string[] = [], launched = false): string {
  const model = used.length
    ? used.join(', ')
    : agent.model
      ? launched
        ? `${agent.model} requested`
        : agent.model
      : launched
        ? 'model unknown'
        : 'default model';
  return [cliLabel(agent.cli), model, agent.effort && `${agent.effort} effort`].filter(Boolean).join(' · ');
}

/** The parts of a task, each with its own color. */
export type TaskStage = 'plan' | 'implement' | 'research' | 'review' | 'merge' | 'report';

export const STAGE_LABELS: Record<TaskStage, string> = {
  plan: 'Planning',
  research: 'Research',
  report: 'Report',
  implement: 'Implementation',
  review: 'Reviews',
  merge: 'Pull request',
};

export const STAGE_COLORS: Record<TaskStage, 'purple' | 'blue' | 'orange' | 'teal'> = {
  plan: 'purple',
  research: 'blue',
  report: 'teal',
  implement: 'blue',
  review: 'orange',
  merge: 'teal',
};

export function stepStage(kind: StepKind, report = false): TaskStage {
  switch (kind) {
    case 'plan':
    case 'plan_review':
    case 'revise':
      return 'plan';
    case 'implement':
      return report ? 'research' : 'implement';
    case 'review':
    case 'self_review':
    case 'fix':
      return 'review';
    case 'fix_checks':
    case 'resolve_conflicts':
      return 'merge';
  }
}

export function stepLabel(step: Pick<Step, 'kind' | 'stage'>, report = false): string {
  const stage = (step.stage ?? 0) + 1;
  switch (step.kind) {
    case 'plan':
      return 'Plan';
    case 'plan_review':
      return 'Review plan';
    case 'revise':
      return 'Revise plan';
    case 'implement':
      return report ? 'Research' : 'Implement';
    case 'review':
    case 'self_review':
      return `Review ${stage}`;
    case 'fix':
      return report ? `Revise ${stage}` : `Fix review ${stage}`;
    case 'fix_checks':
      return 'Fix checks';
    case 'resolve_conflicts':
      return 'Resolve conflicts';
  }
}

/** Every step the task will take if each review finds something to fix. */
export function plannedSteps(task: Pick<Task, 'stages' | 'plan'>): Pick<Step, 'kind' | 'stage'>[] {
  const steps: Pick<Step, 'kind' | 'stage'>[] = [];
  if (task.plan) {
    steps.push({ kind: 'plan', stage: null });
    if (task.plan.review) {
      steps.push({ kind: 'plan_review', stage: null });
      if (task.plan.review.reviser === 'planner') steps.push({ kind: 'revise', stage: null });
    }
  }
  steps.push({ kind: 'implement', stage: null });
  task.stages.forEach((stage: ReviewStage, index) => {
    steps.push({ kind: stage.reviewer ? 'review' : 'self_review', stage: index });
    // The implementer fixes what it finds itself as it reviews.
    if (stage.reviewer && stage.fixer === 'implementer') steps.push({ kind: 'fix', stage: index });
  });
  return steps;
}

/** Steps taken, then those still planned: a fix (or revision) only while its review may find something. */
export function stepRows(task: Task): (Step | Pick<Step, 'kind' | 'stage'>)[] {
  const taken = task.steps;
  const ended = (kind: StepKind, stage: number | null) =>
    taken.some((s) => s.kind === kind && s.stage === stage && s.ended_at != null);
  const rest = plannedSteps(task).filter(
    (p) =>
      !taken.some((s) => s.kind === p.kind && s.stage === p.stage) &&
      !(p.kind === 'fix' && ended('review', p.stage)) &&
      !(p.kind === 'revise' && ended('plan_review', null)),
  );
  return [...taken, ...rest];
}

/** The agent that carries out a step, taken or planned. */
export function stepAgent(task: Task, step: Step | Pick<Step, 'kind' | 'stage'>): AgentSpec | null {
  if ('agent' in step) return step.agent;
  switch (step.kind) {
    case 'plan':
    case 'revise':
      return task.plan?.planner ?? null;
    case 'plan_review':
      return task.plan?.review?.reviewer ?? null;
    case 'review':
      return task.stages[step.stage ?? 0]?.reviewer ?? task.implementer;
    default:
      return task.implementer;
  }
}

export const MAX_STAGES = 8;

/** How many review stages have started, as the server counts them: the rest may be removed. */
export const stagesStarted = (task: Pick<Task, 'steps'>) =>
  Math.max(0, ...task.steps.map((s) => (s.stage == null ? 0 : s.stage + 1)));

/** Started, but nothing is set up yet, so it can go back to a draft, as `Task::unstarted` judges it. */
export const unstarted = (task: Pick<Task, 'phase' | 'queued' | 'workspace'>) =>
  task.phase === 'blocked' || (task.phase === 'setup' && !!task.queued && task.workspace === null);

/** Whether review stages may be added to the task, or removed from it, now. */
export const canChangeStages = (task: Task) =>
  task.phase !== 'draft' &&
  !unstarted(task) &&
  task.phase !== 'merged' &&
  task.phase !== 'done' &&
  task.phase !== 'canceled' &&
  task.pr?.status !== 'merged';

/** Whether the step goes to an agent already running from an earlier one, as the server decides. */
export function followsUp(task: Pick<Task, 'planner_implements'>, kind: StepKind): boolean {
  return (
    ['revise', 'self_review', 'fix', 'fix_checks', 'resolve_conflicts'].includes(kind) ||
    (kind === 'implement' && task.planner_implements)
  );
}

/** Whether agents, checks, or oodi are at work on the task, rather than it waiting for someone. */
export function taskIsActive(task: Task): boolean {
  if (task.attention || task.queued) return false;
  switch (task.phase) {
    case 'setup':
    case 'merged':
      return true;
    case 'running':
      return !!task.steps[task.steps.length - 1]?.launched;
    case 'ready':
      return ['checks', 'merging', 'accepting'].includes(taskGroup(task));
    default:
      return false;
  }
}

/** Stages in pipeline order. */
export const STAGES: TaskStage[] = ['plan', 'implement', 'research', 'review', 'merge', 'report'];

/**
 * The stage a started, unfinished task is in: its current step's, else (setup,
 * blocked) the first it plans; past the steps, the pull request's. Null for
 * drafts and finished tasks, merged ones included.
 */
export function taskStage(task: Task): TaskStage | null {
  switch (task.phase) {
    case 'draft':
    case 'merged':
    case 'done':
    case 'canceled':
      return null;
    case 'ready':
      if (task.outcome?.type === 'report') return 'report';
      return task.pr?.status === 'merged' ? null : 'merge';
    default:
      return stepStage(
        (task.steps[task.steps.length - 1] ?? plannedSteps(task)[0]).kind,
        task.outcome?.type === 'report',
      );
  }
}

const STAGE_PHRASES: Record<TaskStage, string> = {
  plan: 'planning',
  research: 'researching',
  report: 'awaiting acceptance',
  implement: 'implementing',
  review: 'in review',
  merge: 'at the pull request',
};

/** Whether the task is still to finish: merged, done, and canceled tasks are finished. */
export const unfinished = (task: Task) => !['merged', 'done', 'canceled'].includes(task.phase);

/** Started tasks by stage, with queued and blocked ones counted separately, then the drafts. */
export function taskCounts(tasks: Task[]) {
  const stages = new Map<TaskStage, number>();
  let started = 0;
  let drafts = 0;
  let queued = 0;
  let blocked = 0;
  let missingReports = 0;
  for (const task of tasks) {
    if (task.phase === 'draft') drafts++;
    const stage = taskStage(task);
    if (!stage) continue;
    started++;
    if (task.phase === 'blocked') blocked++;
    else if (taskGroup(task) === 'queued') queued++;
    else if (stage === 'report' && !reportId(task)) missingReports++;
    else stages.set(stage, (stages.get(stage) ?? 0) + 1);
  }
  const counts = STAGES.flatMap((stage) => {
    const count = stages.get(stage);
    return count ? [`${count} ${STAGE_PHRASES[stage]}`] : [];
  });
  if (missingReports) counts.push(`${missingReports} missing a report`);
  if (queued) counts.push(`${queued} queued`);
  if (blocked) counts.push(`${blocked} blocked`);
  if (drafts) counts.push(`${drafts} ${drafts === 1 ? 'draft' : 'drafts'}`);
  return { started, summary: [`${started} started`, ...counts].join(', ') };
}

export const ATTENTION_LABELS: Record<AttentionReason, string> = {
  question: 'Waiting for an answer',
  agent_error: 'Agent error',
  blocked: 'Waiting for a decision',
  agent_exited: 'Agent stopped',
  pane_closed: 'Pane closed',
  error: 'Error',
  checks_blocked: 'Checks held up',
  checks_failed: 'Checks failed',
  conflicts: 'Conflicts',
  forge_unreachable: 'Forge unreachable',
  pr_closed: 'Pull request closed',
  missing: 'Repository or worktree gone',
  usage_limit: 'Usage limit',
  task_limit: 'Task limit',
};

const ORDINALS = new Intl.PluralRules('en', { type: 'ordinal' });
const SUFFIXES: Partial<Record<Intl.LDMLPluralRule, string>> = { one: 'st', two: 'nd', few: 'rd' };

/** "1st", "2nd", "11th". */
const ordinal = (n: number) => `${n}${SUFFIXES[ORDINALS.select(n)] ?? 'th'}`;

const RECOVERIES: Record<Recovery, string> = {
  failed_checks: 'fix checks',
  conflicts: 'resolve conflicts',
  review: 'start its review',
};

/** What a queued task waits for, and its place in line: "Waiting for a task slot to fix checks · 1st in line". */
export function queueStatus(task: Pick<Task, 'queued' | 'queue_position'>): string | null {
  if (!task.queued) return null;
  const { recovery } = task.queued;
  const status = `Waiting for a task slot${recovery ? ` to ${RECOVERIES[recovery]}` : ''}`;
  return task.queue_position === null ? status : `${status} · ${ordinal(task.queue_position)} in line`;
}

/** "2 of 2 active": tasks holding a slot, of how many. */
export const slotsText = (slots: Slots) => `${slots.active} of ${slots.limit} active`;

export const SLOTS_TIP =
  '[tasks] max-active in the config file limits how many tasks set up or work at once, across epics. A task keeps its slot while it waits for you or a usage limit. Tasks waiting for dependencies, checks, a merge, or acceptance take none. Fixing checks, resolving conflicts, and added reviews go first, then new tasks, the longest waiting first.';

/** A resume time in this browser's zone, with the day when it isn't today. */
export function resumeTime(seconds: number): string {
  const at = new Date(seconds * 1000);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (at.toDateString() === new Date().toDateString()) return time;
  return `${at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}

/** What the task waits for while a usage limit runs out: its agent's resume, or the next launch. */
export function limitStatus(task: Pick<Task, 'limit_wait'>): string | null {
  const wait = task.limit_wait;
  if (!wait) return null;
  return wait.step != null
    ? `Usage limit reached · resumes at ${resumeTime(wait.until)}`
    : `${cliLabel(wait.agent)} usage limit reached · continues at ${resumeTime(wait.until)}`;
}

/** A row of the Steps list: a step, a round of the pull request's checks, or its merge. */
export type TaskRow =
  | { type: 'step'; step: Step | Pick<Step, 'kind' | 'stage'> }
  /** `round` is null until the server records one. */
  | { type: 'checks'; round: ChecksRound | null }
  | { type: 'merge' };

export type RowProgress = 'done' | 'active' | 'planned';

/** An active step shares the task state. A check keeps its result through retries. */
export function stepShape(task: Task, row: TaskRow, progress: RowProgress): StateShape {
  if (row.type === 'checks' && row.round?.state === 'failed') return 'error';
  if (progress === 'active') return taskState(task).shape;
  return progress === 'done' ? 'done' : 'pending';
}

export const rowStage = (row: TaskRow, report = false): TaskStage =>
  row.type === 'step' ? stepStage(row.step.kind, report) : 'merge';

/**
 * Steps taken, each followed by the checks on what it pushed, then those
 * still planned, then the checks and merge to come. Rows are done, then at
 * most one active, then planned.
 */
export function taskRows(task: Task): { row: TaskRow; progress: RowProgress }[] {
  const rows: { row: TaskRow; progress: RowProgress }[] = [];
  const taken = task.steps.length;
  const current = currentRound(task);
  const waits = waitsForChecks(task);
  stepRows(task).forEach((step, index) => {
    const ended = 'ended_at' in step && step.ended_at != null;
    const running = task.phase === 'running' && !task.queued && index === taken - 1;
    rows.push({ row: { type: 'step', step }, progress: ended ? 'done' : running ? 'active' : 'planned' });
    if (index >= taken) return;
    for (const round of task.check_rounds.filter((r) => r.after === index + 1)) {
      const underway =
        round === current &&
        task.phase === 'ready' &&
        (task.pr?.status === 'open' || task.pr?.status === 'draft') &&
        round.state !== 'passed' &&
        waits;
      rows.push({
        row: { type: 'checks', round },
        progress: underway ? 'active' : 'done',
      });
    }
  });
  if (!task.pr) return rows;
  const merged = task.pr.status === 'merged';
  const finished = task.phase === 'done' || task.phase === 'canceled';
  if (merged || finished || task.pr.status === 'closed') {
    if (merged) rows.push({ row: { type: 'merge' }, progress: 'done' });
    return rows;
  }
  // Planned, or about to be recorded for a task just ready.
  if (!current) {
    const ready = waits ? 'active' : 'done';
    rows.push({ row: { type: 'checks', round: null }, progress: task.phase === 'ready' ? ready : 'planned' });
  }
  const merging = task.phase === 'ready' && !task.pr.conflicts && (!waits || checksPassed(task));
  rows.push({ row: { type: 'merge' }, progress: merging ? 'active' : 'planned' });
  return rows;
}

/** Count completed rounds, including those followed by a fix, in Steps order. */
export function taskProgress(task: Task, rows: ReturnType<typeof taskRows>, requesting: boolean): ProgressStep[] {
  const report = task.outcome.type === 'report';
  const live = unfinished(task);
  const waits = waitsForChecks(task);
  const active = requesting || waitsOnUser(task) ? 'needs' : 'running';
  const steps: ProgressStep[] = [];
  for (const { row, progress } of rows) {
    if (!live && progress !== 'done') continue;
    let label: string;
    if (row.type === 'step') {
      const { step } = row;
      // A review might require a fix or revision. Wait until the runner adds it.
      if (!('agent' in step) && (step.kind === 'fix' || step.kind === 'revise')) continue;
      label = stepLabel(step, report);
    } else if (row.type === 'checks') {
      // Steps keeps interrupted rounds for history. They have no result to count.
      if (row.round?.state === 'stopped') continue;
      if (!waits && (!row.round || row.round.state === 'waiting' || row.round.state === 'running')) continue;
      label = 'Checks';
    } else {
      label = 'Merge';
    }
    steps.push({ label, kind: progress === 'done' ? 'finished' : progress === 'active' ? active : 'remaining' });
  }
  if (report && (task.accepted || live)) {
    steps.push({
      label: task.phase === 'ready' && !reportId(task) ? 'Report' : 'Accept report',
      kind: task.accepted ? 'finished' : task.phase === 'ready' ? active : 'remaining',
    });
  } else if (!report && live && task.readiness !== 'no_pr' && (!task.pr || task.pr.status === 'closed')) {
    // Show the planned outcome before the PR opens and while a closed PR needs attention.
    if (!task.pr && waits) steps.push({ label: 'Checks', kind: 'remaining' });
    steps.push({ label: 'Merge', kind: 'remaining' });
  }
  // Setup errors and blocked merges can leave no active row.
  if (live && active === 'needs' && !steps.some((step) => step.kind === 'needs')) {
    const next = steps.find((step) => step.kind === 'remaining');
    if (next) next.kind = 'needs';
  }
  return steps;
}

export type RowTiming = { startedAt: number } | { seconds: number };

/** The time a row took or has taken so far, if it has started. */
export function rowTiming(task: Task, row: TaskRow): RowTiming | null {
  const timing = (start: number, end: number | null): RowTiming =>
    end == null ? { startedAt: start } : { seconds: end - start };
  switch (row.type) {
    case 'step':
      return 'launched' in row.step && row.step.launched
        ? timing(row.step.started_at, row.step.ended_at ?? task.finished_at)
        : null;
    case 'checks':
      return row.round && timing(row.round.started_at, row.round.ended_at);
    case 'merge':
      if (task.merge_duration != null) return { seconds: task.merge_duration };
      return task.merge_requested_at != null && task.phase === 'ready' ? { startedAt: task.merge_requested_at } : null;
  }
}

/** Seconds spent, and the part of them waiting for the user. */
export interface TimeSpent {
  total: number;
  waiting: number;
}

/** A queued task's wait so far, recorded in `task.waits` once it has a slot. */
export const slotWait = ({ since }: Queued): Wait => ({ since, until: null, reason: 'task_limit' });

/** Seconds `waits` took within [start, end]. */
function waited(waits: Wait[], start: number, end: number): number {
  return waits.reduce((sum, w) => sum + Math.max(0, Math.min(w.until ?? end, end) - Math.max(w.since, start)), 0);
}

/**
 * A step's time over all its attempts, until it ended (or the task did, or `now`); null before it started.
 * Waits between attempts, before a restarted step launched again, count as time too.
 */
export function stepTime(task: Task, step: Step, now: number): TimeSpent | null {
  const end = step.ended_at ?? task.finished_at ?? now;
  const spans = step.attempts.map((a): [number, number] => [a.started_at, a.ended_at]);
  if (step.launched) spans.push([step.started_at, end]);
  if (!spans.length) return null;
  let total = 0;
  let waiting = 0;
  for (const [start, stop] of spans) {
    total += Math.max(0, stop - start);
    waiting += Math.min(Math.max(0, stop - start), waited(step.waits, start, stop));
  }
  const gaps = Math.max(0, waited(step.waits, spans[0][0], end) - waiting);
  return { total: total + gaps, waiting: waiting + gaps };
}

/** The task's time in its steps, plus its waits outside them. */
export function taskTime(task: Task, now: number): TimeSpent | null {
  const times = task.steps.map((step) => stepTime(task, step, now)).filter((t) => t !== null);
  if (!times.length) return null;
  const waits = task.queued ? [...task.waits, slotWait(task.queued)] : task.waits;
  const outside = waited(waits, task.created_at, task.finished_at ?? now);
  return {
    total: times.reduce((sum, t) => sum + t.total, 0) + outside,
    waiting: times.reduce((sum, t) => sum + t.waiting, 0) + outside,
  };
}

/** "12m 5s active · 3m 0s waiting", leaving out no waiting. */
export function formatTimeSpent({ total, waiting }: TimeSpent): string {
  const active = `${formatDuration(total - waiting)} active`;
  return waiting >= 1 ? `${active} · ${formatDuration(waiting)} waiting` : active;
}

/** "1.2M in / 45K out · $1.20 · 23 tool calls"; "—" without telemetry, and no cost unless reported. */
export function formatStepUsage(usage: AgentUsage | null): string {
  if (!usage) return '—';
  const parts = [`${formatTokens(usage.input_tokens)} in / ${formatTokens(usage.output_tokens)} out`];
  if (usage.cost_usd !== null) parts.push(formatCost(usage.cost_usd, 2));
  parts.push(`${formatTokens(usage.tool_calls)} tool ${usage.tool_calls === 1 ? 'call' : 'calls'}`);
  return parts.join(' · ');
}

/** A duration, to the second under an hour: "45s", "12m 5s", "1h 5m", "2d 3h". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(s / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (minutes < 1) return `${s}s`;
  if (hours < 1) return `${minutes}m ${s % 60}s`;
  if (days < 1) return `${hours}h ${minutes % 60}m`;
  return `${days}d ${hours % 24}h`;
}

/** How a round of checks went, in a few words. Without `waits`, the task merges whatever they say. */
export function checksSummary(round: ChecksRound | null, waits = true): string {
  if (!waits && round?.state !== 'passed' && round?.state !== 'failed') {
    const progress = round?.total ? `${round.done} of ${round.total} done` : null;
    const failures = round?.failed.length ? `${round.failed.length} failed` : null;
    return [[progress, failures].filter(Boolean).join(', '), 'Not waited for'].filter(Boolean).join(' · ');
  }
  if (!round || round.state === 'waiting') return 'Waiting for checks to start';
  const { done, total, failed } = round;
  const failures = failed.length ? `, ${failed.length} failed` : '';
  switch (round.state) {
    case 'running':
      if (!total) return 'Checks pending';
      return done === total ? `${total} done · Checks pending` : `${done} of ${total} done${failures}`;
    case 'passed':
      return total ? `${total} passed` : 'None ran';
    case 'failed':
      return `${failed.length} of ${total} failed`;
    case 'stopped':
      return total ? `Stopped at ${done} of ${total} done${failures}` : 'Stopped';
  }
}

/** Where the pull request's merge stands, in a few words. */
export function mergeSummary(task: Task): string {
  if (task.pr?.status === 'merged') {
    if (task.phase === 'done' || task.phase === 'canceled') return 'Merged';
    return task.attention ? 'Merged · cleanup blocked' : 'Merged · cleaning up';
  }
  if (task.pr?.conflicts) return 'After conflicts are resolved';
  if (mergeRequested(task)) return `Requested · ${FORGES[task.pr?.forge ?? 'github'].name} merges it once it can`;
  const mode = task.outcome.type === 'pull_request' ? task.outcome.merge : 'manual';
  if (task.phase === 'ready' && (mode === 'auto_unchecked' || checksPassed(task))) {
    if (task.pr?.status === 'draft') return 'Waiting for you to mark the pull request ready';
    if (task.readiness === 'merge_failed') return 'Waiting for you';
    return mode === 'manual' ? 'Waiting for you to merge' : 'Merging';
  }
  switch (mode) {
    case 'manual':
      return 'By you, once checks pass';
    case 'auto':
      return 'Automatic, once checks pass';
    case 'auto_unchecked':
      return 'Automatic, without waiting for checks';
  }
}

/** What the task is doing, in a few words. */
export function taskStatus(task: Task): string {
  if (task.attention) return ATTENTION_LABELS[task.attention.reason];
  const queued = queueStatus(task);
  if (queued) return queued;
  const limit = limitStatus(task);
  if (limit && task.phase === 'running') return limit;
  switch (task.phase) {
    case 'draft':
      return 'Not started';
    case 'blocked':
      return 'Waiting for its dependencies';
    case 'setup':
      return 'Setting up';
    case 'running': {
      const step = task.steps[task.steps.length - 1];
      if (!step) return 'Starting';
      return step.report_id
        ? `${stepLabel(step, task.outcome?.type === 'report')}: wrapping up`
        : `${stepLabel(step, task.outcome?.type === 'report')}: working`;
    }
    case 'ready': {
      const round = currentRound(task);
      switch (task.readiness) {
        case 'report':
          if (acceptsItself(task)) return 'Accepting the report';
          if (reportId(task)) return 'Ready to accept';
          return task.stages.length < MAX_STAGES
            ? 'No report yet · add a review or cancel'
            : 'No report · review limit reached · cancel the task';
        case 'no_pr':
          return 'Done; no pull request';
        case 'merged':
          return 'Merged · cleaning up';
        case 'closed':
          return 'Pull request closed';
        case 'conflicts':
          return 'Resolving pull request conflicts';
        case 'draft':
          return 'Pull request is a draft';
        case 'merging':
          return 'Merging';
        case 'merge_failed':
          return 'Merge failed';
        case 'mergeable':
          return 'Ready to merge';
        case 'unreachable':
          return 'Can’t reach the pull request';
        case 'checks_running':
          return round ? `Checks running: ${checksSummary(round)}` : 'Checks running';
        case 'checks_failed':
          return 'Checks failed';
        case 'checks_stopped':
          return 'Checks stopped';
        default:
          return 'Waiting for checks to start';
      }
    }
    case 'merged':
      return 'Merged · cleaning up';
    case 'done':
      if (task.outcome?.type === 'report') return task.accepted ? 'Accepted' : 'Ended without acceptance';
      return task.pr?.status === 'merged' ? 'Merged' : 'Done';
    case 'canceled':
      return task.cancel_reason ?? 'Canceled';
  }
}

/** How a dependency stands, as the server judges it: met once merged, dead when a cancellation cancels its dependent. */
export type LinkState = 'met' | 'waiting' | 'dead';

export interface DependencyLink {
  dependency: Dependency;
  /** Null once deleted. */
  task: Task | null;
  state: LinkState;
}

/** Whether the task's change landed. */
export const delivered = (task: Task) =>
  task.accepted ||
  task.phase === 'merged' ||
  ((task.phase === 'done' || task.phase === 'canceled') && task.pr?.status === 'merged');

/** Whether the task ended without its change landing: canceled, or done without a merge. */
export const endedUnmerged = (task: Task) => (task.phase === 'done' || task.phase === 'canceled') && !delivered(task);

export function linkState(dependency: Dependency, upstream: Task | null): LinkState {
  if (upstream && delivered(upstream)) return 'met';
  if (upstream && !endedUnmerged(upstream)) return 'waiting';
  return dependency.on_cancel === 'unblock' ? 'met' : 'dead';
}

/** The task's dependencies with the tasks they name. */
export function dependencyLinks(task: Pick<Task, 'dependencies'>, tasks: Task[]): DependencyLink[] {
  return task.dependencies.map((dependency) => {
    const upstream = tasks.find((t) => t.id === dependency.task) ?? null;
    return { dependency, task: upstream, state: linkState(dependency, upstream) };
  });
}

/** Neither merged nor ended without a merge, so tasks depending on it still wait. */
export const pending = (task: Task) => !delivered(task) && !endedUnmerged(task);

/** Drafts and blocked tasks waiting for this one, while it is pending. */
export const dependents = (task: Task, tasks: Task[]) =>
  pending(task)
    ? tasks.filter(
        (t) => (t.phase === 'draft' || t.phase === 'blocked') && t.dependencies.some((d) => d.task === task.id),
      )
    : [];

/** What ending `task` without a merge does, as the server settles it: along `cancel` links, transitively. */
export function cancelEffects(
  task: Task,
  tasks: Task[],
): { canceled: number[]; drafts: number[]; unblocked: number[] } {
  const canceled: number[] = [];
  const drafts = new Set<number>();
  const unblocked = new Set<number>();
  const dead = new Set([task.id]);
  const queue = pending(task) ? [task.id] : [];
  for (let i = 0; i < queue.length; i++) {
    for (const t of tasks) {
      if (t.phase !== 'draft' && t.phase !== 'blocked') continue;
      const link = t.dependencies.find((d) => d.task === queue[i]);
      if (!link) continue;
      if (link.on_cancel === 'unblock') unblocked.add(t.id);
      else if (t.phase === 'draft') drafts.add(t.id);
      else if (!dead.has(t.id)) {
        dead.add(t.id);
        canceled.push(t.id);
        queue.push(t.id);
      }
    }
  }
  return { canceled, drafts: [...drafts], unblocked: [...unblocked].filter((id) => !dead.has(id)) };
}

export const taskRef = (id: number) => `T${id}`;
export const taskRefs = (ids: number[]) => ids.map(taskRef).join(', ');

/** How an upstream task stands, for its dependency's row: its group while live, else how it ended. */
export function dependencyStatus({ task, state }: DependencyLink): {
  label: string;
  shape: StateShape;
} {
  if (!task) return { label: 'Deleted', shape: 'error' };
  const label = taskOutcome(task);
  if (!label) return taskState(task);
  // Ended: done once it no longer holds the dependent back, an error when it cancels it.
  return { label, shape: state === 'dead' && !task.accepted && !delivered(task) ? 'error' : 'done' };
}

/** How it ended, in a word or a few, or null while it goes on. */
export function taskOutcome(task: Task): string | null {
  if (task.accepted) return 'Accepted';
  if (delivered(task)) return 'Merged';
  if (task.phase === 'canceled') return 'Canceled';
  if (task.phase !== 'done') return null;
  return task.outcome?.type === 'report' ? 'Ended without acceptance' : 'Ended without a merge';
}

/** What a draft or blocked task needs done about dependencies that canceled it, or null. */
export function deadDependencies(task: Task, tasks: Task[]): string | null {
  if (task.phase !== 'draft' && task.phase !== 'blocked') return null;
  const dead = dependencyLinks(task, tasks).filter((l) => l.state === 'dead');
  if (!dead.length) return null;
  // Grouped by outcome, as the rows name them.
  const outcomes = new Map<string, number[]>();
  for (const link of dead) {
    const label = dependencyStatus(link).label.toLowerCase();
    outcomes.set(label, [...(outcomes.get(label) ?? []), link.dependency.task]);
  }
  const what = [...outcomes].map(([label, ids]) => `${taskRefs(ids)} ${label}`).join(', ');
  return `${what}: remove ${dead.length > 1 ? 'them' : 'it'}, or start anyway, to start`;
}

/** How many dependencies a draft or blocked task still waits for. */
export function waitingCount(task: Task, tasks: Task[]): number {
  if (task.phase !== 'draft' && task.phase !== 'blocked') return 0;
  return dependencyLinks(task, tasks).filter((l) => l.state === 'waiting').length;
}

/** What a draft or blocked task waits for, in a few words, or null for nothing. */
export function waitingSummary(task: Task, tasks: Task[]): string | null {
  if (task.phase !== 'draft' && task.phase !== 'blocked') return null;
  const dead = deadDependencies(task, tasks);
  if (dead) return dead;
  const waiting = dependencyLinks(task, tasks).filter((l) => l.state === 'waiting');
  if (!waiting.length) return null;
  const drafts = waiting.filter((l) => l.task?.phase === 'draft').map((l) => l.dependency.task);
  const unstarted = drafts.length ? ` (${taskRefs(drafts)} not started)` : '';
  return `Blocked by ${taskRefs(waiting.map((l) => l.dependency.task))}${unstarted}`;
}

/** Tasks worth waiting for: unfinished ones but `self`, newest first. */
export const dependencyCandidates = (tasks: Task[], self: number | null) =>
  tasks.filter((t) => t.id !== self && t.phase !== 'done' && t.phase !== 'canceled').sort((a, b) => b.id - a.id);

/** The chat restriction ends at merge, matching Tasks::agent_pane. */
export function taskAgentPane(tasks: Task[], paneId: string): boolean {
  return tasks.some((task) => task.phase !== 'merged' && ownsAgentPane(task, paneId));
}

/** A merged task still owns its agents until cleanup. */
export function ownsAgentPane(task: Task, paneId: string): boolean {
  return (
    (task.phase === 'setup' || task.phase === 'running' || task.phase === 'ready' || task.phase === 'merged') &&
    (task.steps.some((step) => step.pane_id === paneId) ||
      task.planner_pane === paneId ||
      task.implementer_pane === paneId)
  );
}

/** Requests survive a step report. Background work ('waiting') needs no answer. */
export function pendingTaskAgents(task: Task, sessions: SessionSnapshot[]): PaneSnapshot[] {
  const pending: PaneSnapshot[] = [];
  for (const session of sessions)
    for (const window of session.windows)
      for (const pane of window.panes)
        if (pane.agent_status.state === 'blocked' && ownsAgentPane(task, pane.id)) pending.push(pane);
  return pending;
}

/** The workspace the task owns: its repository, branch, worktree, and window. */
export function taskWorkspace(task: Task, workspaces: Workspace[]): Workspace | null {
  return task.workspace == null ? null : (workspaces.find((w) => w.id === task.workspace) ?? null);
}

/** The agent in `paneId` and what it does for the task, as of its last step there. */
export function paneRole(
  task: Task,
  workspace: Workspace | null,
  paneId: string,
): { role: string; agent: string | null } {
  const step = [...task.steps].reverse().find((s) => s.pane_id === paneId);
  if (step)
    return {
      role:
        task.outcome?.type === 'report' && STEP_ROLES[step.kind] === 'Implementer'
          ? 'Researcher'
          : STEP_ROLES[step.kind],
      agent: agentLabel(step.agent, step.models, step.launched),
    };
  // The planner's pane is the implementer's too when the planner implements.
  if (paneId === task.implementer_pane) {
    const agent = task.planner_implements && task.plan ? task.plan.planner : task.implementer;
    return { role: task.outcome?.type === 'report' ? 'Researcher' : 'Implementer', agent: agentLabel(agent) };
  }
  if (paneId === task.planner_pane) return { role: 'Planner', agent: task.plan ? agentLabel(task.plan.planner) : null };
  if (paneId === workspace?.shell_pane) return { role: 'Shell', agent: null };
  return { role: 'Agent', agent: null };
}

const STEP_ROLES: Record<Step['kind'], string> = {
  plan: 'Planner',
  revise: 'Planner',
  plan_review: 'Plan reviewer',
  review: 'Reviewer',
  implement: 'Implementer',
  self_review: 'Implementer',
  fix: 'Implementer',
  fix_checks: 'Implementer',
  resolve_conflicts: 'Implementer',
};

/** The pane the task most wants the user to see. */
export function focusPane(task: Task, workspace: Workspace | null): string | null {
  if (task.attention?.pane_id) return task.attention.pane_id;
  const step = task.phase === 'running' ? task.steps[task.steps.length - 1] : undefined;
  return step?.pane_id ?? task.implementer_pane ?? workspace?.shell_pane ?? null;
}

export const defaultAgent = (cli: AgentCli = 'claude'): AgentSpec => ({ cli, model: null, effort: null });

export function emptySpec(): TaskSpec {
  return {
    title: '',
    body: '',
    repo: '',
    base: null,
    plan: null,
    implementer: defaultAgent(),
    stages: [{ reviewer: defaultAgent('codex'), fixer: 'reviewer' }],
    outcome: { type: 'pull_request', merge: 'manual' },
    planner_questions: 'ask',
    implementer_questions: 'ask',
    reviewer_questions: 'decide',
    interface: null,
    permissions: null,
  };
}

/** `spec` with a profile's settings, including the base for a saved repository. */
export function applyProfile(spec: TaskSpec, profile: TaskProfile): TaskSpec {
  return {
    ...spec,
    repo: profile.repo ?? spec.repo,
    base: profile.repo === null ? (profile.base ?? spec.base) : profile.base,
    plan: profile.plan,
    implementer: profile.implementer,
    stages: profile.stages,
    outcome: profile.outcome,
    planner_questions: profile.planner_questions,
    implementer_questions: profile.implementer_questions,
    reviewer_questions: profile.reviewer_questions,
    interface: profile.interface,
    permissions: profile.permissions,
  };
}

/** A profile of `spec`'s settings, with its repository and base if `withRepo`. */
export function profileOf(name: string, spec: TaskSpec, withRepo: boolean): TaskProfile {
  return {
    name: name.trim(),
    repo: withRepo && spec.repo.trim() ? spec.repo.trim() : null,
    base: withRepo && spec.base?.trim() ? spec.base.trim() : null,
    plan: spec.plan,
    implementer: spec.implementer,
    stages: spec.stages,
    outcome: spec.outcome,
    planner_questions: spec.planner_questions,
    implementer_questions: spec.implementer_questions,
    reviewer_questions: spec.reviewer_questions,
    interface: spec.interface,
    permissions: spec.permissions,
  };
}

/**
 * The settings a profile sets, as a key to tell whether the form changed them.
 * Not the approval mode, which a profile's task may override.
 */
export function settingsKey(spec: TaskSpec): string {
  const { plan, implementer, stages, outcome, planner_questions, implementer_questions, reviewer_questions } = spec;
  return JSON.stringify([
    plan,
    implementer,
    stages,
    outcome,
    planner_questions,
    implementer_questions,
    reviewer_questions,
    spec.interface,
  ]);
}

export const isProfileRequest = (request: TaskRequest): request is ProfileTaskSpec => 'profile' in request;

/** A draft's request as the new task form shows it, with its profile's current settings. */
export function draftSpec(task: TaskDetail, profiles: TaskProfile[]): TaskSpec {
  const request = task.request;
  if (request && !isProfileRequest(request)) return { ...request, base: request.base ?? null };
  // As resolved when saved, if its profile is gone.
  const resolved: TaskSpec = {
    title: task.title,
    body: task.body,
    repo: task.repo,
    base: task.requested_base,
    plan: task.plan,
    implementer: task.planner_implements ? null : task.implementer,
    stages: task.stages,
    outcome: task.outcome,
    planner_questions: task.planner_questions,
    implementer_questions: task.implementer_questions,
    reviewer_questions: task.reviewer_questions,
    interface: task.interface,
    permissions: task.permissions,
  };
  if (!request) return resolved;
  const profile = profiles.find((p) => p.name === request.profile.trim());
  if (!profile) return { ...resolved, title: request.title, body: request.body };
  return {
    ...applyProfile(resolved, profile),
    title: request.title,
    body: request.body,
    repo: request.repo?.trim() || profile.repo || request.fallback_repo || '',
    base: request.base ?? profile.base,
    permissions: request.permissions ?? profile.permissions,
  };
}

/**
 * A draft as it would start now: with its profile's current settings, and
 * `[tasks] permissions` (`defaultPermissions`) if neither sets a mode.
 */
export function draftView(task: Task, profiles: TaskProfile[], defaultPermissions: Permissions): Task {
  if (task.phase !== 'draft') return task;
  const { request } = task;
  const profile = profiles.find((p) => p.name === request?.profile?.trim());
  if (!profile || !request) {
    return request && request.profile == null
      ? { ...task, permissions: request.permissions ?? defaultPermissions }
      : task;
  }
  const implementer = profile.implementer ?? profile.plan?.planner ?? task.implementer;
  return {
    ...task,
    repo: request.repo?.trim() || profile.repo || request.fallback_repo || '',
    requested_base: (request.base ?? profile.base)?.trim() || null,
    plan: profile.plan,
    implementer,
    planner_implements: profile.implementer === null,
    stages: profile.stages,
    outcome: profile.outcome,
    planner_questions: profile.planner_questions,
    implementer_questions: profile.implementer_questions,
    reviewer_questions: profile.reviewer_questions,
    permissions: request.permissions ?? profile.permissions ?? defaultPermissions,
  };
}

/** Whether the task matches a filter: every word is in its number (`T12` or `12`), epic (`E3`), title, repository, or branch. */
export function matchesTaskFilter(task: Task, workspace: Workspace | null, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const repoName = workspace?.repo_name ?? task.repo_name ?? '';
  const text = [task.title, repoName, task.repo, workspace?.branch ?? ''].join('\n').toLowerCase();
  return words.every((word) => {
    const number = /^t?(\d+)$/.exec(word);
    if (number && task.id === Number(number[1])) return true;
    // E3: only its epic, not an "e3" in the text, so an epic's Needs you count matches the list it opens.
    const epic = /^e(\d+)$/.exec(word);
    if (epic) return task.epic === Number(epic[1]);
    return text.includes(word);
  });
}
