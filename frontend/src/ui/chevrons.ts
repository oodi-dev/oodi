import { isStill, watchMotion } from './motion';

/** How long the chevrons rest on each column, in ms. */
export const CHEVRON_STEP = 92;

/** Columns from one moving chevron to the next. */
const CHEVRON_SPACING = 8;

/**
 * Opacity of the dots on one chevron at a step. A chevron holds the dots of a
 * segment with the same `x + |y - 1|`. Every eighth one is dim, with a
 * one-column wake, and the pattern moves right without a pause.
 */
export function chevronOpacity(step: number, chevron: number) {
  const offset = (step - chevron) % CHEVRON_SPACING;
  const behind = offset < 0 ? offset + CHEVRON_SPACING : offset;
  if (behind === 0) return 0.3;
  if (behind === 1) return 0.62;
  return 1;
}

/** Draws a step, or solid dots for null. */
type Paint = (step: number | null) => void;

const plots = new Set<Paint>();
let timer: ReturnType<typeof setTimeout> | undefined;
let unwatch: (() => void) | undefined;

function tick() {
  clearTimeout(timer);
  const still = isStill();
  const now = performance.now();
  for (const paint of plots) paint(still ? null : Math.floor(now / CHEVRON_STEP));
  if (!still) timer = setTimeout(tick, Math.ceil(CHEVRON_STEP - (now % CHEVRON_STEP)));
}

/** One timer moves all plots in step. It stops without plots or with animations off. */
export function animateChevrons(paint: Paint) {
  unwatch ??= watchMotion(tick);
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
