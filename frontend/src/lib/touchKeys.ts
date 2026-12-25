import { TEXT_FIELDS } from '../hooks/usePressHint';
import { chatInput, nativeEditorInput, paneSurface, terminalAt, useStore } from '../state/store';
import { dispatchKey, type KeyModifiers } from './paneTerminal';

/** What an on-screen key types into: pane terminals, the built-in Neovim, the browser, editors, and `oodi` widgets. */
export const takesKeys = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest(
    '[data-pane-terminal], [data-nvim-input], [data-browser-input], [data-native-editor], [data-pane-widget]',
  ) !== null;

/** iPhone keyboards have no dismiss key. */
export const hideKeyboard = () => (document.activeElement as HTMLElement | null)?.blur();

/** To the focused terminal or Neovim, else what covers the session's shown pane. */
export function pressKey(sessionId: string | null, key: string, modifiers: KeyModifiers) {
  const state = useStore.getState();
  const focused = document.activeElement;
  // Neovim, a pane widget, an editor's panel, or a text field such as pane search gets the key itself.
  if (
    focused instanceof HTMLElement &&
    (focused.dataset.nvimInput !== undefined ||
      focused.dataset.browserInput !== undefined ||
      focused.dataset.nativeEditor !== undefined ||
      focused.closest('[data-pane-widget], .cm-panels') ||
      (focused.matches(TEXT_FIELDS) && !focused.closest('[data-pane-terminal]')))
  ) {
    return dispatchKey(focused, key, modifiers);
  }
  const term = terminalAt(focused?.closest('[data-pane-terminal]'));
  if (term) return term.pressKey(key, modifiers);
  if (state.popupShown) return state.terminals.get(state.popupShown.id)?.pressKey(key, modifiers);
  const paneId = sessionId && state.getShownPaneId(sessionId);
  if (!paneId) return;
  const surface = paneSurface(state, paneId);
  if (!surface) return state.terminals.get(paneId)?.pressKey(key, modifiers);
  const status = document.querySelector(`[data-surface-status="${surface}"]`);
  if (status) return dispatchKey(status, key, modifiers);
  const input = {
    native: () => nativeEditorInput(paneId),
    chat: () => chatInput(paneId),
    neovim: () => document.querySelector('[data-nvim-input]'),
    browser: () => document.querySelector('[data-browser-input]'),
    // Its iframe ignores synthetic keys; they mustn't reach the shell under it.
    vscode: () => null,
  }[surface]();
  if (input) dispatchKey(input, key, modifiers);
}
