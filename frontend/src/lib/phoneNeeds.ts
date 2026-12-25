import type { SessionSnapshot, TaskView } from '../generated/protocol';
import { needsYouWithRequests } from './needsYou';
import { taskGroup } from './tasks';

/** Overview and Next: questions and problems first, then decisions, then agents outside tasks. */
export function phoneNeeds(tasks: TaskView[], sessions: SessionSnapshot[]) {
  const { items, requesting } = needsYouWithRequests(tasks, sessions);
  const decision = (task: TaskView) => {
    if (requesting.has(task)) return 0;
    const group = taskGroup(task);
    return Number(group === 'ready' || group === 'accept');
  };
  items.tasks.sort((a, b) => decision(a) - decision(b) || a.id - b.id);
  return { ...items, requesting };
}
