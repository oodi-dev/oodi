import { useSyncExternalStore, type ComponentProps } from 'react';
import { formatFullTime, formatTime, type TimeFormat } from './time';
import { Tooltip } from './Tooltip';

const TICK = 10_000;
const shown = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
/** One timer for all of them, while there are any. */
const subscribe = (update: () => void) => {
  shown.add(update);
  timer ??= setInterval(() => shown.forEach((each) => each()), TICK);
  return () => {
    shown.delete(update);
    if (shown.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
};
/** A date never changes. */
const never = () => () => {};

export interface TimestampProps extends Omit<ComponentProps<'time'>, 'dateTime' | 'children'> {
  /** In seconds since the epoch, as the server sends it. */
  value: number;
  format?: TimeFormat;
}

/** A time in the text around it. A relative one keeps up with the clock, and hovering shows it in full. */
export function Timestamp({ value, format = 'auto', ...props }: TimestampProps) {
  // The text itself, so it renders again only when that changes.
  const text = useSyncExternalStore(format === 'date' ? never : subscribe, () => formatTime(value, format));
  return (
    <Tooltip content={formatFullTime(value)}>
      <time dateTime={new Date(value * 1000).toISOString()} {...props}>
        {text}
      </time>
    </Tooltip>
  );
}
