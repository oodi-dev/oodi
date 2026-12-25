import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { usePlaceEntry } from './useLevel';

/** By history entry, newest last. */
class Entries<T> {
  private entries = new Map<string, T>();
  get(key: string) {
    return this.entries.get(key);
  }
  delete(key: string) {
    this.entries.delete(key);
  }
  set(key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > 200) this.entries.delete(this.entries.keys().next().value!);
  }
}

const kept = new Entries<unknown>();
/** For `useKept` of `entry`. */
export const keep = (entry: string, name: string, value: unknown) => kept.set(`${entry}/${name}`, value);
const scrolls = new Entries<Map<string, number>>();

/**
 * State that is still there after Back, such as an expanded list. Its component mounts anew per place.
 * `entry` is another entry's key than the place's, or null while there is none to keep it for.
 * The last function forgets it, for when the entry is closed.
 */
export function useKept<T>(name: string, initial: T, entry?: string | null): [T, (value: T) => void, () => void] {
  const place = usePlaceEntry().key;
  const id = entry === null ? null : `${entry ?? place}/${name}`;
  const [value, setValue] = useState(() => (id === null || kept.get(id) === undefined ? initial : (kept.get(id) as T)));
  const set = useCallback(
    (next: T) => {
      if (id !== null) kept.set(id, next);
      setValue(next);
    },
    [id],
  );
  // Typed before the entry was there.
  const last = useRef(id);
  useLayoutEffect(() => {
    if (last.current === id) return;
    last.current = id;
    if (id !== null) kept.set(id, value);
  }, [id, value]);
  const forget = useCallback(() => {
    if (id !== null) kept.delete(id);
  }, [id]);
  return [value, set, forget];
}

/** How long a list may still grow to where it was. */
const RESTORE_MS = 3000;

/**
 * Restores after Back how far each `[data-keep-scroll]` in `ref` had scrolled. A place opened
 * anew starts at its top. `active` is whether it shows.
 */
export function useKeptScroll(ref: RefObject<HTMLElement | null>, active: boolean) {
  const { key, type } = usePlaceEntry();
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
