import { useSyncExternalStore } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Spinner } from '@astryxdesign/core/Spinner';
import { dialogSize } from '../lib/dialogSize';
import type { CSSProperties } from 'react';
import { clsx } from 'clsx';
import { useStore } from '../state/store';
import { CONNECTION_STATE_LABEL } from '../lib/connectionState';
import { useControlReconnect } from '../hooks/useControlReconnect';
import { LoadingText } from './LoadingText';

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
  return (
    <Dialog isOpen purpose="required" onOpenChange={() => {}} {...dialogSize('S')}>
      {state === 'connecting' ? (
        <DialogHeader title="Connecting" subtitle={<LoadingText>{CONNECTION_STATE_LABEL.connecting}</LoadingText>} />
      ) : lost ? (
        <DialogHeader
          title="Connection lost"
          subtitle={<LoadingText isLoading={!attempting}>{CONNECTION_STATE_LABEL.reconnecting}</LoadingText>}
        />
      ) : (
        <DialogHeader
          title={CONNECTION_STATE_LABEL.reconnecting}
          startContent={attempting ? undefined : <Spinner size="sm" aria-hidden />}
        />
      )}
      {state === 'reconnecting' && (
        <div className="flex min-h-0 flex-col items-start gap-3 overflow-y-auto px-4 pb-4 [&>*]:shrink-0">
          <div role="status">
            <Text>
              {!online
                ? 'Your browser is offline. Check your network connection.'
                : failures
                  ? 'Could not reconnect. Check your network and make sure the oodi server is running.'
                  : 'Waiting for the oodi server to respond.'}{' '}
              oodi will keep trying automatically.
            </Text>
          </div>
          {online && failures > 0 && <Text color="secondary">Failed attempts: {failures}</Text>}
          <Button label="Retry now" isLoading={attempting} onClick={retry} />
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
    <LoadingText isCompact={compact} className={clsx('shrink-0', className)} style={style}>
      {CONNECTION_STATE_LABEL.reconnecting}
    </LoadingText>
  );
}
