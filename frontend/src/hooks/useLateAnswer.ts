import { useCallback, useLayoutEffect, useRef } from 'react';
import { isUnanswered } from '../lib/connectionState';
import { useStore } from '../state/store';

/** Says that a request failed. `what` is what was asked for, such as "add a review to T1". */
export function showFailure(what: string, failure: string) {
  const { showToast } = useStore.getState();
  if (isUnanswered(failure))
    showToast(`Connection lost while trying to ${what}`, 'error', {
      body: 'It may still have gone through. Check before trying again.',
    });
  else showToast(`Couldn't ${what}`, 'error', { body: failure });
}

/**
 * For a form that can close before its request is answered. Call it as the request is sent. What it returns takes
 * the answer (an error, or null), and says whether it came too late for the `opening` that asked: that one closed,
 * even if another is open now. A late failure then shows in a toast.
 */
export function useLateAnswer(opening: unknown) {
  const current = useRef(0);
  useLayoutEffect(
    () => () => {
      current.current++;
    },
    [opening],
  );
  return useCallback((what: string) => {
    const asked = current.current;
    return (failure: string | null) => {
      if (current.current === asked) return false;
      if (failure) showFailure(what, failure);
      return true;
    };
  }, []);
}
