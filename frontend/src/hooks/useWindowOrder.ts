import { useSyncExternalStore } from 'react';
import type { SessionSnapshot } from '../generated/protocol';
import { getWindowSort } from '../state/configDefaults';
import { useStore } from '../state/store';
import { sortWindows, WINDOW_MRU_EVENT } from '../state/windowMru';

let mruVersion = 0;
window.addEventListener(WINDOW_MRU_EVENT, () => mruVersion++);

function subscribe(callback: () => void) {
  window.addEventListener(WINDOW_MRU_EVENT, callback);
  return () => window.removeEventListener(WINDOW_MRU_EVENT, callback);
}

/** The full display order, numbered as prefix 0–9 select windows. */
export function useWindowOrder(session: SessionSnapshot) {
  const sort = useStore((s) => getWindowSort(s.config));
  useSyncExternalStore(subscribe, () => mruVersion);
  return sortWindows(session.windows, sort);
}
