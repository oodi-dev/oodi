/** Run with `bun browser-test-stack.ts list-focus-browser-test.ts`: keyboard focus in lists and details. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator } from 'playwright';
import { expectNoSectionRing, expectSelectionTint, launchBrowser, settled, signIn, step, waitForAsync } from './browser-test-utils';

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
    const fill = (row: Locator) => row.evaluate((el) => getComputedStyle(el).backgroundColor);
    const noRing = async (row: Locator) => {
      const outlines = await row.evaluate((el) =>
        [el, el.querySelector('button')!].flatMap((node) =>
          [null, '::after'].map((pseudo) => getComputedStyle(node, pseudo).outlineStyle),
        ),
      );
      assert(outlines.every((style) => style === 'none'), `extra selection ring: ${outlines}`);
    };
    const detail = page.locator('[data-page-section="detail"]');
    const list = page.locator('[data-page-section="list"]');
    const task = page.locator('[data-task-row="2"]');
    const button = task.getByRole('button').first();
    const view = page.locator('[data-pages-view]');

    await step(`${colorScheme}: the sidebar opens Tasks with an active selection`, async () => {
      await page.locator('a[data-nav-page="tasks"]').click();
      await page.locator('[data-pages-view="tasks"]:focus').waitFor();
      await expectSelectionTint(list.locator('[data-page-section-focus]'));
    });

    await step(`${colorScheme}: Escape returns to a full-width task selection, including after a gap click`, async () => {
      await open('/tasks/2');
      await task.waitFor();
      await expectSelectionTint(task);
      await detail.focus();
      const pale = await fill(task);
      assert.notEqual(pale, await fill(page.locator('[data-task-row="1"]')));
      await page.keyboard.press('Escape');
      await button.and(page.locator(':focus-visible')).waitFor();
      const active = await fill(task);
      assert.notEqual(active, pale);
      await noRing(task);
      const box = (await task.boundingBox())!;
      const strong = await sides(box, 1);
      assert.equal(new Set(Object.values(strong)).size, 1, 'selection covers the age');
      await page.keyboard.press('Tab');
      await detail.and(page.locator(':focus')).waitFor();
      assert.equal(await fill(task), pale);
      assert.notEqual(await fill(detail.locator('[data-detail-title]')), active, 'the pale row already marks focus');
      // The space beside the rows, outside their stretched buttons.
      await page.mouse.click(box.x - 5, box.y + 1);
      assert(await button.evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Escape');
      await settled(page);
      assert(await button.evaluate((el) => el === document.activeElement));
      assert.equal(await fill(task), active);
      assert.equal(await list.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
      await noRing(task);
    });

    await step(`${colorScheme}: hover, press and unselected focus cover the age`, async () => {
      const row = page.locator('[data-task-row="1"]');
      const box = (await row.boundingBox())!;
      const rest = await sides(box, 1);
      await page.mouse.move(box.x + box.width - 9, box.y + 9);
      const hover = await sides(box, 1);
      await page.mouse.down();
      const pressed = await sides(box, 1);
      await page.mouse.move(0, 0);
      await page.mouse.up();
      // The toolbar glass underneath can vary a little from side to side.
      for (const side of Object.keys(rest)) {
        assert.equal(new Set([rest[side], hover[side], pressed[side]]).size, 3, JSON.stringify({ side, rest, hover, pressed }));
      }
      await expectOutline(row.getByRole('button').first(), row, 0, 'unselected task');
    });

    await step(`${colorScheme}: the epic selection and open tab follow the keyboard`, async () => {
      await open('/epics/2');
      const epic = page.locator('[data-epic-row="2"]');
      const tab = page.getByRole('tab', { selected: true });
      const panel = page.locator('[data-page-section="tasks"]');
      await panel.waitFor();
      await expectSelectionTint(epic);
      await detail.focus();
      const pale = await fill(epic);
      assert.equal(await fill(tab), pale);
      await epic.getByRole('button').first().focus();
      const strong = await fill(epic);
      assert.notEqual(strong, pale);
      await noRing(epic);
      await panel.focus();
      assert.equal(await fill(tab), strong);
      assert.equal(await fill(epic), pale);
      await expectNoSectionRing(page, 'tasks');
    });

    await step(`${colorScheme}: forced colors keep outlines for the row and section`, async () => {
      await open('/tasks/2');
      await task.waitFor();
      await page.emulateMedia({ forcedColors: 'active' });
      await page.keyboard.press('Shift');
      const ring = (item: Locator, pseudo: string | null = null) => item.evaluate((el, pseudo) => {
        const style = getComputedStyle(el, pseudo);
        return [style.outlineStyle, style.outlineWidth, style.outlineOffset];
      }, pseudo);
      await view.focus();
      assert.deepEqual(await ring(task), ['solid', '2px', '-2px']);
      await button.focus();
      assert.deepEqual(await ring(task), ['solid', '2px', '-2px']);
      await detail.focus();
      assert.deepEqual(await ring(detail, '::after'), ['solid', '2px', '-2px']);
      assert.deepEqual(await ring(task), ['dashed', '2px', '-2px']);
      await list.focus();
      assert.deepEqual(await ring(list), ['solid', '2px', '-2px']);
      const header = list.locator('[data-task-group-toggle]').first();
      await header.click();
      await task.waitFor({ state: 'detached' });
      assert.deepEqual(await ring(header), ['solid', '2px', '-2px']);
      await detail.focus();
      assert.deepEqual(await ring(header), ['dashed', '2px', '-2px']);
      await view.focus();
      assert.deepEqual(await ring(header), ['solid', '2px', '-2px']);
      await header.click();
      await task.waitFor();
      await page.emulateMedia({ forcedColors: 'none' });
    });

    await step(`${colorScheme}: when the row is filtered out, Tab moves the marker to the detail title`, async () => {
      const filter = list.getByRole('searchbox');
      await filter.fill('nothing matches here');
      await task.waitFor({ state: 'detached' });
      await page.keyboard.press('Shift');
      await list.focus();
      await expectNoSectionRing(page, 'list');
      assert.notEqual(await list.locator('[data-page-filter]').evaluate((el) => getComputedStyle(el).boxShadow), 'none');
      await page.keyboard.press('Tab');
      await expectNoSectionRing(page, 'detail');
      await expectSelectionTint(detail.locator('[data-detail-title]'));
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
      assert.equal(ring, await expectOutline(row.getByRole('button').first(), row, 0, 'a row'), 'not the rows’ color');
      const gap = await header.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(el);
        const inner = text.getBoundingClientRect();
        return Math.min(inner.left - box.left, box.right - inner.right, inner.top - box.top, box.bottom - inner.bottom);
      });
      assert(gap >= 2, `the outline touches the label: ${gap}px`);
    });
    await step(`${colorScheme}: a folded header carries the selection`, async () => {
      await button.focus();
      const strong = await fill(task);
      await page.keyboard.press('Space');
      await task.waitFor({ state: 'detached' });
      const header = page.locator('[data-task-group-toggle]:focus');
      assert.equal(await fill(header), strong);
      assert.equal(await header.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
      await detail.focus();
      assert.notEqual(await fill(page.locator('[data-task-group-toggle]').first()), strong);
      await view.focus();
      await expectSelectionTint(page.locator('[data-task-group-toggle]').first());
    });
    await context.close();
  }
  await step('a gap click focuses the offscreen selection without scrolling', async () => {
    for (let i = 4; i <= 24; i++) {
      await create('/api/tasks', { title: `Draft ${i}`, body: '', repo, implementer, draft: true });
    }
    for (const width of [1440, 500]) {
      const page = await browser.newPage({ viewport: { width, height: 600 } });
      await signIn(page, `${url}/tasks/24`);
      const detail = page.locator('[data-page-section="detail"]');
      const title = detail.locator('[data-detail-title]');
      await title.waitFor();
      if (width === 500) {
        await expectSelectionTint(title);
        const titleOutline = () => title.evaluate((el) => getComputedStyle(el).outlineStyle);
        await page.emulateMedia({ forcedColors: 'active' });
        assert.equal(await titleOutline(), 'solid');
        await page.keyboard.press('Shift');
        await detail.focus();
        assert.equal(await titleOutline(), 'none', 'the detail has its own outline in forced colors');
        await page.emulateMedia({ forcedColors: 'none' });
        await expectNoSectionRing(page, 'detail');
        await expectSelectionTint(title);
        await page.keyboard.press('Escape');
        await page.locator('[data-task-row="24"] button:focus').waitFor();
      }
      const list = page.locator('[data-page-section="list"]');
      const selected = list.locator('[data-page-section-focus] button').first();
      await selected.waitFor();
      await settled(page);
      const box = (await list.boundingBox())!;
      const bottom = await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      });
      const row = (await selected.boundingBox())!;
      assert(row.y + row.height <= box.y, 'the full selection is above the viewport');
      await page.mouse.click(box.x + 5, box.y + box.height / 2);
      await settled(page);
      assert(await selected.evaluate((el) => el === document.activeElement));
      assert.equal(await list.evaluate((el) => el.scrollTop), bottom);
      await page.close();
    }
  });
} finally {
  await browser.close();
  rmSync(repo, { recursive: true, force: true });
}
