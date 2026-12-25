import { useNavigate } from 'react-router-dom';
import type { TaskView as Task } from '../../generated/protocol';
import { formatSince } from '../../lib/agentGroups';
import { taskRef, taskState, taskStatus } from '../../lib/tasks';
import { taskPath } from '../../lib/views';
import { Button } from '../../ui/Button';
import { ListRow } from '../../ui/ListRow';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { taskSince } from './taskPage';

interface Props {
  task: Task;
  now: number;
  /** One of its agents asks. */
  asks?: boolean;
  /** Instead of what it does, such as what it waits for. */
  status?: string;
  /** Names its epic, where that isn't clear. */
  inEpic?: boolean;
  start?: { busy: boolean; run: () => void };
}

/** A task in a list of a page. */
export function TaskRow({ task, now, asks = false, status, inEpic = false, start }: Props) {
  const navigate = useNavigate();
  const { shape } = taskState(task);
  const since = taskSince(task, null);
  return (
    <ListRow
      align="start"
      data-phone-task={task.id}
      media={<StateDot shape={asks ? 'attention' : shape} />}
      title={<span className="wrap-anywhere">{task.title}</span>}
      description={
        <span className="wrap-anywhere">
          <Text variant="inherit" mono>
            {taskRef(task.id)}
          </Text>
          {` · ${status ?? (asks ? 'Waiting for an answer' : taskStatus(task))}`}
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
      actions={
        start && (
          <Button
            className="min-h-11 min-w-11"
            aria-label={`Start ${taskRef(task.id)}`}
            loading={start.busy}
            onClick={start.run}
          >
            Start
          </Button>
        )
      }
      onClick={() => navigate(taskPath(task.id))}
    />
  );
}
