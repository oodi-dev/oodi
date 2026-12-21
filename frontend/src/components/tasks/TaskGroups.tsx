import type { ReactNode } from 'react';
import { HStack } from '@astryxdesign/core/Layout';
import { List } from '@astryxdesign/core/List';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { TaskView as Task } from '../../generated/protocol';
import { getAnimations } from '../../state/configDefaults';
import { useStore } from '../../state/store';
import { GROUP_SHAPE, TASK_GROUP_LABELS, type TaskGroup } from '../../lib/tasks';
import { shapeDot } from '../../lib/stateShapes';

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
  const animations = useStore((s) => getAnimations(s.config));
  return groups.map(([group, members]) => {
    const isFolded = !!folded?.has(group);
    const heading = (
      <HStack gap={2} vAlign="center">
        <StatusDot
          {...shapeDot(GROUP_SHAPE[group])}
          label={TASK_GROUP_LABELS[group]}
          isPulsing={animations && group === 'attention'}
        />
        <Text type="label">{TASK_GROUP_LABELS[group]}</Text>
        <Text type="supporting" color="secondary" hasTabularNumbers data-task-group-count={group}>
          {members.length + (group === 'finished' ? hiddenFinished : 0)}
        </Text>
      </HStack>
    );
    return (
      <List
        key={group}
        density="compact"
        data-task-group={group}
        data-task-group-folded={isFolded || undefined}
        header={
          onFold ? (
            <button
              type="button"
              className="btm-focus-ring -mx-1 flex cursor-pointer items-center gap-1 rounded-sm px-1 py-0.5 text-start"
              aria-expanded={!isFolded}
              data-task-group-toggle={group}
              data-agent-action="tasks-fold"
              data-agent-section-focus={focusGroup === group || undefined}
              onClick={() => onFold(group)}
            >
              {isFolded ? (
                <ChevronRight className="size-3.5 shrink-0" aria-hidden />
              ) : (
                <ChevronDown className="size-3.5 shrink-0" aria-hidden />
              )}
              {heading}
            </button>
          ) : (
            heading
          )
        }
      >
        {isFolded ? null : members.map(row)}
      </List>
    );
  });
}
