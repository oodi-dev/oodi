// Not a text field's suggestions, which close as it loses focus.
const OPEN = '[role="menu"], [aria-haspopup][aria-expanded="true"]:not(input, textarea)';

/** Whether a menu or popover is open, which has the keyboard. */
export const menuOpen = () =>
  [...document.querySelectorAll(OPEN)].some((el) => el.checkVisibility({ visibilityProperty: true }));

/**
 * Calls `focus` in the next task, or once open menus have closed, unless
 * something else took focus meanwhile. Returns a function that cancels it.
 */
export function focusAfterMenus(focus: () => void): () => void {
  let timer = 0;
  let waited = false;
  const observer = new MutationObserver(() => schedule());
  const schedule = () => {
    window.clearTimeout(timer);
    // After a closing dialog or menu gives focus back.
    timer = window.setTimeout(() => {
      if (menuOpen()) {
        if (waited) return;
        waited = true;
        observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['aria-expanded'] });
        document.addEventListener('toggle', schedule, true);
        document.addEventListener('focusin', schedule);
        return;
      }
      const active = document.activeElement;
      // A closing sheet gives focus back later.
      if (waited && active?.closest('dialog, [role="menu"]')) return;
      stop();
      if (!waited || !active || active === document.body || active.matches('[aria-haspopup]')) focus();
    }, 0);
  };
  const stop = () => {
    window.clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener('toggle', schedule, true);
    document.removeEventListener('focusin', schedule);
  };
  schedule();
  return stop;
}
