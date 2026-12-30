const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Animations are paused, or the system asks for less motion. */
export const isStill = () =>
  // On the server.
  typeof matchMedia === 'undefined' ||
  document.documentElement.hasAttribute('data-no-animations') ||
  matchMedia(REDUCED_MOTION).matches;

/** Calls back when that may have changed. */
export function watchMotion(changed: () => void) {
  const reduced = matchMedia(REDUCED_MOTION);
  const observer = new MutationObserver(changed);
  reduced.addEventListener('change', changed);
  observer.observe(document.documentElement, { attributeFilter: ['data-no-animations'] });
  return () => {
    reduced.removeEventListener('change', changed);
    observer.disconnect();
  };
}
