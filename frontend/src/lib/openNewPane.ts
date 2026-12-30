import { findPaneState, useStore } from '../state/store';
import { placeNow } from './steps';

const PANE_MS = 10_000;

/** Open the new pane once its snapshot arrives, unless the user has gone elsewhere. */
export async function openNewPane(created: Promise<string | null>) {
  const from = placeNow();
  const paneId = await created;
  if (!paneId) return;
  const show = () => {
    const here = placeNow() === from;
    if (here && !findPaneState(useStore.getState(), paneId)) return;
    clearTimeout(timer);
    unsubscribe();
    if (here) useStore.getState().navigateToPane(paneId);
  };
  // The pane may come after the answer.
  const unsubscribe = useStore.subscribe(show);
  const timer = setTimeout(unsubscribe, PANE_MS);
  show();
}
