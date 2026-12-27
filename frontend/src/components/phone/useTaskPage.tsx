import { useEffect, useState } from 'react';
import type { TaskAction, TaskView as Task } from '../../generated/protocol';
import { useChat } from '../../hooks/useChat';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { useLevel } from '../../hooks/useLevel';
import { nextNeed } from '../../lib/phoneNext';
import { phoneDelivered } from '../../lib/phoneOverview';
import { taskGroup, taskWorkspace, unstarted } from '../../lib/tasks';
import { epicPath, taskPath } from '../../lib/views';
import type { ControlRequest } from '../../protocol/messages';
import { findPaneState, useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { AddReviewDialog } from '../tasks/AddReviewDialog';
import { NewTaskDialog } from '../tasks/NewTaskDialog';
import {
  confirmAccept,
  confirmAcceptReport,
  confirmAutoAccept,
  confirmAutoMerge,
  confirmCancel,
  confirmCleanUp,
  confirmDelete,
  confirmMarkDone,
  confirmMergeNow,
  confirmRestart,
  confirmRetry,
  showsAttention,
  stepAbilities,
  taskAbilities,
} from '../tasks/taskActions';
import { useTaskActs } from '../tasks/useTaskActs';
import { NextButton } from './NextButton';
import { usePhoneBar } from './PhoneBar';
import type { PageOutcome } from './PhonePage';
import { retryPending, taskBar } from './taskPage';
import { useLeave, usePageActions, useShown, type PageAction } from './usePageActions';
import { usePrompt } from './usePrompt';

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
  | 'auto'
  | 'auto_unchecked'
  | 'auto_accept'
  | 'add_review'
  | 'edit'
  | 'back_to_draft'
  | 'create_from_report'
  | 'duplicate'
  | 'clean_up'
  | 'cancel'
  | 'delete';

const BAR_LABELS = { merge: 'Merge', accept: 'Accept', start: 'Start', message: 'Message agent' };
const success = (title: string): PageOutcome => ({ status: 'success', title });
const info = (title: string): PageOutcome => ({ status: 'info', title });
type Receipt = PageOutcome & { pending?: (task: Task) => boolean };
const ACCEPTED = success('Accepted.');
const MERGE_REQUESTED: Receipt = {
  ...info('Asked to merge.'),
  pending: (task) => task.merge_requested_at != null && !phoneDelivered(task),
};

/** A task's state and actions, for its page and what that opens. */
export function useTaskPage(task: Task, request: ControlRequest) {
  const state = useLadderState();
  const { tasks, workspaces, epics } = state;
  const workspace = taskWorkspace(task, workspaces);
  // What this visit settled, so the bar goes on with what needs the user next.
  const [settled, settle] = useKept<Receipt | 'expired' | null>('settled', null);
  const acts = useTaskActs({
    current: task,
    tasks,
    request,
    shown: useShown(),
    onDone: ({ type }) => type === 'accept' && settle(ACCEPTED),
  });
  // The one that is being answered stays first, whoever asks meanwhile.
  const [answering, setAnswering] = useState<string | null>(null);
  const asked = acts.pending.find((pane) => pane.id === answering) ?? acts.pending[0];
  if ((asked?.id ?? null) !== answering) setAnswering(asked?.id ?? null);
  const pending = asked ? [asked, ...acts.pending.filter((pane) => pane !== asked)] : acts.pending;
  const epic = epics.find((item) => item.id === task.epic);
  const can = taskAbilities(task, workspace, epic?.state === 'closed');
  const paneExists = (paneId: string | null) => !!findPaneState(state, paneId);
  const step = stepAbilities(task, workspace, paneExists, pending);
  const agent = findPaneState(state, step.agentPane !== workspace?.shell_pane ? step.agentPane : null);
  const chat = useChat(agent?.chat ? agent.id : null);
  const { attention } = task;
  // The one that stopped can be another than the one that asks.
  const stuck = findPaneState(state, attention?.pane_id ?? null);
  const stuckChat = useChat(stuck?.chat ? stuck.id : null);
  const onAnswered = () => settle(success('Answered.'));
  const prompt = usePrompt(onAnswered);
  const problem = attention
    ? showsAttention(attention, pending[0])
    : !pending.length && taskGroup(task) === 'attention';
  // Who merges or accepts can change until it does.
  const decidable =
    !['draft', 'merged', 'done', 'canceled'].includes(task.phase) &&
    !unstarted(task) &&
    workspace?.phase !== 'cleaned_up' &&
    !acts.isBusy(task.id, 'set_merge') &&
    !acts.isBusy(task.id, 'set_accept');
  const leave = useLeave(task.epic === null ? '/' : epicPath(task.epic));

  const [form, setForm] = useState<'edit' | 'review' | 'from-report' | null>(null);
  const reviewing = form === 'review' && step.addReview;
  useLevel('task-review', () => setForm(null), reviewing);
  // Such as once the last stage it can have was added.
  useEffect(() => {
    if (form === 'review' && !reviewing) setForm(null);
  }, [form, reviewing]);

  const act = async (action: TaskAction, done?: Receipt | (() => void)) => {
    if (!(await acts.act(task.id, action))) return;
    if (typeof done === 'function') done();
    else if (done) settle(done);
  };
  const plain = (
    type: 'nudge' | 'fix_checks' | 'resolve_conflicts' | 'restart_step' | 'retry' | 'dismiss' | 'back_to_draft',
    done?: Receipt,
  ): Pick<PageAction, 'run' | 'busy'> => ({ run: () => void act({ type }, done), busy: acts.isBusy(task.id, type) });
  const page = usePageActions<Name>({
    merge: {
      label: 'Merge',
      applies: can.merge,
      confirm: () => confirmMergeNow(task),
      run: () => void act({ type: 'merge' }, MERGE_REQUESTED),
      busy: acts.isBusy(task.id, 'merge'),
    },
    accept: {
      label: 'Accept',
      applies: can.accept,
      confirm: () => (pending.length ? confirmAccept(task, pending) : confirmAcceptReport(task, tasks)),
      run: () => void act({ type: 'accept', force: false }, ACCEPTED),
      busy: acts.isBusy(task.id, 'accept'),
    },
    start: {
      label: 'Start',
      applies: can.start,
      reason: can.startBlocked ? `E${task.epic} is closed: reopen it first` : null,
      run: () => void act({ type: 'start' }),
      busy: acts.isBusy(task.id, 'start'),
    },
    nudge: { label: 'Remind to report', applies: step.remind, ...plain('nudge', success('Reminded.')) },
    fix_checks: {
      label: 'Fix checks',
      applies: step.fixChecks,
      ...plain('fix_checks', info('An agent fixes the checks.')),
    },
    resolve_conflicts: {
      label: 'Resolve conflicts',
      applies: step.resolveConflicts,
      ...plain('resolve_conflicts', info('An agent resolves the conflicts.')),
    },
    restart_step: {
      label: 'Restart step',
      applies: step.restart,
      confirm: () => confirmRestart(task, step.current!),
      ...plain('restart_step', info('Restarted.')),
    },
    retry: {
      label: 'Retry',
      applies: can.retry,
      confirm: () => confirmRetry(task),
      ...plain('retry', { ...info('Retrying.'), pending: retryPending(task) }),
    },
    mark_done: {
      label: 'Mark step done',
      applies: step.markDone,
      confirm: () => confirmMarkDone(task, step.current!),
      run: () => void act({ type: 'mark_done', summary: null }, success('Marked done.')),
      busy: acts.isBusy(task.id, 'mark_done'),
    },
    dismiss: {
      label: 'Dismiss the notice',
      applies: can.dismiss,
      description: 'Hides it until the agent works again.',
      ...plain('dismiss', success('Dismissed.')),
    },
    auto: {
      label: 'Merge once checks pass',
      applies: decidable && task.outcome.type === 'pull_request',
      unlisted: true,
      confirm: () => confirmAutoMerge(task, 'auto'),
      run: () => void act({ type: 'set_merge', merge: 'auto' }),
    },
    auto_unchecked: {
      label: 'Merge without waiting for checks',
      applies: decidable && task.outcome.type === 'pull_request',
      unlisted: true,
      confirm: () => confirmAutoMerge(task, 'auto_unchecked'),
      run: () => void act({ type: 'set_merge', merge: 'auto_unchecked' }),
    },
    auto_accept: {
      label: 'Accept once the work is done',
      applies: decidable && task.outcome.type === 'report',
      unlisted: true,
      confirm: () => confirmAutoAccept(task),
      run: () => void act({ type: 'set_accept', accept: 'auto' }),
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
  const settledHere = settled !== null && !asks;
  const next = settledHere ? nextNeed(state, taskPath(task.id)) : null;
  // Going on comes before starting or talking, but not before another decision here.
  const decides = own === 'merge' || own === 'accept';
  const goesOn = next && !decides;
  const button = goesOn ? (
    <NextButton next={next} />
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
        task={reviewing ? task : null}
        onClose={() => setForm(null)}
        add={(stage) =>
          request(
            { type: 'task_action', id: task.id, action: { type: 'add_stages', stages: [stage] } },
            { inlineError: true },
          )
        }
      />
    </>
  );
  // Hide stale feedback immediately, then remember its expiry through Back and later attempts.
  const receipt = settled === 'expired' ? null : settled;
  const expired = receipt?.pending && !receipt.pending(task);
  useEffect(() => {
    if (expired) settle('expired');
  }, [expired, settle]);
  const outcome =
    settledHere && receipt && !expired
      ? { status: receipt.status, title: `${receipt.title}${next || decides ? '' : ' Nothing else needs you.'}` }
      : null;
  return {
    state,
    workspace,
    can,
    decidable,
    step,
    pending,
    problem,
    agent,
    chat,
    stuck,
    stuckChat,
    prompt,
    page,
    bar,
    own: goesOn ? null : own,
    dialogs,
    settledHere,
    outcome,
    onAnswered,
    act,
  };
}
