import type { EpicView, SessionSnapshot, TaskProfile, TaskView as Task, Workspace } from '../generated/protocol';
import { sortEpics } from './epics';
import { blockedAgentRows, needsYouItems } from './needsYou';
import { phoneNeeds } from './phoneNeeds';
import { delivered, endedUnmerged, linkState, taskGroup } from './tasks';
import type { EpicProgressProps } from '../ui/EpicProgress';

export interface Look {
  at: number;
  /** Once a look is recorded, even a delayed finish in the same second is news. */
  finished?: Set<number>;
}

export function sinceLabel(at: number, now: number) {
  const date = new Date(at * 1000);
  const today = new Date(now * 1000);
  const clock = date.toTimeString().slice(0, 5);
  if (date.toDateString() === today.toDateString()) return clock;
  const day = date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== today.getFullYear() ? 'numeric' : undefined,
  });
  return `${day} at ${clock}`;
}

export function finishedAt(task: Task) {
  if (task.merge_requested_at != null && task.merge_duration != null)
    return task.merge_requested_at + task.merge_duration;
  return task.finished_at;
}

/** Show the forge's merge immediately, even before the runner releases dependencies. */
export function phoneDelivered(task: Task) {
  return delivered(task) || task.readiness === 'merged' || task.pr?.status === 'merged';
}

/** Delivery wins over requests during cleanup. Count only tasks, never the planner. */
function progressGroup(task: Task, waiting: Set<Task>) {
  if (phoneDelivered(task)) return 'finished';
  if (endedUnmerged(task)) return null;
  if (waiting.has(task)) return 'needs';
  if (['running', 'checks', 'merging', 'accepting'].includes(taskGroup(task))) return 'running';
  return 'remaining';
}

function countTask(counts: EpicProgressProps | undefined, task: Task, waiting: Set<Task>) {
  const group = progressGroup(task, waiting);
  if (counts && group) {
    counts.total++;
    if (group !== 'remaining') counts[group]++;
  }
  return group;
}

export function epicProgressCounts(tasks: Task[], sessions: SessionSnapshot[]): EpicProgressProps {
  const waiting = new Set(needsYouItems(tasks, sessions).tasks);
  const counts = { total: 0, finished: 0, running: 0, needs: 0 };
  for (const task of tasks) countTask(counts, task, waiting);
  return counts;
}

export function canStart(task: Task, tasks: Map<number, Task>, epics: Map<number, EpicView>, profiles: TaskProfile[]) {
  if (task.phase !== 'draft' || (task.epic != null && epics.get(task.epic)?.state !== 'open')) return false;
  const request = task.request;
  if (!request) return false;
  if (request.profile != null && !profiles.some((p) => p.name === request.profile?.trim())) return false;
  return task.dependencies.every((dep) => linkState(dep, tasks.get(dep.task) ?? null) === 'met');
}

export interface Progress extends EpicProgressProps {
  news: number;
  plannerAsks?: boolean;
  afterMerge?: number;
}

function progressRows(epics: EpicView[], agents: ReturnType<typeof blockedAgentRows>) {
  const progress = new Map<number, Progress>();
  for (const epic of epics) progress.set(epic.id, { total: 0, finished: 0, running: 0, needs: 0, news: 0 });
  for (const { epic } of agents) {
    const counts = epic == null ? undefined : progress.get(epic);
    if (counts) counts.plannerAsks = true;
  }
  return progress;
}

function countEpicTask(progress: Map<number, Progress>, task: Task, waiting: Set<Task>) {
  const counts = task.epic == null ? undefined : progress.get(task.epic);
  const group = countTask(counts, task, waiting);
  if (counts && group === 'finished' && waiting.has(task)) counts.afterMerge = (counts.afterMerge ?? 0) + 1;
  return { counts, group };
}

/** Count all the visible epics in one pass, including tasks from other repositories. */
export function workProgress(epics: EpicView[], tasks: Task[], sessions: SessionSnapshot[], workspaces: Workspace[]) {
  const needs = needsYouItems(tasks, sessions);
  const waiting = new Set(needs.tasks);
  const progress = progressRows(epics, blockedAgentRows(needs.agents, workspaces, epics, new Map(), ''));
  for (const task of tasks) countEpicTask(progress, task, waiting);
  return progress;
}

export function progressLine(
  { total, finished, running, needs, news, plannerAsks, afterMerge }: Progress,
  since?: string,
) {
  if (!total) return plannerAsks ? 'Planner needs you' : 'No tasks';
  const remaining = total - finished - running - needs;
  return [
    total === 1 && finished
      ? '1 finished'
      : finished === total
        ? `All ${total} finished`
        : `${finished} of ${total} finished`,
    news && since && `${news} since ${since}`,
    running ? `${running} running` : !needs && !afterMerge && !plannerAsks && finished < total && 'nothing running',
    needs && `${needs} ${needs === 1 ? 'needs' : 'need'} you`,
    remaining > 0 && `${remaining} remaining`,
    afterMerge && `${afterMerge} ${afterMerge === 1 ? 'needs' : 'need'} you after merging`,
    plannerAsks && 'planner needs you',
  ]
    .filter(Boolean)
    .join(' · ');
}

const newest = (a: Task, b: Task) => b.id - a.id;

/** One pass for the lists and their totals. Never count a blocked agent as another running task. */
export function phoneOverview(
  tasks: Task[],
  sessions: SessionSnapshot[],
  epics: EpicView[],
  profiles: TaskProfile[],
  look: Look,
  {
    workspaces = [],
    memberNames = new Map(),
    offered,
  }: {
    workspaces?: Workspace[];
    memberNames?: Map<string, string>;
    offered?: ReadonlySet<number>;
  } = {},
) {
  const needs = phoneNeeds(tasks, sessions);
  const waiting = new Set(needs.tasks);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const byEpic = new Map(epics.map((epic) => [epic.id, epic]));
  const agents = blockedAgentRows(needs.agents, workspaces, epics, memberNames, '');
  const progress = progressRows(
    sortEpics(epics).filter((epic) => epic.state !== 'closed'),
    agents,
  );

  const running: Task[] = [];
  const news: Task[] = [];
  const drafts: Task[] = [];
  const loose: Task[] = [];
  const past: Task[] = [];
  const finished: number[] = [];
  for (const task of tasks) {
    const { counts, group } = countEpicTask(progress, task, waiting);
    if (group === 'finished') {
      // A cleanup problem needs attention but never reverses a delivery.
      finished.push(task.id);
      if (look.finished ? !look.finished.has(task.id) : (finishedAt(task) ?? Infinity) >= look.at) {
        if (counts) counts.news++;
        news.push(task);
        continue;
      }
      if (waiting.has(task)) continue;
    } else if (group === 'needs') {
      continue;
    } else if (group === 'running') {
      running.push(task);
      continue;
    }
    if (task.epic == null) {
      if (task.phase === 'done' || task.phase === 'canceled' || group === 'finished') past.push(task);
      else loose.push(task);
    }
  }
  for (const task of tasks)
    if ((!running.length || offered?.has(task.id)) && canStart(task, byId, byEpic, profiles)) drafts.push(task);
  const starting = new Set(drafts);
  return {
    needs,
    agents,
    progress,
    byEpic,
    finished,
    running: running.sort(newest),
    news: news.sort((a, b) => (finishedAt(b) ?? Infinity) - (finishedAt(a) ?? Infinity) || newest(a, b)),
    drafts: drafts.sort((a, b) => a.id - b.id),
    loose: loose.filter((task) => !starting.has(task)).sort(newest),
    past: past.sort(newest),
  };
}
