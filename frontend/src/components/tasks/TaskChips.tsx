import type { ComponentProps } from 'react';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { useStore } from '../../state/store';
import { AGENT_GROUP_LABELS, AGENT_SHAPE } from '../../lib/agentGroups';
import { shapeDot } from '../../lib/stateShapes';
import { taskChips, type PaneChip, type TaskChips as TaskChipsData } from '../../lib/taskChips';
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
  const shown = chips.none || chips.workspaces.length > 0;
  return <TaskListRow {...row} chips={shown && <TaskChips chips={chips} onGoToPane={onGoToPane} />} />;
}

/**
 * What runs under a task: a chip per workspace (`W281 oodi:task-264`) that
 * opens its window, and one per pane of that window that selects it.
 */
function TaskChips({ chips, onGoToPane }: { chips: TaskChipsData; onGoToPane: (paneId: string) => void }) {
  if (chips.none)
    return (
      <Text type="supporting" color="secondary" data-epic-chips="none">
        no workspace yet
      </Text>
    );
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
          <Button
            label={`Open ${step.label}${step.windowName ? ` ${step.windowName}` : ''}`}
            size="sm"
            variant="secondary"
            href={step.route}
            as={RouterLink}
            className="max-w-full"
            data-epic-chip={step.label}
            data-page-action="epic-task-chip"
          >
            <span className="btm-mono">
              {step.label}
              {step.windowName && ` ${step.windowName}`}
            </span>
          </Button>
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

function PaneButton({ pane, onGoToPane }: { pane: PaneChip; onGoToPane: (paneId: string) => void }) {
  const state = pane.agent && AGENT_GROUP_LABELS[pane.agent];
  return (
    <Button
      label={`Select pane ${pane.index}, ${pane.name}${state ? `, ${state.toLowerCase()}` : ''}`}
      size="sm"
      variant="secondary"
      // Gray shapes; amber only while it needs you.
      icon={pane.agent && <StatusDot {...shapeDot(AGENT_SHAPE[pane.agent])} label={state || ''} aria-hidden />}
      className="max-w-full"
      data-epic-chip={pane.step.label}
      data-epic-chip-agent={pane.agent ?? undefined}
      data-page-action="epic-task-chip"
      onClick={() => onGoToPane(pane.step.place.id as string)}
    >
      <span className="btm-mono">{pane.index}</span> {pane.name}
      {state && ` · ${state.toLowerCase()}`}
    </Button>
  );
}
