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
    '…',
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

test('permission bodies keep command syntax in toasts and OS text', () => {
  for (const command of [
    'sed -E "s/[0-9](x/" file && rm -rf build',
    'rm `cat list.txt`',
    'grep -E "foo[a-z](bar|baz)" src',
    'find . -name _foo_ -delete',
  ]) {
    expect(notificationParts(command, true)).toEqual([{ text: command }]);
    expect(plainNotification(command, true)).toBe(command);
  }
});

test('keeps indexing, identifiers, globs and incomplete syntax literal', () => {
  for (const text of [
    'handlers[i](event) throws, so I changed it',
    'arr[0](x)',
    'Look [here]( or there',
    '[read](',
    'Renamed __enter__ and __exit__',
    '__init__ _private and other_',
    'src/**/*.rs **/foo/**',
    'text **bold cut',
    'text `code cut',
  ])
    expect(plainNotification(text)).toBe(text);
});

test('emphasis spans links, code and paths and can end at the server cap', () => {
  const url = 'https://a.b/c';
  expect(plainNotification('Use **`foo`** now')).toBe('Use foo now');
  expect(notificationParts('**[PR](https://a.b/c)**')).toEqual([{ text: 'PR', url }]);
  expect(notificationParts('**Merged [PR #77](https://a.b/c)** ok')).toEqual([
    { text: 'Merged ' },
    { text: 'PR #77', url },
    { text: ' ok' },
  ]);
  expect(notificationParts('**https://a.b/c**')).toEqual([{ text: url, url }]);
  expect(plainNotification('**src/foo.rs** **a/b**')).toBe('src/foo.rs a/b');
  expect(plainNotification('text **bold cut…')).toBe('text bold cut…');
  expect(plainNotification('text `code cut…')).toBe('text code cut…');
});

test('links accept angle brackets and quoted titles while enforcing HTTP(S)', () => {
  const url = 'https://a.b/c';
  for (const dest of [url + ' "title"', '<' + url + '>', '<' + url + "> 'title'"]) {
    expect(notificationParts('[PR](' + dest + ')')).toEqual([{ text: 'PR', url }]);
  }
  expect(notificationParts('[PR](<file:///tmp/x> "title")')).toEqual([{ text: 'PR' }]);
  expect(notificationParts('see[PR](https://a.b/c)')).toEqual([{ text: 'see' }, { text: 'PR', url }]);
});

test('formatting never changes a bare URL query or fragment', () => {
  for (const url of [
    'https://example.org/?q=_foo_&sort=desc',
    'https://a.b/#_abc_',
    'https://a.b/?q=[abc](url)',
    'https://a.b/?q=[0]…',
  ]) {
    expect(notificationParts(url)).toEqual([{ text: url, url }]);
    expect(plainNotification(url)).toBe(url);
  }
  expect(plainNotification('Keep *foo*.*')).toBe('Keep *foo*.*');
});

test('a cut destination never becomes a bare link or leaves opening punctuation', () => {
  expect(plainNotification('Merged ([PR…')).toBe('Merged PR…');
  expect(plainNotification('Merged ([PR #77](https://github.com/org/…')).toBe('Merged PR #77');
  expect(plainNotification('**Merged [PR](https://a…')).toBe('Merged PR');
  expect(notificationParts('See[PR](https://github.com/…')).toEqual([{ text: 'See' }, { text: 'PR' }]);
});

test('keeps code in link labels and ignores parentheses inside quoted titles', () => {
  expect(notificationParts('[`_foo_`](https://a.b "a ) b")')).toEqual([{ text: '_foo_', url: 'https://a.b' }]);
});
