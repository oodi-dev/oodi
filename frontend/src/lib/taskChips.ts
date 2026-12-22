import type { TaskView as Task } from '../generated/protocol';
import { AGENT_GROUP_LABELS, agentGroup, type AgentGroup } from './agentGroups';
import { ladderOf, type LadderState, type Step } from './ladder';
import { paneRole } from './tasks';

/** A pane chip: its number in layout order, its name, and its agent's state if one runs. */
export interface PaneChip {
  step: Step;
  index: number;
  name: string;
  agent: AgentGroup | null;
}

/** What runs under a task, as its row's chips show it: each live workspace, with its window's panes if asked. */
export interface TaskChips {
  workspaces: { step: Step; panes: PaneChip[] }[];
}

/** A task's chips, from the ladder; `withPanes` lists its windows' panes. */
export function taskChips(state: LadderState, task: Task, withPanes: boolean): TaskChips {
  const ladder = ladderOf(state);
  const workspaces = ladder.children({ kind: 'task', id: task.id }).map((step) => {
    if (!withPanes || !step.windowName) return { step, panes: [] };
    const ws = state.workspaces.find((w) => w.id === step.place.id) ?? null;
    const panes = state.allSessions.flatMap((s) => s.windows).find((w) => w.id === ws?.window_id)?.panes ?? [];
    const chips = ladder.children(step.place).map((pane, index): PaneChip => {
      const { role } = paneRole(task, ws, pane.place.id as string);
      const status = pane.agent ? panes.find((p) => p.id === pane.place.id)?.agent_status : undefined;
      return {
        step: pane,
        index,
        // A pane the task didn't start goes by its title.
        name: role !== 'Agent' ? role : pane.title || (pane.agent ? role : 'Shell'),
        agent: status ? agentGroup(status.state) : null,
      };
    });
    return { step, panes: chips };
  });
  return { workspaces };
}

/** What a workspace chip does, as its name and tooltip. */
export const workspaceChipLabel = ({ label, windowName }: Step) =>
  `Open workspace ${label}${windowName ? ` — ${windowName}` : ''}`;

/** What a pane chip does, as its name and tooltip. */
export const paneChipLabel = ({ index, name, agent }: PaneChip) =>
  `Switch to pane ${index} — ${name}${agent ? ` (${AGENT_GROUP_LABELS[agent].toLowerCase()})` : ''}`;
