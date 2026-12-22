import type { ComponentProps, ReactNode } from 'react';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { useTooltip } from '@astryxdesign/core/Tooltip';
import { useStore } from '../../state/store';
import { AGENT_GROUP_LABELS, AGENT_SHAPE } from '../../lib/agentGroups';
import { shapeDot } from '../../lib/stateShapes';
import {
  paneChipLabel,
  taskChips,
  workspaceChipLabel,
  type PaneChip,
  type TaskChips as TaskChipsData,
} from '../../lib/taskChips';
import { PaneNumber } from '../PaneTitleBar';
import { RouterLink } from '../RouterLink';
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
    // Beside the name, at most 20rem; on a line of their own (TaskListRow's container), the row's width, from
    // its start. Buttons truncate within either.
    <VStack
      gap={1}
      hAlign="end"
      className="max-w-80 min-w-0 max-md:max-w-full max-md:items-start @max-2xl:max-w-full @max-2xl:items-start"
      data-epic-chips
    >
      {chips.workspaces.map(({ step, panes }) => (
        <VStack
          key={step.label}
          gap={1}
          hAlign="end"
          className="max-w-full min-w-0 max-md:items-start @max-2xl:items-start"
        >
          <Chip
            label={workspaceChipLabel(step)}
            tooltipPlacement="above"
            href={step.route}
            as={RouterLink}
            data-epic-chip={step.label}
          >
            <span className="btm-mono">
              {step.label}
              {step.windowName && ` ${step.windowName}`}
            </span>
          </Chip>
          {panes.length > 0 && (
            <HStack
              gap={1}
              wrap="wrap"
              hAlign="end"
              className="max-w-full min-w-0 max-md:justify-start @max-2xl:justify-start"
              data-epic-panes={step.label}
            >
              {panes.map((pane) => (
                <PaneButton key={pane.step.place.id} pane={pane} onGoToPane={onGoToPane} />
              ))}
            </HStack>
          )}
        </VStack>
      ))}
    </VStack>
  );
}

/** A row's button, whose name is its tooltip too. */
function Chip({
  label,
  tooltipPlacement,
  children,
  ...button
}: Omit<ComponentProps<typeof Button>, 'children' | 'tooltip'> & {
  tooltipPlacement: 'above' | 'below';
  children: ReactNode;
  [key: `data-${string}`]: string | undefined;
}) {
  // It repeats the name, so it doesn't describe the button too.
  const tooltip = useTooltip({ placement: tooltipPlacement });
  return (
    <>
      <Button
        {...button}
        ref={tooltip.ref}
        label={label}
        size="sm"
        variant="secondary"
        className="max-w-full"
        data-page-action="epic-task-chip"
      >
        {/* Hidden, it gets no second tooltip from Button on focus when cut short. */}
        <span aria-hidden>{children}</span>
      </Button>
      {/* It can cover the next button, so the pointer goes through it (index.css). */}
      {tooltip.renderTooltip(<span data-epic-chip-tip>{label}</span>)}
    </>
  );
}

function PaneButton({ pane, onGoToPane }: { pane: PaneChip; onGoToPane: (paneId: string) => void }) {
  return (
    <Chip
      label={paneChipLabel(pane)}
      // The workspace's button is above.
      tooltipPlacement="below"
      data-epic-chip={pane.step.label}
      data-epic-chip-agent={pane.agent ?? undefined}
      onClick={() => onGoToPane(pane.step.place.id as string)}
    >
      {/* Only the name truncates. */}
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="flex shrink-0" data-epic-chip-number>
          <PaneNumber index={pane.index} isActive={false} />
        </span>
        <span className="min-w-0 truncate">{pane.name}</span>
        {pane.agent && (
          <span className="flex shrink-0 items-center gap-1" data-epic-chip-state>
            {/* Gray shapes; amber only while it needs you. */}
            <StatusDot {...shapeDot(AGENT_SHAPE[pane.agent])} label={AGENT_GROUP_LABELS[pane.agent]} />
            {AGENT_GROUP_LABELS[pane.agent].toLowerCase()}
          </span>
        )}
      </span>
    </Chip>
  );
}
