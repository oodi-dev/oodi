import { useEffect, useRef, useState } from 'react';
import type { ReviewStage, TaskView as Task } from '../../generated/protocol';
import { useLateAnswer } from '../../hooks/useLateAnswer';
import { taskRef, defaultAgent, reportText } from '../../lib/tasks';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { Text } from '../../ui/Text';
import { StageFields, useAgentModels } from './NewTaskDialog';
import { revealError, SubmitHint, submitKey } from './newForm';

interface Props {
  /** Open while set. */
  task: Task | null;
  onClose: () => void;
  /** Resolves to the error, if any. */
  add: (stage: ReviewStage) => Promise<string | null>;
}

/** Like the task's last stage, else a reviewer of another agent. */
function defaultStage(task: Task | null): ReviewStage {
  // A findings-only reviewer may finish without supplying the missing report.
  if (task?.readiness === 'report' && !reportText(task)) return { reviewer: null, fixer: 'reviewer' };
  return (
    task?.stages[task.stages.length - 1] ?? {
      reviewer: defaultAgent(task?.implementer.cli === 'codex' ? 'claude' : 'codex'),
      fixer: 'reviewer',
    }
  );
}

/** A review stage to add after an unfinished task's others. */
export function AddReviewDialog({ task, onClose, add }: Props) {
  const isOpen = task !== null;
  const [stage, setStage] = useState<ReviewStage>(() => defaultStage(task));
  /** The tasks whose review is being added, also once this was closed. */
  const [submitting, setSubmitting] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const fieldsRef = useRef<HTMLDivElement>(null);
  const taskId = task?.id;
  const sending = useLateAnswer(taskId);
  useEffect(() => {
    if (!task) return;
    setStage(defaultStage(task));
    setError(null);
    // The first field: the reviewer's agent.
    requestAnimationFrame(() => fieldsRef.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus());
    // Only when opened for a task, not on each of its updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);
  const implementer = task?.implementer ?? defaultAgent();
  const models = useAgentModels(isOpen, [(stage.reviewer ?? implementer).cli]);

  const submit = async () => {
    if (!task || submitting.has(task.id)) return;
    const late = sending(`add a review to ${taskRef(task.id)}`);
    setError(null);
    setSubmitting((ids) => new Set(ids).add(task.id));
    const failure = await add(stage);
    setSubmitting((ids) => new Set([...ids].filter((id) => id !== task.id)));
    if (late(failure)) return;
    if (failure) setError(failure);
    else onClose();
  };

  const ready = task?.phase === 'ready';
  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      closedBy="closerequest"
      size="S"
      title={task ? `Add a review stage to task ${taskRef(task.id)}` : 'Add a review stage'}
      onKeyDownCapture={submitKey(submit)}
      footer={
        <>
          <SubmitHint label="add stage" />
          <Button className="ml-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={!!task && submitting.has(task.id)} onClick={() => void submit()}>
            Add stage
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 phone:gap-6" ref={fieldsRef}>
        {task?.outcome.type !== 'report' && (
          <Text variant="supporting" as="p">
            {ready
              ? 'The task goes back to review. If oodi marked its pull request ready, it becomes a draft again until the review is done.'
              : 'It runs after the task’s other review stages.'}
          </Text>
        )}
        {task && (
          <StageFields
            report={task.outcome.type === 'report'}
            index={task.stages.length}
            stage={stage}
            implementer={implementer}
            models={models}
            onChange={(change) => setStage((prev) => ({ ...prev, ...change }))}
          />
        )}
        {error && (
          <Banner ref={revealError} role="alert" status="error" title="Can't add the stage">
            {error}
          </Banner>
        )}
      </div>
    </Dialog>
  );
}
