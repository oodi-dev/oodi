import type { AttentionReason, Report, TaskView as Task } from '../../generated/protocol';
import type { StepAbilities, TaskAbilities } from '../tasks/taskActions';
import { phoneDelivered } from '../../lib/phoneOverview';
import { reportStep, taskGroup, taskIsActive, taskState, taskStatus, unfinished } from '../../lib/tasks';

/** Capture the work being retried before the runner can advance past it. */
export function retryPending(task: Task) {
  const phase = task.phase;
  const step = task.steps.length;
  return (current: Task) => {
    if (current.phase !== phase || current.steps.length !== step || current.attention || current.queued) return false;
    if (phase === 'running') return current.steps[step - 1]?.launched === false;
    if (phase === 'ready' && phoneDelivered(current)) return false;
    return taskIsActive(current);
  };
}

/** An action on what a task waits for. `pull_request` opens it. */
export type Fix =
  'retry' | 'fix_checks' | 'resolve_conflicts' | 'nudge' | 'mark_done' | 'restart_step' | 'add_review' | 'pull_request';

/** What can be done about what a task waits for, the likeliest first. The page's menu has the rest. */
export function taskFixes(task: Task, can: TaskAbilities, step: StepAbilities): Fix[] {
  const applies: Record<Fix, boolean> = {
    retry: can.retry,
    fix_checks: step.fixChecks,
    resolve_conflicts: step.resolveConflicts,
    nudge: step.remind,
    restart_step: step.restart,
    mark_done: step.markDone,
    add_review: step.addReview && task.readiness === 'report',
    pull_request: !!task.pr,
  };
  return FIXES[task.attention?.reason ?? 'none'].filter((fix) => applies[fix]);
}

const FIXES: Record<AttentionReason | 'none', Fix[]> = {
  question: ['nudge', 'restart_step', 'mark_done'],
  agent_error: ['nudge', 'restart_step', 'mark_done'],
  blocked: [],
  agent_exited: ['restart_step', 'mark_done'],
  pane_closed: ['restart_step', 'mark_done'],
  error: ['retry', 'fix_checks', 'pull_request'],
  checks_blocked: ['pull_request'],
  checks_failed: ['fix_checks', 'pull_request'],
  conflicts: ['resolve_conflicts', 'pull_request'],
  forge_unreachable: ['pull_request'],
  pr_closed: ['retry', 'pull_request'],
  missing: ['retry'],
  usage_limit: ['restart_step'],
  task_limit: [],
  // Such as a draft pull request, or a report task without one.
  none: ['add_review', 'pull_request'],
};

export type TaskBar = 'merge' | 'accept' | 'start' | 'message' | null;

/** The bar's one action. What waits for an answer on the page (`asks`) comes first, so then there is none. */
export function taskBar(task: Task, can: TaskAbilities, { asks, agent }: { asks: boolean; agent: boolean }): TaskBar {
  if (asks) return null;
  const group = taskGroup(task);
  if (can.merge && group === 'ready') return 'merge';
  if (can.accept && group === 'accept') return 'accept';
  if (can.start) return can.startBlocked ? null : 'start';
  return agent && unfinished(task) ? 'message' : null;
}

/** The report of step `index`, else the one that accepting delivers, else the newest. */
export function stepReport(task: Task, index?: number): { index: number; report: Report } | null {
  const delivers = reportStep(task);
  const at =
    index ??
    (delivers ? task.steps.indexOf(delivers) : task.steps.reduce((last, step, i) => (step.report ? i : last), -1));
  const report = task.steps[at]?.report;
  return report ? { index: at, report } : null;
}

/** A live request takes precedence over the task's own status in both phone lists. */
export function taskRowState(task: Task, asks: boolean) {
  if (asks) return { shape: 'attention', label: 'Waiting for an answer' } as const;
  return { shape: taskState(task).shape, label: taskStatus(task) };
}

/** Since when it is in its state, in Unix seconds. */
export function taskSince(task: Task, asking: number | null): number | null {
  if (asking !== null) return asking;
  if (task.attention) return task.attention.since;
  if (!unfinished(task)) return task.finished_at;
  if (task.queued) return task.queued.since;
  const step = task.steps[task.steps.length - 1];
  if (task.phase === 'ready') {
    const round = task.check_rounds[task.check_rounds.length - 1];
    return (taskIsActive(task) ? round?.started_at : round?.ended_at) ?? step?.ended_at ?? null;
  }
  return task.phase === 'running' ? (step?.started_at ?? null) : null;
}
