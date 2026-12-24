import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { isComposing } from '../ui/keys';

/** Cmd+Enter (Ctrl+Enter), not composing: submits the pages' forms. */
export const isSubmitChord = (e: ReactKeyboardEvent | KeyboardEvent) => {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isComposing(native);
};
