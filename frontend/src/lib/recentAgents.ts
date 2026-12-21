import { useSyncExternalStore } from 'react';
import type { EpicView, TaskView } from '../generated/protocol';
import { EPIC_SHAPE, EPIC_STATUS_LABELS, epicStatus, epicTasks } from './epics';
import type { StateShape } from './stateShapes';
import { taskRef, taskState } from './tasks';
import { epicPath, taskPath, type AgentsRoute } from './views';

/** A task or epic this browser opened in the Agents view. */
export interface RecentItem {
  kind: 'task' | 'epic';
  id: number;
}

// Per browser, like quick open's recent files; read on each change, since tabs share it.
const KEY = 'oodi-recent-agents';
const EVENT = 'oodi-recent-agents';
/** Kept beyond what the nav shows, so items that are gone leave others to show. */
const LIMIT = 10;

let cache: { raw: string | null; items: RecentItem[] } = { raw: null, items: [] };

function read(): RecentItem[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // Storage may be unavailable; nothing is recent.
  }
  if (raw === cache.raw) return cache.items;
  let items: RecentItem[] = [];
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (Array.isArray(parsed))
      items = parsed.filter(
        (item): item is RecentItem =>
          !!item && (item.kind === 'task' || item.kind === 'epic') && Number.isInteger(item.id),
      );
  } catch {
    // A corrupt entry lists nothing.
  }
  cache = { raw, items };
  return items;
}

/** Records the task or epic the route opens, most recent first. */
export function recordRecent(route: AgentsRoute) {
  const item: RecentItem | null =
    route.taskId != null
      ? { kind: 'task', id: route.taskId }
      : route.epicId != null
        ? { kind: 'epic', id: route.epicId }
        : null;
  if (!item) return;
  const items = read();
  if (items[0]?.kind === item.kind && items[0].id === item.id) return;
  const next = [item, ...items.filter((other) => other.kind !== item.kind || other.id !== item.id)].slice(0, LIMIT);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    return;
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(callback: () => void) {
  const onStorage = (e: StorageEvent) => e.key === KEY && callback();
  window.addEventListener(EVENT, callback);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVENT, callback);
    window.removeEventListener('storage', onStorage);
  };
}

/** Recently opened tasks and epics, most recent first. */
export const useRecentItems = () => useSyncExternalStore(subscribe, read);

/** A Recent row in the nav: its state shape and its state's name, which its accessible name ends with. */
export interface RecentRow {
  key: string;
  ref: string;
  title: string;
  href: string;
  shape: StateShape;
  state: string;
}

/** Rows for the recent items that still exist, in order. */
export function recentRows(recent: RecentItem[], tasks: TaskView[], epics: EpicView[]): RecentRow[] {
  return recent.flatMap((item): RecentRow[] => {
    if (item.kind === 'task') {
      const task = tasks.find((t) => t.id === item.id);
      if (!task) return [];
      const { shape, label } = taskState(task);
      return [
        {
          key: `task-${task.id}`,
          ref: taskRef(task.id),
          title: task.title,
          href: taskPath(task.id),
          shape,
          state: label,
        },
      ];
    }
    const epic = epics.find((e) => e.id === item.id);
    if (!epic) return [];
    const status = epicStatus(epic, epicTasks(epic.id, tasks));
    return [
      {
        key: `epic-${epic.id}`,
        ref: `E${epic.id}`,
        title: epic.title,
        href: epicPath(epic.id),
        shape: EPIC_SHAPE[status],
        state: EPIC_STATUS_LABELS[status],
      },
    ];
  });
}
