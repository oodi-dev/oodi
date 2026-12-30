import { cutLabel, labelWidth, type DotLabel } from '../ui/dotText';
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
/** Room the current window needs on each side of the middle, in dots, before links go. */
const LEAST_WINDOW = 18;

export interface SessionFit {
  /** The session's label, perhaps cut. */
  session: DotLabel;
  /** The current window's links there is room for. */
  links: string[];
  /** The columns of the windows. */
  left: number;
  right: number;
  /** The prefix hint's first column. */
  prefix: number;
}

/** An epic's task page leads to the epic, and a task's page to its workspace. */
const fold = (links: string[]) => (links.length > 2 ? links.slice(1) : links.slice(0, -1));

/**
 * Lays out the ends of a window's bar, `cols` dots wide. `links` are those of
 * each window: the windows keep clear of the longest, so they don't move
 * from one to the next.
 */
export function fitSession(
  cols: number,
  {
    session,
    system,
    prefix,
    links,
    active,
  }: {
    session: DotLabel;
    system: boolean;
    prefix: string;
    links: string[][];
    active: number;
  },
): SessionFit {
  const cut = cutLabel(session, Math.floor(cols * SESSION_SHARE));
  const left = BAR_INSET + labelWidth(cut) + (system ? labelWidth({ text: 'system' }) : 0) + GAP;
  const width = (labels: string[]) => labels.reduce((sum, text) => sum + labelWidth({ text }), 0);
  let shown = links;
  const prefixAt = () => {
    const widest = Math.max(0, ...shown.map(width));
    return cols - BAR_INSET - widest - labelWidth({ text: chord(prefix) });
  };
  while (prefixAt() - GAP - (cols >> 1) < LEAST_WINDOW && shown.some((labels) => labels.length))
    shown = shown.map(fold);
  return { session: cut, links: shown[active] ?? [], left, right: prefixAt() - GAP, prefix: prefixAt() };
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
