import { useCallback, useEffect, useState } from 'react';
import { Box } from 'lucide-react';
import type { HealthLevel, InstanceStatus, Usage } from '../generated/protocol';
import { capitalize } from '../lib/actionLabel';
import { formatBytes } from '../lib/processFormat';
import { useStore } from '../state/store';
import { Button, IconButton } from '../ui/Button';
import { RowTrigger } from '../ui/ListRow';
import { Popover } from '../ui/Popover';
import { StateDot, type DotShape } from '../ui/StateDot';
import { Text } from '../ui/Text';

type Action = 'start' | 'stop' | 'force-stop' | 'restart' | 'delete';

const DOT: Record<HealthLevel, DotShape> = { ok: 'success', busy: 'working', down: 'done', failing: 'error' };

const usage = (value: Usage | null) => value && `${formatBytes(value.used)} of ${formatBytes(value.total)}`;

const panesNote = (panes: number, verb: string) =>
  panes === 0
    ? ''
    : ` Its ${panes === 1 ? 'sandboxed pane offers' : `${panes} sandboxed panes offer`} to ${verb} it again.`;

/** The shared Multipass instance sandboxed sessions run in. A `row` says so in words. */
export function MultipassButton({ row = false }: { row?: boolean }) {
  const available = useStore((state) => !!state.config?.multipass);
  const health = useStore((state) => state.sandboxHealth);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<InstanceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/multipass');
      if (!response.ok) throw new Error((await response.text()) || response.statusText);
      setStatus((await response.json()) as InstanceStatus);
      setError(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  // Polled only while open; `multipass info` takes a moment.
  useEffect(() => {
    if (!open) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [open, refresh]);

  if (!available) return null;

  // Errors go to a toast: a confirmed action runs with the popover closed,
  // and the next status poll would clear them there.
  const run = async (action: Action) => {
    setBusy(action);
    try {
      const response = await fetch(`/api/multipass/${action}`, { method: 'POST' });
      if (!response.ok) throw new Error((await response.text()) || response.statusText);
      setStatus((await response.json()) as InstanceStatus);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useStore.getState().showToast(`Sandbox ${action.replace('-', ' ')} failed: ${message}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  const confirm = (action: Action, description: string) => {
    setOpen(false);
    const actionLabel = `${capitalize(action.replace('-', ' '))} sandbox`;
    useStore.getState().setOverlay({
      mode: 'confirm',
      title: `${actionLabel} "${name}"?`,
      description,
      actionLabel,
      onConfirm: () => void run(action),
    });
  };

  const state = status?.state ?? null;
  const running = state === 'Running';
  const name = status?.instance ?? 'the sandbox';
  // The heartbeat's, once it checked this instance.
  const checked = health && (!status || health.instance === status.instance) ? health : null;
  // Only while Multipass still says it runs: after a force stop, the status
  // can be newer than the heartbeat.
  const failing = checked?.level === 'failing' && (!status || running);
  const details = [
    status?.release && `Ubuntu ${status.release}`,
    status?.cpus && `${status.cpus} CPUs`,
    status?.memory && `memory ${usage(status.memory)}`,
    status?.disk && `disk ${usage(status.disk)}`,
  ].filter(Boolean);

  const actionButton = (which: Action, onClick: () => void) => (
    <Button
      size="sm"
      variant={which === 'delete' ? 'destructive' : 'secondary'}
      loading={busy === which}
      disabled={!!busy}
      onClick={onClick}
    >
      {capitalize(which.replace('-', ' '))}
    </Button>
  );
  const content = (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {/* The text says the state. */}
        {(failing || status) && <StateDot shape={failing ? 'error' : running ? 'success' : 'done'} />}
        <Text mono className="min-w-0 wrap-anywhere">
          {checked?.instance ?? name}
        </Text>
        <Text color="secondary">
          {failing ? 'not answering' : status ? (state ?? 'not created').toLowerCase() : 'loading…'}
        </Text>
      </div>
      {failing && (
        <Text variant="supporting" className="wrap-anywhere">
          {/* The heading already says "not answering". */}
          {capitalize(checked.summary.replace(/^not answering: /, ''))}. It may have crashed; if it doesn't recover,
          force stop it and start it again.
        </Text>
      )}
      {details.length > 0 && <Text variant="supporting">{details.join(' · ')}</Text>}
      {status && !state && <Text variant="supporting">The next sandboxed pane creates it.</Text>}
      {error && (
        <div className="flex items-center gap-2">
          <StateDot shape="error" label="Error" />
          <Text className="min-w-0 wrap-anywhere">{error}</Text>
        </div>
      )}
      {status && state && (
        <div className="flex flex-wrap gap-2">
          {failing ? (
            // A clean shutdown (Restart, Stop) needs a VM that answers; one
            // that doesn't could hang them.
            actionButton('force-stop', () =>
              confirm(
                'force-stop',
                `It is killed without shutting down, so programs running in it are lost.${panesNote(status.panes, 'start')}`,
              ),
            )
          ) : running ? (
            <>
              {actionButton('restart', () => void run('restart'))}
              {actionButton('stop', () =>
                status.panes > 0
                  ? confirm('stop', `Programs running in it stop.${panesNote(status.panes, 'start')}`)
                  : void run('stop'),
              )}
            </>
          ) : (
            actionButton('start', () => void run('start'))
          )}
          {actionButton('delete', () =>
            confirm(
              'delete',
              `Logins and anything installed in it are lost for good. The next sandboxed pane creates it again.${panesNote(status.panes, 'create')}`,
            ),
          )}
        </div>
      )}
    </div>
  );

  const label = health ? `Multipass sandbox: ${health.summary}` : 'Multipass sandbox';
  return (
    <div className="relative flex items-center gap-0.5">
      <Popover
        label="Multipass sandbox"
        side="top"
        align="end"
        open={open}
        onOpenChange={setOpen}
        className="w-90"
        trigger={
          row ? <RowTrigger icon={<Box />}>{label}</RowTrigger> : <IconButton label={label} size="sm" icon={<Box />} />
        }
      >
        {content}
      </Popover>
      {/* The button's name says it. */}
      {health && (
        <span className={row ? 'pointer-events-none absolute end-2 flex' : 'flex'}>
          <StateDot shape={DOT[health.level]} />
        </span>
      )}
    </div>
  );
}
