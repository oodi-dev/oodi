import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType, type NavigationType } from 'react-router-dom';
import { PHONE_QUERY } from '../lib/touch';

/**
 * What a phone shows over a place, such as Settings or Find, is an entry of its own in the browser's
 * history, with the place's address. So Back, a swipe, and Android's Back close it first.
 */
interface Level {
  name: string;
  /** The router key of the place under it. */
  place: string;
}

interface Entry {
  key?: string;
  usr?: { level?: Level } | null;
}

/** From the browser, as the router's state can be a render behind. */
const entryNow = () => window.history.state as Entry | null;
export const levelNow = () => entryNow()?.usr?.level;
/** `usePlaceEntry`'s key now, for what ends after its page may be gone. */
export const placeNow = () => levelNow()?.place ?? entryNow()?.key ?? 'default';

/** By name, those that show. */
const shown = new Set<string>();
/** A level's entry is being left, which takes the browser a moment. */
let leaving = false;

/** While `active`, it is a level over the place. `close` may refuse, or go up a level inside it. */
export function useLevel(name: string, close: () => void, active = true) {
  const navigate = useNavigate();
  const { key } = useLocation();
  const type = useNavigationType();
  const latest = useRef({ navigate, close });
  latest.current = { navigate, close };

  const enter = useCallback(() => {
    if (leaving) return;
    const at = levelNow();
    if (at?.name === name) return;
    const entry = entryNow();
    const { pathname, search } = window.location;
    latest.current.navigate(pathname + search, {
      replace: !!at,
      state: { ...entry?.usr, level: { name, place: at?.place ?? entry?.key ?? 'default' } },
    });
  }, [name]);

  useEffect(() => {
    // Not by a hook, as turning a phone can match a tablet for a moment.
    if (!active || !window.matchMedia(PHONE_QUERY).matches) return;
    shown.add(name);
    enter();
    return () => {
      shown.delete(name);
      // What closed it may go elsewhere right after.
      window.setTimeout(() => {
        if (shown.has(name) || levelNow()?.name !== name) return;
        leaving = true;
        latest.current.navigate(-1);
      });
    };
  }, [name, active, enter]);

  const seen = useRef(key);
  useEffect(() => {
    if (seen.current === key) return;
    seen.current = key;
    if (!active || !shown.has(name)) return;
    // Opened again meanwhile. `useLevels` ends the leaving after this.
    if (leaving) return void window.setTimeout(() => shown.has(name) && enter());
    if (levelNow()?.name === name) return;
    // The place under it got another address, such as a renamed window's.
    if (type === 'REPLACE') return enter();
    latest.current.close();
    // It may stay, such as Settings with changes to keep.
    window.setTimeout(() => shown.has(name) && enter());
  }, [key, type, name, active, enter]);
}

/** Opens the level of an entry come back to, by `reopen`. Others only showed once, so Back passes them. */
export function useLevels(reopen: Record<string, () => void>) {
  const navigate = useNavigate();
  const { key } = useLocation();
  const latest = useRef({ navigate, reopen });
  latest.current = { navigate, reopen };
  useEffect(() => {
    leaving = false;
    const timer = window.setTimeout(() => {
      const at = levelNow();
      if (!at || shown.has(at.name)) return;
      const { navigate, reopen } = latest.current;
      if (reopen[at.name]) reopen[at.name]();
      else {
        leaving = true;
        navigate(-1);
      }
    });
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
