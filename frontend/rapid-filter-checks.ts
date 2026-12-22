import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { settled } from './browser-test-utils';

// Dispatch each burst before React can commit the first key.
export async function rapidKeys(page: Page, ...keys: string[]) {
    await page.evaluate((keys) => {
      for (const key of keys) {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      }
    }, keys);
    await settled(page);
}

export async function checkRapidFilter(page: Page, match: string, noun: string) {
  const burst = async (keys: string[], expected: string) => {
    await rapidKeys(page, ...keys);
    assert.equal(await page.getByText(/^Filter: /).textContent(), 'Filter: ' + expected);
  };
  await burst([...match], match);
  await burst(['x', 'x'], match + 'xx');
  await page.getByText(`No ${noun} match “${match}xx”.`, { exact: true }).waitFor();
  await burst(['Backspace', 'Backspace'], match);
}

/**
 * Types `keys` in one task, letting React commit each before the next. Work it
 * schedules for a later task waits, as when keys arrive faster than it gets a
 * turn. React throws after 50 commits in a row that leave such work. Returns
 * the filter shown after each key.
 */
export async function commitKeys(page: Page, ...keys: string[]) {
  const { shown, errors } = await page.evaluate(async (keys) => {
    const errors: string[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.message);
    window.addEventListener('error', onError);
    const shown: string[] = [];
    for (const key of keys) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      // React commits in microtasks after a key.
      for (let i = 0; i < 10; i++) await Promise.resolve();
      const label = [...document.querySelectorAll('span')].find((span) => /^Filter: /.test(span.textContent ?? ''));
      shown.push(label?.textContent?.slice('Filter: '.length) ?? '');
    }
    window.removeEventListener('error', onError);
    return { shown, errors };
  }, keys);
  assert.deepEqual(errors, []);
  await settled(page);
  return shown;
}

/** `count` keys that alternately add `key` to the filter and remove it, and what each shows. */
async function checkToggle(page: Page, query: string, key: string, count = 120) {
  const shown = Array.from({ length: count }, (_, i) => (i % 2 ? query || '…' : query + key));
  assert.deepEqual(await commitKeys(page, ...shown.map((_, i) => (i % 2 ? 'Backspace' : key))), shown);
}

/**
 * A long miss and filters that alternate all commit cleanly: between `match` and
 * none, and between every row and those matching `key`.
 */
export async function checkFilterCommits(page: Page, match: string, key: string) {
  const miss = Array.from({ length: 120 }, (_, i) => 'x'.repeat(i + 1));
  await page.keyboard.press('/');
  assert.deepEqual(await commitKeys(page, ...miss.map(() => 'x')), miss);
  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  await checkToggle(page, '', key);
  await page.keyboard.type(match);
  await checkToggle(page, match, 'x');
  await page.keyboard.press('Escape');
}
