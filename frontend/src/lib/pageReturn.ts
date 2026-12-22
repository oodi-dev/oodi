import type { TaskGroup } from './tasks';

/** The Tasks and Needs you pages' filter. */
export interface TaskQuery {
  text: string;
  /**
   * Set while the address names the filter (`?filter=E3`). The list has its own folds and shows every match
   * at first; `own` is the user's filter, which returns afterwards.
   */
  link: { folds: ReadonlySet<TaskGroup>; own: string } | null;
}

/** What a page would lose on leaving for a reference. */
export interface PageReturn {
  /** The Epics or Workspaces filter. */
  filter?: string;
  /** The narrow Tasks list's cursor. */
  cursor?: number | null;
  /** How many finished tasks the Tasks list shows. */
  finished?: number;
  /** The epic page's selected task. */
  task?: number | null;
}

/** An element of a list row. A list and a detail can show the same item, so the section counts too. */
export interface FocusTarget {
  section: string | null;
  /** The row's selector. */
  row: string | null;
  /** A link in it, else the row's own button. */
  href: string | null;
}

interface Entry {
  query: TaskQuery;
  state: PageReturn;
  focus: FocusTarget;
}

/** Router keys distinguish visits to the same URL. Replaced entries can become unreachable. */
export class PageReturns {
  private entries = new Map<string, Entry>();

  get(key: string) {
    return this.entries.get(key);
  }

  set(key: string, entry: Entry) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > 50) this.entries.delete(this.entries.keys().next().value!);
  }
}

const ROWS = ['data-task-row', 'data-timeline-row', 'data-workspace-row', 'data-epic-row'];

export function focusTargetOf(link: HTMLElement): FocusTarget {
  const name = ROWS.find((attribute) => link.closest(`[${attribute}]`));
  return {
    section: link.closest('[data-page-section]')?.getAttribute('data-page-section') ?? null,
    row: name ? `[${name}="${link.closest(`[${name}]`)!.getAttribute(name)}"]` : null,
    href: link.getAttribute('href'),
  };
}

/** The target in `root`; the row's own button once its link is gone. */
export function findFocusTarget(root: HTMLElement, { section, row, href }: FocusTarget): HTMLElement | null {
  const scope = section ? root.querySelector<HTMLElement>(`[data-page-section="${section}"]`) : root;
  const at = row ? scope?.querySelector<HTMLElement>(row) : scope;
  const link = href && at?.querySelector<HTMLElement>(`a[href="${CSS.escape(href)}"]`);
  if (link) return link;
  if (row && at) return at.querySelector<HTMLElement>('button');
  // Without the original row, Enter must not activate another item's preview.
  return row && section === 'list' ? root.querySelector<HTMLElement>('[data-page-filter] input') : null;
}
