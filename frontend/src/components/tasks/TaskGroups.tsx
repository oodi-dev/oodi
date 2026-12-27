import { useId, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { TaskView as Task } from '../../generated/protocol';
import { GROUP_SHAPE, slotsText, TASK_GROUP_LABELS, type TaskGroup } from '../../lib/tasks';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { List } from '../../ui/ListRow';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';

function readFolded(key: string): ReadonlySet<TaskGroup> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(key) ?? '[]') as TaskGroup[]);
  } catch {
    return new Set();
  }
}

/** Switch lists without rendering the previous list's folds. */
export function useFoldedGroups(key: string) {
  const [state, setState] = useState(() => ({ key, folded: readFolded(key) }));
  const current = state.key === key ? state : { key, folded: readFolded(key) };
  if (current !== state) setState(current);
  const set = (folded: ReadonlySet<TaskGroup>) => {
    setState({ key, folded });
    try {
      sessionStorage.setItem(key, JSON.stringify([...folded]));
    } catch {
      // Keep local toggles usable without storage.
    }
  };
  return [current.folded, set] as const;
}

interface Props {
  /** From `groupTasks`, maybe capped. */
  groups: [TaskGroup, Task[]][];
  row: (task: Task) => ReactNode;
  /** Finished tasks not rendered, still counted. */
  hiddenFinished?: number;
  /** Groups shown by their header alone; with `onFold`, headers fold and unfold their group. */
  folded?: ReadonlySet<TaskGroup>;
  onFold?: (group: TaskGroup) => void;
  /** The group whose header takes focus with its section (its selected task is folded). */
  focusGroup?: TaskGroup | null;
}

/** Tasks in a list per group, each headed by its dot, label, and count. */
export function TaskGroups({ groups, row, hiddenFinished = 0, folded, onFold, focusGroup }: Props) {
  const id = useId();
  const slots = useStore((s) => s.taskSlots);
  return groups.map(([group, members]) => {
    const isFolded = !!folded?.has(group);
    const heading = (
      <span className="flex items-center gap-2">
        <StateDot shape={GROUP_SHAPE[group]} />
        <Text variant="label" id={`${id}-${group}`}>
          {TASK_GROUP_LABELS[group]}
        </Text>
        <Text variant="supporting" tabular data-task-group-count={group}>
          {members.length + (group === 'finished' ? hiddenFinished : 0)}
        </Text>
        {group === 'queued' && slots && (
          <Text variant="supporting" tabular data-task-slots>
            · {slotsText(slots)}
          </Text>
        )}
      </span>
    );
    return (
      <div
        key={group}
        className="flex flex-col gap-1"
        data-task-group={group}
        data-task-group-folded={isFolded || undefined}
      >
        {onFold ? (
          <Button
            variant="ghost"
            size="sm"
            icon={isFolded ? <ChevronRight aria-hidden /> : <ChevronDown aria-hidden />}
            className="self-start"
            aria-expanded={!isFolded}
            data-task-group-toggle={group}
            data-page-action="tasks-fold"
            data-page-section-focus={focusGroup === group || undefined}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              onFold(group);
            }}
          >
            {heading}
          </Button>
        ) : (
          heading
        )}
        {!isFolded && <List aria-labelledby={`${id}-${group}`}>{members.map(row)}</List>}
      </div>
    );
  });
}
