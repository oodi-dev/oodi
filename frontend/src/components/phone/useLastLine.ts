import { useEffect, useState } from 'react';

const EVERY_MS = 5000;

export function useLastLine(paneId: string | null): string | null {
  const lines = useLastLines(paneId);
  return lines[lines.length - 1] ?? null;
}

/** The last nonempty lines without attaching a terminal. */
export function useLastLines(paneId: string | null): string[] {
  const [seen, setSeen] = useState<{ paneId: string; lines: string[] } | null>(null);
  useEffect(() => {
    if (!paneId) return;
    let abort: AbortController;
    let timer: number;
    const stop = () => {
      window.clearTimeout(timer);
      abort?.abort();
    };
    const read = async () => {
      stop();
      if (document.hidden) return;
      abort = new AbortController();
      const { signal } = abort;
      try {
        const response = await fetch(`/api/panes/${encodeURIComponent(paneId)}/capture`, { cache: 'no-store', signal });
        if (response.ok) {
          const lines = (await response.text())
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .slice(-3);
          if (!signal.aborted) setSeen({ paneId, lines });
        }
      } catch {
        // Offline, or left.
      }
      if (!signal.aborted) timer = window.setTimeout(read, EVERY_MS);
    };
    void read();
    document.addEventListener('visibilitychange', read);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', read);
    };
  }, [paneId]);
  return seen?.paneId === paneId ? seen.lines : [];
}
