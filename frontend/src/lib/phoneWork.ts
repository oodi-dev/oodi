import type { TaskProfile, TaskView as Task } from '../generated/protocol';
import type { LadderState } from './ladder';
import { phoneNeeds } from './phoneNeeds';
import { canStart, finishedAt, phoneDelivered } from './phoneOverview';
import { taskGroup } from './tasks';

/** By what a task needs, each list in the overview's order. */
export function phoneTaskLists(tasks: Task[], state: LadderState, profiles: TaskProfile[]) {
  const { tasks: needs, requesting } = phoneNeeds(tasks, state.allSessions);
  const asking = new Set(needs);
  const byId = new Map(state.tasks.map((task) => [task.id, task]));
  const byEpic = new Map(state.epics.map((item) => [item.id, item]));
  const lists = { running: [] as Task[], ready: [] as Task[], waiting: [] as Task[], finished: [] as Task[] };
  for (const task of tasks) {
    const group = taskGroup(task);
    if (asking.has(task)) continue;
    if (phoneDelivered(task) || group === 'finished' || group === 'cleanup') lists.finished.push(task);
    else if (canStart(task, byId, byEpic, profiles)) lists.ready.push(task);
    else if (group === 'draft' || group === 'blocked' || group === 'queued') lists.waiting.push(task);
    else lists.running.push(task);
  }
  const ended = (task: Task) => finishedAt(task) ?? Infinity;
  lists.running.sort((a, b) => b.id - a.id);
  lists.finished.sort((a, b) => ended(b) - ended(a) || b.id - a.id);
  return { ...lists, needs, requesting };
}

/** Keep paths distinct when two repositories have the same name. */
export function repositories(items: readonly { repo: string | null; repo_name?: string | null }[]) {
  const repos = new Map<string, string>();
  for (const { repo, repo_name } of items) {
    if (!repo) continue;
    const name =
      repo_name ||
      repo
        .split(/[\\/]/)
        .filter(Boolean)
        .pop()
        ?.replace(/\.git$/, '') ||
      repo;
    repos.set(repo, name);
  }
  const names = new Map<string, number>();
  const choices = [...repos].map(([value, label]) => {
    names.set(label, (names.get(label) ?? 0) + 1);
    return { value, label };
  });
  for (const option of choices) if (names.get(option.label)! > 1) option.label = option.value;
  return choices.sort((a, b) => a.label.localeCompare(b.label));
}
