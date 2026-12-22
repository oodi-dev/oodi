import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import {
  applies,
  DIALOGS,
  entriesFor,
  FILTER_FIELD,
  hintsOf,
  infoOf,
  publishTable,
  REFERENCE,
  sectionOf,
  type PageHint,
  type PageKeyTable,
} from '../lib/pageKeys';
import { findFocusTarget, focusTargetOf, type FocusTarget, type PageReturn } from '../lib/pageReturn';

/** A page's keys as the pages take them: its handler and its footer hints. */
export interface ShownPageKeys {
  keyDown: (e: KeyboardEvent<HTMLElement>) => boolean;
  hints: PageHint[];
}

/** What `PagesView` gives its pages. */
export interface PageKeysHost {
  /** Shows the page's hints in the footer and sends it the view's keys; null on unmount. */
  register: (keys: ShownPageKeys | null) => void;
  /** Goes to the next or previous page, as Tab from the view does. */
  cyclePage: (step: 1 | -1) => void;
  /** Gives the keyboard back to the view. */
  focusView: () => void;
  /** Before following a reference: Back restores the page's state and focuses `focus`. */
  remember: (focus: FocusTarget, state?: PageReturn) => void;
  /** Sets what `remember` keeps of the shown page. */
  keep: (state: PageReturn) => void;
  /** What to start with after Back to a remembered page. */
  restored: () => PageReturn | undefined;
}

export const PageKeysContext = createContext<PageKeysHost | null>(null);

export function usePageKeysHost(): PageKeysHost | null {
  return useContext(PageKeysContext);
}

/** A live update can move a focused reference to another group or remove its link. */
export function useReferenceFocus(root: RefObject<HTMLElement | null>) {
  const last = useRef<{ link: HTMLElement; target: FocusTarget } | null>(null);
  useLayoutEffect(() => {
    const was = last.current;
    if (!was || !root.current) return;
    const active = document.activeElement;
    const removed = active === document.body && !was.link.isConnected;
    const changed = active === was.link && was.link.getAttribute('href') !== was.target.href;
    if (active === was.link && !changed) return;
    last.current = null;
    if (removed || changed) findFocusTarget(root.current, was.target)?.focus();
  });
  return useCallback((element: Element | null) => {
    const link = element?.closest<HTMLElement>(REFERENCE);
    if (element && link !== last.current?.link) last.current = link ? { link, target: focusTargetOf(link) } : null;
  }, []);
}

/** The focused section of a page whose list and detail can replace each other. */
export function usePageFocus(root: RefObject<HTMLElement | null>, showList: boolean, showDetail: boolean) {
  const trackReference = useReferenceFocus(root);
  const host = usePageKeysHost();
  const [section, setSection] = useState<string | null>(null);
  const [inFilter, setInFilter] = useState(false);
  const [inEditorBar, setInEditorBar] = useState(false);
  const [inReference, setInReference] = useState(false);

  const updateFocus = (el: Element | null) => {
    // Dialogs keep the section that opened them.
    if (el?.closest(DIALOGS)) return;
    const target = el && root.current?.contains(el) ? el : null;
    trackReference(target);
    const name = target ? (sectionOf(target)?.dataset.pageSection ?? null) : null;
    const filter = !!target?.matches(`${FILTER_FIELD} input`);
    const editorBar = !!target?.closest('[data-epic-editor]') && !target.closest('[data-page-editor]');
    const reference = !!target?.closest(REFERENCE);
    if (name !== section) setSection(name);
    if (reference !== inReference) setInReference(reference);
    if (filter !== inFilter) setInFilter(filter);
    if (editorBar !== inEditorBar) setInEditorBar(editorBar);
  };

  // Removing a focused control can skip blur. A panel can also change sections under focus.
  const visible = section === 'list' ? showList : showDetail;
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) {
      // A surviving section restores its own focus when a row or control goes away.
      if (!section || visible) return;
      host?.focusView();
    }
    updateFocus(active);
  });

  const onBlur = (e: FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) updateFocus(e.relatedTarget);
  };
  return {
    section: visible ? section : null,
    inFilter: showList && inFilter,
    inEditorBar: showDetail && inEditorBar,
    inReference,
    updateFocus,
    onBlur,
  };
}

interface Asking<C> {
  action: string;
  overrides: Partial<C> | undefined;
  subject: string;
}

export interface PageKeys<C> extends ShownPageKeys {
  /** Runs an action as its key would, confirming first if it asks; `overrides` replace parts of the context. */
  run: (action: string, overrides?: Partial<C>) => void;
  /** The confirmation, to render. */
  confirm: React.ReactNode;
}

/**
 * Runs a page's key table (`lib/pageKeys.ts`): its key handler, its hints
 * for the footer, and the shared confirmation. With `register`, `PagesView`'s
 * footer shows the hints and its keys reach the handler; `publish`
 * shows the table to browser tests.
 */
export function usePageKeys<C>(
  table: PageKeyTable<C>,
  ctx: C,
  {
    register = false,
    publish = register,
    host: given,
    refocus = 'restore',
    fallback,
  }: {
    register?: boolean;
    publish?: boolean;
    /** The view, where the hook runs outside its pages' context (Live). */
    host?: PageKeysHost;
    /** Where focus goes after a confirmation: back where it was (else `fallback`), or to the view. */
    refocus?: 'restore' | 'view';
    /** Where focus goes when what had it is gone; the view by default. */
    fallback?: () => void;
  } = {},
): PageKeys<C> {
  const context = usePageKeysHost();
  const host = given ?? context;
  const latest = useRef({ table, ctx });
  latest.current = { table, ctx };
  const [asking, setAsking] = useState<Asking<C> | null>(null);
  // What had focus when the confirmation opened.
  const opener = useRef<HTMLElement | null>(null);
  // Whether a confirmation is open and not yet closed.
  const asked = useRef(false);
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;

  const start = useCallback((action: string, overrides?: Partial<C>, e?: KeyboardEvent<HTMLElement>) => {
    const { table, ctx } = latest.current;
    const entry = table.find((item) => item.action === action);
    const scoped = { ...ctx, ...overrides } as C;
    if (!entry || !applies(entry, scoped)) return false;
    if (entry.confirm) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      asked.current = true;
      setAsking({ action, overrides, subject: entry.confirm(scoped).subject });
      return true;
    }
    return entry.run(scoped, e ?? null, false) !== false;
  }, []);

  const keyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      const { table, ctx } = latest.current;
      // The first that runs; one returning false leaves the key to the next.
      for (const entry of entriesFor(table, ctx, e)) {
        if (!start(entry.action, undefined, e)) continue;
        e.preventDefault();
        return true;
      }
      return false;
    },
    [start],
  );
  const run = useCallback((action: string, overrides?: Partial<C>) => void start(action, overrides), [start]);

  // The confirmation stays while its action applies to the same subject.
  const entry = asking && table.find((item) => item.action === asking.action);
  const scoped = asking && ({ ...ctx, ...asking.overrides } as C);
  const spec = entry?.confirm && scoped && applies(entry, scoped) ? entry.confirm(scoped) : null;
  const shownSpec = spec && spec.subject === asking?.subject ? spec : null;
  const close = useCallback(() => {
    // Once: Escape may close it both by key and by the dialog's cancel.
    if (!asked.current) return;
    asked.current = false;
    setAsking(null);
    const was = opener.current;
    opener.current = null;
    // After the dialog returns focus to its trigger, so the view keeps its keys.
    requestAnimationFrame(() => {
      if (refocus === 'view') host?.focusView();
      else if (was?.isConnected && was.checkVisibility()) was.focus();
      else if (fallbackRef.current) fallbackRef.current();
      else host?.focusView();
    });
  }, [host, refocus]);
  useEffect(() => {
    // Its subject went away: closed, with focus given back as on a refusal.
    if (asking && !shownSpec) close();
  }, [asking, shownSpec, close]);
  const confirm = (
    <ConfirmDialog
      spec={shownSpec}
      onClose={close}
      onConfirm={(option, programs) => {
        if (entry && scoped) entry.run(scoped, null, option, programs);
        close();
      }}
    />
  );

  const hints = hintsOf(table, ctx);
  const signature = JSON.stringify(hints);
  // Stable while the hints are, so the view rerenders only when they change.
  const shown = useMemo<ShownPageKeys>(
    () => ({ keyDown, hints: JSON.parse(signature) as PageHint[] }),
    [keyDown, signature],
  );
  useEffect(() => {
    if (!register || !host) return;
    host.register(shown);
  }, [register, host, shown]);
  useEffect(() => {
    if (!register || !host) return;
    return () => host.register(null);
  }, [register, host]);
  useEffect(() => {
    if (!publish) return;
    publishTable(() => infoOf(latest.current.table, latest.current.ctx));
    return () => publishTable(null);
  }, [publish]);

  return { ...shown, run, confirm };
}
