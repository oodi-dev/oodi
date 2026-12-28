import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { cn } from '../../ui/cn';
import { movesFocus, POPOVER_RESET } from '../../ui/layers';
import { usePopup } from '../../ui/popup';
import { tip } from '../../ui/surface';
import { TOOLTIP_DELAY } from '../../ui/Tooltip';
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
  const { current, close, hover, focus } = useContext(Tips)!;
  const group = useId();
  const active = current?.group === group ? current : null;
  const workspace = active && chips.workspaces.find(({ step }) => String(step.place.id) === active.id);
  const pane = active && chips.workspaces.flatMap((w) => w.panes).find((p) => String(p.step.place.id) === active.id);
  const label = workspace ? workspaceChipLabel(workspace.step) : pane && paneChipLabel(pane);
  return (
    // Beside the name, at most 20rem; on a line of their own (`narrow-row`), the row's width, from
    // its start. Buttons truncate within either.
    <div
      className={cn(
        'flex max-w-80 min-w-0 flex-col items-end gap-1 narrow-row:-ms-2 narrow-row:max-w-full narrow-row:items-start pointer-coarse:gap-4',
        // Keep the gaps above the row button while crossing to the tooltip.
        active && 'z-20',
      )}
      data-epic-chips={group}
      style={active ? { anchorName: '--epic-chips' } : undefined}
      onFocus={(e) => {
        const chip = e.target.closest<HTMLElement>(CHIP);
        if (chip && movesFocus()) focus(group, chip);
      }}
      onBlur={(e) => {
        if (active?.chip === e.target) close();
      }}
      onPointerMove={(e) => {
        if (e.pointerType !== 'touch' && !e.buttons) hover(group, (e.target as Element).closest<HTMLElement>(CHIP));
      }}
      onPointerLeave={() => {
        hover(group, null);
        if (active && !active.keyboard) close();
      }}
      onPointerDown={(e) => {
        if ((e.target as Element).closest(CHIP)) close();
      }}
    >
      {chips.workspaces.map(({ step, panes }) => (
        <div
          key={step.label}
          className="flex max-w-full min-w-0 flex-col items-end narrow-row:items-start pointer-coarse:gap-4"
        >
          <ButtonLink
            to={step.route}
            variant="ghost"
            size="sm"
            aria-label={workspaceChipLabel(step)}
            data-chip-id={step.place.id}
            data-page-action="epic-task-chip"
            data-epic-chip={step.label}
          >
            <Text variant="inherit" mono className="block truncate">
              <Text variant="inherit" color="secondary">
                {step.label}
              </Text>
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
      {active && label && <ChipTip key={active.id} chip={active.chip} close={close} label={label} />}
    </div>
  );
}

/** Its name is its tooltip too. */
function PaneButton({ pane, onGoToPane }: { pane: PaneChip; onGoToPane: (paneId: string) => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={paneChipLabel(pane)}
      data-chip-id={pane.step.place.id}
      data-page-action="epic-task-chip"
      data-epic-chip={pane.step.label}
      data-epic-chip-agent={pane.agent ?? undefined}
      onClick={() => onGoToPane(pane.step.place.id as string)}
    >
      {/* Only the name truncates. */}
      <Text variant="supporting" className="flex min-w-0 items-center gap-1.5">
        <Text variant="inherit" mono className="shrink-0" data-epic-chip-number>
          {pane.index}
        </Text>
        <span className="min-w-0 truncate">{pane.name}</span>
        {pane.agent && (
          <span className="flex shrink-0 items-center gap-1" data-epic-chip-state>
            {/* Gray shapes; amber only while it needs you. */}
            <StateDot shape={AGENT_SHAPE[pane.agent]} />
            {pane.agent !== 'working' && AGENT_GROUP_LABELS[pane.agent].toLowerCase()}
          </span>
        )}
      </Text>
    </Button>
  );
}

type Current = { group: string; id: string; chip: HTMLElement; keyboard: boolean };
const Tips = createContext<{
  current: Current | null;
  close: () => void;
  focus: (group: string, chip: HTMLElement) => void;
  hover: (group: string, chip: HTMLElement | null) => void;
} | null>(null);

/** One tooltip across all rows. Only movement can take over from keyboard focus. */
export function ChipTips({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<Current | null>(null);
  const timer = useRef(0);
  const cancel = () => window.clearTimeout(timer.current);
  useLayoutEffect(() => cancel, []);
  const close = () => {
    cancel();
    setCurrent(null);
  };
  const focus = (group: string, chip: HTMLElement) => {
    cancel();
    setCurrent({ group, id: chip.dataset.chipId!, chip, keyboard: true });
  };
  const hover = (group: string, chip: HTMLElement | null) => {
    cancel();
    if (!chip || chip === current?.chip) return;
    timer.current = window.setTimeout(() => {
      if (chip.isConnected && chip.matches(':hover'))
        setCurrent({ group, id: chip.dataset.chipId!, chip, keyboard: false });
    }, TOOLTIP_DELAY);
  };
  return (
    <Tips value={{ current, close, focus, hover }}>
      <div className="flex flex-col gap-3">{children}</div>
    </Tips>
  );
}

/** Meet the edge of the entire group, clear of the other buttons. */
function ChipTip({ chip, close, label }: { chip: HTMLElement; close: () => void; label: string }) {
  const popup = usePopup({ open: true, anchor: chip, onOpenChange: close });
  return (
    <div
      role="tooltip"
      aria-hidden
      popover="manual"
      ref={popup.positioner.ref}
      tabIndex={-1}
      className={cn(POPOVER_RESET, tip, 'max-h-full')}
      style={{
        positionAnchor: '--epic-chips',
        positionArea: 'bottom span-all',
        positionTryOrder: 'most-height',
        positionTryFallbacks: 'flip-block',
        justifySelf: 'anchor-center',
      }}
    >
      <span>{label}</span>
    </div>
  );
}
