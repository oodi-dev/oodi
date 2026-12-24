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

export const FIT = {
  /** The tools and the page's actions go compact. */
  compact: 1,
  /** The Tasks layout switch moves into the page, as on narrow screens. */
  toolbar: 2,
} as const;

const sessionTrigger = () => document.querySelector<HTMLElement>('[data-location-bar] [data-session-menu]');

/** Pane changes and initial replay can finish while the user filters sessions. */
export const sessionMenuOpen = () => sessionTrigger()?.getAttribute('aria-expanded') === 'true';

export function openSessionMenu(): boolean {
  const trigger = sessionTrigger();
  if (!trigger) return false;
  if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
  return true;
}
