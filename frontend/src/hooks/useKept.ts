import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';
import type { Entry } from '../lib/steps';
import { usePlaceEntry } from './useLevel';

/** By history entry, newest last. */
class Entries<T> {
  private entries = new Map<string, T>();
  get(key: string) {
    return this.entries.get(key);
  }
  set(key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > 200) this.entries.delete(this.entries.keys().next().value!);
  }
}

const kept = new Entries<unknown>();
const scrolls = new Entries<Map<string, number>>();

/** A tab switch replaces the entry, but each root keeps its first key for local state. */
function useKeptEntry() {
  const entry = usePlaceEntry();
  const { state, pathname } = useLocation();
  const key = (state as Entry['usr'])?.tabKeys?.[pathname] ?? entry.key;
  return { key, type: entry.type };
}

/** State that is still there after Back, such as an expanded list. Its component mounts anew per place. */
export function useKept<T>(name: string, initial: T): [T, (value: T) => void] {
  const id = `${useKeptEntry().key}/${name}`;
  const [value, setValue] = useState(() => (kept.get(id) === undefined ? initial : (kept.get(id) as T)));
  // A link can supply the initial filter before the user edits it.
  useEffect(() => {
    if (kept.get(id) === undefined) kept.set(id, initial);
  }, [id, initial]);
  const set = useCallback(
    (next: T) => {
      kept.set(id, next);
      setValue(next);
    },
    [id],
  );
  return [value, set];
}

/** How long a list may still grow to where it was. */
const RESTORE_MS = 3000;

/**
 * Restores after Back how far each `[data-keep-scroll]` in `ref` had scrolled. A place opened
 * anew starts at its top. `active` is whether it shows.
 */
export function useKeptScroll(ref: RefObject<HTMLElement | null>, active: boolean) {
  const { key, type } = useKeptEntry();
  const shown = useRef<string | null>(null);
  const restoring = useRef(false);

  // On each event that can precede leaving, as a quick tap comes before the last scroll event.
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const save = () => {
      if (restoring.current || !shown.current) return;
      const tops = new Map(scrolls.get(shown.current));
      for (const element of root.querySelectorAll<HTMLElement>('[data-keep-scroll]'))
        tops.set(element.dataset.keepScroll!, element.scrollTop);
      scrolls.set(shown.current, tops);
    };
    const options = { capture: true, passive: true };
    root.addEventListener('scroll', save, options);
    // The bar is outside some scrollers' roots.
    window.addEventListener('click', save, options);
    window.addEventListener('popstate', save, options);
    return () => {
      root.removeEventListener('scroll', save, options);
      window.removeEventListener('click', save, options);
      window.removeEventListener('popstate', save, options);
    };
  }, [ref, active]);

  useLayoutEffect(() => {
    const root = ref.current;
    shown.current = active ? key : null;
    if (!active || !root) return;
    const saved = scrolls.get(key);
    if (!saved && type === 'REPLACE') return;
    const apply = () => {
      let done = true;
      for (const element of root.querySelectorAll<HTMLElement>('[data-keep-scroll]')) {
        const top = saved?.get(element.dataset.keepScroll!) ?? 0;
        if (Math.abs(element.scrollTop - top) <= 1) continue;
        element.scrollTop = top;
        if (Math.abs(element.scrollTop - top) > 1) done = false;
      }
      return done;
    };
    if (apply()) return;
    // The rest of a list can still be on its way.
    restoring.current = true;
    const stop = () => {
      restoring.current = false;
      clearTimeout(timer);
      observer.disconnect();
      for (const event of READER) window.removeEventListener(event, stop, true);
    };
    const observer = new MutationObserver(() => {
      if (apply()) stop();
    });
    observer.observe(root, { subtree: true, childList: true });
    const timer = window.setTimeout(stop, RESTORE_MS);
    for (const event of READER) window.addEventListener(event, stop, true);
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, key, active]);
}

/** The reader's own moves end a restore. */
const READER = ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const;
