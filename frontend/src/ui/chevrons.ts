/** How long the chevrons rest on each column, in ms. */
export const CHEVRON_STEP = 92;

/**
 * Opacity of the dots on one chevron at a step. A chevron holds the dots of a
 * segment `width` columns wide with the same `x + |y - 1|`. Two pass, four
 * columns apart, each with a one-column wake.
 */
export function chevronOpacity(step: number, chevron: number, width: number) {
  const behind = (step % (width + 9)) - chevron;
  if (behind === 0 || behind === 4) return 0.3;
  if (behind === 1 || behind === 5) return 0.62;
  return 1;
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Draws a step, or solid dots for null. */
type Paint = (step: number | null) => void;

const plots = new Set<Paint>();
let timer: ReturnType<typeof setTimeout> | undefined;
let unwatch: (() => void) | undefined;

function tick() {
  clearTimeout(timer);
  const root = document.documentElement;
  const still = root.hasAttribute('data-no-animations') || matchMedia(REDUCED_MOTION).matches;
  const now = performance.now();
  for (const paint of plots) paint(still ? null : Math.floor(now / CHEVRON_STEP));
  if (!still) timer = setTimeout(tick, Math.ceil(CHEVRON_STEP - (now % CHEVRON_STEP)));
}

function watchMotion() {
  const reduced = matchMedia(REDUCED_MOTION);
  const observer = new MutationObserver(tick);
  reduced.addEventListener('change', tick);
  observer.observe(document.documentElement, { attributeFilter: ['data-no-animations'] });
  return () => {
    reduced.removeEventListener('change', tick);
    observer.disconnect();
  };
}

/** One timer moves all plots in step. It stops without plots or with animations off. */
export function animateChevrons(paint: Paint) {
  unwatch ??= watchMotion();
  plots.add(paint);
  tick();
  return () => {
    plots.delete(paint);
    if (plots.size) return;
    clearTimeout(timer);
    unwatch?.();
    unwatch = undefined;
  };
}
