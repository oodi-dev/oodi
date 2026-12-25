import { useEffect, useState } from 'react';

const EVERY_MS = 5000;

/** The last line of a terminal that isn't shown here, while the page is. */
export function useLastLine(paneId: string | null): string | null {
  const [seen, setSeen] = useState<{ paneId: string; line: string | null } | null>(null);
  useEffect(() => {
    if (!paneId) return;
    const abort = new AbortController();
    let timer: number;
    const read = async () => {
      window.clearTimeout(timer);
      if (!document.hidden)
        try {
          const response = await fetch(`/api/panes/${encodeURIComponent(paneId)}/capture`, {
            cache: 'no-store',
            signal: abort.signal,
          });
          if (response.ok) {
            const lines = (await response.text()).split('\n').map((line) => line.trim());
            setSeen({ paneId, line: lines.filter(Boolean).pop() ?? null });
          }
        } catch {
          // Offline, or left.
        }
      if (!abort.signal.aborted) timer = window.setTimeout(read, EVERY_MS);
    };
    void read();
    document.addEventListener('visibilitychange', read);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [paneId]);
  return seen?.paneId === paneId ? seen.line : null;
}
