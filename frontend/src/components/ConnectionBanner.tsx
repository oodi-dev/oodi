import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Spinner } from '@astryxdesign/core/Spinner';
import { dialogSize } from '../lib/dialogSize';
import type { CSSProperties } from 'react';
import { clsx } from 'clsx';
import { useStore } from '../state/store';
import { CONNECTION_STATE_LABEL } from '../lib/connectionState';
import { useControlReconnect } from '../hooks/useControlReconnect';
import { LoadingText } from './LoadingText';

export function ConnectionBanner() {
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
          subtitle={<LoadingText>{CONNECTION_STATE_LABEL.reconnecting}</LoadingText>}
        />
      ) : (
        <DialogHeader title={CONNECTION_STATE_LABEL.reconnecting} startContent={<Spinner size="sm" aria-hidden />} />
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
