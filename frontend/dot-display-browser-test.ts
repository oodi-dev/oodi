/** The dot-matrix display and progress plots in the gallery: hover, rolls, still motion, and changes. */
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
  const roll = async (at = middle) => {
    const pictures = new Set<string>();
    for (let time = 0; time < 1000; time += 50) {
      await page.clock.runFor(50);
      const dots = await readDots(twelve);
      const { start, end } = block(dots);
      assert(Math.abs((start + end) / 2 - at) <= 1.5, `the block moved after ${time}ms: ${start}–${end}`);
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

  /** The dots that differ, of those lit in either. */
  const changed = (a: Dots, b: Dots) => {
    const lit = a.flat().filter((dot, i) => dot || b.flat()[i]).length;
    return a.flat().filter((dot, i) => dot !== b.flat()[i]).length / lit;
  };
  /** Moves the focus right to window `to` and opens it, as the current one stays on its block until then. */
  const openByKeyboard = async (from: number, to: number) => {
    const current = windows.locator('[aria-current="true"]');
    await current.focus();
    for (let i = from + 1; i <= to; i++) {
      await page.keyboard.press('ArrowRight');
      await page.clock.runFor(700);
      const focused = windows.locator(':focus');
      assert.match(await focused.innerText(), new RegExp(`^${i} ·`));
      const box = (await focused.boundingBox())!;
      assert(box.width > 20, `window ${i} is out of view`);
      assert.match(await current.innerText(), new RegExp(`^${from} ·`));
      const own = (await current.boundingBox())!;
      assert(own.width > 20 && (box.x >= own.x + own.width - 4 || box.x + box.width <= own.x + 4), 'side by side');
      const dots = await readDots(twelve);
      const { start, end, cols } = block(dots);
      assert(end - start > 8 && Math.abs((start + end) / 2 - (cols >> 1)) <= 1, `no block with the focus on ${i}`);
      // The current window's number is on it, and the names around aren't.
      assert(new Set(dots.map((row) => row.slice(start, end)).flat().filter(Boolean)).size > 1);
    }
    const before = await readDots(twelve);
    await page.keyboard.press('Enter');
    await poll(async () => (await windows.locator(':focus').getAttribute('aria-current')) === 'true');
    const jumped = changed(before, await readDots(twelve));
    assert(jumped < 0.02, `${jumped} of the dots changed before it moved`);
    const pictures = await roll((await readDots(twelve))[0].length >> 1);
    assert(pictures > 4, `${pictures} pictures of the roll`);
    assert(await hasFocus(current));
  };

  await step('arrow keys reach every window beside the current one, which rolls away once one is opened', async () => {
    await openByKeyboard(3, 11);
  });

  await step('without room for neighbors, the current window stays beside the one with the focus', async () => {
    await windows.locator(':focus').evaluate((el) => (el as HTMLElement).blur());
    await select('1 · tests');
    await page.setViewportSize({ width: 430, height: 900 });
    await page.clock.runFor(1500);
    assert.equal(await windows.locator('[data-dot-part]').count(), 1);
    await openByKeyboard(1, 4);
    assert.equal(await windows.locator('[data-dot-part]').count(), 1);
    await windows.locator(':focus').evaluate((el) => (el as HTMLElement).blur());
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.clock.runFor(1500);
  });

  await step('names in the regular font keep to the middle while they roll', async () => {
    const other = display('Long names in other characters');
    const buttons = other.getByRole('group', { name: /^Windows of/ }).getByRole('button');
    /** The pixels at both ends. */
    const ends = async () => {
      const [outer, session, link] = await Promise.all(
        [other, other.getByRole('button', { name: 'büro' }), other.getByRole('link').first()].map(
          async (part) => (await part.boundingBox())!,
        ),
      );
      return other.locator('canvas').evaluate((el, [left, right]) => {
        const canvas = el as HTMLCanvasElement;
        const g = canvas.getContext('2d')!;
        const scale = canvas.width / canvas.clientWidth;
        const pixels = (x: number, width: number) => [...g.getImageData(x, 0, width, canvas.height).data];
        const end = Math.floor(right * scale);
        return [pixels(0, Math.floor(left * scale)), pixels(end, canvas.width - end)];
      }, [session.x + session.width - outer.x, link.x - outer.x] as const);
    };
    await other.scrollIntoViewIfNeeded();
    await page.mouse.move(2, 2);
    await page.clock.runFor(700);
    const before = await ends();
    for (const to of [3, 2, 0, 4]) {
      await buttons.nth(to).evaluate((el) => (el as HTMLElement).click());
      await poll(async () => (await buttons.nth(to).getAttribute('aria-current')) === 'true');
      for (let time = 0; time < 800; time += 50) {
        await page.clock.runFor(50);
        // Dots drawn again can have other rounding.
        const now = await ends();
        const differ = now.map((end, i) => end.filter((value, at) => at % 4 === 3 && Math.abs(value - before[i][at]) > 3).length);
        assert.deepEqual(differ, [0, 0], `the ends changed ${time}ms on the way to window ${to}`);
      }
    }
    await twelve.scrollIntoViewIfNeeded();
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
    await tab('2 · logs').hover();
    await select('4 · deploy');
    expectColors(await under(twelve, tab('2 · logs')), [text], 'it moved away from the pointer');
    await page.mouse.move(2, 2);
    await select('1 · tests');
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

  await step('progress plots show their state from the first paint, and only a change turns dots', async () => {
    const page = await browser.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    // Notes any plot whose canvas shows, or whose dots don't, from its first frame on.
    await page.addInitScript(() => {
      const seen = window as unknown as { plots: number; hidden: number };
      seen.plots = seen.hidden = 0;
      const check = () => {
        for (const plot of document.querySelectorAll('svg > [data-plot]')) {
          const svg = plot.parentElement!;
          seen.plots++;
          if (!svg.nextElementSibling!.hasAttribute('hidden') || getComputedStyle(plot).visibility !== 'visible')
            seen.hidden++;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
    await page.goto(`${url}/gallery.html?entry=UsageBar`);
    const preview = page.getByTitle('Preview').contentFrame();
    const change = preview.getByRole('button', { name: 'Change the reading' });
    await change.waitFor();
    for (const entry of ['ProgressBar', 'EpicProgress', 'TaskProgress'])
      await preview.locator(`[data-entry="${entry}"] [data-plot]`).last().scrollIntoViewIfNeeded();
    const seen = () =>
      preview.locator('html').evaluate(() => {
        const { plots, hidden } = window as unknown as { plots: number; hidden: number };
        return { plots, hidden };
      });
    const { plots } = await seen();
    await poll(async () => (await seen()).plots > plots + 100);
    assert.equal((await seen()).hidden, 0);
    await change.scrollIntoViewIfNeeded();
    await change.click();
    await poll(async () => (await seen()).hidden > 0);
    await page.close();
  });

  await step('a plot shown again has its columns from the first paint', async () => {
    const { page, main } = await open(browser, 'UsageBar');
    const plot = main.locator('svg:has(> [data-plot])').first();
    // As pages do, which stay mounted while a window shows.
    const paints = await plot.evaluate(async (svg) => {
      const main = svg.closest<HTMLElement>('[data-entry]')!;
      const cols = () => (svg as SVGSVGElement).viewBox.baseVal.width / 3;
      const before = cols();
      const shown = async (width: string) => {
        main.style.width = width;
        main.style.display = '';
        // Made after the plot's own observer, so it runs after it, right before the paint.
        await new Promise<void>((resolve) => {
          const observer = new ResizeObserver(() => {
            observer.disconnect();
            resolve();
          });
          observer.observe(svg);
        });
        return { cols: cols(), wanted: Math.round(svg.clientWidth / 3) };
      };
      const hide = async () => {
        main.style.display = 'none';
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      };
      await hide();
      const same = await shown('');
      await hide();
      return { before, same, narrower: await shown('300px') };
    });
    const detail = JSON.stringify(paints);
    assert(paints.before > 100 && paints.same.cols === paints.before, detail);
    assert(Math.abs(paints.narrower.cols - paints.narrower.wanted) <= 1, detail);
    await page.close();
  });

  await step('progress plots stop turning at once when motion is turned off', async () => {
    const { page, preview, main } = await open(browser, 'UsageBar');
    await page.clock.pauseAt(60_000);
    const change = main.getByRole('button', { name: 'Change the reading' });
    const plot = main.locator('div:has(> svg > [data-plot])').first();
    const canvas = plot.locator('canvas');
    // Left alone, it rests as an SVG again.
    await change.click();
    await canvas.waitFor();
    await page.clock.runFor(400);
    assert(await canvas.isHidden(), 'it rests');
    const stops: (() => Promise<void>)[] = [
      () => page.emulateMedia({ reducedMotion: 'reduce' }),
      () => preview.locator('html').evaluate((el) => el.setAttribute('data-no-animations', '')),
    ];
    for (const [i, stop] of stops.entries()) {
      await change.click();
      await canvas.waitFor();
      await page.clock.runFor(40);
      assert(await canvas.isVisible(), 'it turns');
      await stop();
      await page.clock.runFor(20);
      assert(await canvas.isHidden(), 'the canvas is gone');
      assert.equal(await plot.locator('svg').evaluate((el) => getComputedStyle(el).visibility), 'visible');
      if (!i) await page.emulateMedia({ reducedMotion: null });
    }
    await change.click();
    await page.clock.runFor(20);
    assert(await canvas.isHidden(), 'nothing turns without motion');
    await page.close();
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
