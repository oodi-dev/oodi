import { useId, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { TaskView as Task } from '../../generated/protocol';
import { GROUP_SHAPE, slotsText, TASK_GROUP_LABELS, type TaskGroup } from '../../lib/tasks';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { List } from '../../ui/ListRow';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';

function readFolded<G extends string>(key: string, initial: readonly G[]): ReadonlySet<G> {
  try {
    const saved = sessionStorage.getItem(key);
    return new Set(saved === null ? initial : (JSON.parse(saved) as G[]));
  } catch {
    return new Set(initial);
  }
}

/** Switch lists without rendering the previous list's folds. */
export function useFoldedGroups<G extends string = TaskGroup>(key: string, initial: readonly G[] = []) {
  const [state, setState] = useState(() => ({ key, folded: readFolded(key, initial) }));
  const current = state.key === key ? state : { key, folded: readFolded(key, initial) };
  if (current !== state) setState(current);
  const set = (folded: ReadonlySet<G>) => {
    setState({ key, folded });
    try {
      sessionStorage.setItem(key, JSON.stringify([...folded]));
    } catch {
      // Keep local toggles usable without storage.
    }
  };
  return [current.folded, set] as const;
}

export function GroupToggle({
  folded,
  onToggle,
  children,
  ...attributes
}: {
  folded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={folded ? <ChevronRight aria-hidden /> : <ChevronDown aria-hidden />}
      className="self-start"
      aria-expanded={!folded}
      {...attributes}
      onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true });
        onToggle();
      }}
    >
      {children}
    </Button>
  );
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
          <GroupToggle
            folded={isFolded}
            onToggle={() => onFold(group)}
            data-task-group-toggle={group}
            data-page-action="tasks-fold"
            data-page-section-focus={focusGroup === group || undefined}
          >
            {heading}
          </GroupToggle>
        ) : (
          heading
        )}
        {!isFolded && <List aria-labelledby={`${id}-${group}`}>{members.map(row)}</List>}
      </div>
    );
  });
}
