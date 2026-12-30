import { findPaneState, useStore } from '../state/store';
import { placeNow } from './steps';

const PANE_MS = 10_000;

/** Open the new pane once its snapshot arrives, unless the user has gone elsewhere. */
export async function openNewPane(created: Promise<string | null>) {
  const from = placeNow();
  const paneId = await created;
  if (!paneId || placeNow() !== from) return;
  // The request can finish before the snapshot. Keep New busy through both.
  if (!findPaneState(useStore.getState(), paneId)) {
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      };
      const unsubscribe = useStore.subscribe((state) => {
        if (placeNow() !== from || findPaneState(state, paneId)) stop();
      });
      const timer = setTimeout(stop, PANE_MS);
    });
  }
  if (placeNow() !== from) return;
  const state = useStore.getState();
  if (findPaneState(state, paneId)) state.navigateToPane(paneId);
  else state.showToast('The new pane hasn’t appeared yet.', 'info');
}
