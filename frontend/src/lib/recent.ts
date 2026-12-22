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
    for (const win of session.windows)
      if (win.id === here.id) return { session, win, pane: win.panes[win.active_pane] ?? null };
  return null;
}

/** Where a URL is: the place it records (`here`), and what may stand for it in Recent, most specific first. */
export interface Current {
  /** Its window's active pane, its place, and for a window its session. */
  candidates: Place[];
  here: Place | null;
}

/** Where a URL is, as Recent records it: its page's place, or its window's. */
export function currentPlaces(ladder: Ladder, pathname: string, sessions: SessionSnapshot[]): Current {
  const at = placeOfPath(pathname, sessions);
  const here = at && visitedPlace(ladder, at);
  if (!here) return { candidates: [], here: null };
  const shown = windowOfPath(pathname, sessions);
  const candidates: Place[] = [];
  if (shown?.pane) candidates.push({ kind: 'pane', id: shown.pane.id });
  candidates.push(here);
  // A session opened as such stands for the window it opened.
  if (shown) candidates.push({ kind: 'session', id: shown.session.id });
  return { candidates, here };
}

/**
 * Recent with the current place: the most recent of its candidates (a pane once focused there, a
 * session opened as such), else its place, listed first until it's recorded.
 */
export function withCurrent(places: Place[], current: Current): { places: Place[]; selected: Place | null } {
  const selected =
    places.find((place) => current.candidates.some((at) => samePlace(at, place))) ?? current.here ?? null;
  const listed = selected && !places.some((place) => samePlace(place, selected)) ? [selected, ...places] : places;
  return { places: listed, selected };
}

/** The nav's places: `withCurrent`, `RECENT_SHOWN` of them, the selected one kept. */
export function navPlaces(places: Place[], current: Current): { places: Place[]; selected: Place | null } {
  const { places: listed, selected } = withCurrent(places, current);
  const shown = listed.slice(0, RECENT_SHOWN);
  if (selected && !shown.some((place) => samePlace(place, selected))) shown[RECENT_SHOWN - 1] = selected;
  return { places: shown, selected };
}

/** How long a place stays shown before it counts as visited. */
export const SETTLE_MS = 300;
/** How long after opening a session its window's visit counts as the session's. */
const SESSION_INTENT_MS = 3000;

let sessionIntent: { window: string | null; at: number } | null = null;

/**
 * Records a session the user opened as such (Go to, Recent, a Sessions card): the visit of the
 * window it opens then counts as the session's, not the window's (or its task's).
 */
export function openedSession(id: string, windowId: string | null) {
  sessionIntent = { window: windowId, at: Date.now() };
  recordRecent({ kind: 'session', id });
}

/** Whether a visit to this window stands for a session just opened; asking clears it. */
export function openedSessionShows(windowId: string | null): boolean {
  const intent = sessionIntent;
  sessionIntent = null;
  return !!intent && !!windowId && intent.window === windowId && Date.now() - intent.at < SESSION_INTENT_MS;
}

/** What a tab shows, as the visit recorder sees it. */
export interface Shown {
  /** The place it records, as `visitedPlace` maps it. */
  visit: Place | null;
  /** The window shown and its active pane. */
  window: string | null;
  pane: string | null;
  visible: boolean;
}

export interface Timers {
  set: (run: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
}

const realTimers: Timers = { set: (run, ms) => setTimeout(run, ms), clear: (t) => clearTimeout(t as number) };

/**
 * Turns what a tab shows into visits: its place once it has stayed `SETTLE_MS` (opening a window
 * passes through its session's active one), and a pane when the window shown focuses a different
 * one, unless the pane it left is gone (`paneExists`). Only while the tab is visible: hiding it
 * cancels what's pending, and showing it again records its place.
 */
export function visitRecorder(
  /** `window`: the window shown, for a visit (not a pane's). */
  record: (place: Place, window: string | null) => void,
  paneExists: (id: string) => boolean,
  timers: Timers = realTimers,
) {
  let last: Shown | null = null;
  let visitTimer: unknown = null;
  let paneTimer: unknown = null;
  const cancel = (timer: unknown) => timer !== null && timers.clear(timer);
  const key = (place: Place | null) => (place ? `${place.kind}:${place.id}` : null);
  return {
    update(next: Shown) {
      const prev = last;
      last = next;
      if (!next.visible) {
        cancel(visitTimer);
        cancel(paneTimer);
        visitTimer = paneTimer = null;
        return;
      }
      const returned = !prev?.visible;
      if (returned || key(prev!.visit) !== key(next.visit)) {
        cancel(visitTimer);
        const { visit, window } = next;
        visitTimer = visit ? timers.set(() => record(visit, window), SETTLE_MS) : null;
      }
      if (returned || prev!.window !== next.window || prev!.pane !== next.pane) {
        cancel(paneTimer);
        paneTimer = null;
        const pane = next.pane;
        if (!returned && pane && prev!.window === next.window && prev!.pane && paneExists(prev!.pane))
          paneTimer = timers.set(() => record({ kind: 'pane', id: pane }, null), SETTLE_MS);
      }
    },
    dispose() {
      cancel(visitTimer);
      cancel(paneTimer);
    },
  };
}

/** A Recent row, shared by the sidebar, drawer and rail menu. */
export interface RecentRow {
  place: Place;
  /** `task:264`. */
  key: string;
  /** Epic, task or workspace ID. */
  label: string | null;
  title: string;
  /** A window's session, plus the pane title when available. */
  context?: string;
  /** The part of the window name to shorten first when names start alike. */
  sharedPrefix?: string;
  /** Sessions, windows, and panes: their titles are identifiers. */
  mono: boolean;
  route: string;
  state: GoToState | null;
  /** The accessible name: label, title, then the state. */
  name: string;
}

/** A window's label without a pane suffix. Window names can themselves contain dots. */
export function recentWindowName(row: RecentRow) {
  return row.place.kind === 'pane' ? row.title.slice(0, row.title.lastIndexOf('.')) : row.title;
}

/** Rows for recent places, with Go to's states. */
export function recentRows(places: Place[], ladder: Ladder, data: GoToData): RecentRow[] {
  const build = entryBuilder(ladder, data);
  const sessionOfPane = new Map(
    data.sessions.flatMap((s) => s.windows.flatMap((w) => w.panes.map((p) => [p.id, s.name] as const))),
  );
  const wsTitle = new Map(data.workspaces.map((ws) => [ws.id, ws.title]));
  const rows = places.flatMap((place): RecentRow[] => {
    const entry = build(place);
    if (!entry) return [];
    const { step } = entry;
    let title = entry.title;
    let label = entry.kindLabel;
    let context: string | undefined;
    if (place.kind === 'window' || place.kind === 'pane') {
      title = step.label;
      label = null;
      context =
        place.kind === 'window' ? step.title : [sessionOfPane.get(place.id), step.title].filter(Boolean).join(' · ');
    } else if (place.kind === 'workspace') title = wsTitle.get(place.id) || step.title;
    const named = [label, title, context, place.kind === 'session' && 'session'].filter(Boolean).join(' ');
    return [
      {
        place,
        key: entry.id,
        label,
        title,
        context,
        mono: place.kind === 'session' || place.kind === 'window' || place.kind === 'pane',
        route: step.route,
        state: entry.state,
        name: entry.state ? `${named}, ${entry.state.label}` : named,
      },
    ];
  });

  // Shorten the longest shared prefix first, keeping at least the first 5ch.
  const windows = rows.filter((row) => row.context);
  const names = new Set(windows.map(recentWindowName));
  for (const row of windows) {
    const name = recentWindowName(row);
    for (const other of names) {
      if (name === other) continue;
      let prefix = '';
      for (const char of name) {
        if (!other.startsWith(char, prefix.length)) break;
        prefix += char;
      }
      if (prefix.length > (row.sharedPrefix?.length ?? 5) && prefix !== name) row.sharedPrefix = prefix;
    }
  }
  return rows;
}
