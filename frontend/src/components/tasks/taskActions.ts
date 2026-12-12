import type { TaskView as Task, Workspace } from '../../generated/protocol';
import type { ConfirmSpec } from '../../lib/agentKeys';
import { cancelEffects, taskRefs } from '../../lib/tasks';
import { FORGES, changeRef } from '../ForgeBadge';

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
  return {
    start: draft,
    startBlocked: draft && epicClosed,
    edit: draft,
    duplicate: finished,
    backToDraft: task.phase === 'blocked',
    cancel: !draft && !finished,
    delete: draft || finished,
    retry: !draft && !!attention && (attention.reason === 'error' || attention.reason === 'pr_closed'),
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
      title: `Delete task #${task.id}?`,
      description: 'Removes it from the list. Its branch and pull request are not touched.',
      actionLabel: 'Delete',
      subject: subject(task),
    };
  const note = dependentsNote(task, tasks);
  return {
    title: `Delete draft #${task.id}?`,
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
    title: `Cancel task #${task.id}?`,
    description:
      (task.phase === 'blocked'
        ? 'It never started, so there is nothing to clean up.'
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

export function confirmMerge(task: Task): ConfirmSpec {
  return {
    title: task.pr ? `Merge ${FORGES[task.pr.forge].change} ${changeRef(task.pr.forge, task.pr.number)}?` : 'Merge?',
    description: `Asks ${task.pr ? FORGES[task.pr.forge].name : 'the forge'} to merge it, or to queue it when the branch needs that. Once merged, oodi removes the task’s worktree, window, and branch.`,
    actionLabel: 'Merge',
    actionVariant: 'primary',
    subject: subject(task),
  };
}

export function confirmCleanUp(task: Task, tasks: Task[], workspace: Workspace | null | undefined): ConfirmSpec {
  return {
    title: 'Remove the worktree?',
    description:
      `Removes ${workspace?.worktree ?? 'the worktree'}, its window, and uncommitted changes in it. The branch ${workspace?.branch ?? ''} stays.` +
      // Unmerged, the task ends as if canceled.
      (task.phase === 'ready' && task.pr?.status !== 'merged' ? dependentsNote(task, tasks) : ''),
    actionLabel: 'Remove worktree',
    subject: subject(task),
  };
}
