import { useLayoutEffect, type MouseEvent, type RefObject } from 'react';

/** The browser clicks the button for a physical key. A hint sends a viewer command instead. */
export function activatesViewerButton(event: KeyboardEvent) {
  return (
    event.isTrusted &&
    event.target instanceof HTMLButtonElement &&
    (event.key === 'Enter' || event.key === ' ') &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  );
}

/** Keep shortcuts working when a panel hides or replaces its focused child. */
export function useViewerFocus(ref: RefObject<HTMLElement | null>, active: boolean, selectPane: () => void) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    let observer: MutationObserver | undefined;
    const track = () => {
      observer?.disconnect();
      const focused = document.activeElement;
      if (
        !focused ||
        focused === root ||
        !root.contains(focused) ||
        focused.closest('dialog') !== root.closest('dialog')
      )
        return;
      observer = new MutationObserver(() => {
        if (focused.isConnected && focused.checkVisibility()) return;
        observer?.disconnect();
        // The browser may still be about to blur a hidden control.
        if (document.activeElement === document.body || document.activeElement === focused)
          root.focus({ preventScroll: true });
      });
      // Watch the path to the focused element, not every row in a live table.
      for (let node: Element | null = focused; node; node = node.parentElement) {
        observer.observe(node, { childList: true, attributeFilter: ['class', 'style', 'hidden'] });
        if (node === root) break;
      }
    };
    track();
    document.addEventListener('focusin', track);
    return () => {
      document.removeEventListener('focusin', track);
      observer?.disconnect();
    };
  }, [ref, active]);

  return (event: MouseEvent<HTMLElement>) => {
    selectPane();
    // The field focuses its own input on a press on the icon or padding.
    if (event.target instanceof Element && event.target.closest('[data-field], input, textarea')) return;
    event.currentTarget.focus();
  };
}
