import { matchesEpicFilter } from './epics';
import { candidates, entryBuilder, entryId, rank, type GoToData } from './goTo';
import type { Ladder, Place, Step } from './ladder';
import { matchesTaskFilter } from './tasks';
import { matchesWorkspaceFilter, ownerTask } from './workspaces';

/** Old list links can name a cleaned up workspace or match several fields of a task. */
function addListMatches(steps: Step[], ladder: Ladder, data: GoToData, words: string, kind: FindKind) {
  const seen = new Set(steps.map(({ place }) => entryId(place)));
  const add = (place: Place) => {
    const id = entryId(place);
    if (seen.has(id)) return;
    const step = ladder.step(place);
    if (!step) return;
    steps.push(step);
    seen.add(id);
  };
  if (kind === 'all' || kind === 'epic') {
    for (const epic of data.epics) if (matchesEpicFilter(epic, words)) add({ kind: 'epic', id: epic.id });
  }
  if (kind === 'all' || kind === 'task') {
    const byId = new Map(data.workspaces.map((ws) => [ws.id, ws]));
    for (const task of data.tasks) {
      const ws = task.workspace == null ? null : (byId.get(task.workspace) ?? null);
      if (matchesTaskFilter(task, ws, words)) add({ kind: 'task', id: task.id });
    }
  }
  if (kind !== 'all' && kind !== 'workspace') return;
  const numbered = /^w\d+$/i.test(words.trim());
  for (const ws of data.workspaces) {
    if (!matchesWorkspaceFilter(ws, words)) continue;
    const task = ownerTask(ws);
    if (!numbered && task !== null && seen.has(entryId({ kind: 'task', id: task }))) continue;
    add({ kind: 'workspace', id: ws.id });
  }
}

export const FIND_KINDS = {
  all: 'All',
  epic: 'Epics',
  task: 'Tasks',
  workspace: 'Workspaces',
  window: 'Windows',
} as const;
export type FindKind = keyof typeof FIND_KINDS;

/** All starts with Recent. A specific kind can also be browsed without typing. */
export function findPlaces(
  ladder: Ladder,
  data: GoToData,
  words: string,
  { linked = false, kind = 'all' }: { linked?: boolean; kind?: FindKind } = {},
): Step[] {
  const text = words.trim().replace(/^#(?=\d)/, '');
  if (!text && kind === 'all') return [];
  const build = entryBuilder(ladder, data);
  const places: Place[] =
    kind === 'workspace'
      ? [...data.workspaces].sort((a, b) => b.id - a.id).map(({ id }) => ({ kind, id }))
      : candidates(ladder, data, kind === 'all' ? null : kind === 'window' ? 'session' : kind);
  const owned = new Set(data.workspaces.filter((ws) => ownerTask(ws) !== null).map((ws) => ws.id));
  const entries = places.flatMap((place) => {
    if (place.kind === 'pane') return [];
    if (kind === 'all' && place.kind === 'workspace' && owned.has(place.id)) return [];
    if (place.kind === 'session' && (kind === 'window' || ladder.plainWindows(place.id).length)) return [];
    return build(place) ?? [];
  });
  if (!text) return entries.map((entry) => entry.step);
  const matches = rank(entries, text, Infinity).map(({ entry }) => entry.step);
  if (linked) addListMatches(matches, ladder, data, words, kind);
  // Its number, or a window's name, in full. Many titles can have it too.
  const named = [text, `e${text}`, `t${text}`, `w${text}`, `:${text}`].map((name) => name.toLowerCase());
  const exact = matches.filter(({ label }) => named.includes(label?.toLowerCase() ?? ''));
  return [...exact, ...matches.filter((step) => !exact.includes(step))];
}
