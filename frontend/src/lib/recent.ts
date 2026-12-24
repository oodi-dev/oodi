import { useSyncExternalStore } from 'react';
import type { SessionSnapshot, Workspace } from '../generated/protocol';
import { entryId, placeOfPath, recentResults, type GoToData } from './goTo';
import { samePlace, type Ladder, type Place } from './ladder';

export type RecentItem = Exclude<Place, { kind: 'session' | 'pane' }>;

// Per browser, like quick open's recent files; read on each change, since tabs share it.
const KEY = 'oodi-recent';
const EVENT = 'oodi-recent';
/** Kept beyond what the nav shows, so items that are gone leave others to show. */
const LIMIT = 30;

/** Rows the nav lists, the current place included. */
export const RECENT_SHOWN = 7;

const NUMBERED = new Set<string>(['epic', 'task', 'workspace']);
const NAMED = new Set<string>(['window', 'pane']);

function isItem(item: unknown): item is Place {
  if (!item || typeof item !== 'object') return false;
  const { kind, id } = item as { kind?: unknown; id?: unknown };
  if (typeof kind !== 'string') return false;
  return (NUMBERED.has(kind) && Number.isInteger(id)) || (NAMED.has(kind) && typeof id === 'string' && id !== '');
}

let cache: { raw: string | null; items: Place[] } = { raw: null, items: [] };

function read(): Place[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // Storage may be unavailable; nothing is recent.
  }
  if (raw === cache.raw) return cache.items;
  let items: Place[] = [];
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (Array.isArray(parsed)) items = parsed.filter(isItem).map(({ kind, id }) => ({ kind, id }) as Place);
  } catch {
    // A corrupt entry lists nothing.
  }
  cache = { raw, items };
  return items;
}

/** Records a visit, most recent first, dropping items `gone` says are. */
export function recordRecent(place: RecentItem, ladder: Ladder, gone: (item: Place) => boolean) {
  const items = read();
  if (items[0] && samePlace(items[0], place)) return;
  const next: Place[] = [place];
  const seen = new Set([entryId(place)]);
  for (const item of items) {
    if (gone(item)) continue;
    // Keep still-loading IDs, upgrading saved panes once their windows are known.
    const other = item.kind === 'pane' ? (visitedPlace(ladder, item) ?? item) : item;
    if (seen.has(entryId(other))) continue;
    seen.add(entryId(other));
    next.push(other);
    if (next.length === LIMIT) break;
  }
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

/** Visited places as stored, most recent first. */
export const useRecentItems = () => useSyncExternalStore(subscribe, read);

/**
 * What visiting a place records: a task's window is its task, another workspace's window the
 * workspace, so one place isn't listed twice. Null if it's gone.
 */
export function visitedPlace(ladder: Ladder, place: Place): RecentItem | null {
  if (place.kind === 'session') return null;
  // Older lists contain panes. Their parent is a plain window or its workspace.
  const parent = place.kind === 'pane' ? ladder.parent(place) : null;
  const step = parent && 'step' in parent ? parent.step : ladder.step(place);
  if (!step || step.place.kind === 'session' || step.place.kind === 'pane') return null;
  if ((place.kind === 'window' || place.kind === 'pane') && step.place.kind === 'workspace') {
    const up = ladder.parent(step.place);
    if (up && 'step' in up && up.step.place.kind === 'task') return up.step.place;
  }
  return step.place;
}

/** The places Recent lists, most recent first: each once, without those that are gone or cleaned up. */
export function recentPlaces(items: Place[], ladder: Ladder, workspaces: Workspace[]): RecentItem[] {
  const cleanedUp = new Set(workspaces.filter((ws) => ws.phase === 'cleaned_up').map((ws) => ws.id));
  const seen = new Set<string>();
  return items.flatMap((item) => {
    const place = visitedPlace(ladder, item);
    if (!place || (place.kind === 'workspace' && cleanedUp.has(place.id))) return [];
    const id = entryId(place);
    if (seen.has(id)) return [];
    seen.add(id);
    return [place];
  });
}

export function currentPlace(ladder: Ladder, pathname: string, sessions: SessionSnapshot[]) {
  const at = placeOfPath(pathname, sessions);
  return at && visitedPlace(ladder, at);
}

/** Include the current place even before its visit settles. */
export function withCurrent(places: RecentItem[], selected: RecentItem | null) {
  const listed = selected && !places.some((place) => samePlace(place, selected)) ? [selected, ...places] : places;
  return { places: listed, selected };
}

/** The nav's places: `withCurrent`, `RECENT_SHOWN` of them, the selected one kept. */
export function navPlaces(places: RecentItem[], current: RecentItem | null) {
  const { places: listed, selected } = withCurrent(places, current);
  const shown = listed.slice(0, RECENT_SHOWN);
  if (selected && !shown.some((place) => samePlace(place, selected))) shown[RECENT_SHOWN - 1] = selected;
  return { places: shown, selected };
}

/**
 * Rows for the sidebar, drawer and rail menu. Include the state in the accessible name.
 */
export function recentRows(places: RecentItem[], ladder: Ladder, data: GoToData) {
  return recentResults(ladder, data, places).map(({ entry, sharedPrefix }) => {
    const { step, kindLabel, title, state } = entry;
    const name = kindLabel ? `${kindLabel} ${title}` : title;
    return {
      place: step.place,
      key: entry.id,
      label: kindLabel,
      title,
      sharedPrefix,
      session: step.place.kind === 'window' ? step.title : null,
      mono: entry.mono,
      route: step.route,
      name: state ? `${name}, ${state.label}` : name,
    };
  });
}
