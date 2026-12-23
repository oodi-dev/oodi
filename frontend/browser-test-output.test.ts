import { expect, test } from 'bun:test';
import { failedStep, passLine } from './browser-test-output';
import { parseTimings } from './scripts/update-browser-timings';

test('step durations keep steps matched by name', () => {
  expect(passLine('a (b)', 1234)).toBe('PASS a (b) (1.2s)');
  const done = `STEP first (1)\n${passLine('first (1)', 1234)}\n`;
  expect(failedStep('a.ts', `${done}STEP second\n  at run (/x/a.ts:12:3)`)).toBe('at step "second" (a.ts:12)');
  expect(failedStep('a.ts', done)).toBe('in the step after "first (1)"');
  expect(failedStep('a.ts', 'PASS printed by the test itself\n')).toBe('in the step after "printed by the test itself"');
  expect(failedStep('a.ts', '')).toBe('before the first PASS');
});

test('step durations are no file timings', () => {
  expect(parseTimings(`${passLine('opens a.ts', 9000)}\nok a.ts (12s)`)).toEqual({ 'a.ts': 12 });
});
