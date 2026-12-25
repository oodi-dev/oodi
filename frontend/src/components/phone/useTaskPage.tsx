import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { TaskAction, TaskView as Task } from '../../generated/protocol';
import { useChat } from '../../hooks/useChat';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { useLevel } from '../../hooks/useLevel';
import { nextNeed } from '../../lib/phoneNext';
import { taskGroup, taskWorkspace } from '../../lib/tasks';
import { epicPath, taskPath } from '../../lib/views';
import type { ControlRequest } from '../../protocol/messages';
import { findPaneState, useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { AddReviewDialog } from '../tasks/AddReviewDialog';
import { NewTaskDialog } from '../tasks/NewTaskDialog';
import {
  confirmAccept,
  confirmAcceptReport,
  confirmCancel,
  confirmCleanUp,
  confirmDelete,
  confirmMarkDone,
  confirmMerge,
  confirmRestart,
  confirmRetry,
  showsAttention,
  stepAbilities,
  taskAbilities,
} from '../tasks/taskActions';
import { useTaskActs } from '../tasks/useTaskActs';
import { usePhoneBar } from './PhoneBar';
import { taskBar } from './taskPage';
import { useLeave, usePageActions, type PageAction } from './usePageActions';

type Name =
  | 'merge'
  | 'accept'
  | 'start'
  | 'nudge'
  | 'fix_checks'
  | 'resolve_conflicts'
  | 'restart_step'
  | 'retry'
  | 'mark_done'
  | 'dismiss'
  | 'add_review'
  | 'edit'
  | 'back_to_draft'
  | 'create_from_report'
  | 'duplicate'
  | 'clean_up'
  | 'cancel'
  | 'delete';

const BAR_LABELS = { merge: 'Merge', accept: 'Accept', start: 'Start', message: 'Message agent' };

/** A task's state and actions, for its page and what that opens. */
export function useTaskPage(task: Task, request: ControlRequest) {
  const navigate = useNavigate();
  const state = useLadderState();
  const { tasks, workspaces, epics } = state;
  const workspace = taskWorkspace(task, workspaces);
  const acts = useTaskActs({ current: task, tasks, request, shown: () => true });
  const { pending } = acts;
  const epic = epics.find((item) => item.id === task.epic);
  const can = taskAbilities(task, workspace, epic?.state === 'closed');
  const paneExists = (paneId: string | null) => !!findPaneState(state, paneId);
  const step = stepAbilities(task, workspace, paneExists, pending);
  const agent = findPaneState(state, step.agentPane !== workspace?.shell_pane ? step.agentPane : null);
  const chat = useChat(agent?.chat ? agent.id : null);
  const { attention } = task;
  const problem = attention
    ? showsAttention(attention, pending[0])
    : !pending.length && taskGroup(task) === 'attention';
  const leave = useLeave(task.epic === null ? '/' : epicPath(task.epic));

  // What this visit settled, so the bar goes on with what needs the user next.
  const [settled, settle] = useKept<string | null>('settled', null);
  const [form, setForm] = useState<'edit' | 'review' | 'from-report' | null>(null);
  useLevel('task-form', () => setForm(null), form !== null);

  const act = async (action: TaskAction, done?: string | (() => void)) => {
    if (!(await acts.act(task.id, action))) return;
    if (typeof done === 'string') settle(done);
    else done?.();
  };
  const plain = (
    type: 'nudge' | 'fix_checks' | 'resolve_conflicts' | 'restart_step' | 'retry' | 'dismiss' | 'back_to_draft',
    done?: string,
  ): Pick<PageAction, 'run' | 'busy'> => ({ run: () => void act({ type }, done), busy: acts.isBusy(task.id, type) });
  const page = usePageActions<Name>({
    merge: {
      label: 'Merge',
      applies: can.merge,
      confirm: () => confirmMerge(task),
      run: () => void act({ type: 'merge' }, 'Asked to merge.'),
      busy: acts.isBusy(task.id, 'merge'),
    },
    accept: {
      label: 'Accept',
      applies: can.accept,
      confirm: () => (pending.length ? confirmAccept(task, pending) : confirmAcceptReport(task, tasks)),
      run: () => void act({ type: 'accept', force: false }, 'Accepted.'),
      busy: acts.isBusy(task.id, 'accept'),
    },
    start: {
      label: 'Start',
      applies: can.start,
      reason: can.startBlocked ? `E${task.epic} is closed: reopen it first` : null,
      run: () => void act({ type: 'start' }),
      busy: acts.isBusy(task.id, 'start'),
    },
    nudge: { label: 'Remind to report', applies: step.remind, ...plain('nudge', 'Reminded.') },
    fix_checks: { label: 'Fix checks', applies: step.fixChecks, ...plain('fix_checks', 'An agent fixes the checks.') },
    resolve_conflicts: {
      label: 'Resolve conflicts',
      applies: step.resolveConflicts,
      ...plain('resolve_conflicts', 'An agent resolves the conflicts.'),
    },
    restart_step: {
      label: 'Restart step',
      applies: step.restart,
      confirm: () => confirmRestart(task, step.current!),
      ...plain('restart_step', 'Restarted.'),
    },
    retry: { label: 'Retry', applies: can.retry, confirm: () => confirmRetry(task), ...plain('retry', 'Retrying.') },
    mark_done: {
      label: 'Mark step done',
      applies: step.markDone,
      confirm: () => confirmMarkDone(task, step.current!),
      run: () => void act({ type: 'mark_done', summary: null }, 'Marked done.'),
      busy: acts.isBusy(task.id, 'mark_done'),
    },
    dismiss: {
      label: 'Dismiss the notice',
      applies: can.dismiss,
      description: 'Hides it until the agent works again.',
      ...plain('dismiss', 'Dismissed.'),
    },
    add_review: { label: 'Add review', applies: step.addReview, run: () => setForm('review') },
    edit: { label: 'Edit draft', applies: can.edit, run: () => setForm('edit') },
    back_to_draft: { label: 'Back to draft', applies: can.backToDraft, ...plain('back_to_draft') },
    create_from_report: {
      label: 'Create task from report',
      applies: can.createFromReport,
      run: () => setForm('from-report'),
    },
    duplicate: {
      label: 'Duplicate',
      applies: can.duplicate,
      description: 'Saves a new draft with its title, description, and settings.',
      run: () =>
        void act({ type: 'duplicate' }, () => useStore.getState().showToast('Saved as a new draft', 'success')),
      busy: acts.isBusy(task.id, 'duplicate'),
    },
    clean_up: {
      label: 'Clean up',
      applies: can.cleanUp,
      confirm: () => confirmCleanUp(task, tasks, workspace),
      run: (_option, programs) => void act({ type: 'clean_up', keep_branch: true, programs: programs ?? [] }),
      busy: acts.isBusy(task.id, 'clean_up'),
      destructive: true,
    },
    cancel: {
      label: 'Cancel task',
      applies: can.cancel,
      confirm: () => confirmCancel(task, tasks, workspace),
      run: (keep) => void act(keep ? { type: 'cancel', keep_workspace: true } : { type: 'cancel' }),
      busy: acts.isBusy(task.id, 'cancel'),
      destructive: true,
    },
    delete: {
      label: 'Delete',
      applies: can.delete,
      confirm: () => confirmDelete(task, tasks),
      run: () => void act({ type: 'delete' }, leave),
      busy: acts.isBusy(task.id, 'delete'),
      destructive: true,
    },
  });

  const asks = pending.length > 0 || problem;
  const own = taskBar(task, can, { asks, agent: !!agent });
  const next = settled !== null && !asks ? nextNeed(state, taskPath(task.id)) : null;
  // Going on comes before starting or talking, but not before another decision here.
  const decides = own === 'merge' || own === 'accept';
  const goesOn = next && !decides;
  const button = goesOn ? (
    <Button
      size="lg"
      variant="primary"
      className="min-h-11"
      onClick={() =>
        'path' in next ? navigate(next.path, { replace: true }) : useStore.getState().navigateToPane(next.pane)
      }
    >
      {`Next: ${next.label}`}
    </Button>
  ) : (
    own && (
      <Button
        size="lg"
        variant={own === 'message' ? 'secondary' : 'primary'}
        className="min-h-11"
        loading={own !== 'message' && page.actions[own].busy}
        onClick={() => (own === 'message' ? useStore.getState().navigateToPane(agent!.id) : page.press(own))}
      >
        {BAR_LABELS[own]}
      </Button>
    )
  );
  const bar = usePhoneBar(button);

  const dialogs = (
    <>
      {page.dialog}
      {acts.dialogs}
      <NewTaskDialog
        isOpen={form === 'edit' || form === 'from-report'}
        draft={form === 'edit' ? task : null}
        epic={form === 'from-report' && epic?.state === 'open' ? epic.id : null}
        fromReport={
          form === 'from-report'
            ? {
                id: task.id,
                repo: workspace?.repo_root ?? task.repo,
                base: workspace?.base ?? task.requested_base,
              }
            : undefined
        }
        onClose={() => setForm(null)}
        onDelete={() => page.press('delete')}
        request={request}
      />
      <AddReviewDialog
        task={form === 'review' && step.addReview ? task : null}
        onClose={() => setForm(null)}
        add={(stage) => request({ type: 'task_action', id: task.id, action: { type: 'add_stages', stages: [stage] } })}
      />
    </>
  );
  /** Said once it is settled and nothing here asks any more. */
  const outcome = settled !== null && !asks ? `${settled}${next || decides ? '' : ' Nothing else needs you.'}` : null;
  return {
    state,
    workspace,
    can,
    step,
    pending,
    problem,
    agent,
    chat,
    page,
    bar,
    own: goesOn ? null : own,
    dialogs,
    outcome,
    settle,
    act,
    acts,
  };
}
