/** `demo-dots.ts`: rrweb records the dots of the top bar and of progress plots, and no other canvas. */
// browser-test-stack: animations
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { command, launchBrowser, poll, settled, step, waitForAsync } from './browser-test-utils';
import { EVERY, mirrorDots } from './demo-dots';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const recorder = readFileSync(path.join(path.dirname(require.resolve('@rrweb/record')), 'record.umd.min.cjs'), 'utf8');

type Recording = { recorded: any[]; stopRecording: () => void; demoDotsBlank: number };
const record = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    w.recorded = [];
    w.stopRecording = w.rrwebRecord.record({
      emit: (event: unknown) => w.recorded.push(event),
      recordCanvas: false,
      maskTextSelector: '*',
      maskTextFn: (text: string) => text.replaceAll('größe', 'hidden'),
    });
  });
const recorded = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as Recording).stopRecording();
    return (window as unknown as Recording).recorded;
  });

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 600 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(`(function(){var module,exports,define;${recorder}\n})()`);
  await page.goto(url);
  await page.evaluate(mirrorDots, { every: EVERY, banned: ['\\bsecret\\b'] });
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions.length > 0;
  });
  const session_id = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions[0].id as string;
  });
  const name = (name: string) => command(page, { type: 'rename_window', session_id, name });
  const display = page.locator('[data-dot-display]');
  const mirror = display.locator('[data-demo-dots]');
  await name('dev');
  await command(page, { type: 'create_window', session_id });
  await name('größe');
  await mirror.waitFor();
  const rest = async (current: string) => {
    await display.locator('[aria-current="true"]').filter({ hasText: current }).waitFor({ state: 'attached' });
    // The roll and the last snapshot after it.
    let last = '';
    await poll(async () => {
      const now = await mirror.innerHTML();
      const same = now === last;
      last = now;
      return same;
    }, { interval: 4 * EVERY });
  };
  await rest('größe');

  await step('a mirror looks as the canvas does', async () => {
    const pictures = [];
    for (const hidden of ['[data-demo-dots]', '[data-dot-display] > canvas']) {
      const style = await page.addStyleTag({ content: `${hidden} { visibility: hidden }` });
      pictures.push((await display.screenshot()).toString('base64'));
      await style.evaluate((el) => (el as Element).remove());
    }
    const differs = await page.evaluate(async (pictures) => {
      const [a, b] = await Promise.all(
        pictures.map(async (picture) => {
          const image = new Image();
          image.src = `data:image/png;base64,${picture}`;
          await image.decode();
          const canvas = new OffscreenCanvas(image.width, image.height);
          const g = canvas.getContext('2d')!;
          g.drawImage(image, 0, 0);
          return g.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      let [count, spread] = [0, 0];
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) > 60) count++;
        spread = Math.max(spread, Math.abs(a[i] - a[0]));
      }
      return { share: count / (a.length / 4), spread };
    }, pictures);
    assert(differs.spread > 60, 'the canvas shows something');
    assert(differs.share < 0.01, `${differs.share * 100}% differs`);
  });

  await step('a recording has the dots as shapes and masks names in the regular font', async () => {
    await record(page);
    await display.getByRole('button', { name: /dev/ }).evaluate((el: HTMLElement) => el.click());
    await rest('dev');
    const events = await recorded(page);
    const json = JSON.stringify(events);
    assert(json.includes('data-demo-dots'));
    assert(!json.includes('größe'), 'the name of a window in the regular font');
    assert(!json.includes('rr_dataURL'), 'no canvas');
    const changes = events.filter(({ type, data }) => type === 3 && data.source === 0 && data.adds.some(({ node }: any) => node.isSVG && node.tagName === 'path'));
    assert(changes.length >= 3, `${changes.length} snapshots of the roll`);
  });

  await step('a private name leaves the display blank', async () => {
    await name('a secret name');
    await mirror.waitFor({ state: 'detached' });
    assert((await page.evaluate(() => (window as unknown as Recording).demoDotsBlank)) > 0);
    await name('dev');
    await mirror.waitFor();
  });
  await settled(page);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
