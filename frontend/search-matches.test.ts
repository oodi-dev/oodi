// Run with `just test-frontend` (bun test).
import { expect, test } from 'bun:test';
import { SearchQuery } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { findMatches, type Match } from './src/lib/nativeEditor/searchMatches';

const range = ({ from, to }: Match) => ({ from, to });
const same = (a: Match | null, b: Match) => a?.from === b.from && a.to === b.to;

/** Every match, from the query's cursor. */
function cursorMatches(query: SearchQuery, state: EditorState) {
  const matches: Match[] = [];
  const cursor = query.getCursor(state);
  for (let hit = cursor.next(); !hit.done; hit = cursor.next()) matches.push(range(hit.value));
  return matches;
}

function check(doc: string, query: SearchQuery) {
  const state = EditorState.create({ doc });
  const expected = cursorMatches(query, state);
  let first: Match | undefined;
  const matches = findMatches(query, state, (match) => (first = match));
  const label = `${query.regexp ? '/' : ''}${query.search} in ${JSON.stringify(doc.slice(0, 60))}`;
  expect(matches.total, label).toBe(expected.length);
  expect(first, label).toEqual(expected[0]);
  expect(matches.first(), label).toEqual(expected[0] ?? null);
  const length = state.doc.length;
  const spots = expected.flatMap((match) => [
    match,
    { from: match.from, to: match.from },
    { from: match.to, to: match.to },
  ]);
  for (let at = 0; at <= length; at += Math.max(1, length >> 5))
    spots.push({ from: at, to: at }, { from: at, to: Math.min(length, at + 2) });
  for (const at of spots) {
    const others = expected.filter((match) => !same(match, at));
    const next = others.find((match) => match.from >= at.to) ?? expected[0] ?? null;
    const previous = others.findLast((match) => match.to <= at.from) ?? expected.at(-1) ?? null;
    const where = `${label} at ${at.from}-${at.to}`;
    expect(matches.step(at, false), where).toEqual(next);
    expect(matches.step(at, true), where).toEqual(previous);
    expect(matches.number(at), where).toBe(expected.findIndex((match) => same(match, at)) + 1);
  }
}

const QUERIES = [
  { search: 'e' },
  { search: 'aa' },
  { search: 'A', caseSensitive: true },
  { search: 'ab', wholeWord: true },
  { search: 'a\\nb' },
  { search: 'missing' },
  { search: 'f' },
  { search: '^', regexp: true },
  { search: '$', regexp: true },
  { search: 'a*', regexp: true },
  { search: '.', regexp: true },
  { search: '\\s*', regexp: true },
  { search: '(?<=a)b?', regexp: true },
  { search: '[^a]+', regexp: true },
  { search: '\\b', regexp: true, wholeWord: true },
].map((query) => new SearchQuery(query));

test('steps and numbers follow the query cursor, with overlaps, empty matches and wrapping', () => {
  const long = 'x'.repeat(31);
  for (const doc of [
    '',
    'a',
    'aaaaa',
    'one\ntwo\nthree\n',
    '\n\n\n',
    'ab a\nb ab',
    'ﬀ é\u0301 😀a😀',
    `${long}aab${long}\n${long}ab`,
  ])
    for (const query of QUERIES) check(doc, query);
});

test('random texts match the query cursor', () => {
  let seed = 402;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 150; i++) {
    const doc = Array.from({ length: random(200) }, () => 'aaabbe \nAﬀ😀'.at(random(10))).join('');
    for (const query of QUERIES) check(doc, query);
  }
});

test('positions take a quarter byte per character however many match', () => {
  const doc = `${'e'.repeat(127)}\n`.repeat(1024);
  const state = EditorState.create({ doc });
  for (const search of ['e', 'missing']) {
    const { starts, ends } = findMatches(new SearchQuery({ search }), state);
    expect(starts.byteLength + ends.byteLength).toBeLessThanOrEqual(doc.length / 4 + 8);
  }
});
