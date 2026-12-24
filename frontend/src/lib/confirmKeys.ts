import type { KeyboardEvent } from 'react';

/** `y` confirms and `n` refuses, for a `ConfirmDialog`'s `onKeyDown`. */
export function confirmKeys(e: KeyboardEvent, confirm: () => void, refuse: () => void) {
  if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'y' && e.key !== 'n')) return;
  e.preventDefault();
  if (e.key === 'y') confirm();
  else refuse();
}
