const listeners = new Set<() => void>();

/** The tokens on the page changed, for what CSS doesn't color. */
export const themeChanged = () => listeners.forEach((listener) => listener());

export const FORCED_COLORS = '(forced-colors: active)';

/** Calls back after the tokens change, or forced colors do. */
export function onThemeChange(listener: () => void) {
  const forced = matchMedia(FORCED_COLORS);
  listeners.add(listener);
  forced.addEventListener('change', listener);
  return () => {
    listeners.delete(listener);
    forced.removeEventListener('change', listener);
  };
}
