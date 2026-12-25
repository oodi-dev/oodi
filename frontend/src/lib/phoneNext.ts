import type { LadderState } from './ladder';
import { phoneNeeds } from './phoneNeeds';
import { taskRef } from './tasks';
import { epicPath, taskPath } from './views';

/** Where something is answered: a page, or the pane of an agent without one. */
export type Need = { label: string } & ({ path: string } | { pane: string });

/**
 * What the bar's **Next** opens once `here` is answered: the first in the overview's order that isn't `here`,
 * a page's path or a pane. A planner is answered on its epic's page.
 */
export function nextNeed({ tasks, epics, allSessions }: LadderState, here: string): Need | null {
  const needs = phoneNeeds(tasks, allSessions);
  const all: Need[] = [
    ...needs.tasks.map((task) => ({ label: taskRef(task.id), path: taskPath(task.id) })),
    ...needs.agents.map(({ window, pane }) => {
      const epic = epics.find((item) => item.planner_pane === pane.id);
      return epic ? { label: `E${epic.id}`, path: epicPath(epic.id) } : { label: window.name, pane: pane.id };
    }),
  ];
  return all.find((need) => ('path' in need ? need.path : need.pane) !== here) ?? null;
}
