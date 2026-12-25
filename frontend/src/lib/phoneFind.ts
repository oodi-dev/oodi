import { candidates, entryBuilder, rank, type GoToData } from './goTo';
import type { Ladder, Step } from './ladder';
import { ownerTask } from './workspaces';

/**
 * What Find lists for `words`, best first: epics, tasks, and what is not part of a task. A task's page
 * has its windows, and a session is its windows if it has any of its own.
 */
export function findPlaces(ladder: Ladder, data: GoToData, words: string): Step[] {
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
  // Its number, or a window's name, in full. Many titles can have it too.
  const named = [text, `e${text}`, `t${text}`, `w${text}`, `:${text}`].map((name) => name.toLowerCase());
  const exact = steps.filter(({ label }) => named.includes(label?.toLowerCase() ?? ''));
  return [...exact, ...steps.filter((step) => !exact.includes(step))];
}
