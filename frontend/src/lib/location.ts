import { LIST_PAGE_TITLES, windowContext, type Ladder, type Place, type PlaceKind, type Step } from './ladder';
import { PAGE_TITLES, pagePath, needsYouPath, workspacePath, type PageRoute, type PageName } from './views';

/**
 * The location bar's trail: in a window, the ladder path of its shown pane; on a page, the page, then the
 * ladder path of the item it shows (Tasks › E38 › T264). See docs/engineering/frontend.md.
 */
export type Crumb =
  | { kind: 'page'; key: string; title: string; route: string }
  | {
      kind: 'step';
      key: string;
      step: Step;
      /** Mono kind tag: `E38`, `.0` for a pane; empty for a session, whose name is its title. */
      tag: string;
      context?: string;
      title: string;
      /** A plain window, shown as its session's window tabs. */
      tabs: boolean;
    };

export type StepCrumb = Extract<Crumb, { kind: 'step' }>;

export const placeKey = (place: Place) => `${place.kind}:${place.id}`;

/** A step as the bar shows it: a pane by its number, a session by its name. */
export function stepCrumb(step: Step): StepCrumb {
  const kind = step.place.kind;
  return {
    kind: 'step',
    key: placeKey(step.place),
    step,
    tag: kind === 'session' ? '' : kind === 'pane' ? step.label.slice(step.label.lastIndexOf('.')) : step.label,
    title: kind === 'session' ? step.label : step.title,
    context: windowContext(step),
    tabs: kind === 'window',
  };
}

const pageCrumb = (page: PageName): Crumb => ({
  kind: 'page',
  key: `page:${page}`,
  title: PAGE_TITLES[page],
  route: pagePath(page),
});

/** A window's trail, down to its shown pane. */
export function windowCrumbs(ladder: Ladder, paneId: string): Crumb[] {
  return ladder.path({ kind: 'pane', id: paneId }).map(stepCrumb);
}

/** The item a page shows, if any. */
export function pageItem(route: PageRoute): Place | null {
  if (route.taskId != null) return { kind: 'task', id: route.taskId };
  if (route.epicId != null) return { kind: 'epic', id: route.epicId };
  if (route.workspaceId != null) return { kind: 'workspace', id: route.workspaceId };
  return null;
}

/** A page's trail: the page, then its item's path. */
export function pageCrumbs(ladder: Ladder, route: PageRoute): Crumb[] {
  const item = pageItem(route);
  return [pageCrumb(route.page), ...(item ? ladder.path(item).map(stepCrumb) : [])];
}

/** Where a crumb's menu entry goes: its route, but a page's own item stays on that page. */
export function crumbRoute(crumb: StepCrumb, page: PageName | null): string {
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
    if (before.kind === 'page') return { tag: '', label: `Open ${before.title}`, route: before.route };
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
  /** Its heading: `E38 · tasks`, `Sessions`. */
  title: string;
  /** Siblings, the crumb's own included, in order. */
  items: StepCrumb[];
  /** A longer list on a page or in Go to. */
  all: { label: string; route: string } | { label: string; query: string } | null;
  up: Up | null;
}

/** The menu of the crumb at `index`: its siblings, its kind's list page, and up a level. */
export function crumbMenu(ladder: Ladder, crumbs: Crumb[], index: number): CrumbMenu | null {
  const crumb = crumbs[index];
  if (crumb.kind === 'page') return null;
  const up = upOf(ladder, crumbs, index);
  const { steps, all } = ladder.siblings(crumb.step.place);
  let items = steps.map(stepCrumb);
  const session = crumb.step.place.kind === 'session';
  if ((all || session) && items.length > FIRST_STEPS_SHOWN) {
    const own = items.findIndex((item) => item.key === crumb.key);
    items = items.slice(0, FIRST_STEPS_SHOWN);
    if (own >= FIRST_STEPS_SHOWN) items[FIRST_STEPS_SHOWN - 1] = stepCrumb(steps[own]);
  }
  if (session) return { title: 'Sessions', items, all: { label: 'All sessions', query: 's ' }, up };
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
export function locationCrumbs(ladder: Ladder, route: PageRoute | null, paneId: string | null): Crumb[] {
  if (route) return pageCrumbs(ladder, route);
  return paneId ? windowCrumbs(ladder, paneId) : [];
}

/** Where up a level from the last crumb goes, as the `parent` key does; null at the top. */
export function parentRoute(ladder: Ladder, route: PageRoute | null, paneId: string | null): string | null {
  const crumbs = locationCrumbs(ladder, route, paneId);
  return crumbs.length ? (upOf(ladder, crumbs, crumbs.length - 1)?.route ?? null) : null;
}

/** A title can disappear only if its tag still identifies the step. */
interface AncestorTitle {
  kind: string;
  width: number;
  gap: number;
}

const MIN_TITLE = 64;

/** How much narrower the trail can get with one useful ancestor, or just tags. */
export function titleSavings(titles: AncestorTitle[]) {
  const keep = titles.find((title) => title.kind === 'task') ?? titles[titles.length - 1];
  const tagsOnly = titles.reduce((sum, title) => sum + title.width + title.gap, 0);
  const withTitle = keep ? tagsOnly - keep.gap - Math.min(MIN_TITLE, keep.width) : 0;
  return { tagsOnly, withTitle };
}

/** Share a cap among long titles, leaving the current step and controls untouched. */
export function fitAncestors(titles: AncestorTitle[], over: number): Record<string, number> {
  const widths: Record<string, number> = {};
  let room = titles.reduce((sum, title) => sum + title.width, 0) - over;
  // Drop outer titles first, keeping the task ahead of its workspace.
  const visible = [...titles].sort((a, b) => Number(a.kind === 'task') - Number(b.kind === 'task'));
  while (visible.length && room < visible.reduce((sum, title) => sum + Math.min(MIN_TITLE, title.width), 0)) {
    const hidden = visible.shift()!;
    widths[hidden.kind] = 0;
    room += hidden.gap;
  }
  // Short labels give their unused share to the longer ones.
  visible.sort((a, b) => a.width - b.width);
  for (const [i, title] of visible.entries()) {
    const width = Math.min(title.width, room / (visible.length - i));
    widths[title.kind] = width === title.width ? width : Math.floor(width);
    room -= width;
  }
  return widths;
}

/** How much the location bar gives up to keep its trail on one line, in order. */
export const FIT = {
  /** The tools and the page's actions go compact. */
  compact: 1,
  /** The Tasks layout switch moves into the page, as on narrow screens. */
  toolbar: 2,
} as const;

// Only step menus live in the trail. Page actions may have their own menus.
export function openLastStepMenu(): boolean {
  const trigger = document.querySelector<HTMLElement>(
    '[data-location-bar] nav li[data-location-crumb]:last-child button[aria-haspopup="menu"]',
  );
  if (!trigger) return false;
  if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
  return true;
}
