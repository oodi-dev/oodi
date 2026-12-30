import { matchesEpicFilter } from './epics';
import { candidates, entryBuilder, entryId, rank, type GoToData } from './goTo';
import type { Ladder, Place, Step } from './ladder';
import { matchesTaskFilter } from './tasks';
import { matchesWorkspaceFilter, ownerTask } from './workspaces';

/** Old list links can name a cleaned up workspace or match several fields of a task. */
function addListMatches(steps: Step[], ladder: Ladder, data: GoToData, words: string) {
  const seen = new Set(steps.map(({ place }) => entryId(place)));
  const add = (place: Place) => {
    const id = entryId(place);
    if (seen.has(id)) return;
    const step = ladder.step(place);
    if (!step) return;
    steps.push(step);
    seen.add(id);
  };
  for (const epic of data.epics) if (matchesEpicFilter(epic, words)) add({ kind: 'epic', id: epic.id });
  const byId = new Map(data.workspaces.map((ws) => [ws.id, ws]));
  for (const task of data.tasks) {
    const ws = task.workspace == null ? null : (byId.get(task.workspace) ?? null);
    if (matchesTaskFilter(task, ws, words)) add({ kind: 'task', id: task.id });
  }
  const numbered = /^w\d+$/i.test(words.trim());
  for (const ws of data.workspaces) {
    if (!matchesWorkspaceFilter(ws, words)) continue;
    const task = ownerTask(ws);
    if (!numbered && task !== null && seen.has(entryId({ kind: 'task', id: task }))) continue;
    add({ kind: 'workspace', id: ws.id });
  }
}

/**
 * What Find lists for `words`, best first: epics, tasks, and what is not part of a task. A task's page
 * has its windows, and a session is its windows if it has any of its own.
 */
export function findPlaces(ladder: Ladder, data: GoToData, words: string, linked = false): Step[] {
  const text = words.trim().replace(/^#(?=\d)/, '');
  if (!text) return [];
  const build = entryBuilder(ladder, data);
  const owned = new Set(data.workspaces.filter((ws) => ownerTask(ws) !== null).map((ws) => ws.id));
  const entries = candidates(ladder, data, null).flatMap((place) => {
    if (place.kind === 'pane') return [];
    if (place.kind === 'workspace' && owned.has(place.id)) return [];
    if (place.kind === 'session' && ladder.plainWindows(place.id).length) return [];
    return build(place) ?? [];
  });
  const steps = rank(entries, text, Infinity).map(({ entry }) => entry.step);
  if (linked) addListMatches(steps, ladder, data, words);
  // Its number, or a window's name, in full. Many titles can have it too.
  const named = [text, `e${text}`, `t${text}`, `w${text}`, `:${text}`].map((name) => name.toLowerCase());
  const exact = steps.filter(({ label }) => named.includes(label?.toLowerCase() ?? ''));
  return [...exact, ...steps.filter((step) => !exact.includes(step))];
}
