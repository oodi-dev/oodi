import type { KeyboardEvent, MouseEvent } from 'react';
import type { RunningProgram } from '../generated/protocol';
import { hintKey } from '../ui/keys';

/** What a confirmation says; `y` confirms, `n` and `esc` refuse, and refusing is the default. */
export interface ConfirmSpec {
  title: string;
  description: string;
  actionLabel: string;
  /** Destructive unless it says otherwise. */
  actionVariant?: 'primary' | 'destructive';
  /** Programs it stops, looked up as it opens and listed under `label`, then passed to `run`; it can't be confirmed before. */
  lookup?: { pending: string; label: string; load: () => Promise<RunningProgram[]> };
  /** A checkbox that changes the action, passed to `run`. */
  option?: { label: string; tip: string; required?: boolean };
  /** What it acts on: the confirmation closes once the context names another. */
  subject: string;
}

/** One entry of a page's key table: its keys, its footer hint, and what it does. */
export interface PageKey<C> {
  /** A stable name, also the `data-page-action` of its buttons. */
  action: string;
  /** The keys that run it, as `KeyHint` takes them (`j`, `down`, `shift+tab`, `D`). */
  keys: string[];
  /** The keys its hint shows; `keys` by default. */
  hintKeys?: string[];
  label: string | ((ctx: C) => string);
  /** Runs without a hint, as a hint's other half (`k` beside `j`). */
  hidden?: boolean;
  /** Whether it applies now, to the selected item in its state. */
  when?: (ctx: C) => boolean;
  /** Also runs from the page's filter field. */
  inFilter?: boolean;
  /** Also runs from any field (`run` returning `false` leaves the key to the next entry). */
  inFields?: boolean;
  /** Does it; `false` leaves the key to the browser. `option` is the confirmation's checkbox, `programs` what its `lookup` listed. */
  run: (ctx: C, e: KeyboardEvent<HTMLElement> | null, option: boolean, programs?: RunningProgram[]) => void | false;
  confirm?: (ctx: C) => ConfirmSpec;
}

export type PageKeyTable<C> = readonly PageKey<C>[];

/** A footer hint. */
export interface PageHint {
  action: string;
  keys: string[];
  label: string;
}

/** What the test hook reports of the shown page's table. */
export interface PageKeyInfo {
  action: string;
  keys: string[];
  label: string;
  /** Whether it applies now. */
  applies: boolean;
}

// Controls that take keys themselves, menu triggers' typeahead included.
export const OWN_KEYS =
  'input, textarea, select, [role="switch"], [contenteditable="true"], [role="combobox"], [role="listbox"], [role="menu"], [aria-haspopup="listbox"], [aria-haspopup="menu"], [aria-haspopup="true"]';
/** A page's filter field, whose `inFilter` entries still run. */
export const FILTER_FIELD = '[data-page-filter]';
/** Where keys belong to an agent's terminal or chat, or an editor. */
const OTHERS = '[data-task-agent], [data-page-editor]';
/** Dialogs a page renders inside itself (New doc, confirmations) keep their keys. */
export const DIALOGS = 'dialog, [role="dialog"], [role="alertdialog"]';

/** Whether the event is the key `name` (`shift+tab`, `D`, `space`). */
export function matchesKey(e: KeyboardEvent<HTMLElement>, name: string): boolean {
  const { key, modifiers } = hintKey(name);
  if (e.ctrlKey !== modifiers.ctrlKey || e.altKey !== modifiers.altKey || e.metaKey) return false;
  // A letter's case says Shift; other keys name it.
  const letter = key.length === 1 && key.toLowerCase() !== key.toUpperCase();
  if (!letter && key.length === 1 && !modifiers.shiftKey) return e.key === key;
  if (!letter && e.shiftKey !== modifiers.shiftKey) return false;
  return e.key === key;
}

export const labelOf = <C>(entry: PageKey<C>, ctx: C) =>
  typeof entry.label === 'string' ? entry.label : entry.label(ctx);

export const applies = <C>(entry: PageKey<C>, ctx: C) => !entry.when || entry.when(ctx);

/** The entries the key may run, in order; a field keeps its keys but for entries that run there. */
export function entriesFor<C>(table: PageKeyTable<C>, ctx: C, e: KeyboardEvent<HTMLElement>): PageKey<C>[] {
  const target = e.target as Element;
  if (target.closest(OTHERS) || target.closest(DIALOGS)) return [];
  const field = target.closest(OWN_KEYS);
  const filter = !!field && !!target.closest(FILTER_FIELD);
  return table.filter(
    (entry) =>
      (!field || entry.inFields || (filter && entry.inFilter)) &&
      entry.keys.some((key) => matchesKey(e, key)) &&
      applies(entry, ctx),
  );
}

export function hintsOf<C>(table: PageKeyTable<C>, ctx: C): PageHint[] {
  return table
    .filter((entry) => !entry.hidden && applies(entry, ctx))
    .map((entry) => ({ action: entry.action, keys: entry.hintKeys ?? entry.keys, label: labelOf(entry, ctx) }));
}

export function infoOf<C>(table: PageKeyTable<C>, ctx: C): PageKeyInfo[] {
  return table.map((entry) => ({
    action: entry.action,
    keys: entry.keys,
    label: labelOf(entry, ctx),
    applies: applies(entry, ctx),
  }));
}

const TABBABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
const SECTION = '[data-page-section]';

/** The innermost section holding `el`: sections may nest (the epic page's panel in the Epics detail). */
export const sectionOf = (el: Element) => el.closest<HTMLElement>(SECTION);

/** A section's focusable controls in Tab order, without an agent's terminal or chat or a nested section's. */
export function tabbables(section: HTMLElement): HTMLElement[] {
  return [...section.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) =>
      !el.matches(':disabled') &&
      !el.closest(OTHERS) &&
      sectionOf(el) === section &&
      el.tabIndex >= 0 &&
      el.checkVisibility(),
  );
}

/**
 * Where Tab or Shift+Tab goes among a page's sections (`[data-page-section]`
 * in `root`): a section marked `data-page-section-tabs` keeps Tab between its
 * own controls up to its ends; any other is left whole. Returns the section
 * to focus, `'page'` past either end, or null to leave the key to the browser.
 */
export function sectionStep(root: HTMLElement, from: Element, back: boolean): HTMLElement | 'page' | null {
  const sections = [...root.querySelectorAll<HTMLElement>(SECTION)].filter((s) => s.checkVisibility());
  const section = sectionOf(from);
  const index = section ? sections.indexOf(section) : -1;
  if (!section || index < 0) return null;
  if (section.hasAttribute('data-page-section-tabs')) {
    const inner = tabbables(section);
    const at = inner.indexOf(from as HTMLElement);
    const atEnd = back ? from === section || at === 0 : inner.length === 0 || at === inner.length - 1;
    // Within, the browser moves on; from the section itself, too, unless it has nothing to move to.
    if (!atEnd && (at >= 0 || (from === section && !back))) return null;
  }
  return sections[index + (back ? -1 : 1)] ?? 'page';
}

/**
 * The control Tab or Shift+Tab reaches within `from`'s section, where
 * `sectionStep` leaves the key to the browser: a synthetic Tab (a tapped
 * hint) moves no focus, so it moves there itself.
 */
export function controlStep(root: HTMLElement, from: Element, back: boolean): HTMLElement | null {
  const section = sectionOf(from);
  if (!section || !root.contains(section)) return null;
  const inner = tabbables(section);
  if (from === section) return back ? null : (inner[0] ?? null);
  const at = inner.indexOf(from as HTMLElement);
  return at < 0 ? null : (inner[at + (back ? -1 : 1)] ?? null);
}

/** A row's links to related pages (`tasks/References.tsx`). */
export const REFERENCE = '[data-reference]';

/** Moves focus along a row: its own button, then its `links`. */
export function stepRow(row: Element | null | undefined, links: string, by: 1 | -1) {
  if (!row) return;
  const own = row.querySelector<HTMLElement>('button');
  const stops = [...(own ? [own] : []), ...row.querySelectorAll<HTMLElement>(links)];
  const at = stops.findIndex((el) => el === document.activeElement);
  const next = at < 0 ? stops[by > 0 ? 1 : 0] : stops[Math.max(0, Math.min(stops.length - 1, at + by))];
  next?.focus();
}

/** The ID of the list row with focus, named by `attribute`: focus can be on a link in an unselected one. */
export function focusedRow(attribute: string): number | null {
  const row = document.activeElement?.closest(`[data-page-section="list"] [${attribute}]`);
  return row ? Number(row.getAttribute(attribute)) : null;
}

/** The keys of a list row's references. `row` is the one they act on, if it has any. */
export function referenceKeys<C extends { inReference: boolean }>(row: (ctx: C) => Element | null): PageKey<C>[] {
  const links = (ctx: C) => !!row(ctx)?.querySelector(REFERENCE);
  return [
    {
      action: 'row-reference-previous',
      keys: ['left'],
      label: 'links',
      hidden: true,
      when: links,
      run: (ctx) => stepRow(row(ctx), REFERENCE, -1),
    },
    {
      action: 'row-reference-next',
      keys: ['right'],
      hintKeys: ['left', 'right'],
      label: 'links',
      when: links,
      run: (ctx) => stepRow(row(ctx), REFERENCE, 1),
    },
    {
      action: 'row-reference-open',
      keys: ['enter'],
      label: 'go there',
      when: (ctx) => ctx.inReference,
      run: () => document.activeElement?.closest<HTMLElement>(REFERENCE)?.click(),
    },
  ];
}

/** A click on list whitespace lands on the section instead of its selected row. */
export function focusListSelection(event: MouseEvent<HTMLElement>) {
  const list = event.currentTarget;
  if (document.activeElement === list && !(event.target as Element).closest(TABBABLE)) {
    sectionTarget(list)?.focus({ preventScroll: true });
  }
}

/** The section's marked element (the selected row) or the control in it. */
function sectionTarget(section: HTMLElement) {
  const marked = [...section.querySelectorAll<HTMLElement>('[data-page-section-focus]')].find(
    (el) => sectionOf(el) === section,
  );
  return marked?.matches(TABBABLE) ? marked : marked?.querySelector<HTMLElement>(TABBABLE);
}

export function focusSection(section: HTMLElement) {
  const target = sectionTarget(section) ?? section;
  target.focus();
  target.scrollIntoView({ block: 'nearest' });
}

/**
 * Whether focus dropped out of the page or was left on the view or on a section itself, as when a dialog closes
 * before the next selection shows.
 */
export function focusIsLoose(...sections: (Element | null)[]) {
  const active = document.activeElement;
  return !active || active === document.body || active.matches('[data-pages-view]') || sections.includes(active);
}

// The shown page's table, for browser tests (`expectActionKeys`).
let shownTable: (() => PageKeyInfo[]) | null = null;

/** Publishes the shown page's table to the test hook; null clears it. */
export function publishTable(read: (() => PageKeyInfo[]) | null) {
  shownTable = read;
}

if (import.meta.env.VITE_OODI_TEST)
  (window as { __oodiPageKeys?: () => PageKeyInfo[] | null }).__oodiPageKeys = () => shownTable?.() ?? null;
