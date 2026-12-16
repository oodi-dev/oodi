import { expect, test } from 'bun:test';
import { notificationParts, plainNotification } from './src/lib/notificationText';

test('toasts link labels and bare URLs, OS text keeps only visible text', () => {
  const source = 'Merged ([**PR #77**](https://example.org/a_(b))) at http://localhost:5173.';
  expect(notificationParts(source)).toEqual([
    { text: 'Merged (' },
    { text: 'PR #77', url: 'https://example.org/a_(b)' },
    { text: ') at ' },
    { text: 'http://localhost:5173', url: 'http://localhost:5173' },
    { text: '.' },
  ]);
  expect(plainNotification(source)).toBe('Merged (PR #77) at http://localhost:5173.');
});

test('unsafe, invalid and truncated destinations leave only the label', () => {
  expect(plainNotification('See [the pull req…')).toBe('See the pull req…');
  expect(plainNotification('See [PR]…')).toBe('See PR…');
  for (const target of [
    'javascript:alert(1))',
    'file:///tmp/foo)',
    'data:text/html,hi)',
    '/relative)',
    'https://)',
    'https://example.org/pull/7…',
    '',
  ]) {
    expect(notificationParts('[read](' + target)).toEqual([{ text: 'read' }]);
  }
});

test('simplifies common Markdown without changing identifiers, globs or paths', () => {
  expect(plainNotification('## **Changes**\n- _one_ and *two*\n1. `snake_case_here`')).toBe(
    'Changes\none and two\nsnake_case_here',
  );
  const literal = 'snake_case_here __init__.py src/**/*.rs *.ts /tmp/_test_/foo *.{js,ts}';
  expect(plainNotification(literal)).toBe(literal);
});
