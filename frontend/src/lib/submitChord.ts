import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

/** Cmd+Enter (Ctrl+Enter), not composing: submits the Agents view's forms. */
export const isSubmitChord = (e: ReactKeyboardEvent | KeyboardEvent) => {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !native.isComposing;
};
