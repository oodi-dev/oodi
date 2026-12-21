import { useSyncExternalStore } from 'react';
import type { SessionSnapshot, Workspace } from '../generated/protocol';
import { entryBuilder, entryId, placeOfPath, type GoToData, type GoToState } from './goTo';
import { samePlace, type Ladder, type Place } from './ladder';

/** A place this browser visited: an epic, task, workspace, session, window, or pane, by stable ID. */
export type RecentItem = Place;

// Per browser, like quick open's recent files; read on each change, since tabs share it.
const KEY = 'oodi-recent';
const EVENT = 'oodi-recent';
/** Kept beyond what the nav shows, so items that are gone leave others to show. */
const LIMIT = 30;

/** Rows the nav lists, the current place included. */
export const RECENT_SHOWN = 7;

const NUMBERED = new Set<string>(['epic', 'task', 'workspace']);
const NAMED = new Set<string>(['session', 'window', 'pane']);

function isItem(item: unknown): item is RecentItem {
  if (!item || typeof item !== 'object') return false;
  const { kind, id } = item as { kind?: unknown; id?: unknown };
  if (typeof kind !== 'string') return false;
  return (NUMBERED.has(kind) && Number.isInteger(id)) || (NAMED.has(kind) && typeof id === 'string' && id !== '');
}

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
    if (Array.isArray(parsed)) items = parsed.filter(isItem).map(({ kind, id }) => ({ kind, id }) as RecentItem);
  } catch {
    // A corrupt entry lists nothing.
  }
  cache = { raw, items };
  return items;
}

/** Records a visit, most recent first, dropping items `gone` says are. */
export function recordRecent(place: Place, gone: (item: RecentItem) => boolean = () => false) {
  const items = read();
  if (items[0] && samePlace(items[0], place)) return;
  const next = [place, ...items.filter((other) => !samePlace(other, place) && !gone(other))].slice(0, LIMIT);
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
export function visitedPlace(ladder: Ladder, place: Place): Place | null {
  const step = ladder.step(place);
  if (!step) return null;
  if (place.kind !== 'window' || step.place.kind !== 'workspace') return step.place;
  const up = ladder.parent(step.place);
  return up && 'step' in up && up.step.place.kind === 'task' ? up.step.place : step.place;
}

/** The places Recent lists, most recent first: each once, without those that are gone or cleaned up. */
export function recentPlaces(items: RecentItem[], ladder: Ladder, workspaces: Workspace[]): Place[] {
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

/** The window a URL shows and its active pane; null on a page. */
export function windowOfPath(pathname: string, sessions: SessionSnapshot[]) {
  const here = placeOfPath(pathname, sessions);
  if (here?.kind !== 'window') return null;
  for (const session of sessions)
    for (const win of session.windows) if (win.id === here.id) return { win, pane: win.panes[win.active_pane] ?? null };
  return null;
}

/** Where a URL is, as Recent records it: its page's place, or its window's (with its active pane first). */
export function currentPlaces(ladder: Ladder, pathname: string, sessions: SessionSnapshot[]): Place[] {
  const here = placeOfPath(pathname, sessions);
  const visited = here && visitedPlace(ladder, here);
  if (!visited) return [];
  const pane = windowOfPath(pathname, sessions)?.pane;
  return pane ? [{ kind: 'pane', id: pane.id }, visited] : [visited];
}

/**
 * The current place among recent places: the most recent of the URL's place and its active pane,
 * so a pane counts once it was focused there. Its place if neither is listed.
 */
export function currentRecent(places: Place[], current: Place[]): Place | null {
  return places.find((place) => current.some((at) => samePlace(at, place))) ?? current[current.length - 1] ?? null;
}

/**
 * The nav's places: the current one included (listed first if it was never recorded) and
 * selected, then the most recent others, `RECENT_SHOWN` in all.
 */
export function navPlaces(places: Place[], current: Place[]): { places: Place[]; selected: Place | null } {
  const selected = currentRecent(places, current);
  const listed = selected && !places.some((place) => samePlace(place, selected)) ? [selected, ...places] : places;
  const shown = listed.slice(0, RECENT_SHOWN);
  if (selected && !shown.some((place) => samePlace(place, selected))) shown[RECENT_SHOWN - 1] = selected;
  return { places: shown, selected };
}

/** A Recent row: its mono kind label (null for a session, which shows a glyph) and title. */
export interface RecentRow {
  place: Place;
  /** `task:264`. */
  key: string;
  label: string | null;
  title: string;
  /** Sessions, windows, and panes: their titles are identifiers. */
  mono: boolean;
  route: string;
  state: GoToState | null;
  /** The accessible name: label, title, then the state. */
  name: string;
}

/** Rows for recent places, with Go to's states. */
export function recentRows(places: Place[], ladder: Ladder, data: GoToData): RecentRow[] {
  const build = entryBuilder(ladder, data);
  const sessionOfPane = new Map(
    data.sessions.flatMap((s) => s.windows.flatMap((w) => w.panes.map((p) => [p.id, s.name] as const))),
  );
  const wsTitle = new Map(data.workspaces.map((ws) => [ws.id, ws.title]));
  return places.flatMap((place): RecentRow[] => {
    const entry = build(place);
    if (!entry) return [];
    const { step } = entry;
    let title = entry.title;
    // A window's session; a pane's session and its title.
    if (place.kind === 'window') title = step.title;
    else if (place.kind === 'pane') title = [sessionOfPane.get(place.id), step.title].filter(Boolean).join(' · ');
    else if (place.kind === 'workspace') title = wsTitle.get(place.id) || step.title;
    const label = entry.kindLabel;
    const named = [label, title].filter(Boolean).join(' ');
    return [
      {
        place,
        key: entry.id,
        label,
        title,
        mono: place.kind === 'session' || place.kind === 'window' || place.kind === 'pane',
        route: step.route,
        state: entry.state,
        name: entry.state ? `${named}, ${entry.state.label}` : named,
      },
    ];
  });
}
