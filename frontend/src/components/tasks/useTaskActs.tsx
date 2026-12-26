import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CleanupReason, RunningProgram, TaskAction, TaskView as Task } from '../../generated/protocol';
import { pendingTaskAgents, reportText, taskRef, taskWorkspace } from '../../lib/tasks';
import { acceptReport, cleanUpTask, describeReason } from '../../lib/workspaces';
import type { ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Text } from '../../ui/Text';
import { ConfirmDialog } from '../ConfirmDialog';
import { confirmCleanUp, confirmCleanUpAgain, requestKey, taskAbilities } from './taskActions';

interface ReportTarget {
  requests: string;
  id: number;
  steps: number;
  source: string | null;
}

interface ReportLoss extends ReportTarget {
  reasons: CleanupReason[];
}

function stillReady(task: Task | undefined, loss: ReportTarget) {
  return (
    task?.id === loss.id &&
    task.phase === 'ready' &&
    task.readiness === 'report' &&
    task.steps.length === loss.steps &&
    reportText(task) === loss.source
  );
}

function liveReportMatches(target: ReportTarget) {
  const { tasks, allSessions } = useStore.getState();
  const task = tasks.find((t) => t.id === target.id);
  return task && stillReady(task, target) && requestKey(pendingTaskAgents(task, allSessions)) === target.requests;
}

function LossReason({ reason }: { reason: CleanupReason }) {
  const items = reason.kind === 'changes' ? reason.files : reason.kind === 'commits' ? reason.examples : [];
  const more = 'count' in reason ? reason.count - items.length : 0;
  return (
    <div className="wrap-anywhere" data-report-loss={reason.kind}>
      <Text variant="label">{describeReason(reason)}</Text>
      {items.length > 0 && (
        <ul className="list-disc pl-5">
          {items.map((item, i) => (
            <li key={i}>
              <Text variant="inherit" mono>
                {item}
              </Text>
            </li>
          ))}
          {more > 0 && <li>and {more} more</li>}
        </ul>
      )}
    </div>
  );
}

interface Options {
  /** The task shown, which a second question is about. */
  current: Task | undefined;
  tasks: Task[];
  request: ControlRequest;
  /** Whether its page still shows, so a second question can. */
  shown: () => boolean;
  /** One done after a second question, for which `act` had returned false. */
  onDone?: (action: TaskAction) => void;
}

/** Runs task actions, each once at a time, and asks again when the server finds more to lose. Render `dialogs`. */
export function useTaskActs({ current, tasks, request, shown, onDone }: Options) {
  const allSessions = useStore((s) => s.allSessions);
  const workspaces = useStore((s) => s.workspaces);
  const currentSelection = useRef(current);
  useLayoutEffect(() => {
    currentSelection.current = current;
  }, [current]);
  const pending = current ? pendingTaskAgents(current, allSessions) : [];
  const requests = requestKey(pending);
  const [loss, setLoss] = useState<ReportLoss | null>(null);
  const confirmLoss = loss && loss.requests === requests && stillReady(current, loss) ? loss : null;
  useEffect(() => {
    if (loss && !confirmLoss) setLoss(null);
  }, [loss, confirmLoss]);
  // A cleanup refused as other programs run than the ones confirmed.
  const [morePrograms, setMorePrograms] = useState<{ id: number; programs: RunningProgram[] } | null>(null);
  const confirmMore =
    morePrograms &&
    current?.id === morePrograms.id &&
    taskAbilities(current, taskWorkspace(current, workspaces), false).cleanUp
      ? morePrograms
      : null;
  useEffect(() => {
    if (morePrograms && !confirmMore) setMorePrograms(null);
  }, [morePrograms, confirmMore]);
  // Actions awaiting their result, so a second click doesn't send another.
  const sent = useRef(new Map<string, TaskAction>());
  const [busy, setBusy] = useState<ReadonlyMap<string, TaskAction>>(sent.current);
  /** Whether it was done. A refusal shows by itself. */
  const act = async (id: number, action: TaskAction): Promise<boolean> => {
    const key = `${id}:${action.type}`;
    if (sent.current.has(key)) return false;
    sent.current.set(key, action);
    setBusy(new Map(sent.current));
    try {
      if (action.type === 'clean_up') {
        const result = await cleanUpTask(id, action.programs ?? []);
        if (result.ok) return true;
        const changed = result.reasons.find((reason) => reason.kind === 'programs');
        if (changed && shown() && currentSelection.current?.id === id) {
          setMorePrograms({ id, programs: changed.programs });
          return false;
        }
        useStore.getState().showToast(`Task ${taskRef(id)}: ${result.error}`, 'error');
        return false;
      }
      if (action.type !== 'accept') return !(await request({ type: 'task_action', id, action }));
      // Both Accept and Discard and accept need the report and requests the user saw.
      if (!current || current.id !== id) return false;
      const target = { id, steps: current.steps.length, source: reportText(current), requests };
      if (!liveReportMatches(target)) return false;
      const result = await acceptReport(id, action.force);
      if (result.ok) return true;
      if (!action.force && result.reasons.length) {
        const refusal = { ...target, reasons: result.reasons };
        if (shown() && stillReady(currentSelection.current, refusal) && liveReportMatches(target)) {
          setLoss(refusal);
          return false;
        }
      }
      useStore.getState().showToast(`Task ${taskRef(id)}: ${result.error}`, 'error');
      return false;
    } finally {
      sent.current.delete(key);
      setBusy(new Map(sent.current));
    }
  };
  const again = async (id: number, action: TaskAction) => {
    if (await act(id, action)) onDone?.(action);
  };
  const dialogs = (
    <>
      <ConfirmDialog
        spec={
          confirmLoss
            ? {
                title: `Accept report ${taskRef(confirmLoss.id)} and discard work?`,
                description:
                  'Accepting removes the worktree and branch, discards this work and stops programs running there.',
                actionLabel: 'Discard and accept',
              }
            : null
        }
        onClose={() => setLoss(null)}
        onConfirm={() => {
          if (confirmLoss) void again(confirmLoss.id, { type: 'accept', force: true });
          setLoss(null);
        }}
      >
        {confirmLoss?.reasons.map((reason, index) => (
          <LossReason key={index} reason={reason} />
        ))}
      </ConfirmDialog>
      <ConfirmDialog
        spec={
          confirmMore && current
            ? confirmCleanUpAgain(
                confirmCleanUp(current, tasks, taskWorkspace(current, workspaces)),
                confirmMore.programs,
              )
            : null
        }
        onClose={() => setMorePrograms(null)}
        onConfirm={(_option, programs) => {
          if (confirmMore) {
            void again(confirmMore.id, { type: 'clean_up', keep_branch: true, programs: programs ?? [] });
          }
          setMorePrograms(null);
        }}
      />
    </>
  );
  return { act, busy, isBusy: (id: number, type: TaskAction['type']) => busy.has(`${id}:${type}`), pending, dialogs };
}
