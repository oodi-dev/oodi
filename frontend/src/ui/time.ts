const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Until then `auto` is relative. */
const RECENT = 7 * DAY;
/** How far the server's clock may be ahead. */
const SKEW = 30;

const UNITS = [
  ['year', 365 * DAY],
  ['month', 30 * DAY],
  ['day', DAY],
  ['hour', HOUR],
  ['minute', MINUTE],
] as const;

const numeric = new Intl.RelativeTimeFormat(undefined, { numeric: 'always' });
const worded = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' });

/** `auto` is relative for a week, then the date and time. */
export type TimeFormat = 'auto' | 'relative' | 'date';

/** All times are in seconds since the epoch, as the server sends them. */
export function formatTime(value: number, format: TimeFormat, now = Date.now() / 1000): string {
  const age = now - value;
  if (format === 'date') return date.format(value * 1000);
  if (format === 'auto' && Math.abs(age) > RECENT) return dateTime.format(value * 1000);
  if (age < MINUTE && age >= -SKEW) return worded.format(0, 'second');
  // Up to the next minute, so what expires in 10 minutes doesn't start at 9.
  const distance = age < 0 ? Math.ceil(-age / MINUTE) * MINUTE : age;
  const [unit, length] = UNITS.find(([, length]) => distance >= length)!;
  const count = Math.floor(distance / length) * (age < 0 ? 1 : -1);
  return (unit === 'day' && Math.abs(count) === 1 ? worded : numeric).format(count, unit);
}

/** With the weekday, seconds, and time zone. */
export const formatFullTime = (value: number) => full.format(value * 1000);
