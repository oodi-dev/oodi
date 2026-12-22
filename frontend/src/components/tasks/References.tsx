import type { MouseEvent, ReactNode } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { usePageKeysHost } from '../../hooks/usePageKeys';
import { focusTargetOf } from '../../lib/pageReturn';
import { useStore } from '../../state/store';
import { taskRef } from '../../lib/tasks';
import { epicPath, needsYouEpicPath, taskPath } from '../../lib/views';
import { RouterLink } from '../RouterLink';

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
 * `endContent`.
 */
function Reference({
  href,
  label,
  tooltip,
  children,
  ...data
}: {
  href: string;
  label: string;
  tooltip: string;
  children: ReactNode;
  [key: `data-${string}`]: string | number | undefined;
}) {
  const remember = useRemember();
  return (
    // A click on it isn't one on the row.
    <span onClick={(e) => e.stopPropagation()} className="flex shrink-0">
      <Tooltip content={tooltip}>
        <RouterLink
          href={href}
          aria-label={label}
          data-reference
          {...data}
          onClick={remember}
          // The larger touch target overlaps the row's padding, not its text.
          className="flex rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 pointer-coarse:-my-2 pointer-coarse:py-2"
        >
          {children}
        </RouterLink>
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
      href={epicPath(epic)}
      label={planner ? `${text}: open epic ${named(`E${epic}`, title)}` : `Epic ${named(`E${epic}`, title)}`}
      tooltip={`Open epic ${named(`E${epic}`, title)}`}
      {...(planner ? { 'data-workspace-planner': epic } : { 'data-task-epic-badge': epic })}
    >
      <Badge label={text} variant={planner ? 'purple' : 'blue'} />
    </Reference>
  );
}

/** Opens the task a workspace belongs to, not its shell. */
export function TaskBadge({ task }: { task: number }) {
  const title = useStore((s) => s.tasks.find((t) => t.id === task)?.title);
  return (
    <Reference
      href={taskPath(task)}
      label={`Task ${named(taskRef(task), title)}`}
      tooltip={`Open task ${named(taskRef(task), title)}`}
      data-workspace-task={task}
    >
      <Badge label={taskRef(task)} variant="purple" />
    </Reference>
  );
}

/** What waits for the user in an epic; opens Needs you with just that. */
export function NeedsYouBadge({ epic, count }: { epic: number; count: number }) {
  const text = `${count} need${count === 1 ? 's' : ''} you`;
  return (
    <Reference
      href={needsYouEpicPath(epic)}
      label={`${text} in E${epic}`}
      tooltip={`Show what needs you in E${epic}`}
      data-epic-needs-you={epic}
    >
      <Badge label={text} variant="warning" />
    </Reference>
  );
}
