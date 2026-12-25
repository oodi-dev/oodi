import { useEffect, useRef } from 'react';
import { takesKeys } from '../lib/touchKeys';

/**
 * While armed, the next character typed on an on-screen keyboard goes to `press` instead, such as
 * with an on-screen Ctrl. Longer text, a suggestion, goes through and calls `disarm`.
 */
export function useArmedKeys({
  armed,
  hardware = armed,
  press,
  disarm,
}: {
  armed: boolean;
  /** Whether it also takes key events. */
  hardware?: boolean;
  press: (key: string) => void;
  disarm: () => void;
}) {
  const latest = useRef({ press, disarm });
  latest.current = { press, disarm };
  useEffect(() => {
    if (!armed) return;
    let waiting = true;
    const take = (event: Event, key: string) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      waiting = false;
      latest.current.press(key);
    };
    const typed = (event: Event, text: string | null): text is string => {
      if (!waiting || !text || !takesKeys(event.target)) return false;
      if ([...text].length === 1) return true;
      waiting = false;
      latest.current.disarm();
      return false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!hardware || !event.isTrusted || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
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
  }, [armed, hardware]);
}
