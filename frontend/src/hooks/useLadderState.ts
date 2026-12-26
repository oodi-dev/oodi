import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../state/store';
import type { LadderState } from '../lib/ladder';

/** The slices that places are read from. */
export const useLadderState = (): LadderState =>
  useStore(
    useShallow(({ epics, tasks, workspaces, allSessions, agentPanes }) => ({
      epics,
      tasks,
      workspaces,
      allSessions,
      agentPanes,
    })),
  );
