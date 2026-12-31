import { useCallback, useState } from 'react';
import { useProcessSocket } from '../../hooks/useProcessSocket';
import { addLoadSample, type LoadSample } from '../../lib/resources';
import type { ProcessSnapshot } from '../../protocol/process-messages';

interface Samples {
  /** The last one, kept while reconnecting. */
  snapshot: ProcessSnapshot | null;
  history: (LoadSample | null)[];
}

/** What runs on the server, and the last minute of it, while mounted. */
export function useResources() {
  const [samples, setSamples] = useState<Samples>({ snapshot: null, history: [] });
  const publish = useCallback(
    (snapshot: ProcessSnapshot) =>
      setSamples(({ history }) => ({ snapshot, history: addLoadSample(history, snapshot) })),
    [],
  );
  return { ...samples, ...useProcessSocket(publish) };
}
