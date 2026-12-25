import { useEffect, useRef, useState } from 'react';

/** How long a click can come after its press ends. A long press has none. */
const CLICK_MS = 500;

/**
 * `value`, unchanged from the start of a press until its click. For what sets a bar's height: a press moves the
 * focus, and if the content beside the bar then moves from under the pointer, the click is lost.
 */
export function useHeldInPress<T>(value: T): T {
  const [pressed, setPressed] = useState(false);
  const held = useRef(value);
  if (!pressed) held.current = value;
  useEffect(() => {
    let timer: number | undefined;
    const release = (delay: number) => {
      clearTimeout(timer);
      timer = window.setTimeout(() => setPressed(false), delay);
    };
    const controller = new AbortController();
    const on = (type: 'pointerdown' | 'pointerup' | 'pointercancel', run: () => void) =>
      window.addEventListener(type, (event) => event.isPrimary && run(), {
        capture: true,
        signal: controller.signal,
      });
    on('pointerdown', () => {
      clearTimeout(timer);
      setPressed(true);
    });
    // A tap moves the focus and clicks only after this.
    on('pointerup', () => release(CLICK_MS));
    on('pointercancel', () => release(0));
    // Once it has run.
    window.addEventListener('click', () => release(0), { capture: true, signal: controller.signal });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  return held.current;
}
