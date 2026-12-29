import type { MouseEvent } from 'react';
import { usePageKeysHost } from '../../hooks/usePageKeys';
import { focusTargetOf } from '../../lib/pageReturn';
import { useStore } from '../../state/store';
import { taskRef } from '../../lib/tasks';
import { epicPath, needsYouEpicPath, taskPath } from '../../lib/views';
import { BadgeLink, type BadgeProps } from '../../ui/Badge';
import { Tooltip } from '../../ui/Tooltip';

/** A link's `onClick`, so that browser Back returns to it with the page as it was. */
export function useRemember() {
  const host = usePageKeysHost();
  return (e: MouseEvent<HTMLAnchorElement>) => {
    // A new tab leaves this page as it is.
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    host?.remember(focusTargetOf(e.currentTarget));
  };
}

/**
 * A row's link to a related page. Rows are buttons, so it goes in their
 * `end`.
 */
function Reference({
  tooltip,
  ...link
}: {
  to: string;
  'aria-label': string;
  tooltip: string;
  variant: BadgeProps['variant'];
  icon?: BadgeProps['icon'];
  hanging?: BadgeProps['hanging'];
  children: string;
  [key: `data-${string}`]: string | number | undefined;
}) {
  const remember = useRemember();
  return (
    // A click on it isn't one on the timeline's row.
    <span onClick={(e) => e.stopPropagation()} className="flex shrink-0">
      <Tooltip content={tooltip}>
        <BadgeLink data-reference {...link} onClick={remember} />
      </Tooltip>
    </span>
  );
}

const named = (ref: string, title: string | undefined) => (title ? `${ref} ${title}` : ref);

/** Opens an epic: a task's, or the one a workspace's planner works for. */
export function EpicBadge({ epic, planner = false }: { epic: number; planner?: boolean }) {
  const title = useStore((s) => s.epics.find((e) => e.id === epic)?.title);
  const text = planner ? `E${epic} planner` : `E${epic}`;
  return (
    <Reference
      to={epicPath(epic)}
      aria-label={planner ? `${text}: open epic ${named(`E${epic}`, title)}` : `Epic ${named(`E${epic}`, title)}`}
      tooltip={`Open epic ${named(`E${epic}`, title)}`}
      variant={planner ? 'purple' : 'blue'}
      {...(planner ? { 'data-workspace-planner': epic } : { 'data-task-epic-badge': epic })}
    >
      {text}
    </Reference>
  );
}

/** Opens the task a workspace belongs to, not its shell. */
export function TaskBadge({ task }: { task: number }) {
  const title = useStore((s) => s.tasks.find((t) => t.id === task)?.title);
  return (
    <Reference
      to={taskPath(task)}
      aria-label={`Task ${named(taskRef(task), title)}`}
      tooltip={`Open task ${named(taskRef(task), title)}`}
      variant="purple"
      data-workspace-task={task}
    >
      {taskRef(task)}
    </Reference>
  );
}

/** What waits for the user in an epic; opens Needs you with just that. */
export function NeedsYouBadge({ epic, count }: { epic: number; count: number }) {
  const text = `${count} need${count === 1 ? 's' : ''} you`;
  return (
    <Reference
      to={needsYouEpicPath(epic)}
      aria-label={`${text} in E${epic}`}
      tooltip={`Show what needs you in E${epic}`}
      variant="warning"
      hanging
      icon={null}
      data-epic-needs-you={epic}
    >
      {text}
    </Reference>
  );
}
