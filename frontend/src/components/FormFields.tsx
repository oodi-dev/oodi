import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { recordedKey } from '../lib/keyEditor';
import { TOUCH_QUERY } from '../lib/touch';
import { TextInput } from '../ui/Field';
import { KeyCap } from '../ui/KeyCap';
import { ListRow } from '../ui/ListRow';
import { Text } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

/**
 * A binding shown as its key cap; click it, then press the new key. Escape
 * cancels. Touch screens type the key into an input, which opens the keyboard.
 */
export function KeyBindField({
  label,
  value,
  note,
  onChange,
}: {
  label: string;
  value: string;
  /** Why the key doesn't run it somewhere: another action took it. */
  note?: string;
  onChange: (key: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const touch = useMediaQuery(TOUCH_QUERY);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!recording) return;
    // Window capture runs before the keybinding hook and the dialog's Escape handling.
    const onKeyDown = (e: KeyboardEvent) => {
      // Android keyboards send Unidentified; the touch input reads their text.
      if (MODIFIER_KEYS.has(e.key) || e.key === 'Unidentified' || e.isComposing) return;
      // Cmd chords stay the browser's, and recording goes on.
      const key = recordedKey(e);
      if (key === null) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key !== 'Escape') onChange(key);
      setRecording(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording, onChange]);

  if (touch && recording)
    return (
      <li>
        <TextInput
          ref={inputRef}
          autoCorrect="off"
          autoCapitalize="off"
          label={`Type a key for ${label}`}
          size="sm"
          value=""
          placeholder={`${label}: type a key…`}
          autoComplete="off"
          onChange={(typed) => {
            const key = [...typed].pop();
            if (key) onChange(key);
            setRecording(false);
          }}
          onBlur={() => setRecording(false)}
          hideLabel
        />
      </li>
    );

  return (
    <ListRow
      title={<Text>{label}</Text>}
      description={
        note && !recording ? (
          <Text data-key-taken variant="supporting">
            {note}
          </Text>
        ) : undefined
      }
      onClick={() => {
        if (!touch) return setRecording((current) => !current);
        // iOS opens the keyboard only for focus taken during the tap.
        flushSync(() => setRecording(true));
        inputRef.current?.focus();
      }}
      onBlur={() => setRecording(false)}
      actionLabel={recording ? `Press a key for ${label}` : `Change key for ${label}`}
      meta={
        recording ? (
          <Text color="accent">Press a key…</Text>
        ) : value ? (
          <KeyCap keys={value} />
        ) : (
          <Text color="secondary">Unbound</Text>
        )
      }
    />
  );
}
