import { useCallback, useRef, useState } from 'react';
import { message } from '../lib/teamApi';
import { useLateAnswer } from './useLateAnswer';

/**
 * Runs one request at a time (others are dropped), keeping its name while
 * busy and its error. If what asked is gone by then (or no longer `shown`),
 * a toast says that `what` failed, such as "remove the passkey".
 */
export function useActions(shown = true) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const sending = useLateAnswer(shown);
  const run = useCallback(
    async <T>(name: string, what: string | null, action: () => Promise<T>): Promise<T | undefined> => {
      if (running.current) return undefined;
      running.current = true;
      setBusy(name);
      setError(null);
      const late = what ? sending(what) : null;
      try {
        return await action();
      } catch (failure) {
        if (!late?.(message(failure))) setError(message(failure));
        return undefined;
      } finally {
        running.current = false;
        setBusy(null);
      }
    },
    [sending],
  );
  return { busy, error, run };
}
