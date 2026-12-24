import type { KeyboardEvent } from 'react';

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Moves the focus among the controls with `role` (or a `TabStrip`'s) in the pressed element, which
 * are one tab stop: arrows go around, Home and End to the ends, past disabled ones. Returns the new one.
 */
export function moveFocus(
  event: KeyboardEvent<HTMLElement>,
  role: 'tab' | 'radio' | 'button' | 'strip',
): HTMLElement | null {
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return null;
  // Up and Down scroll the page around tabs.
  if (role === 'tab' && /^Arrow(Up|Down)$/.test(event.key)) return null;
  if (role === 'button' && /^Arrow(Left|Right)$/.test(event.key)) return null;
  const selector = role === 'button' ? 'button' : role === 'strip' ? '[data-tab-value]' : `[role="${role}"]`;
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const at = all.indexOf(document.activeElement as HTMLElement);
  const step = STEPS[event.key];
  if (at < 0 || !(step || event.key === 'Home' || event.key === 'End')) return null;
  // Those after the focused one, around to it, in the key's direction.
  const from = step ? [...all.slice(at + 1), ...all.slice(0, at)] : all;
  if (step < 0 || event.key === 'End') from.reverse();
  const next = from.find((control) => !control.matches(':disabled, [aria-disabled="true"]'));
  if (!next) return null;
  event.preventDefault();
  next.focus();
  return next;
}
