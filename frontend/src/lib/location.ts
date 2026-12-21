import { LIST_PAGE_TITLES, type Ladder, type Place, type PlaceKind, type Step } from './ladder';
import {
  AGENTS_PAGE_TITLES,
  AGENTS_TABS,
  agentsPagePath,
  agentsTabPath,
  needsYouPath,
  workspacePath,
  type AgentsRoute,
  type AgentsTab,
} from './views';

/**
 * The location bar's trail: in a window, the ladder path of its shown pane; on a page, the page, then the
 * ladder path of the item it shows (Tasks › E38 › T264). See docs/engineering/frontend.md.
 */
export type Crumb =
  | { kind: 'page'; key: string; page: AgentsTab; title: string; route: string }
  | {
      kind: 'step';
      key: string;
      step: Step;
      /** Mono kind tag: `E38`, `.0` for a pane; empty for a session, whose name is its title. */
      tag: string;
      title: string;
      /** A plain window, shown as its session's window tabs. */
      tabs: boolean;
    };

export const placeKey = (place: Place) => `${place.kind}:${place.id}`;

/** A step as the bar shows it: a pane by its number, a session by its name. */
export function stepCrumb(step: Step): Crumb & { kind: 'step' } {
  const kind = step.place.kind;
  return {
    kind: 'step',
    key: placeKey(step.place),
    step,
    tag: kind === 'session' ? '' : kind === 'pane' ? step.label.slice(step.label.lastIndexOf('.')) : step.label,
    title: kind === 'session' ? step.label : step.title,
    tabs: kind === 'window',
  };
}

const pageCrumb = (page: AgentsTab): Crumb => ({
  kind: 'page',
  key: `page:${page}`,
  page,
  title: AGENTS_PAGE_TITLES[page],
  route: agentsTabPath(page),
});

/** A window's trail, down to its shown pane. */
export function windowCrumbs(ladder: Ladder, paneId: string): Crumb[] {
  return ladder.path({ kind: 'pane', id: paneId }).map(stepCrumb);
}

/** The item a page shows, if any. Sessions select by focus, not by URL, so they show none. */
export function pageItem(route: AgentsRoute): Place | null {
  if (route.taskId != null) return { kind: 'task', id: route.taskId };
  if (route.epicId != null) return { kind: 'epic', id: route.epicId };
  if (route.workspaceId != null) return { kind: 'workspace', id: route.workspaceId };
  return null;
}

/** A page's trail: the page, then its item's path. */
export function pageCrumbs(ladder: Ladder, route: AgentsRoute): Crumb[] {
  const item = pageItem(route);
  return [pageCrumb(route.tab), ...(item ? ladder.path(item).map(stepCrumb) : [])];
}

/** Where a crumb's menu entry goes: its route, but a page's own item stays on that page. */
export function crumbRoute(crumb: Crumb, page: AgentsTab | null): string {
  if (crumb.kind === 'page') return agentsPagePath(crumb.page);
  const { place, route } = crumb.step;
  if (page === 'needs-you' && place.kind === 'task') return needsYouPath(place.id);
  if (page === 'workspaces' && place.kind === 'workspace') return workspacePath(place.id);
  return route;
}

/** Up a level: where it goes and what the entry says. */
export interface Up {
  /** The step's tag (`E38`), or empty. */
  tag: string;
  label: string;
  route: string;
}

const OPEN_LABELS: Partial<Record<PlaceKind, string>> = {
  epic: 'Open the epic',
  task: 'Open the task',
  workspace: 'Open the workspace',
};

/**
 * Up from the crumb at `index`. On a page, the crumb before it. In a window, the nearest step above that isn't
 * this window (a task, an epic, a windowless workspace), else the first step's list page with it selected.
 */
export function upOf(ladder: Ladder, crumbs: Crumb[], index: number): Up | null {
  const inWindow = crumbs[0]?.kind === 'step';
  if (!inWindow) {
    const before = crumbs[index - 1];
    if (!before) return null;
    if (before.kind === 'page') return { tag: '', label: `Open ${before.title}`, route: agentsTabPath(before.page) };
    return { tag: before.tag, label: OPEN_LABELS[before.step.place.kind] ?? 'Open', route: before.step.route };
  }
  for (let i = index - 1; i >= 0; i--) {
    const crumb = crumbs[i];
    if (crumb.kind === 'step' && !crumb.step.route.startsWith('/s/'))
      return { tag: crumb.tag, label: OPEN_LABELS[crumb.step.place.kind] ?? 'Open', route: crumb.step.route };
  }
  const first = crumbs[0];
  const parent = first.kind === 'step' ? ladder.parent(first.step.place) : null;
  if (!parent || !('page' in parent)) return null;
  return { tag: '', label: `All ${LIST_PAGE_TITLES[parent.page].toLowerCase()}`, route: parent.route };
}

/** First steps' menus list at most this many, the current one included. */
export const FIRST_STEPS_SHOWN = 12;

const KIND_PLURALS: Record<PlaceKind, string> = {
  epic: 'epics',
  task: 'tasks',
  workspace: 'workspaces',
  session: 'sessions',
  window: 'windows',
  pane: 'panes',
};

/** What a crumb's menu lists. */
export interface CrumbMenu {
  /** Its heading: `E38 · tasks`, `Sessions`, `Pages`. */
  title: string;
  /** Siblings, the crumb's own included, in order. */
  items: Crumb[];
  /** For a first step, its kind's list page, unless up goes there. */
  all: { label: string; route: string } | null;
  up: Up | null;
}

/** The menu of the crumb at `index`: its siblings, its kind's list page, and up a level. */
export function crumbMenu(ladder: Ladder, crumbs: Crumb[], index: number): CrumbMenu {
  const crumb = crumbs[index];
  const up = upOf(ladder, crumbs, index);
  if (crumb.kind === 'page') return { title: 'Pages', items: AGENTS_TABS.map(pageCrumb), all: null, up };
  const { steps, all } = ladder.siblings(crumb.step.place);
  let items = steps.map(stepCrumb);
  // Long first-step lists (tasks without an epic, sessions) end with their page.
  if (all && items.length > FIRST_STEPS_SHOWN) {
    const own = items.findIndex((item) => item.key === crumb.key);
    items = items.slice(0, FIRST_STEPS_SHOWN);
    if (own >= FIRST_STEPS_SHOWN) items[FIRST_STEPS_SHOWN - 1] = stepCrumb(steps[own]);
  }
  const above = crumbs[index - 1];
  const kinds = new Set(steps.map((step) => step.place.kind));
  const plural = kinds.size === 1 ? KIND_PLURALS[[...kinds][0]] : null;
  const title = all
    ? LIST_PAGE_TITLES[all.page]
    : above?.kind === 'step'
      ? [above.tag || above.title, plural].filter(Boolean).join(' · ')
      : (plural ?? '');
  const allEntry =
    all && all.route !== up?.route?.split('/').slice(0, 2).join('/')
      ? { label: `All ${LIST_PAGE_TITLES[all.page].toLowerCase()}`, route: all.route }
      : null;
  return { title, items, all: allEntry, up };
}

/** The trail of what the URL shows: a page's, or the shown pane's in a window; empty while unknown. */
export function locationCrumbs(ladder: Ladder, route: AgentsRoute | null, paneId: string | null): Crumb[] {
  if (route) return pageCrumbs(ladder, route);
  return paneId ? windowCrumbs(ladder, paneId) : [];
}

/** Where up a level from the last crumb goes, as the `parent` key does; null at the top. */
export function parentRoute(ladder: Ladder, route: AgentsRoute | null, paneId: string | null): string | null {
  const crumbs = locationCrumbs(ladder, route, paneId);
  return crumbs.length ? (upOf(ladder, crumbs, crumbs.length - 1)?.route ?? null) : null;
}

/** How much the location bar gives up to keep its trail on one line, in order. */
export const FIT = {
  /** Titles above the last go to screen readers. */
  titles: 1,
  /** The tools and the page's actions go compact. */
  compact: 2,
  /** The Tasks filter and layout switch move into the page, as on narrow screens. */
  toolbar: 3,
  /** The window tabs scroll in the room left. */
  tabs: 4,
  /** The last title truncates in the room left. */
  last: 5,
} as const;

/** Opens the location bar's last step menu, as the `location-menu` key does; false without a bar. */
export function openLastStepMenu(): boolean {
  // The trail's last step, or a parentless page's menu.
  const nav = document.querySelector('[data-location-bar] nav');
  const trigger = nav?.querySelector<HTMLElement>(
    nav.querySelector('ol') ? 'li:last-child button[aria-haspopup="menu"]' : 'button[aria-haspopup="menu"]',
  );
  trigger?.click();
  return !!trigger;
}
