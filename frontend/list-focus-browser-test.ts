/** Run with `bun browser-test-stack.ts list-focus-browser-test.ts`: focus outlines of list rows and group headers. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator } from 'playwright';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-list-focus-')));
execFileSync('git', ['init', '-q', '-b', 'main', repo]);

const create = async (route: string, body: object) => {
  const response = await fetch(`${url}${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert(response.ok, `${route}: ${response.status} ${await response.text()}`);
};
const implementer = { cli: 'claude', model: null, effort: null };
for (const title of ['One', 'Two', 'Three']) {
  await create('/api/tasks', { title, body: '', repo, implementer, draft: true });
  await create('/api/epics', { title });
}

const browser = await launchBrowser();
try {
  // One at a time: the server's appearance follows the client focused last.
  for (const colorScheme of ['dark', 'light'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme });
    const page = await context.newPage();
    const open = async (to: string) => {
      await page.goto(`${url}${to}`);
      await waitForAsync(page, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().allSessions.length > 0;
      });
    };
    await page.goto(url);
    await page.getByLabel('Access token').fill(token);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions.length > 0;
    });

    /** The screen's pixels in the middle of each side, `inset` from the edge (negative is outside). */
    const sides = async (box: { x: number; y: number; width: number; height: number }, inset: number) => {
      const [left, top] = [Math.ceil(box.x) + inset, Math.ceil(box.y) + inset];
      const [right, bottom] = [Math.floor(box.x + box.width) - 1 - inset, Math.floor(box.y + box.height) - 1 - inset];
      const [x, y] = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
      const points = { left: [left, y], right: [right, y], top: [x, top], bottom: [x, bottom] };
      const clip = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
      const image = await page.screenshot({ clip, animations: 'disabled' });
      return page.evaluate(
        async ({ image, points, clip }) => {
          const blob = await (await fetch(`data:image/png;base64,${image}`)).blob();
          const bitmap = await createImageBitmap(blob);
          if (bitmap.width !== clip.width || bitmap.height !== clip.height)
            throw new Error(`a ${bitmap.width}×${bitmap.height} screenshot of ${clip.width}×${clip.height}`);
          const canvas = new OffscreenCanvas(clip.width, clip.height).getContext('2d')!;
          canvas.drawImage(bitmap, 0, 0);
          return Object.fromEntries(
            Object.entries(points).map(([side, [x, y]]) => [
              side,
              canvas.getImageData(x - clip.x, y - clip.y, 1, 1).data.join(),
            ]),
          );
        },
        { image: image.toString('base64'), points, clip },
      );
    };
    /** Checks that `outlined` shows its outline whole, `inset` from its edge, while `control` has the keyboard. */
    const expectOutline = async (control: Locator, outlined: Locator, inset: number, what: string) => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settled(page);
      const box = (await outlined.boundingBox())!;
      const before = await sides(box, inset);
      // The last input was a key, so focus shows.
      await page.keyboard.press('Shift');
      await control.focus();
      await settled(page);
      assert.deepEqual(await outlined.boundingBox(), box, `${what} moved`);
      const shown = await sides(box, inset);
      assert.equal(new Set(Object.values(shown)).size, 1, `${what}: the outline is whole`);
      for (const side of ['left', 'right', 'top', 'bottom'])
        assert.notEqual(shown[side], before[side], `${what}: no outline at the ${side}`);
      return shown.left;
    };
    /** Rows of `src/ui/` draw it around their button, which leaves out what is at the row's end. */
    const expectRows = async (rows: Locator, selected: Locator, what: string, onButton = false) => {
      assert((await rows.count()) >= 3, `${what}: ${await rows.count()} rows`);
      assert.equal(await selected.count(), 1, `${what}: one row is selected`);
      const colors = new Set<string>();
      // The selected row and those beside it.
      for (let i = 0; i < 3; i++) {
        const row = rows.nth(i);
        const button = row.getByRole('button').first();
        colors.add(await expectOutline(button, onButton ? button : row, 0, `${what}, row ${i + 1}`));
      }
      assert.equal(colors.size, 1, `${what}: every row has the same outline`);
    };

    await step(`${colorScheme}: rows of Tasks and Epics show their whole outline`, async () => {
      await open('/tasks/2');
      const tasks = page.locator('[data-task-row]');
      await tasks.nth(2).waitFor();
      await expectRows(tasks, page.locator('[data-task-row="2"]:has([aria-current], [aria-selected="true"])'), 'Tasks', true);
      await open('/epics/2');
      const epics = page.locator('.astryx-list-item[data-epic-row]');
      await epics.nth(2).waitFor();
      await expectRows(epics, page.locator('[data-epic-row="2"]:has([aria-current], [aria-selected="true"])'), 'Epics');
    });

    await step(`${colorScheme}: a task group's header has the theme's outline around its padding`, async () => {
      await open('/tasks/2');
      const header = page.locator('[data-task-group-toggle]').first();
      await header.waitFor();
      // A button's ring is a little outside. The sample is a pixel into it.
      await page.keyboard.press('Shift');
      await header.focus();
      const offset = await header.evaluate((el) => parseFloat(getComputedStyle(el).outlineOffset));
      const ring = await expectOutline(header, header, -offset - 1, 'the header');
      const row = page.locator('[data-task-row]').first();
      assert.equal(ring, await expectOutline(row.getByRole('button').first(), row.getByRole('button').first(), 0, 'a row'), 'not the rows’ color');
      const gap = await header.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(el);
        const inner = text.getBoundingClientRect();
        return Math.min(inner.left - box.left, box.right - inner.right, inner.top - box.top, box.bottom - inner.bottom);
      });
      assert(gap >= 2, `the outline touches the label: ${gap}px`);
    });
    await context.close();
  }
} finally {
  await browser.close();
  rmSync(repo, { recursive: true, force: true });
}
