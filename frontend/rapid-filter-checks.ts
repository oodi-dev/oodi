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
