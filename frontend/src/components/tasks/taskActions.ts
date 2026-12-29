import type {
  Attention,
  PaneSnapshot,
  RunningProgram,
  StepView as Step,
  TaskView as Task,
  Workspace,
} from '../../generated/protocol';
import type { ConfirmSpec } from '../../lib/pageKeys';
import {
  taskRef,
  MAX_STAGES,
  canChangeStages,
  unstarted,
  cancelEffects,
  dependents,
  focusPane,
  followsUp,
  reportId,
  stagesStarted,
  stepLabel,
  taskRefs,
} from '../../lib/tasks';
import { taskPrograms } from '../../lib/workspaces';
import { FORGES, changeRef } from '../../lib/forges';

/** Which of the task's own actions (not its step's) its buttons offer, as its state allows. */
export interface TaskAbilities {
  /** A draft, startable unless its epic is closed (`startBlocked`). */
  start: boolean;
  startBlocked: boolean;
  edit: boolean;
  duplicate: boolean;
  backToDraft: boolean;
  cancel: boolean;
  delete: boolean;
  retry: boolean;
  accept: boolean;
  createFromReport: boolean;
  merge: boolean;
  cleanUp: boolean;
  dismiss: boolean;
}

/** Whether the task is done or canceled. */
export const isFinished = (task: Task) => task.phase === 'done' || task.phase === 'canceled';

/** The step it's on, while running. */
export const currentStep = (task: Task) => (task.phase === 'running' ? task.steps[task.steps.length - 1] : undefined);

/** Whether its pull request is open (or a draft). */
export const prOpen = (task: Task) => task.pr?.status === 'draft' || task.pr?.status === 'open';

export function taskAbilities(task: Task, workspace: Workspace | null | undefined, epicClosed: boolean): TaskAbilities {
  const draft = task.phase === 'draft';
  const finished = isFinished(task);
  const attention = task.attention;
  const current = currentStep(task);
  const open = prOpen(task);
  const accept = task.phase === 'ready' && task.readiness === 'report' && !!reportId(task);
  return {
    start: draft,
    startBlocked: draft && epicClosed,
    edit: draft,
    duplicate: finished,
    backToDraft: unstarted(task),
    cancel: !draft && !finished,
    delete: draft || finished,
    retry: !draft && !!attention && ['error', 'pr_closed', 'missing'].includes(attention.reason),
    accept,
    createFromReport: accept || (task.accepted && !!reportId(task)),
    merge: task.phase === 'ready' && open && task.merge_requested_at == null,
    cleanUp:
      (finished || task.phase === 'ready' || task.phase === 'merged') &&
      !!workspace?.worktree &&
      workspace.phase !== 'cleaned_up',
    dismiss: !draft && (attention?.reason === 'question' || attention?.reason === 'agent_error') && !!current,
  };
}

/** What a cancellation or deletion of `task` does to the tasks waiting for it. */
export function dependentsNote(task: Task, tasks: Task[]): string {
  const { canceled, drafts, unblocked } = cancelEffects(task, tasks);
  const ended = canceled.length ? 'the canceled tasks' : 'it';
  return [
    canceled.length &&
      ` ${taskRefs(canceled)} ${canceled.length > 1 ? 'are' : 'is'} canceled too, as ${canceled.length > 1 ? 'they wait' : 'it waits'} for it.`,
    drafts.length && ` Drafts ${taskRefs(drafts)} can't start until they no longer wait for ${ended}.`,
    unblocked.length && ` ${taskRefs(unblocked)} no longer ${unblocked.length > 1 ? 'wait' : 'waits'} for ${ended}.`,
  ]
    .filter(Boolean)
    .join('');
}

const subject = (task: Task) => `task-${task.id}`;

export function confirmDelete(task: Task, tasks: Task[]): ConfirmSpec {
  if (task.phase !== 'draft')
    return {
      title: `Delete task ${taskRef(task.id)}?`,
      description:
        task.outcome.type === 'report'
          ? 'Deletes the task and its report, including earlier versions.'
          : 'Removes it from the list. Its branch and pull request are not touched.',
      actionLabel: 'Delete',
      subject: subject(task),
    };
  const note = dependentsNote(task, tasks);
  return {
    title: `Delete draft ${taskRef(task.id)}?`,
    description: note
      ? `Removes it from the list, as if it were canceled.${note}`
      : 'Removes it from the list. It never started, so nothing else changes.',
    actionLabel: 'Delete',
    subject: subject(task),
  };
}

/** Its option keeps the task's workspace, when it has an active one. */
export function confirmCancel(task: Task, tasks: Task[], workspace: Workspace | null | undefined): ConfirmSpec {
  return {
    title: `Cancel task ${taskRef(task.id)}?`,
    description:
      (unstarted(task)
        ? 'It never started, so there is nothing to clean up.'
        : task.outcome.type === 'report'
          ? 'Stops its agents. The worktree and branch stay until you clean up.'
          : 'Stops its agents. The worktree, branch, and any pull request stay until you clean up.') +
      dependentsNote(task, tasks),
    actionLabel: 'Cancel task',
    option:
      workspace?.phase === 'active' && !workspace.missing
        ? {
            label: 'Keep the workspace',
            tip: `W${workspace.id} stays as a standalone workspace, with its worktree, branch, window, and first agent, for you to go on working in and clean up when you're done. The task's own agents stop.`,
          }
        : undefined,
    subject: subject(task),
  };
}

export function requestKey(panes: PaneSnapshot[]): string {
  return JSON.stringify(panes.map((p) => [p.id, p.agent_id, p.agent_since, p.agent_status.message]));
}

export function additionalRequests(panes: PaneSnapshot[]): string {
  const more = panes.length - 1;
  return more > 0 ? ` · ${more} more ${more === 1 ? 'agent needs' : 'agents need'} input` : '';
}

export function showsAttention(attention: Attention, pending?: PaneSnapshot): boolean {
  return (
    !pending || attention.pane_id !== pending.id || (attention.reason !== 'blocked' && attention.reason !== 'question')
  );
}

/** What went wrong, or what the agent waits for. */
export function attentionTitle(task: Task): string {
  const step = task.phase === 'running' ? task.steps[task.steps.length - 1] : undefined;
  const where = step ? ` (${stepLabel(step, task.outcome.type === 'report')})` : '';
  switch (task.attention?.reason) {
    case 'question':
      return `The agent stopped without reporting${where}`;
    case 'agent_error':
      return `The agent stopped on an error${where}`;
    case 'blocked':
      return `The agent is waiting for a decision${where}`;
    case 'agent_exited':
      return `The agent stopped${where}`;
    case 'pane_closed':
      return `The step's pane was closed${where}`;
    case 'checks_blocked':
      return 'Checks held up on the pull request';
    case 'checks_failed':
      return 'Checks failed on the pull request';
    case 'conflicts':
      return 'The pull request conflicts with its base';
    case 'forge_unreachable':
      return task.pr
        ? `Can’t reach the ${FORGES[task.pr.forge].change} on ${FORGES[task.pr.forge].name}; oodi keeps trying`
        : 'Can’t reach the pull request; oodi keeps trying';
    case 'pr_closed':
      return 'The pull request was closed';
    case 'missing':
      return 'The task’s repository or worktree is gone';
    case 'error':
      if (task.phase === 'ready' && task.outcome.type === 'report' && task.outcome.accept === 'auto')
        return 'oodi didn’t accept the report';
      return 'Something went wrong';
    default:
      return 'Something went wrong';
  }
}

export function attentionDescription({ reason, message }: Attention): string | undefined {
  if (reason === 'question' && message === 'The agent stopped without reporting; it may be asking something.')
    return undefined;
  if (reason === 'agent_error') return message?.replace(/^The agent stopped on an error: /, '');
  return message ?? undefined;
}

export function confirmAccept(task: Task, panes: PaneSnapshot[]): ConfirmSpec {
  const message = panes[0].agent_status.message?.trim();
  const request = `${message ? `“${message}”` : 'Pending request'}${additionalRequests(panes)}`;
  return {
    title: `Accept report ${taskRef(task.id)} anyway?`,
    description: `Accepting stops the task’s agents and removes the worktree. You won’t be able to answer pending requests. ${request}`,
    actionLabel: 'Accept anyway',
    subject: `${subject(task)}-${task.steps.length}-${reportId(task)}-${requestKey(panes)}`,
  };
}

/** Where accepting asks first even without requests, as on a phone. */
export function confirmAcceptReport(task: Task, tasks: Task[]): ConfirmSpec {
  const waiting = dependents(task, tasks).map((t) => t.id);
  return {
    title: `Accept the report of ${taskRef(task.id)}?`,
    description:
      'Accepting stops the task’s agents and removes its worktree, window, and branch. You can still read the report.' +
      (waiting.length ? ` ${taskRefs(waiting)} no longer ${waiting.length > 1 ? 'wait' : 'waits'} for it.` : ''),
    actionLabel: 'Accept',
    actionVariant: 'primary',
    subject: `${subject(task)}-${task.steps.length}-${reportId(task)}`,
  };
}

/** What `retry` does: clears the notice, after which oodi looks at the task again. */
export function confirmRetry(task: Task): ConfirmSpec {
  const again = {
    pr_closed: 'oodi looks at the pull request again. While it is closed, the task stops here again.',
    missing: 'oodi looks for the repository and the worktree again, and goes on if they are back.',
  };
  const reason = task.attention?.reason;
  return {
    title: `Retry ${taskRef(task.id)}?`,
    description:
      reason === 'pr_closed' || reason === 'missing'
        ? again[reason]
        : 'oodi tries again what failed, and the task goes on from there.',
    actionLabel: 'Retry',
    actionVariant: 'primary',
    subject: `${subject(task)}-${reason}`,
  };
}

export function confirmMarkDone(task: Task, step: Step): ConfirmSpec {
  return {
    title: `Mark ${stepLabel(step, task.outcome.type === 'report')} done?`,
    description: 'The task goes on to its next step without a report from this one.',
    actionLabel: 'Mark done',
    actionVariant: 'primary',
    subject: `${subject(task)}-step-${task.steps.indexOf(step)}`,
  };
}

export function confirmMerge(task: Task): ConfirmSpec {
  return {
    title: task.pr ? `Merge ${FORGES[task.pr.forge].change} ${changeRef(task.pr.forge, task.pr.number)}?` : 'Merge?',
    description: `Asks ${task.pr ? FORGES[task.pr.forge].name : 'the forge'} to merge it, or to queue it when the branch needs that. Once merged, oodi removes the task’s worktree, window, and branch.`,
    actionLabel: 'Merge',
    actionVariant: 'primary',
    subject: subject(task),
  };
}

/** Where Merge doesn't show beside the checks, as on a phone: also says what speaks against it. */
export function confirmMergeNow(task: Task): ConfirmSpec {
  const spec = confirmMerge(task);
  const { pr, readiness } = task;
  if (readiness === 'mergeable') return spec;
  const against = [
    pr?.status === 'draft' && 'The pull request is a draft.',
    pr?.conflicts && 'It conflicts with its base.',
    pr?.checks === 'failure' ? 'Its checks failed.' : pr?.checks !== 'success' && 'Its checks haven’t passed yet.',
  ].filter(Boolean);
  return {
    ...spec,
    description: [...against, spec.description].join(' '),
    actionLabel: against.length ? 'Merge anyway' : spec.actionLabel,
    actionVariant: against.length ? undefined : spec.actionVariant,
    subject: `${spec.subject}-${against.join('')}`,
  };
}

/** Where having oodi merge asks first, as on a phone. */
export function confirmAutoMerge(task: Task, merge: 'auto' | 'auto_unchecked'): ConfirmSpec {
  const unchecked = merge === 'auto_unchecked';
  return {
    title: unchecked ? `Merge ${taskRef(task.id)} without waiting for checks?` : `Merge ${taskRef(task.id)} by itself?`,
    description:
      (unchecked
        ? 'oodi merges as soon as the last step is done, which can be right away, without asking again. Checks may fail after the merge, when nobody is assigned to fix them.'
        : 'oodi merges once the last step is done and checks pass, which can be right away, without asking again.') +
      ' It then removes the task’s worktree, window, and branch.',
    actionLabel: unchecked ? 'Merge without checks' : 'Merge once checks pass',
    actionVariant: unchecked ? undefined : 'primary',
    subject: `${subject(task)}-${merge}`,
  };
}

/** Where having oodi accept asks first, as on a phone. */
export function confirmAutoAccept(task: Task): ConfirmSpec {
  return {
    title: `Accept the report of ${taskRef(task.id)} by itself?`,
    description:
      'oodi accepts the report after the last step, which can be right away, without asking again. It then stops the task’s agents and removes its worktree, window, and branch, unless that would lose work. You can still read the report.',
    actionLabel: 'Accept once done',
    actionVariant: 'primary',
    subject: `${subject(task)}-auto`,
  };
}

export function confirmCleanUp(task: Task, tasks: Task[], workspace: Workspace | null | undefined): ConfirmSpec {
  return {
    title: 'Remove the worktree?',
    description:
      `Removes ${workspace?.worktree ?? 'the worktree'}, its window, and uncommitted changes in it.` +
      (task.phase !== 'canceled' && (task.phase === 'merged' || task.pr?.status === 'merged') && workspace?.own_branch
        ? ` Removes the local and remote branch ${workspace.branch ?? ''} only if the merged pull request includes all its commits.`
        : ` The branch ${workspace?.branch ?? ''} stays.`) +
      (task.phase === 'ready' && task.outcome.type === 'report'
        ? reportId(task)
          ? ' This ends the task without accepting the report. You cannot accept it later. Choose Accept instead to deliver the report.'
          : ' This ends the task without a report.'
        : '') +
      // Unmerged, the task ends as if canceled.
      (task.phase === 'ready' && task.pr?.status !== 'merged' ? dependentsNote(task, tasks) : ''),
    actionLabel: 'Remove worktree',
    lookup: {
      pending: 'Checking for running programs…',
      label: 'Stops these programs:',
      load: () => taskPrograms(task.id),
    },
    subject: subject(task),
  };
}

/** Asks again once other programs run than the ones confirmed: these. */
export function confirmCleanUpAgain(spec: ConfirmSpec, programs: RunningProgram[]): ConfirmSpec {
  return {
    ...spec,
    title: 'Stop these programs too?',
    description: `The programs running in the worktree changed, so it wasn't removed. ${spec.description}`,
    lookup: spec.lookup && { ...spec.lookup, load: () => Promise.resolve(programs) },
  };
}

/** What the task detail's step actions offer, as the task's state allows. */
export interface StepAbilities {
  /** The step it's on, while running. */
  current: Step | undefined;
  /** The pane the detail shows its agent of, if it does. */
  agentPane: string | null;
  requests: PaneSnapshot[];
  /** The pane Go to pane shows, while the detail shows no agent. */
  goToPane: string | null;
  changes: Workspace | null;
  remind: boolean;
  markDone: boolean;
  restart: boolean;
  fixChecks: boolean;
  resolveConflicts: boolean;
  addReview: boolean;
  /** The last review stage not yet started, which can be removed. */
  removableStage: number | null;
}

export function stepAbilities(
  task: Task,
  workspace: Workspace | null,
  paneExists: (paneId: string | null) => boolean,
  requests: PaneSnapshot[],
): StepAbilities {
  const draft = task.phase === 'draft';
  const current = currentStep(task);
  const pane = requests[0]?.id ?? focusPane(task, workspace);
  // A finished task's agents are done; the pane may stay until cleanup.
  const agentPane = !isFinished(task) && paneExists(pane) ? pane : null;
  const asking = task.attention?.reason === 'question' || task.attention?.reason === 'agent_error';
  const readyOpen = task.phase === 'ready' && prOpen(task);
  const changeable = canChangeStages(task);
  const last = task.stages.length - 1;
  return {
    current,
    agentPane,
    requests,
    changes:
      task.outcome.type === 'pull_request' &&
      task.attention?.reason !== 'missing' &&
      workspace?.worktree &&
      !workspace.missing &&
      workspace.phase !== 'cleaned_up'
        ? workspace
        : null,
    goToPane: !draft && !agentPane && paneExists(pane) ? pane : null,
    remind: asking && !!current?.launched,
    markDone: !!current && !current.report_id,
    // Queued, it hasn't started.
    restart: !!current && !task.queued,
    fixChecks: readyOpen && (task.pr?.checks === 'failure' || !!task.pr?.failed.length),
    resolveConflicts: readyOpen && !!task.pr?.conflicts,
    addReview: !draft && changeable && task.stages.length < MAX_STAGES,
    removableStage: changeable && last >= 0 && last >= stagesStarted(task) ? last : null,
  };
}

// What a step that follows up in a running session sends, and to whom.
const FOLLOW_UPS: Partial<Record<Step['kind'], [string, string]>> = {
  revise: ["plan review's findings", 'planner'],
  implement: ['request to implement the plan', 'planner'],
  self_review: ['review request', 'implementer'],
  fix: ['findings', 'implementer'],
  fix_checks: ['failed checks', 'implementer'],
  resolve_conflicts: ['request to resolve conflicts', 'implementer'],
};

export function confirmRestart(task: Task, step: Step): ConfirmSpec {
  const report = task.outcome.type === 'report';
  const followUp = followsUp(task, step.kind) && FOLLOW_UPS[step.kind];
  let description = 'Closes the step’s pane, stopping its agent, and starts a new agent for the step.';
  if (followUp) {
    const request = report && step.kind === 'implement' ? 'request to research according to the plan' : followUp[0];
    const agent = report && followUp[1] === 'implementer' ? 'researcher' : followUp[1];
    description = `Sends the ${request} to the ${agent} again, or starts a new ${agent} if it stopped or its pane was closed.`;
  } else if (!report) description += ' Changes it committed stay.';
  return {
    title: `Restart ${stepLabel(step, report)}?`,
    description,
    actionLabel: 'Restart step',
    subject: `${subject(task)}-step-${task.steps.indexOf(step)}`,
  };
}
