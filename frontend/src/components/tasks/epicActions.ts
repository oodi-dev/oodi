import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import type { EpicAction, EpicView, PaneSnapshot, TaskView as Task } from '../../generated/protocol';
import type { ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { epicStatus, epicTasks, plannerState, plannerWorkspace } from '../../lib/epics';
import { isUnanswered } from '../../lib/connectionState';
import { dismissNotification } from '../../lib/notifications';
import { unfinished } from '../../lib/tasks';
import type { ConfirmSpec } from '../../lib/pageKeys';

function closeError(message: string) {
  if (message.includes('--cancel-tasks')) {
    const tasks = message.match(/task T\d+/g)?.map((task) => task.slice(5));
    const subject = tasks?.length ? `Unfinished tasks (${tasks.join(', ')}).` : 'Review the unfinished tasks.';
    return `${subject} Finish them or select the cancellation option when closing the epic.`;
  }
  return message
    .replace(/Clean it up anyway with --force[^.]*\./, 'Resolve the workspace issue before trying again.')
    .replace('Close the epic again to retry.', 'Reopen the epic, then close it again to retry cleanup.');
}

interface EpicError {
  epic: number;
  title: string;
  description: string;
}

function refusal(id: number, action: EpicAction, message: string, failure: string) {
  if (action.type === 'close') {
    const title = message.startsWith(`E${id} is closed, but`) ? "Couldn't clean up the planner workspace" : failure;
    return { title, description: closeError(message) };
  }
  // The socket closed after Delete was sent; the server may still finish it.
  if (action.type === 'delete' && isUnanswered(message)) {
    return {
      title: 'No answer about deleting the epic',
      description: 'The connection was lost before the server answered. The epic may still be deleted.',
    };
  }
  return { title: failure, description: message };
}

/**
 * The epic whose action group is mounted, with its banner. They unmount
 * together, including when the docs editor opens. Outlives the page's state,
 * so a late reply finds the banner of a page opened again.
 */
let banner: { epic: number; setError: Dispatch<SetStateAction<EpicError | null>> } | null = null;

/** Every pane by id. */
function usePanes(): Map<string, PaneSnapshot> {
  const allSessions = useStore((s) => s.allSessions);
  return useMemo(
    () => new Map(allSessions.flatMap((s) => s.windows.flatMap((w) => w.panes.map((p) => [p.id, p] as const)))),
    [allSessions],
  );
}

/** The epic's planner's workspace and where the planner stands. */
export function usePlannerState(epic: EpicView | undefined) {
  const workspaces = useStore((s) => s.workspaces);
  const id = epic?.id;
  const ws = useMemo(() => (id === undefined ? undefined : plannerWorkspace(id, workspaces)), [id, workspaces]);
  return { ws, state: epic ? plannerState(epic, ws) : ('none' as const) };
}

/**
 * The epic's planner: its workspace, its agent's pane while that exists, a
 * pane of its workspace's window (`shell`: the window's active pane, else
 * its first, else the workspace's shell pane), and where it stands.
 */
export function usePlanner(epic: EpicView | undefined) {
  const { ws, state } = usePlannerState(epic);
  const panes = usePanes();
  const allSessions = useStore((s) => s.allSessions);
  const paneId = epic?.planner_pane ?? ws?.agent?.pane_id;
  const pane = paneId ? panes.get(paneId) : undefined;
  const windowId = ws?.window_id;
  const shell = useMemo(() => {
    const window = windowId ? allSessions.flatMap((s) => s.windows).find((w) => w.id === windowId) : undefined;
    return window
      ? (window.panes[window.active_pane] ?? window.panes[0])
      : ws?.shell_pane
        ? panes.get(ws.shell_pane)
        : undefined;
  }, [allSessions, windowId, ws?.shell_pane, panes]);
  return { ws, pane, shell, state };
}

export type Planner = ReturnType<typeof usePlanner>;

/**
 * The selected epic's group actions (start all, cancel all, close, reopen,
 * delete, the planner), shared by its page's buttons and the Epics list's
 * keys: what applies, what runs, and the confirmations.
 */
export function useEpicActions(epic: EpicView | undefined, tasks: Task[], request: ControlRequest) {
  const id = epic?.id;
  const mine = useMemo(() => (id === undefined ? [] : epicTasks(id, tasks)), [tasks, id]);
  const status = epic ? epicStatus(epic, mine) : 'open';
  const open = mine.filter(unfinished);
  const drafts = mine.filter((t) => t.phase === 'draft');
  const started = open.filter((t) => t.phase !== 'draft');
  const closed = epic?.state === 'closed';
  const planner = usePlanner(epic);

  const [error, setError] = useState<EpicError | null>(null);
  const trackActions = useCallback(
    (node: HTMLElement | null) => {
      banner = node && id !== undefined ? { epic: id, setError } : null;
    },
    [id],
  );

  const pending = useStore((s) => s.epicActionsPending);

  /** Runs an action on the epic once at a time per kind; true if it succeeded. */
  const act = async (action: EpicAction, failure: string): Promise<boolean> => {
    if (id === undefined) return false;
    const { epicActionsPending, setEpicActionPending, showToast } = useStore.getState();
    const key = `${id}:${action.type}`;
    if (epicActionsPending.has(key)) return false;
    // Its refusal shows in one place, chosen when the reply arrives.
    const placed = action.type === 'close' || action.type === 'delete';
    const toast = `epic-${key}`;
    const clear = (shown: EpicError | null) => (shown?.epic === id ? null : shown);
    if (placed) {
      setError(clear);
      dismissNotification(toast);
    }
    setEpicActionPending(key, true);
    try {
      const refused = await request({ type: 'epic_action', id, action }, { inlineError: placed });
      // The page may have closed and opened again since.
      const show = banner?.epic === id ? banner.setError : null;
      if (!refused) {
        (show ?? setError)(clear);
        return true;
      }
      const { title, description } = refusal(id, action, refused, failure);
      if (!placed) setError({ epic: id, title, description });
      else if (show) show({ epic: id, title, description });
      else showToast(`${title} (E${id})`, 'error', { body: description, id: toast });
      return false;
    } finally {
      setEpicActionPending(key, false);
    }
  };
  const isBusy = (type: EpicAction['type']) => pending.has(`${id}:${type}`);
  const deleting = isBusy('delete');

  // The planner's form: a repository when it needs one, and whether it may start tasks, which follows the epic until changed.
  const [form, setForm] = useState<{ epic: number | undefined; repo: string; starts: boolean | null }>({
    epic: id,
    repo: '',
    starts: null,
  });
  if (form.epic !== id) setForm({ epic: id, repo: '', starts: null });
  const repo = form.epic === id ? form.repo : '';
  const starts = (form.epic === id ? form.starts : null) ?? epic?.planner_starts ?? false;
  // A new planner needs a repository; one in a workspace starts there.
  const needsRepo = !planner.ws && !epic?.repo;
  const plannerStartable =
    !!epic && !closed && (planner.state === 'none' || planner.state === 'stopped' || planner.state === 'failed');
  const startPlanner = () =>
    act(
      { type: 'start_planner', ...(needsRepo && { repo: repo.trim() }), planner_starts: starts },
      "Can't start the planner",
    );

  const tasksWord = (n: number) => (n === 1 ? 'task' : 'tasks');
  const confirmCancelAll = (): ConfirmSpec => ({
    title: `Cancel E${id}'s tasks?`,
    description: `Cancels its ${open.length} unfinished ${tasksWord(open.length)}, drafts included, one at a time. Running tasks stop their agents; their worktrees, branches, and pull requests stay until you clean up.`,
    actionLabel: 'Cancel all',
    subject: `${id}`,
  });
  const draftCount = `${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'}`;
  const taskCount = `${open.length} unfinished ${tasksWord(open.length)}`;
  const workspace = planner.ws && `planner workspace W${planner.ws.id}`;
  // The closed state can arrive before the planner cleanup result.
  const closePending = isBusy('close');
  const cleanup = closePending
    ? `Cleaning up ${workspace}…`
    : closed
      ? `To delete this epic, reopen it and close it again to retry cleanup of ${workspace}.`
      : `To delete this epic, close it first to clean up ${workspace}.`;
  const deleteReason = started.length
    ? `To delete this epic, finish or cancel its ${taskCount}${drafts.length ? `, including ${draftCount}` : ''}.`
    : drafts.length
      ? `To delete this epic, cancel or delete its ${draftCount} first.`
      : workspace
        ? cleanup
        : null;
  const confirmClose = (): ConfirmSpec => ({
    title: `Close E${id}?`,
    description: [
      started.length
        ? `Closing requires canceling ${taskCount} (${started.length} started${drafts.length ? `, ${draftCount}` : ''}). Running agents stop. Task worktrees, branches and pull requests stay.`
        : drafts.length
          ? `Unless canceled, ${draftCount} ${drafts.length === 1 ? 'stays' : 'stay'} in the epic and can’t start until you reopen it.`
          : '',
      planner.ws ? `Closing stops the planner and cleans up W${planner.ws.id}.` : '',
      'Docs stay. No task can join until you reopen the epic.',
    ]
      .filter(Boolean)
      .join(' '),
    actionLabel: 'Close epic',
    option: open.length
      ? {
          label: `Cancel ${started.length ? taskCount : draftCount}`,
          required: started.length > 0,
          tip: 'Cancels unfinished tasks one at a time, including drafts, before closing the epic.',
        }
      : undefined,
    // Consent covers these tasks and this planner workspace only.
    subject: JSON.stringify([id, planner.ws?.id, started.map((t) => t.id), drafts.map((t) => t.id)]),
  });
  const confirmDelete = (): ConfirmSpec => {
    const session = useStore.getState().allSessions.find((s) => s.owner?.type === 'epic' && s.owner.id === id);
    const windows = session?.windows.length ?? 0;
    const closes = session
      ? ` Closes its session, ${session.name}, with ${windows === 1 ? 'its window' : `all ${windows} windows`}, including any you added.`
      : '';
    return {
      title: `Delete E${id}?`,
      description: `Moves its docs folder to the trash.${closes} Its ${mine.length === 1 ? 'task stays and leaves' : 'tasks stay and leave'} the epic.`,
      actionLabel: 'Delete',
      subject: `${id}`,
    };
  };

  return {
    epic,
    mine,
    status,
    open,
    drafts,
    started,
    closed,
    planner,
    act,
    isBusy,
    error: error && error.epic === id ? error : null,
    clearError: () => setError(null),
    canStartAll: !!epic && !closed && drafts.length > 0 && !isBusy('start_all'),
    canCancelAll: !!epic && !closed && open.length > 0 && !isBusy('cancel_all'),
    // Behind a pending Delete they would reach an epic that may be gone.
    canClose: !!epic && !closed && !closePending && !deleting,
    canReopen: !!epic && closed && !closePending && !deleting && !isBusy('reopen'),
    trackActions,
    deleteReason,
    deleting,
    canDelete: !!epic && !deleteReason && !deleting,
    plannerStartable,
    needsRepo,
    /** Startable as it is, with a repository when it needs one. */
    canStartPlanner: plannerStartable && !deleting && !isBusy('start_planner') && (!needsRepo || !!repo.trim()),
    repo,
    setRepo: (value: string) => setForm((f) => ({ ...f, repo: value })),
    starts,
    setStarts: (value: boolean) => setForm((f) => ({ ...f, starts: value })),
    startPlanner,
    confirmCancelAll,
    confirmClose,
    confirmDelete,
  };
}

export type EpicActions = ReturnType<typeof useEpicActions>;
