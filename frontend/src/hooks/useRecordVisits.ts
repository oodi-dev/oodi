import { useEffect, useRef } from 'react';
import { useStore } from '../state/store';
import { placeOfPath } from '../lib/goTo';
import { ladderOf, type Place } from '../lib/ladder';
import { recordRecent, visitedPlace, windowOfPath, type RecentItem } from '../lib/recent';

/** How long a place stays shown before it counts as visited. */
const SETTLE_MS = 300;

/**
 * Records this tab's visits: the URL's place, as `visitedPlace` maps it, and a pane when the user
 * focuses a different pane in the window shown than the one it opened on.
 */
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
  const last = useRef<string | null>(null);

  // Once it has stayed a moment: opening a window passes through the session's active one first.
  useEffect(() => {
    if (!visit) return;
    const timer = setTimeout(() => record(JSON.parse(visit) as Place), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [visit]);

  useEffect(() => {
    const before = last.current?.split(' ');
    last.current = shown;
    const [win, pane] = shown?.split(' ') ?? [];
    // Panes focused elsewhere (another client) while this tab is hidden aren't visits here.
    if (!pane || !before || before[0] !== win || before[1] === pane || document.visibilityState === 'hidden') return;
    // Closing the focused pane moves focus without the user.
    const kept = useStore
      .getState()
      .allSessions.some((s) => s.windows.some((w) => w.panes.some((p) => p.id === before[1])));
    if (!kept) return;
    const timer = setTimeout(() => record({ kind: 'pane', id: pane }), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
}

function record(place: Place) {
  const s = useStore.getState();
  const ladder = ladderOf(s);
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
