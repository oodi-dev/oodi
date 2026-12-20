import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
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
        <DialogHeader title="Connecting" subtitle={CONNECTION_STATE_LABEL.connecting} />
      ) : lost ? (
        <DialogHeader title="Connection lost" subtitle={CONNECTION_STATE_LABEL.reconnecting} />
      ) : (
        <DialogHeader title={CONNECTION_STATE_LABEL.reconnecting} />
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
