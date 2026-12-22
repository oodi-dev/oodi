import { expect, test } from 'bun:test';
import { PageReturns } from './src/lib/pageReturn';

test('reference history bounds distinct entries and refreshes a reused origin', () => {
  const history = new PageReturns();
  const save = (key: number, text: string) =>
    history.set(String(key), {
      query: { text, link: null },
      state: { finished: 40 },
      focus: { section: 'list', row: '[data-task-row="7"]', href: '/epics/3' },
    });
  for (let key = 0; key < 50; key++) save(key, 'E3');
  save(0, 'edited');
  save(50, 'new');
  expect(history.get('0')?.query.text).toBe('edited');
  expect(history.get('1')).toBeUndefined();
  expect(history.get('2')?.state.finished).toBe(40);
  expect(new PageReturns().get('0')).toBeUndefined();
});
