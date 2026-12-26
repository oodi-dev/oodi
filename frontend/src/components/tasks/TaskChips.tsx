import type { ComponentProps } from 'react';
import { useStore } from '../../state/store';
import { AGENT_GROUP_LABELS, AGENT_SHAPE } from '../../lib/agentGroups';
import {
  paneChipLabel,
  taskChips,
  workspaceChipLabel,
  type PaneChip,
  type TaskChips as TaskChipsData,
} from '../../lib/taskChips';
import { Button, ButtonLink } from '../../ui/Button';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { Token } from '../../ui/Token';
import { TaskListRow } from './TasksView';

/** Its chips' own action, which Enter presses; left and right move between a row's. */
export const CHIP = '[data-epic-chip]';

/** A task's row on its epic's page, with its chips; `withPanes` lists its window's panes too. */
export function EpicTaskRow({
  withPanes,
  onGoToPane,
  ...row
}: ComponentProps<typeof TaskListRow> & { withPanes: boolean; onGoToPane: (paneId: string) => void }) {
  const epics = useStore((s) => s.epics);
  const tasks = useStore((s) => s.tasks);
  const workspaces = useStore((s) => s.workspaces);
  const allSessions = useStore((s) => s.allSessions);
  const agentPanes = useStore((s) => s.agentPanes);
  const chips = taskChips({ epics, tasks, workspaces, allSessions, agentPanes }, row.task, withPanes);
  const windowNames = chips.workspaces.map(({ step }) => step.windowName);
  return (
    <TaskListRow
      {...row}
      windowNames={windowNames}
      chips={chips.workspaces.length > 0 && <TaskChips chips={chips} onGoToPane={onGoToPane} />}
    />
  );
}

/**
 * What runs under a task: a chip per workspace (`W281 oodi:task-264`) that
 * opens its window, and one per pane of that window that selects it.
 */
function TaskChips({ chips, onGoToPane }: { chips: TaskChipsData; onGoToPane: (paneId: string) => void }) {
  return (
    // Beside the name, at most 20rem; on a line of their own (`narrow-row`), the row's width, from
    // its start. Buttons truncate within either.
    <div
      className="flex max-w-80 min-w-0 flex-col items-end gap-1 narrow-row:max-w-full narrow-row:items-start pointer-coarse:gap-4"
      data-epic-chips
    >
      {chips.workspaces.map(({ step, panes }) => (
        <div
          key={step.label}
          className="flex max-w-full min-w-0 flex-col items-end gap-1 narrow-row:items-start pointer-coarse:gap-4"
        >
          <ButtonLink
            to={step.route}
            size="sm"
            aria-label={workspaceChipLabel(step)}
            tooltip={workspaceChipLabel(step)}
            tooltipProps={{ passThrough: true }}
            data-page-action="epic-task-chip"
            data-epic-chip={step.label}
          >
            <Text variant="inherit" mono>
              {step.label}
              {step.windowName && ` ${step.windowName}`}
            </Text>
          </ButtonLink>
          {panes.length > 0 && (
            <div
              className="flex max-w-full min-w-0 flex-wrap justify-end gap-1 narrow-row:justify-start pointer-coarse:gap-y-4"
              data-epic-panes={step.label}
            >
              {panes.map((pane) => (
                <PaneButton key={pane.step.place.id} pane={pane} onGoToPane={onGoToPane} />
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** Its name is its tooltip too. */
function PaneButton({ pane, onGoToPane }: { pane: PaneChip; onGoToPane: (paneId: string) => void }) {
  return (
    <Button
      size="sm"
      aria-label={paneChipLabel(pane)}
      tooltip={paneChipLabel(pane)}
      // The workspace's button is above, and the next pane's may be below.
      tooltipProps={{ side: 'bottom', passThrough: true }}
      data-page-action="epic-task-chip"
      data-epic-chip={pane.step.label}
      data-epic-chip-agent={pane.agent ?? undefined}
      onClick={() => onGoToPane(pane.step.place.id as string)}
    >
      {/* Only the name truncates. */}
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="flex shrink-0" data-epic-chip-number>
          <Token>{String(pane.index)}</Token>
        </span>
        <span className="min-w-0 truncate">{pane.name}</span>
        {pane.agent && (
          <span className="flex shrink-0 items-center gap-1" data-epic-chip-state>
            {/* Gray shapes; amber only while it needs you. */}
            <StateDot shape={AGENT_SHAPE[pane.agent]} />
            {AGENT_GROUP_LABELS[pane.agent].toLowerCase()}
          </span>
        )}
      </span>
    </Button>
  );
}
