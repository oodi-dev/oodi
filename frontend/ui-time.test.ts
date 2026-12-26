import { describe, expect, test } from 'bun:test';
import { formatTime } from './src/ui/time';

const NOW = Date.UTC(2026, 11, 24, 12) / 1000;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const relative = (seconds: number) => formatTime(NOW + seconds, 'relative', NOW);
const words = (count: number, unit: Intl.RelativeTimeFormatUnit, numeric: 'always' | 'auto' = 'always') =>
  new Intl.RelativeTimeFormat(undefined, { numeric }).format(count, unit);

describe('relative times', () => {
  test('the past counts whole units', () => {
    const now = words(0, 'second', 'auto');
    expect(relative(0)).toBe(now);
    expect(relative(-59)).toBe(now);
    expect(relative(-MINUTE)).toBe(words(-1, 'minute'));
    expect(relative(-2 * HOUR + 1)).toBe(words(-1, 'hour'));
    expect(relative(-DAY)).toBe(words(-1, 'day'));
    expect(relative(-2 * DAY + 1)).toBe(words(-1, 'day'));
    expect(relative(-29 * DAY)).toBe(words(-29, 'day'));
    expect(relative(-400 * DAY)).toBe(words(-1, 'year'));
  });
  test('the future counts up to the next minute', () => {
    expect(relative(10 * MINUTE - 1)).toBe(words(10, 'minute'));
    expect(relative(45)).toBe(words(1, 'minute'));
    expect(relative(HOUR - 5)).toBe(words(1, 'hour'));
    expect(relative(DAY)).toBe(words(1, 'day'));
  });
  test('a server clock that is slightly ahead is now', () => {
    expect(relative(30)).toBe(words(0, 'second', 'auto'));
  });
});

test('auto turns into the date and time after a week', () => {
  const auto = (seconds: number) => formatTime(NOW + seconds, 'auto', NOW);
  expect(auto(-7 * DAY)).toBe(words(-7, 'day'));
  const older = NOW - 7 * DAY - 1;
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  expect(formatTime(older, 'auto', NOW)).toBe(dateTime.format(older * 1000));
  expect(formatTime(older, 'date', NOW)).toBe(
    new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(older * 1000),
  );
});
