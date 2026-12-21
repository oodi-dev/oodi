import { useEffect, useState, useSyncExternalStore } from 'react';
import { useStore } from '../state/store';
import { placeOfPath } from '../lib/goTo';
import { ladderOf, type Place } from '../lib/ladder';
import {
  recordRecent,
  takeOpenedSession,
  visitedPlace,
  visitRecorder,
  windowOfPath,
  type RecentItem,
} from '../lib/recent';

const subscribeVisibility = (callback: () => void) => {
  document.addEventListener('visibilitychange', callback);
  return () => document.removeEventListener('visibilitychange', callback);
};
const isVisible = () => document.visibilityState !== 'hidden';

/** Records this tab's visits while it's visible (`visitRecorder`). */
export function useRecordVisits(pathname: string) {
  const visit = useStore((s) => {
    const here = placeOfPath(pathname, s.allSessions);
    // A window's URL before its window is listed (a new session) isn't a visit to the session.
    if (!here || (here.kind === 'session' && pathname.startsWith('/s/'))) return null;
    const place = visitedPlace(ladderOf(s), here);
    return place ? JSON.stringify(place) : null;
  });
  const shown = useStore((s) => {
    const at = windowOfPath(pathname, s.allSessions);
    return at ? `${at.win.id} ${at.pane?.id ?? ''}` : null;
  });
  const visible = useSyncExternalStore(subscribeVisibility, isVisible);
  const [recorder] = useState(() => visitRecorder(record, paneExists));
  useEffect(() => () => recorder.dispose(), [recorder]);

  useEffect(() => {
    const [win, pane] = shown?.split(' ') ?? [];
    recorder.update({
      visit: visit ? (JSON.parse(visit) as Place) : null,
      window: win ?? null,
      pane: pane || null,
      visible,
    });
  }, [recorder, visit, shown, visible]);
}

const paneExists = (id: string) =>
  useStore.getState().allSessions.some((s) => s.windows.some((w) => w.panes.some((p) => p.id === id)));

function record(place: Place) {
  const s = useStore.getState();
  const ladder = ladderOf(s);
  // A session opened as such already stands for the window it shows.
  const opened = takeOpenedSession();
  if (
    opened &&
    place.kind === 'window' &&
    s.allSessions.find((x) => x.id === opened)?.windows.some((w) => w.id === place.id)
  )
    return;
  // Only slices the server has sent prove an item gone; a workspace may still be on its way.
  const gone = (item: RecentItem) => {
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
  recordRecent(place, gone);
}
