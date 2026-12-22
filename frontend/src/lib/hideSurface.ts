import type { ClientMessage } from '../protocol/messages';
import { useStore, type PaneSurface } from '../state/store';

const NAMES: Record<PaneSurface, string> = {
  browser: 'browser',
  vscode: 'VS Code',
  neovim: 'Neovim',
  native: 'editor',
  chat: 'chat',
};

/** The label of a control that hides `surface`. */
export const hideLabel = (surface: PaneSurface) => `Hide ${NAMES[surface]}`;

/** Hides what covers the pane. Its server, files, and chat keep running. */
export function hideSurface(surface: PaneSurface, paneId: string, send: (message: ClientMessage) => void) {
  const state = useStore.getState();
  if (surface === 'native') send({ type: 'editor_view', pane_id: paneId, op: { kind: 'hide' } });
  else if (surface === 'chat') state.toggleChat(paneId, false);
  else state.hideEditorSurfaces(paneId);
}
