import { useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import type { AutomationPause } from '../generated/protocol';
import { useTeamMe } from '../hooks/useTeamMe';

async function resume(): Promise<string | null> {
  try {
    const response = await fetch('/api/server/automation/resume', { method: 'POST' });
    return response.ok ? null : (await response.text()) || `HTTP ${response.status}`;
  } catch {
    return "Couldn't reach oodi";
  }
}

/** Since a restore from a backup, until someone resumes automation. In team mode, only admins may. */
export function AutomationPausedBanner({ pause, team }: { pause: AutomationPause; team: boolean }) {
  const me = useTeamMe();
  // The new config takes the banner away.
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mayResume = !team || me?.role === 'admin';
  const backup = pause.backup_at
    ? ` made ${new Date(pause.backup_at * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`
    : '';
  return (
    <Banner
      status="warning"
      container="section"
      title="Automation is paused"
      description={
        <>
          {`oodi was restored from a backup${backup}. Tasks, merges, planners, and waiting chats do nothing until ` +
            (mayResume
              ? 'you resume them. Check the tasks first: they may push and merge at once.'
              : 'an admin resumes them.')}
          {error && (
            <div role="alert" className="break-words">
              Couldn't resume automation: {error}
            </div>
          )}
        </>
      }
      endContent={
        mayResume && (
          <Button
            label="Resume"
            size="sm"
            isLoading={resuming}
            onClick={() => {
              setResuming(true);
              void resume().then((error) => {
                setResuming(false);
                setError(error);
              });
            }}
          />
        )
      }
    />
  );
}
