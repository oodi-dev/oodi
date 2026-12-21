/** The frame of surfaces over panes (editors, the browser) matches their terminals'. Run through browser-test-stack.ts. */
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser, poll, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-pane-surfaces-')));
const file = path.join(dir, 'notes.txt');
writeFileSync(file, 'notes\n');

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const post = async (route: string, data: unknown) => {
    const response = await page.request.post(`${url}${route}`, { headers: { Authorization: `Bearer ${token}` }, data });
    assert(response.ok(), `${route}: ${response.status()}`);
  };
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const terminals = page.locator('[data-pane-id] .btm-wterm');
  await terminals.first().waitFor();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('%');
  await poll(async () => (await terminals.count()) === 2, { message: 'two panes' });
  const panes = await page.$$eval('[data-pane-id][style]', (els) => els.map((el) => el.getAttribute('data-pane-id')!));
  assert.equal(panes.length, 2);

  /** One screen pixel. */
  const pixel = async (x: number, y: number) => {
    await settled(page);
    return (await page.screenshot({ clip: { x, y, width: 1, height: 1 }, animations: 'disabled' })).toString('base64');
  };
  const box = async (id: string) => (await page.locator(`[data-pane-id="${id}"][style]:not([data-native-editor])`).boundingBox())!;
  const openEditor = async (id: string) => {
    await post(`/api/panes/${id}/open-editor`, { path: file, line: 1, editor: 'native' });
    await page.locator(`[data-editor-pane="${id}"]`).waitFor();
  };

  await step('the active pane line and current window tab are gray from the text color, not blue', async () => {
    const colors = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { activeLineColor } = await import('/src/lib/astryx-theme.ts' as string);
      const theme = useStore.getState().config.theme;
      const css = (color: string) => {
        const probe = document.createElement('div');
        probe.style.color = color;
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      const background = (selector: string) => getComputedStyle(document.querySelector(selector)!).backgroundColor;
      return {
        expected: css(activeLineColor(theme)),
        blue: css(theme.blue),
        line: background('[data-pane-line]'),
        tab: background('[aria-label="Terminal controls"] .astryx-tab-indicator[data-selected]'),
      };
    });
    assert.notEqual(colors.expected, colors.blue);
    assert.equal(colors.line, colors.expected, 'the active pane line');
    assert.equal(colors.tab, colors.expected, 'the current window tab');
  });

  await step('editors on both sides of a split keep the hairline between them', async () => {
    const [left, right] = (await Promise.all(panes.map(box))).sort((a, b) => a.x - b.x);
    const x = Math.round(left.x + left.width);
    const y = Math.round(left.y + left.height / 2);
    assert.equal(Math.round(right.x) - x, 1, 'panes are 1px apart');
    const hairline = await pixel(x, y);
    assert.notEqual(hairline, await pixel(x - 4, y), 'terminals have a hairline');
    for (const id of panes) await openEditor(id);
    assert.equal(await pixel(x, y), hairline, 'editors lost the hairline');
  });

  await step('the focus line keeps its color on a narrow screen as surfaces open', async () => {
    const id = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const window = session.windows[session.active_window];
      return window.panes[window.active_pane].id as string;
    });
    const wide = await page.locator(`[data-editor-pane="${id}"]`).evaluate((el) => getComputedStyle(el).borderTopColor);
    await page.setViewportSize({ width: 600, height: 800 });
    await poll(async () => (await box(id)).x < 1, { message: 'the pane fills the window' });
    const narrow = await page
      .locator(`[data-editor-pane="${id}"]`)
      .evaluate((el) => getComputedStyle(el).borderTopColor);
    assert.notEqual(narrow, wide, 'alone on screen, a pane of several shows as zoomed');
    const { x, y } = await box(id);
    const line = await pixel(x + 8, y);
    for (const surface of ['Nvim', 'Browser']) {
      await page.evaluate(
        async ({ surface, id }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState()[`set${surface}Open`](true, id);
        },
        { surface, id },
      );
      // It covers the native editor.
      await waitForAsync(
        page,
        async ({ surface, id }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const state = useStore.getState();
          const editor = document.querySelector(`[data-editor-pane="${id}"]`)!;
          return (
            state[`${surface.toLowerCase()}Open`] &&
            state[`${surface.toLowerCase()}Rect`]?.paneId === id &&
            getComputedStyle(editor).visibility === 'hidden'
          );
        },
        { surface, id },
      );
      assert.equal(await pixel(x + 8, y), line, `${surface}'s focus line`);
    }
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
