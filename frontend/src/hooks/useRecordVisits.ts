import { useEffect, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../state/store';
import { ladderOf, type Place } from '../lib/ladder';
import { currentPlace, recordRecent, type RecentItem } from '../lib/recent';

const subscribeVisibility = (callback: () => void) => {
  document.addEventListener('visibilitychange', callback);
  return () => document.removeEventListener('visibilitychange', callback);
};
const isVisible = () => document.visibilityState !== 'hidden';

/** Let intermediate windows pass. Pane focus leaves the place and its timer alone. */
export function useRecordVisits(pathname: string) {
  const visit = useStore(useShallow((s) => currentPlace(ladderOf(s), pathname, s.allSessions)));
  const visible = useSyncExternalStore(subscribeVisibility, isVisible);
  useEffect(() => {
    if (!visible || !visit) return;
    const timer = setTimeout(() => record(visit), 300);
    return () => clearTimeout(timer);
  }, [visit, visible]);
}

function record(place: RecentItem) {
  const s = useStore.getState();
  const ladder = ladderOf(s);
  // Only slices the server has sent prove an item gone; a workspace may still be on its way.
  const gone = (item: Place) => {
    switch (item.kind) {
      case 'epic':
        return s.epicsLoaded && !ladder.step(item);
      case 'task':
        return s.tasksLoaded && !ladder.step(item);
      case 'workspace':
        return false;
      default:
        return s.allSessions.length > 0 && !ladder.step(item);
    }
  };
  recordRecent(place, ladder, gone);
}
