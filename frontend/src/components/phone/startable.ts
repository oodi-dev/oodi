import { canStart } from '../../lib/phoneOverview';
import { useStore } from '../../state/store';

/** Whether a task can start now, whatever its row still shows. */
export function startable(id: number): boolean {
  const { tasks, epics, taskProfiles } = useStore.getState();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const task = byId.get(id);
  return !!task && canStart(task, byId, new Map(epics.map((epic) => [epic.id, epic])), taskProfiles);
}
