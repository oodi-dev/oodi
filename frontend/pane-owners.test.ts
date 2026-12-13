import { describe, expect, test } from 'bun:test';
import { windowOwners } from './src/lib/paneOwners';

describe('windowOwners', () => {
  const names = new Map([
    ['a', 'Ada'],
    ['b', 'Bob'],
  ]);
  test('names each owner once, in pane order', () => {
    expect(windowOwners([{ owner: 'b' }, {}, { owner: 'a' }, { owner: 'b' }], names)).toEqual(['Bob', 'Ada']);
  });
  test('skips unowned panes and unknown members', () => {
    expect(windowOwners([{}, { owner: 'gone' }], names)).toEqual([]);
  });
});
