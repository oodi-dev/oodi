/** The dot-matrix display and progress plots in the gallery: hover, rolls, still motion, and first view. */
// browser-test-stack: animations
import assert from 'node:assert/strict';
import type { Browser, FrameLocator, Locator, Page } from 'playwright';
import { hasFocus, launchBrowser, poll, step } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';

/** The color at the middle of each dot, by row. '' for one that is off. */
const readDots = (display: Locator) =>
  display.locator('canvas').first().evaluate((el) => {
    const canvas = el as HTMLCanvasElement;
    const [cols, rows] = [Math.round(canvas.width / devicePixelRatio / 3), Math.round(canvas.height / devicePixelRatio / 3)];
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const cell = canvas.height / rows;
    return Array.from({ length: rows }, (_, y) =>
      Array.from({ length: cols }, (_, x) => {
        const at = 4 * (Math.floor((y + 0.5) * cell) * canvas.width + Math.floor((x + 0.5) * cell));
        const [r, g, b, a] = data.slice(at, at + 4);
        return a < 200 ? '' : `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
      }),
    );
  });
type Dots = Awaited<ReturnType<typeof readDots>>;

/** The dots under a control. */
async function under(display: Locator, control: Locator): Promise<Dots> {
  const dots = await readDots(display);
  const [outer, inner] = [(await display.locator('canvas').boundingBox())!, (await control.boundingBox())!];
  const start = Math.round((inner.x - outer.x) / 3);
  // Without the ring's room, a dot on each side.
  return dots.map((row) => row.slice(start + 1, start + Math.round(inner.width / 3) - 1));
}
const channels = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
/** A dot that turns has soft edges, whose rounding is off by a little. */
const near = (a: string, b: string) => channels(a).every((value, i) => Math.abs(value - channels(b)[i]) <= 3);
/** The colors of lit dots. */
function colors(dots: Dots) {
  const seen: string[] = [];
  for (const color of new Set(dots.flat().filter(Boolean)))
    if (!seen.some((other) => near(color, other))) seen.push(color);
  return seen;
}
function expectColors(dots: Dots, expected: string[], message = 'colors') {
  const found = colors(dots);
  assert(
    found.length === expected.length && expected.every((color) => found.some((other) => near(color, other))),
    `${message}: ${found} instead of ${expected}`,
  );
}

/** The columns of the solid block, from the row under its top edge, which has no letters. */
function block(dots: Dots) {
  const row = dots[1];
  return { start: row.findIndex(Boolean), end: row.length - [...row].reverse().findIndex(Boolean), cols: row.length };
}

async function open(browser: Browser, entry: string) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.install({ time: 0 });
  await page.goto(`${url}/gallery.html?entry=${entry}&scheme=oodi-default-dark`);
  const preview = page.getByTitle('Preview').contentFrame();
  const main = preview.locator(`[data-entry="${entry}"]`);
  await main.waitFor();
  await main.evaluate(() => {
    const counts = window as unknown as { dotFrames: number };
    counts.dotFrames = 0;
    const request = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) => {
      if (/dotController|plotTurns/.test(new Error().stack ?? '')) counts.dotFrames++;
      return request.call(window, callback);
    };
  });
  return { page, preview, main };
}
const token = (preview: FrameLocator, name: string) =>
  preview.locator('html').evaluate((el, name) => getComputedStyle(el).getPropertyValue(name).trim(), `--color-${name}`);

const errors: string[] = [];
const browser = await launchBrowser();
try {
  const { page, preview, main } = await open(browser, 'DotDisplay');
  const display = (label: string) => main.getByRole('region', { name: label, exact: true }).locator('[data-dot-display]');
  const twelve = display('Twelve windows');
  const windows = twelve.getByRole('group', { name: /^Windows of/ });
  const tab = (name: string) => windows.getByRole('button', { name, exact: true });
  const isCurrent = (name: string) => poll(async () => (await tab(name).getAttribute('aria-current')) === 'true');
  const select = async (name: string) => {
    await tab(name).evaluate((el) => (el as HTMLElement).click());
    await isCurrent(name);
  };
  await tab('2 · logs').waitFor();
  await twelve.scrollIntoViewIfNeeded();
  await page.mouse.move(2, 2);
  await page.clock.pauseAt(60_000);
  const text = await token(preview, 'text-primary');
  const accent = await token(preview, 'text-accent');

  await step('every display has one height, on whole device pixels', async () => {
    const sizes = await main.locator('[data-dot-display]').evaluateAll((all) =>
      all.map((el) => {
        const canvas = el.querySelector('canvas')!;
        return [el.clientHeight, canvas.clientHeight, canvas.height, canvas.width / canvas.clientWidth];
      }),
    );
    assert(sizes.length > 8);
    for (const size of sizes) assert.deepEqual(size, [39, 39, 78, 2]);
  });

  await step('dots turn blue one by one under the pointer, and back, without a render', async () => {
    const control = tab('3 · editor');
    expectColors(await under(twelve, control), [text]);
    await twelve.evaluate((el) => {
      const counts = window as unknown as { renders: number };
      counts.renders = 0;
      new MutationObserver((records) => {
        counts.renders += records.filter(({ type }) => type !== 'attributes').length;
      }).observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    await control.hover();
    await page.clock.runFor(150);
    expectColors(await under(twelve, control), [text, accent], 'gray or blue, never between');
    await page.mouse.move(2, 2);
    await page.clock.runFor(60);
    await control.hover();
    await page.clock.runFor(600);
    expectColors(await under(twelve, control), [accent]);
    expectColors(await under(twelve, tab('1 · tests')), [text], 'only what is under the pointer');
    await page.mouse.move(2, 2);
    await page.clock.runFor(600);
    expectColors(await under(twelve, control), [text]);
    assert.equal(await main.evaluate(() => (window as unknown as { renders: number }).renders), 0);
  });

  const middle = block(await readDots(twelve)).cols >> 1;
  /** Runs a second of the roll, whose block stays in the middle. */
  const roll = async () => {
    const pictures = new Set<string>();
    for (let time = 0; time < 1000; time += 50) {
      await page.clock.runFor(50);
      const dots = await readDots(twelve);
      const { start, end } = block(dots);
      assert(Math.abs((start + end) / 2 - middle) <= 1.5, `the block moved after ${time}ms: ${start}–${end}`);
      pictures.add(JSON.stringify(dots));
    }
    return pictures.size;
  };

  await step('a selected window rolls into the block, which stays in the middle', async () => {
    await tab('4 · deploy').click();
    await isCurrent('4 · deploy');
    const pictures = await roll();
    assert(pictures > 4, `${pictures} pictures of the roll`);
    for (const name of ['2 · logs', '3 · editor', '5 · notes', '6 · db'])
      expectColors(await under(twelve, tab(name)), [text], 'nothing lights up until the pointer moves');
    const next = (await tab('5 · notes').boundingBox())!;
    await page.mouse.move(next.x + 20, next.y + 15);
    await page.clock.runFor(600);
    expectColors(await under(twelve, tab('5 · notes')), [accent]);
    await page.mouse.move(2, 2);
    await page.clock.runFor(600);
  });

  await step('a roll changes course, and ends on the last window chosen', async () => {
    await select('6 · db');
    await page.clock.runFor(120);
    await select('3 · editor');
    await roll();
    assert.equal(await windows.locator('[aria-current="true"]').innerText(), '3 · editor');
    // As if it had never been elsewhere.
    const rolled = await readDots(twelve);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await select('4 · deploy');
    await select('3 · editor');
    assert.deepEqual(await readDots(twelve), rolled);
    await page.emulateMedia({ reducedMotion: null });
  });

  await step('arrow keys reach every window, and each shows while it has the focus', async () => {
    await tab('3 · editor').focus();
    for (let i = 4; i < 12; i++) {
      await page.keyboard.press('ArrowRight');
      const focused = windows.locator(':focus');
      assert.match(await focused.innerText(), new RegExp(`^${i} ·`));
      assert((await focused.boundingBox())!.width > 20, `window ${i} is out of view`);
    }
    await page.keyboard.press('Enter');
    await isCurrent('11 · scratch');
    assert(await hasFocus(tab('11 · scratch')));
    await page.clock.runFor(1500);
  });

  await step('no frames run once nothing changes', async () => {
    const frames = () => main.evaluate(() => (window as unknown as { dotFrames: number }).dotFrames);
    const before = await frames();
    assert(before > 10);
    await page.clock.runFor(2000);
    assert.equal(await frames(), before);
  });

  await step('with reduced motion everything changes at once', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await select('1 · tests');
    const now = await readDots(twelve);
    await tab('2 · logs').hover();
    expectColors(await under(twelve, tab('2 · logs')), [accent]);
    await page.mouse.move(2, 2);
    assert.deepEqual(await readDots(twelve), now);
    await page.clock.runFor(1000);
    assert.deepEqual(await readDots(twelve), now, 'nothing is left to move');
    await page.emulateMedia({ reducedMotion: null });
  });

  await step('a name with other characters is drawn in the regular font on its block', async () => {
    const other = display('Other characters');
    assert.match(await other.locator('[aria-current="true"]').innerText(), /日本語/);
    const dots = await readDots(other);
    const { start, end } = block(dots);
    assert(colors(dots.map((row) => row.slice(start, end))).length > 1);
  });

  await step('forced colors keep the text and the block', async () => {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.clock.runFor(500);
    const dots = await readDots(twelve);
    const { start, end } = block(dots);
    assert(end - start > 20);
    assert.equal(colors(dots.map((row) => row.slice(start, end))).length, 2, 'the selected name on its block');
    assert(colors(dots.map((row) => row.slice(0, start))).length > 0, 'the other names');
    await page.emulateMedia({ forcedColors: null });
  });
  await page.close();

  await step('progress plots light up from the left once they come into view, and only then', async () => {
    const { page, preview, main } = await open(browser, 'ProgressBar');
    const plots = (root: Locator) => root.locator('div:has(> svg > [data-plot])');
    const first = plots(main).first();
    await poll(async () => (await first.locator('[data-off]').count()) === 0);
    await page.clock.pauseAt(60_000);
    assert(await first.locator('canvas').isHidden());
    const later = plots(preview.locator('[data-entry="TaskProgress"]')).last();
    assert.equal(await later.locator('[data-off]').count(), 1, 'one out of view is off');
    await later.scrollIntoViewIfNeeded();
    await later.locator('canvas').waitFor();
    /** Lit dots in each half. */
    const lit = async () => {
      const dots = await readDots(later);
      const half = dots[0].length >> 1;
      return [dots.map((row) => row.slice(0, half)), dots.map((row) => row.slice(half))].map(
        (side) => side.flat().filter(Boolean).length,
      );
    };
    assert.deepEqual(await lit(), [0, 0], 'all dots start off');
    let [left, right] = [0, 0];
    for (let i = 0; i < 50 && left < 12; i++) {
      await page.clock.runFor(20);
      [left, right] = await lit();
    }
    assert(left >= 12 && right === 0, `${left} lit on the left, ${right} on the right`);
    await page.clock.runFor(1500);
    assert(await later.locator('canvas').isHidden(), 'the plot rests as an SVG');
    await main.scrollIntoViewIfNeeded();
    await later.scrollIntoViewIfNeeded();
    await page.clock.runFor(100);
    assert(await later.locator('canvas').isHidden(), 'once only');
    await page.close();
  });

  await step('progress plots are lit from the start with reduced motion', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    await page.goto(`${url}/gallery.html?entry=TaskProgress`);
    const preview = page.getByTitle('Preview').contentFrame();
    await preview.locator('[data-plot]').first().waitFor();
    assert.equal(await preview.locator('[data-off]').count(), 0);
    await page.close();
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
