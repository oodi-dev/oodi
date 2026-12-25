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
    const options = { capture: true, signal: controller.signal };
    const on = (type: 'pointerdown' | 'pointerup' | 'pointercancel', run: (event: PointerEvent) => void) =>
      window.addEventListener(type, (event) => event.isPrimary && run(event), options);
    on('pointerdown', (event) => {
      // Only the main button clicks.
      if (event.button !== 0) return;
      clearTimeout(timer);
      setPressed(true);
    });
    // A tap moves the focus and clicks only after this.
    on('pointerup', () => release(CLICK_MS));
    on('pointercancel', () => release(0));
    // No click follows, and a native menu can keep the pointerup.
    window.addEventListener('contextmenu', () => release(0), options);
    // Once it has run.
    window.addEventListener('click', () => release(0), options);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  return held.current;
}
