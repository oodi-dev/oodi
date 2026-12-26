import { useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CornerDownLeft, KeyboardOff, PanelBottomClose } from 'lucide-react';
import { paneSurface, useStore } from '../state/store';
import { useArmedKeys } from '../hooks/useArmedKeys';
import { hideLabel, hideSurface } from '../lib/hideSurface';
import { CONFIG_DEFAULTS, getPrefix } from '../state/configDefaults';
import { parsePrefix } from '../lib/prefixKey';
import { hideKeyboard, pressKey } from '../lib/touchKeys';
import type { ClientMessage } from '../protocol/messages';
import { Button, IconButton, type ButtonProps } from '../ui/Button';
import { Text } from '../ui/Text';

const ARROWS = [
  { key: 'ArrowLeft', label: 'Left', icon: ArrowLeft },
  { key: 'ArrowDown', label: 'Down', icon: ArrowDown },
  { key: 'ArrowUp', label: 'Up', icon: ArrowUp },
  { key: 'ArrowRight', label: 'Right', icon: ArrowRight },
];

/**
 * On tablets, keys their keyboards lack, and Enter for when the keyboard is hidden. Ctrl and
 * Alt apply to the next key, from here or the keyboard. Phones have `PhoneKeys`.
 */
export function MobileKeyBar({ sessionId, send }: { sessionId: string; send: (message: ClientMessage) => void }) {
  const config = useStore((state) => state.config);
  const prefixActive = useStore((state) => state.prefixActive);
  // What covers the shown pane, which a double Esc hides on a keyboard.
  const surface = useStore((state) => paneSurface(state, state.getShownPaneId(sessionId)));
  const [ctrl, setCtrl] = useState(false);
  const [alt, setAlt] = useState(false);
  const prefix = parsePrefix(getPrefix(config)) ?? parsePrefix(CONFIG_DEFAULTS.prefix)!;

  const disarm = () => {
    setCtrl(false);
    setAlt(false);
  };
  const press = (key: string) => {
    pressKey(sessionId, key, { ctrlKey: ctrl, altKey: alt });
    disarm();
  };
  useArmedKeys({
    armed: ctrl || alt || prefixActive,
    // Keys typed after the prefix reach useKeybindings themselves.
    hardware: ctrl || alt,
    press,
    disarm: () => {
      disarm();
      useStore.getState().setPrefixActive(false);
    },
  });

  // Tight keys, so a small tablet fits them all without scrolling.
  const look = { size: 'sm', variant: 'ghost', className: 'px-1' } satisfies Partial<ButtonProps>;
  const text = (label: string, props: ButtonProps) => (
    <Button {...look} {...props}>
      <Text variant="inherit" mono>
        {label}
      </Text>
    </Button>
  );
  return (
    <div
      className="flex items-center gap-1 p-1 pointer-coarse:py-0"
      role="group"
      aria-label="Terminal keys"
      // Keep the keyboard open: taps here mustn't take focus from the terminal.
      // Not on pointerdown, which cancels a tap's click in WebKit.
      onMouseDown={(event) => event.preventDefault()}
    >
      {/* Scroll sideways rather than truncate the keys. As high as a finger needs, which it would cut off. */}
      <div className="flex min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden pointer-coarse:min-h-11">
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
              : pressKey(sessionId, prefix.key, { ctrlKey: prefix.ctrl, altKey: prefix.alt }),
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
      </div>
      <IconButton label="Hide keyboard" tooltip={false} size="sm" icon={<KeyboardOff />} onClick={hideKeyboard} />
    </div>
  );
}
