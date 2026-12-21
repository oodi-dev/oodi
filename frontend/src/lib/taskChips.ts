import type { PaneSnapshot, TaskView as Task } from '../generated/protocol';
import { agentGroup, type AgentGroup } from './agentGroups';
import { ladderOf, type LadderState, type Step } from './ladder';
import { paneRole, taskGroup } from './tasks';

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
  /** It never had a workspace and isn't finished: its row says so. */
  none: boolean;
}

/** A task's chips, from the ladder; `withPanes` lists its windows' panes. */
export function taskChips(state: LadderState, task: Task, withPanes: boolean): TaskChips {
  const ladder = ladderOf(state);
  const panes = new Map<string, PaneSnapshot>();
  if (withPanes)
    for (const session of state.allSessions)
      for (const win of session.windows) for (const pane of win.panes) panes.set(pane.id, pane);
  const workspaces = ladder.children({ kind: 'task', id: task.id }).map((step) => {
    // Only a workspace with a window has panes; its step is then mono (`oodi:task-264`).
    if (!withPanes || !step.mono) return { step, panes: [] };
    const ws = state.workspaces.find((w) => w.id === step.place.id) ?? null;
    const chips = ladder.children(step.place).map((pane, index): PaneChip => {
      const { role } = paneRole(task, ws, pane.place.id as string);
      const status = pane.agent ? panes.get(pane.place.id as string)?.agent_status : undefined;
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
  const none =
    !workspaces.length && task.workspace == null && task.released_workspace == null && taskGroup(task) !== 'finished';
  return { workspaces, none };
}
