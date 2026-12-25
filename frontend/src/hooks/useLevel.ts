import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType, type NavigationType } from 'react-router-dom';
import { correctPlace, entryNow, levelNow, placeNow, steps, type Entry } from '../lib/steps';
import { PHONE_QUERY } from '../lib/touch';

/** Those that show, by name, the last one on top. The entry is the top one's, which it takes by `enter`. */
const shown = new Map<string, () => void>();
const top = () => [...shown.keys()].pop();
/** A level that closed stays closed, so Back passes its entry. */
export const passesEntry = () => {
  const at = levelNow();
  return !!at && !shown.has(at.name);
};

/** While `active`, it is a level over the place. `close` may refuse, or go up a level inside it. */
export function useLevel(name: string, close: () => void, active = true) {
  const navigate = useNavigate();
  const { key } = useLocation();
  const type = useNavigationType();
  const latest = useRef({ navigate, close });
  latest.current = { navigate, close };

  const waits = useRef(false);
  const enter = useCallback(() => {
    waits.current = true;
    steps.after(() => {
      waits.current = false;
      const at = levelNow();
      if (top() !== name || at?.name === name) return;
      const { pathname, search } = window.location;
      latest.current.navigate(pathname + search, {
        replace: !!at,
        state: { ...entryNow()?.usr, level: { name, place: placeNow() } },
      });
    });
  }, [name]);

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
    // It opened after what changed the place.
    if (!active || !shown.has(name) || waits.current) return;
    const at = levelNow();
    if (at && shown.has(at.name)) return;
    // The place under it got another address.
    if (type === 'REPLACE') return enter();
    // Back closes only the top one.
    if (type === 'POP' && last.place === place && top() !== name) return;
    latest.current.close();
    // It may stay, such as Settings with changes to keep.
    window.setTimeout(enter);
  }, [key, place, type, name, active, enter]);
}

/** Leaves the entry of a level that a reload came to, and corrects the address of a place come back to. */
export function useLevels() {
  const navigate = useNavigate();
  const { key } = useLocation();
  const latest = useRef(navigate);
  latest.current = navigate;
  useEffect(() => correctPlace(latest.current), [key]);
  useEffect(() => {
    const timer = window.setTimeout(() =>
      steps.after(() => {
        if (passesEntry()) latest.current(-1);
      }),
    );
    return () => window.clearTimeout(timer);
  }, [key]);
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
