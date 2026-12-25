import { useEffect } from 'react';
import { isTouchPrimary } from '../lib/touch';
import { KeyboardMeter, setKeyboardOpen, takesText, type Viewport } from '../ui/keyboard';

/** Longer than a keyboard takes to go. */
const SETTLE_MS = 1000;

/**
 * Fit the app to the visual viewport on touch devices, and know its keyboard. iOS doesn't resize
 * the layout viewport for it; it scrolls the page to show the focused input, which would push the
 * panes under the keyboard. Android resizes both (`interactive-widget=resizes-content`).
 */
export function useVisualViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || !isTouchPrimary()) return;
    const root = document.documentElement;
    const meter = new KeyboardMeter();
    let settling = 0;
    let covered = false;
    const read = (): Viewport => ({
      width: root.clientWidth,
      page: root.clientHeight,
      // Unzoomed height: pinch zoom shrinks the viewport too, but mustn't resize panes.
      visible: viewport.height * viewport.scale,
      field: takesText(document.activeElement),
    });
    const show = (open: boolean) => {
      // The keyboard covers the home indicator: drop the bottom safe-area inset.
      if (open !== covered) {
        covered = open;
        if (open) root.style.setProperty('--btm-safe-bottom', '0px');
        else root.style.removeProperty('--btm-safe-bottom');
        setKeyboardOpen(open);
      }
    };
    const update = () => {
      const now = read();
      root.style.setProperty('--btm-viewport-height', `${now.visible}px`);
      show(meter.measure(now));
      if (window.scrollY) window.scrollTo(0, 0);
      clearTimeout(settling);
      settling = window.setTimeout(() => show(meter.settle(read())), SETTLE_MS);
    };
    // The focus may only move to another field.
    const left = () => window.setTimeout(update);
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', left);
    return () => {
      clearTimeout(settling);
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', left);
      setKeyboardOpen(false);
      root.style.removeProperty('--btm-viewport-height');
      root.style.removeProperty('--btm-safe-bottom');
    };
  }, []);
}
