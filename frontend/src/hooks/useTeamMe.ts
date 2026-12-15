import { useEffect } from 'react';
import type { TeamMe } from '../generated/protocol';
import { useStore } from '../state/store';

const RETRY_MS = 5000;

/** Who this tab is signed in as, in team mode; `null` until known or outside it. */
export function useTeamMe(): TeamMe | null {
  return useStore((s) => (s.config?.team_url ? s.teamMe : null));
}

/**
 * Keeps `useTeamMe` current. Run once, by the app shell. The server sends the
 * members on connect and when a name, photo, email, or role changes; each
 * time, this asks who we are now.
 */
export function useSyncTeamMe() {
  const teamUrl = useStore((s) => s.config?.team_url ?? null);
  const members = useStore((s) => s.memberNames);
  useEffect(() => {
    if (!teamUrl) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      fetch('/api/team/me', { cache: 'no-store' })
        .then((response) =>
          response.ok ? (response.json() as Promise<TeamMe>) : Promise.reject(new Error(response.statusText)),
        )
        .then((teamMe) => {
          if (current) useStore.setState({ teamMe });
        })
        // Keeps the last answer meanwhile.
        .catch(() => {
          if (current) timer = setTimeout(load, RETRY_MS);
        });
    void load();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [teamUrl, members]);
}
