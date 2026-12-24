import type { KeyboardEvent } from 'react';

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Moves the focus among the controls with `role` in the pressed element, which are one
 * tab stop: arrows go around, Home and End to the ends. Returns the new one.
 */
export function moveFocus(event: KeyboardEvent<HTMLElement>, role: 'tab' | 'radio'): HTMLElement | null {
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return null;
  // Up and Down scroll the page around tabs.
  if (role === 'tab' && /^Arrow(Up|Down)$/.test(event.key)) return null;
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(`[role="${role}"]:not([aria-disabled="true"])`)];
  const at = all.indexOf(document.activeElement as HTMLElement);
  const step = STEPS[event.key];
  const last = all.length - 1;
  const next =
    event.key === 'Home'
      ? all[0]
      : event.key === 'End'
        ? all[last]
        : step && all[(at + step + all.length) % all.length];
  if (at < 0 || !next) return null;
  event.preventDefault();
  next.focus();
  return next;
}
