import { useEffect, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CornerDownLeft, KeyboardOff, PanelBottomClose } from 'lucide-react';
import { chatInput, nativeEditorInput, paneSurface, terminalAt, useStore } from '../state/store';
import { hideLabel, hideSurface } from '../lib/hideSurface';
import { CONFIG_DEFAULTS, getPrefix } from '../state/configDefaults';
import { parsePrefix } from '../lib/prefixKey';
import { dispatchKey, type KeyModifiers } from '../lib/paneTerminal';
import { TEXT_FIELDS } from '../hooks/usePressHint';
import type { ClientMessage } from '../protocol/messages';
import { Button, IconButton, type ButtonProps } from '../ui/Button';
import { cn } from '../ui/cn';
import { Text } from '../ui/Text';

const ARROWS = [
  { key: 'ArrowLeft', label: 'Left', icon: ArrowLeft },
  { key: 'ArrowDown', label: 'Down', icon: ArrowDown },
  { key: 'ArrowUp', label: 'Up', icon: ArrowUp },
  { key: 'ArrowRight', label: 'Right', icon: ArrowRight },
];

// Inputs the key bar types into: pane terminals, the built-in Neovim, the browser, and `oodi` widgets.
const takesKeys = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest(
    '[data-pane-terminal], [data-nvim-input], [data-browser-input], [data-native-editor], [data-pane-widget]',
  ) !== null;

type Modifier = [boolean, (armed: boolean) => void];
export type Modifiers = [ctrl: Modifier, alt: Modifier];

/** Armed Ctrl and Alt for MobileKeyBar. */
export function useModifiers(): Modifiers {
  const ctrl = useState(false);
  const alt = useState(false);
  return [ctrl, alt];
}

/** iPhone keyboards have no dismiss key. */
export const hideKeyboard = () => (document.activeElement as HTMLElement | null)?.blur();

/**
 * Keys phone keyboards lack, and Enter for when the keyboard is hidden. Ctrl and
 * Alt apply to the next key, from here or the keyboard.
 */
export function MobileKeyBar({
  sessionId,
  send,
  layout = 'bar',
  modifiers,
}: {
  sessionId: string;
  send: (message: ClientMessage) => void;
  /** `panel` and `row` are the phone dock's: large keys, wrapping or in its compact row. */
  layout?: 'bar' | 'panel' | 'row';
  /** Armed Ctrl and Alt, from a parent that swaps layouts, so they survive the remount. */
  modifiers?: Modifiers;
}) {
  const config = useStore((state) => state.config);
  const prefixActive = useStore((state) => state.prefixActive);
  // What covers the shown pane, which a double Esc hides on a keyboard.
  const surface = useStore((state) => paneSurface(state, state.getShownPaneId(sessionId)));
  const own = useModifiers();
  const [[ctrl, setCtrl], [alt, setAlt]] = modifiers ?? own;
  const prefix = parsePrefix(getPrefix(config)) ?? parsePrefix(CONFIG_DEFAULTS.prefix)!;

  // To the focused terminal or Neovim, else what covers the shown pane.
  const pressKey = (key: string, modifiers: KeyModifiers) => {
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
    const pane = focused?.closest('[data-pane-terminal]');
    const term = terminalAt(pane);
    if (term) return term.pressKey(key, modifiers);
    if (state.popupShown) return state.terminals.get(state.popupShown.id)?.pressKey(key, modifiers);
    const paneId = state.getShownPaneId(sessionId);
    if (!paneId) return;
    const surface = paneSurface(state, paneId);
    const status = surface && document.querySelector(`[data-surface-status="${surface}"]`);
    if (status) return dispatchKey(status, key, modifiers);
    if (surface === 'native') {
      const input = nativeEditorInput(paneId);
      if (input) dispatchKey(input, key, modifiers);
      return;
    }
    if (surface === 'chat') {
      const input = chatInput(paneId);
      if (input) dispatchKey(input, key, modifiers);
      return;
    }
    if (surface === 'neovim') {
      const input = document.querySelector('[data-nvim-input]');
      if (input) dispatchKey(input, key, modifiers);
      return;
    }
    if (surface === 'browser') {
      const input = document.querySelector('[data-browser-input]');
      if (input) dispatchKey(input, key, modifiers);
      return;
    }
    // VS Code's iframe ignores synthetic keys; they mustn't reach the shell under it.
    if (surface === 'vscode') return;
    state.terminals.get(paneId)?.pressKey(key, modifiers);
  };

  const press = (key: string) => {
    pressKey(key, { ctrlKey: ctrl, altKey: alt });
    setCtrl(false);
    setAlt(false);
  };

  // While armed, the next character typed on the keyboard takes the modifiers, or the prefix's binding.
  useEffect(() => {
    if (!ctrl && !alt && !prefixActive) return;
    let armed = true;
    const take = (event: Event, key: string) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      armed = false;
      press(key);
    };
    // One character takes them; longer text (a suggestion) goes through and disarms them.
    const typed = (event: Event, text: string | null): text is string => {
      if (!armed || !text || !takesKeys(event.target)) return false;
      if ([...text].length === 1) return true;
      armed = false;
      setCtrl(false);
      setAlt(false);
      useStore.getState().setPrefixActive(false);
      return false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Keys typed after the prefix reach useKeybindings themselves.
      if (!(ctrl || alt) || !event.isTrusted || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) {
        return;
      }
      if ([...event.key].length === 1 && typed(event, event.key)) take(event, event.key);
    };
    // Android keyboards send text without key events, or compose it.
    const onBeforeInput = (event: InputEvent) => {
      if (event.inputType === 'insertText' && typed(event, event.data)) take(event, event.data);
    };
    const onCompositionEnd = (event: CompositionEvent) => {
      if (!typed(event, event.data)) return;
      // End the composition without its text, which goes as the key instead.
      const input = event.target as HTMLTextAreaElement;
      input.value = '';
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      take(event, event.data);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('beforeinput', onBeforeInput, true);
    window.addEventListener('compositionend', onCompositionEnd, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('beforeinput', onBeforeInput, true);
      window.removeEventListener('compositionend', onCompositionEnd, true);
    };
  }, [ctrl, alt, prefixActive]);

  // The phone layout's floating panel: large keys, wrapping; it hides the keyboard elsewhere.
  const panel = layout !== 'bar';
  const look = {
    size: panel ? 'lg' : 'sm',
    variant: 'ghost',
    // In the bar, tight keys, so a typical phone fits them all without scrolling.
    className: layout === 'row' ? 'h-10 min-h-0 min-w-10 px-2' : panel ? 'h-11 min-w-11' : 'px-1',
  } satisfies Partial<ButtonProps>;
  const text = (label: string, props: ButtonProps) => (
    <Button {...look} {...props}>
      <Text variant="inherit" mono>
        {label}
      </Text>
    </Button>
  );
  const keys = (
    <>
      {text('Esc', { onClick: () => press('Escape') })}
      {text('Tab', { onClick: () => press('Tab') })}
      {text('Ctrl', { 'aria-pressed': ctrl, onClick: () => setCtrl(!ctrl) })}
      {text('Alt', { 'aria-pressed': alt, onClick: () => setAlt(!alt) })}
      {ARROWS.map(({ key, label, icon: Icon }) => (
        <IconButton {...look} key={key} label={label} tooltip={false} icon={<Icon />} onClick={() => press(key)} />
      ))}
      <IconButton {...look} label="Enter" tooltip={false} icon={<CornerDownLeft />} onClick={() => press('Enter')} />
      {text(getPrefix(config), {
        'aria-label': `Prefix (${getPrefix(config)})`,
        'aria-pressed': prefixActive,
        onClick: () =>
          prefixActive
            ? useStore.getState().setPrefixActive(false)
            : pressKey(prefix.key, { ctrlKey: prefix.ctrl, altKey: prefix.alt }),
      })}
      {surface && (
        <IconButton
          {...look}
          label={hideLabel(surface)}
          tooltip={false}
          icon={<PanelBottomClose />}
          onClick={() => {
            const paneId = useStore.getState().getShownPaneId(sessionId);
            if (paneId) hideSurface(surface, paneId, send);
          }}
        />
      )}
    </>
  );
  // Keep the keyboard open: taps here mustn't take focus from the terminal.
  // Not on pointerdown, which cancels a tap's click in WebKit.
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();

  if (panel) {
    return (
      <div
        className={cn('flex items-center', layout === 'row' ? 'shrink-0 gap-0.5' : 'flex-wrap gap-1 p-1')}
        role="group"
        aria-label="Terminal keys"
        onMouseDown={keepFocus}
      >
        {keys}
      </div>
    );
  }
  return (
    <div
      className="flex items-center gap-1 p-1 pointer-coarse:py-0"
      role="group"
      aria-label="Terminal keys"
      onMouseDown={keepFocus}
    >
      {/* Scroll sideways rather than truncate the keys. As high as a finger needs, which it would cut off. */}
      <div className="flex min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden pointer-coarse:min-h-11">
        {keys}
      </div>
      {/* iPhone keyboards have no dismiss key. */}
      <IconButton label="Hide keyboard" tooltip={false} size="sm" icon={<KeyboardOff />} onClick={hideKeyboard} />
    </div>
  );
}
