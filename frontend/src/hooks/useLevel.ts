import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType, type NavigationType } from 'react-router-dom';
import { entryNow, levelNow, placeNow, steps, type Entry } from '../lib/steps';
import { PHONE_QUERY } from '../lib/touch';

/** Those that show, by name, the last one on top. The entry is the top one's, which it takes by `enter`. */
const shown = new Map<string, () => void>();
const top = () => [...shown.keys()].pop();

/**
 * While `active`, it is a level over the place. `close` may refuse, or go up a level inside it.
 * Returns what to call before it closes for another place that Back returns from: it makes sure that
 * the level has its entry, and passes its key.
 */
export function useLevel(name: string, close: () => void, active = true) {
  const navigate = useNavigate();
  const { key } = useLocation();
  const type = useNavigationType();
  const latest = useRef({ navigate, close });
  latest.current = { navigate, close };

  const take = useCallback(() => {
    const at = levelNow();
    if (at?.name === name) return;
    const { pathname, search } = window.location;
    latest.current.navigate(pathname + search, {
      replace: !!at,
      state: { ...entryNow()?.usr, level: { name, place: placeNow() } },
    });
  }, [name]);
  const enter = useCallback(() => steps.after(() => top() === name && take()), [name, take]);

  useEffect(() => {
    // Not by a hook, as turning a phone can match a tablet for a moment.
    if (!active || !window.matchMedia(PHONE_QUERY).matches) return;
    shown.set(name, enter);
    enter();
    return () => {
      shown.delete(name);
      // What closed it may go elsewhere right after.
      window.setTimeout(() =>
        steps.after(() => {
          const next = top();
          if (next) shown.get(next)!();
          else if (levelNow()?.name === name) latest.current.navigate(-1);
        }),
      );
    };
  }, [name, active, enter]);

  const { key: place } = usePlaceEntry();
  const seen = useRef({ key, place });
  useEffect(() => {
    const last = seen.current;
    if (last.key === key) return;
    seen.current = { key, place };
    if (!active || !shown.has(name)) return;
    const at = levelNow();
    if (at && shown.has(at.name)) return;
    // The place under it got another address, such as a renamed window's.
    if (type === 'REPLACE') return enter();
    // Back closes only the top one.
    if (type === 'POP' && last.place === place && top() !== name) return;
    latest.current.close();
    // It may stay, such as Settings with changes to keep.
    window.setTimeout(enter);
  }, [key, place, type, name, active, enter]);

  return useCallback(
    (keep: (entry: string) => void) => {
      if (!shown.has(name)) return;
      steps.after(() => {
        take();
        keep(entryNow()!.key!);
      });
    },
    [name, take],
  );
}

/** Opens the level of an entry come back to, by `reopen`. Others only showed once, so Back passes them. */
export function useLevels(reopen: Record<string, () => void>) {
  const navigate = useNavigate();
  const { key } = useLocation();
  const latest = useRef({ navigate, reopen });
  latest.current = { navigate, reopen };
  useEffect(() => {
    const timer = window.setTimeout(() =>
      steps.after(() => {
        const at = levelNow();
        if (!at || shown.has(at.name)) return;
        const { navigate, reopen } = latest.current;
        if (reopen[at.name]) reopen[at.name]();
        else navigate(-1);
      }),
    );
    return () => window.clearTimeout(timer);
  }, [key]);
}

/** The router key of the level's own entry. Null before it has one, and where it has none. */
export function useLevelEntry(name: string): string | null {
  const { key, state } = useLocation();
  return (state as Entry['usr'])?.level?.name === name ? key : null;
}

/** The place's router key, also under a level, and how it was come to. */
export function usePlaceEntry(): { key: string; type: NavigationType } {
  const { key: own, state } = useLocation();
  const type = useNavigationType();
  const key = (state as Entry['usr'])?.level?.place ?? own;
  const arrival = useRef({ key, type });
  if (arrival.current.key !== key) arrival.current = { key, type };
  return arrival.current;
}
