import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { TaskView as Task } from '../../generated/protocol';
import { formatSince } from '../../lib/agentGroups';
import { taskRef } from '../../lib/tasks';
import { taskPath } from '../../lib/views';
import type { ControlRequest } from '../../protocol/messages';
import { Button } from '../../ui/Button';
import { ListRow } from '../../ui/ListRow';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { startable } from './startable';
import { taskRowState, taskSince } from './taskPage';

export function Start({ id, request }: { id: number; request: ControlRequest }) {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    if (!startable(id)) return;
    setBusy(true);
    await request({ type: 'task_action', id, action: { type: 'start' } });
    setBusy(false);
  };
  return (
    <Button className="min-h-11 min-w-11" aria-label={`Start ${taskRef(id)}`} loading={busy} onClick={start}>
      Start
    </Button>
  );
}

interface Props {
  task: Task;
  now: number;
  /** One of its agents asks. */
  asks?: boolean;
  /** Instead of what it does, such as what it waits for. */
  status?: string;
  /** Names its epic, where that isn't clear. */
  inEpic?: boolean;
  start?: ControlRequest;
}

/** A task in a list of a page. */
export function TaskRow({ task, now, asks = false, status, inEpic = false, start }: Props) {
  const navigate = useNavigate();
  const { shape, label } = taskRowState(task, asks);
  const since = taskSince(task, null);
  return (
    <ListRow
      align="start"
      data-phone-task={task.id}
      media={<StateDot shape={shape} />}
      title={<span className="wrap-anywhere">{task.title}</span>}
      description={
        <span className="wrap-anywhere">
          <Text variant="inherit" mono>
            {taskRef(task.id)}
          </Text>
          {` · ${status ?? label}`}
          {inEpic && task.epic !== null && (
            <>
              {' '}
              · <Text variant="inherit" mono>{`E${task.epic}`}</Text>
            </>
          )}
        </span>
      }
      meta={
        since !== null && (
          <Text variant="supporting" tabular>
            {formatSince(since, now)}
          </Text>
        )
      }
      actions={start && <Start id={task.id} request={start} />}
      onClick={() => navigate(taskPath(task.id))}
    />
  );
}
