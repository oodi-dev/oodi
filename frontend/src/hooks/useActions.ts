import { useCallback, useRef, useState } from 'react';
import { message } from '../lib/teamApi';

/**
 * Runs one request at a time (others are dropped), keeping its name while
 * busy and its error.
 */
export function useActions() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = useCallback(async <T>(name: string, action: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(name);
    setError(null);
    try {
      return await action();
    } catch (failure) {
      setError(message(failure));
      return undefined;
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, []);
  return { busy, error, run };
}
