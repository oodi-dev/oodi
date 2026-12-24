import { useLayoutEffect, type RefObject } from 'react';

/** A list or preview can replace its focused child without rendering the overlay again. */
export function useViewerFocus(ref: RefObject<HTMLElement | null>, active: boolean) {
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
        if (focused.isConnected) return;
        observer?.disconnect();
        if (document.activeElement === document.body) root.focus({ preventScroll: true });
      });
      observer.observe(root, { childList: true, subtree: true });
    };
    track();
    document.addEventListener('focusin', track);
    return () => {
      document.removeEventListener('focusin', track);
      observer?.disconnect();
    };
  }, [ref, active]);
}
