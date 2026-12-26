import { useSyncExternalStore, type CSSProperties } from 'react';
import { useStore } from '../state/store';
import { CONNECTION_STATE_LABEL } from '../lib/connectionState';
import { useControlReconnect } from '../hooks/useControlReconnect';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/Dialog';
import { LoadingText } from '../ui/LoadingText';
import { Spinner } from '../ui/Spinner';
import { Text } from '../ui/Text';

function subscribeNetwork(change: () => void) {
  window.addEventListener('online', change);
  window.addEventListener('offline', change);
  return () => {
    window.removeEventListener('online', change);
    window.removeEventListener('offline', change);
  };
}

export function ConnectionBanner({ retry }: { retry: () => void }) {
  const online = useSyncExternalStore(subscribeNetwork, () => navigator.onLine);
  const attempting = useStore((state) => state.controlOutage?.attempting);
  const failures = useStore((state) => state.controlOutage?.failures ?? 0);
  const state = useStore((state) => state.controlConnectionState);
  const { blocking, lost } = useControlReconnect();
  if (!blocking || state === 'connected') return null;
  const reconnecting = CONNECTION_STATE_LABEL.reconnecting;
  return (
    <Dialog
      open
      role="alertdialog"
      onClose={() => {}}
      closedBy="none"
      size="S"
      title={state === 'connecting' ? 'Connecting' : lost ? 'Connection lost' : reconnecting}
      start={
        state === 'connecting' || lost ? undefined : (
          <span className="flex h-lh w-3.5 items-center">{!attempting && <Spinner size="sm" />}</span>
        )
      }
      subtitle={
        state === 'connecting' ? (
          <LoadingText>{CONNECTION_STATE_LABEL.connecting}</LoadingText>
        ) : (
          lost && (
            <LoadingText reserveSpinner loading={!attempting}>
              {reconnecting}
            </LoadingText>
          )
        )
      }
      flush={state === 'connecting'}
    >
      {state === 'reconnecting' && (
        <div className="flex flex-col items-start gap-3">
          <Text role="status" as="p">
            {!online
              ? 'Your browser is offline. Check your network connection.'
              : failures
                ? 'Could not reconnect. Check your network and make sure the oodi server is running.'
                : 'Waiting for the oodi server to respond.'}{' '}
            oodi will keep trying automatically.
          </Text>
          {online && failures > 0 && <Text color="secondary">Failed attempts: {failures}</Text>}
          <Button loading={attempting} onClick={retry}>
            Retry now
          </Button>
        </div>
      )}
    </Dialog>
  );
}

/** A small, non-blocking note while a reconnect is still too short for the dialog. */
export function ReconnectingIndicator({
  className,
  style,
  compact = false,
}: {
  className?: string;
  style?: CSSProperties;
  /** Only the spinner, as on the nav's rail. */
  compact?: boolean;
}) {
  const { reconnecting, blocking } = useControlReconnect();
  if (!reconnecting || blocking) return null;
  return (
    <LoadingText compact={compact} className={cn('shrink-0', className)} style={style}>
      {CONNECTION_STATE_LABEL.reconnecting}
    </LoadingText>
  );
}
