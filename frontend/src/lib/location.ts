import { cutLabel, labelWidth, PREFIX_TEXT, type DotLabel } from '../ui/dotText';
import { fitsAsWell, leastRoom, type WindowLabel } from '../ui/dotWindows';
import { chord } from '../ui/KeyHint';
import type { Ladder, Place } from './ladder';
import { pagePath, workspacePath, type PageRoute } from './views';

/** A workspace's ladder route opens its window. Its button opens the page. */
export function windowLinks(ladder: Ladder, windowId: string) {
  return ladder.path({ kind: 'window', id: windowId }).flatMap(({ place, label, title, route }) => {
    if (place.kind === 'workspace') return [{ label, title, route: workspacePath(place.id) }];
    if (place.kind === 'epic' || place.kind === 'task') return [{ label, title, route }];
    return [];
  });
}

function pageItem(route: PageRoute): Place | null {
  if (route.taskId != null) return { kind: 'task', id: route.taskId };
  if (route.epicId != null) return { kind: 'epic', id: route.epicId };
  if (route.workspaceId != null) return { kind: 'workspace', id: route.workspaceId };
  return null;
}

/** Go up to the owner or list. Skip steps that lead back to the same window. */
export function parentRoute(ladder: Ladder, route: PageRoute | null, paneId: string | null): string | null {
  if (route) {
    const item = pageItem(route);
    const parent = item && ladder.parent(item);
    if (!parent) return null;
    return 'step' in parent ? parent.step.route : pagePath(route.page);
  }
  if (!paneId) return null;
  const window = ladder.parent({ kind: 'pane', id: paneId });
  if (!window || !('step' in window) || window.step.place.kind !== 'workspace') return null;
  const parent = ladder.parent(window.step.place);
  if (!parent) return null;
  return 'step' in parent ? parent.step.route : parent.route;
}

/** Between the windows and what is at the ends of the bar, in dots. */
const GAP = 2;
/** Room at both ends, in dots. */
export const BAR_INSET = 1;
/** Of the bar, for the session's name. */
const SESSION_SHARE = 0.28;
/** Room the current window gets on each side of the middle, in dots, before links go. */
const LEAST_WINDOW = 18;

export interface SessionFit {
  /** The session's label, perhaps cut. */
  session: DotLabel;
  /** Whether the system marker has room. */
  system: boolean;
  /** The current window's links there is room for. */
  links: string[];
  /** The columns of the windows. */
  left: number;
  right: number;
  /** The prefix mark's first column. */
  prefix: number;
  /** What it shows: `[prefix]`, or the key where that would cost room. */
  prefixText: string;
}

const linksWidth = (links: string[]) => links.reduce((sum, text) => sum + labelWidth({ text }), 0);

/** The links that fit. An epic's task page leads to the epic, and a task's page to its workspace. */
function foldLinks(links: string[], room: number) {
  while (links.length && linksWidth(links) > room) links = links.length > 2 ? links.slice(1) : links.slice(0, -1);
  return links;
}

/**
 * Lays out the ends of a window's bar, `cols` dots wide. `links` are those of
 * each window. The windows keep clear of the longest that show, so they don't
 * move from one to the next. The prefix mark is the same in all of them.
 */
export function fitSession(
  cols: number,
  {
    session,
    system,
    prefix,
    windows,
    links,
    active,
  }: {
    session: DotLabel;
    system: boolean;
    prefix: string;
    windows: readonly WindowLabel[];
    links: string[][];
    active: number;
  },
): SessionFit {
  const middle = cols >> 1;
  const least = leastRoom(windows);
  const half = Math.max(LEAST_WINDOW, least.middle);
  const marker = system ? labelWidth({ text: 'system' }) : 0;
  const room = (marker: number) => Math.min(Math.floor(cols * SESSION_SHARE), middle - half - GAP - marker - BAR_INSET);
  let cut = cutLabel(session, room(marker));
  const marked = system && labelWidth(cut) <= room(marker);
  if (!marked) cut = cutLabel(session, room(0));
  const left = BAR_INSET + labelWidth(cut) + (marked ? marker : 0) + GAP;

  // One side has room for a window with the focus.
  const beside = middle - left < half + least.beside ? least.beside : 0;
  const withMark = (text: string) => {
    const end = cols - BAR_INSET - labelWidth({ text });
    const room = end - GAP - middle - half - beside;
    const shown = links.map((links) => foldLinks(links, room));
    const at = end - Math.max(0, ...shown.map(linksWidth));
    return { text, room, shown, at, windows: { left, right: at - GAP, middle } };
  };
  const [word, key] = [withMark(PREFIX_TEXT), withMark(chord(prefix))];
  const free =
    word.room >= key.room ||
    (word.room >= 0 &&
      word.shown.every((links, i) => links.length === key.shown[i].length) &&
      fitsAsWell(windows, key.windows, word.windows));
  const { text, shown, at } = free ? word : key;
  return {
    session: cut,
    system: marked,
    links: shown[active] ?? [],
    left,
    right: at - GAP,
    prefix: at,
    prefixText: text,
  };
}

const sessionTrigger = () => document.querySelector<HTMLElement>('[data-location-bar] [data-session-menu]');

/** Pane changes and initial replay can finish while the user filters sessions. */
export const sessionMenuOpen = () => sessionTrigger()?.getAttribute('aria-expanded') === 'true';

export function openSessionMenu(): boolean {
  const trigger = sessionTrigger();
  if (!trigger) return false;
  if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
  return true;
}
