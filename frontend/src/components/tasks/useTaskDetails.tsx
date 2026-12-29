import { useEffect, useState } from 'react';
import type { Task } from '../../generated/protocol';
import { loadTaskDetails } from '../../lib/tasks';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { LoadingText } from '../../ui/LoadingText';

interface Result {
  id: number;
  version: string | undefined;
  data: Task | null;
}

/** Keep text local to the open page. A draft form takes one snapshot, without following edits. */
export function useTaskDetails(id: number | undefined, version?: string) {
  const [result, setResult] = useState<Result>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    setResult(undefined);
    if (id == null) return;
    const controller = new AbortController();
    const { signal } = controller;
    void loadTaskDetails(id, signal).then((data) => {
      if (!signal.aborted) setResult({ id, version, data });
    });
    return () => controller.abort();
  }, [id, version, attempt]);

  const data = result && result.id === id && result.version === version ? result.data : undefined;
  const notice =
    data || id == null ? null : data === null ? (
      <Banner
        status="error"
        role="alert"
        title="Couldn’t load task details"
        actions={
          <Button variant="secondary" size="sm" onClick={() => retry((n) => n + 1)}>
            Retry loading details
          </Button>
        }
      />
    ) : (
      <LoadingText>Loading task details…</LoadingText>
    );
  return { data, notice };
}
