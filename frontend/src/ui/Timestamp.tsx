import { useSyncExternalStore, type ComponentProps } from 'react';
import { formatFullTime, formatTime, type TimeFormat } from './time';
import { Tooltip } from './Tooltip';

const TICK = 10_000;
const subscribe = (update: () => void) => {
  const timer = setInterval(update, TICK);
  return () => clearInterval(timer);
};

export interface TimestampProps extends Omit<ComponentProps<'time'>, 'dateTime' | 'children'> {
  /** In seconds since the epoch, as the server sends it. */
  value: number;
  format?: TimeFormat;
}

/** A time in the text around it. A relative one keeps up with the clock, and hovering shows it in full. */
export function Timestamp({ value, format = 'auto', ...props }: TimestampProps) {
  // The text itself, so it renders again only when that changes.
  const text = useSyncExternalStore(subscribe, () => formatTime(value, format));
  return (
    <Tooltip content={formatFullTime(value)}>
      <time dateTime={new Date(value * 1000).toISOString()} {...props}>
        {text}
      </time>
    </Tooltip>
  );
}
