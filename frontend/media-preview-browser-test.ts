import assert from 'node:assert/strict';
import { join } from 'node:path';
import { launchBrowser, pressKey, settled, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const created = await fetch(`${url}/api/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ name: `media-${Date.now()}`, cwd: join(import.meta.dir, 'test-fixtures') }),
});
assert(created.ok);
const session = await created.json();
const browser = await launchBrowser();
try {
  const short = { width: 1440, height: 480 };
  const page = await browser.newPage({ viewport: short });
  await page.goto(`${url}/s/${encodeURIComponent(session.name)}`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });
  await page.locator('[data-pane-terminal]').first().click();
  await page.keyboard.press('Control+a');
  await pressKey(page, 'f');

  const panel = page.locator('.file-preview-content');
  const files = page.getByRole('group', { name: 'Files', exact: true });
  const clipped: string[] = [];
  for (const [name, selector] of [
    ['portrait.png', 'img'],
    ['portrait.webm', 'video[controls]'],
  ]) {
    await files.getByText(name, { exact: true }).click();
    for (const maximized of [false, true]) {
      if (maximized) await pressKey(page, 'm');
      assert.equal(await files.isVisible(), !maximized);
      await waitForAsync(
        page,
        (selector) => {
          const media = document.querySelector(`.file-preview-content ${selector}`);
          return media instanceof HTMLVideoElement
            ? media.videoHeight > 0
            : media instanceof HTMLImageElement && media.naturalHeight > 0;
        },
        selector,
      );
      await settled(page);
      const bounds = (await panel.boundingBox())!;
      const media = (await panel.locator(selector).boundingBox())!;
      assert(media.height > 0 && Math.abs(media.width - (media.height * 2) / 3) < 1);
      if (
        media.x < bounds.x ||
        media.y < bounds.y ||
        media.x + media.width > bounds.x + bounds.width ||
        media.y + media.height > bounds.y + bounds.height
      ) {
        clipped.push(`${name} (${maximized ? 'maximized' : 'split'}) ${JSON.stringify({ media, bounds })}`);
      }
    }

    // Both fixtures are 480×720. Extra space should leave them at that size.
    await page.setViewportSize({ width: 1440, height: 1200 });
    await settled(page);
    const { width, height } = (await panel.locator(selector).boundingBox())!;
    assert.deepEqual([width, height], [480, 720]);
    await page.setViewportSize(short);
    await pressKey(page, 'm');
  }
  assert.deepEqual(clipped, []);
} finally {
  await browser.close();
  await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers });
}
