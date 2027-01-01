/** Run with `just test-browser-files gallery-browser-test.ts` or Vite alone. */
import { readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { webkit, type Browser, type Locator } from 'playwright';
import { checkContrast, expectSelectionTint, hasFocus, launchBrowser, poll, step, tabKey, takesConversion } from './browser-test-utils';
import { contrastRatio, toHex } from './src/ui/color';
import { CONFIG_DEFAULTS } from './src/state/configDefaults';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';

async function checkNames(root: Locator, context: string) {
  for (const role of [
    'button',
    'textbox',
    'searchbox',
    'spinbutton',
    'combobox',
    'listbox',
    'option',
    'checkbox',
    'radio',
    'switch',
    'link',
    'slider',
    'progressbar',
    'img',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'dialog',
    'alertdialog',
  ] as const) {
    assert.equal(await root.getByRole(role, { name: /^$/ }).count(), 0, `${context}: unnamed ${role}`);
  }
}

async function sliderContrast(root: Locator, context: string) {
  // Check the rendered pair too. A thumb painted with the usual accent needn't pass on the track.
  const pairs = await root.getByRole('slider').evaluateAll((inputs) =>
    inputs.map((input) => {
      const thumb = input.closest('[data-slider-thumb]')!;
      const track = thumb.parentElement!.querySelector('[data-slider-track]')!;
      const ctx = document.createElement('canvas').getContext('2d')!;
      const fill = (element: Element) => {
        ctx.fillStyle = getComputedStyle(element).backgroundColor;
        return ctx.fillStyle;
      };
      return [fill(thumb), fill(track)];
    }),
  );
  assert(pairs.length > 0);
  for (const [thumb, track] of pairs) assert(contrastRatio(thumb, track) >= 3, `${context}: ${thumb} on ${track}`);
}

// Include the focus outline and track. Sample relative to the center of the switch or slider thumb.
async function controlPixels(control: Locator) {
  assert.equal(await control.evaluate((el) => getComputedStyle(el).forcedColorAdjust), 'auto', 'system focus colors');
  await control.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = (await control.boundingBox())!;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  const clip = { x: x - 24, y: y - 16, width: 48, height: 32 };
  const png = await control.page().screenshot({ clip, scale: 'css' });
  const pixels = await control.evaluate(async (_, data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return Array.from(ctx.getImageData(0, 0, bitmap.width, bitmap.height).data);
  }, png.toString('base64'));
  return (dx: number, dy = 0) => {
    const i = 4 * ((clip.height / 2 + dy) * clip.width + clip.width / 2 + dx);
    return toHex(pixels[i], pixels[i + 1], pixels[i + 2]);
  };
}

/** What a tooltip adds for screen readers. */
const describes = (locator: Locator) => locator.getAttribute('aria-description');
/** What `aria-describedby` refers to. */
const messageOf = (locator: Locator) =>
  locator.evaluate((el) => {
    const parts = (id: string) => [...(document.getElementById(id)?.childNodes ?? [])].map((part) => part.textContent);
    return (el.getAttribute('aria-describedby') ?? '').split(' ').flatMap(parts).join(' ');
  });
const isWithin = (locator: Locator) => locator.evaluate((el) => el.contains(document.activeElement));
const focused = (locator: Locator) => poll(() => hasFocus(locator), { message: `focus on ${locator}` });

async function checkChoiceFocus(button: Locator, context: string) {
  await focused(button);
  // Sample the inset outline and adjacent fill halfway down the left padding, clear of the label.
  const image = await button.screenshot({ scale: 'css' });
  const { edge, fill } = await button.evaluate(async (_, png) => {
    const blob = await (await fetch(`data:image/png;base64,${png}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const ctx = new OffscreenCanvas(7, 1).getContext('2d')!;
    ctx.drawImage(bitmap, 0, -Math.floor(bitmap.height / 2));
    const data = ctx.getImageData(0, 0, 7, 1).data;
    const pixel = (x: number) => [data[4 * x], data[4 * x + 1], data[4 * x + 2]] as const;
    return { edge: [pixel(1), pixel(2), pixel(3)], fill: pixel(6) };
  }, image.toString('base64'));
  const colors = edge.map((rgb) => toHex(...rgb));
  const interior = toHex(...fill);
  assert(colors.some((ink) => contrastRatio(ink, interior) >= 3), `${context}: ${button} focus ${colors} on ${interior}`);
}

async function tooltipPresses(browser: Browser) {
  const page = await browser.newPage({ hasTouch: true });
  page.setDefaultTimeout(10_000);
  await page.clock.install();
  await page.goto(`${url}/gallery.html?entry=Tooltip`);
  const preview = page.getByTitle('Preview').contentFrame();
  const button = preview.locator('#Tooltip').getByRole('button', { name: 'A press, or a tap' });
  const tooltip = preview.getByRole('tooltip').filter({ hasText: 'fake: ready' });
  const ready = tooltip.and(preview.locator('[data-open]'));
  const delay = await button.evaluate(async () => (await import('/src/ui/Tooltip.tsx' as string)).TOOLTIP_DELAY);
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 60_000));
  const closed = () => ready.waitFor({ state: 'detached' });
  const leave = async () => {
    await page.mouse.move(0, 0);
    await page.clock.runFor(delay);
    await tooltip.waitFor({ state: 'detached' });
  };

  const staysClosed = async (name: string) => {
    await closed();
    await page.clock.runFor(delay);
    assert.equal(await ready.count(), 0, `${name}: reopened after dismissal`);
    await button.hover({ position: { x: 4, y: 4 } });
    await page.clock.runFor(delay);
    assert.equal(await ready.count(), 0, `${name}: reopened on movement within the button`);
  };

  // Space and the mouse click on release. Hover must not win while either is held.
  await button.focus();
  for (const input of ['Space', 'mouse']) {
    await button.hover();
    await page.clock.runFor(delay - 1);
    if (input === 'Space') await page.keyboard.down('Space');
    else await page.mouse.down();
    await page.clock.runFor(delay);
    assert.equal(await ready.count(), 0, `opened while holding ${input}`);
    await page.mouse.move(0, 0);
    await button.hover();
    await page.clock.runFor(delay);
    assert.equal(await ready.count(), 0, `opened on reentry while holding ${input}`);
    if (input === 'Space') await page.keyboard.up('Space');
    else await page.mouse.up();
    await ready.waitFor();
    await button.press('Enter');
    await closed();
    await leave();
  }

  // One held Enter produces several keydowns.
  await page.keyboard.down('Enter');
  await ready.waitFor();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  assert(await ready.isVisible(), 'a repeated keydown closed the tooltip');
  await button.press('Enter');
  await closed();
  await leave();

  // Dragging off cancels the press.
  await button.hover();
  await page.mouse.down();
  await leave();
  await page.mouse.up();
  await button.hover();
  await page.clock.runFor(delay);
  await ready.waitFor();
  await button.click();
  await closed();

  // Returning during the closing animation still starts a fresh hover delay.
  await page.mouse.move(0, 0);
  await button.hover();
  await page.clock.runFor(delay - 1);
  assert.equal(await ready.count(), 0);
  await page.clock.runFor(1);
  await ready.waitFor();
  await button.click();
  await staysClosed('hover');

  // Returning keyboard focus opens it even while the pointer stays on the button.
  await preview.locator('#Tooltip').getByRole('button', { name: '3', exact: true }).focus();
  await page.keyboard.press(tabKey(page));
  await focused(button);
  await ready.waitFor();
  await button.press('Enter');
  await closed();
  await leave();

  for (const [name, press] of Object.entries({
    click: () => button.click(),
    Enter: () => button.press('Enter'),
    Space: () => button.press('Space'),
    tap: () => button.tap(),
  })) {
    // A single press opens immediately and stays open past the hover deadline.
    await button.hover();
    await press();
    await ready.waitFor();
    await page.clock.runFor(delay);
    assert(await ready.isVisible(), `${name}: closed after a single press`);
    await press();
    await closed();
    await leave();

    // Let the hover delay expire while the second press is closing the tooltip.
    await button.hover();
    await press();
    await ready.waitFor();
    await page.clock.runFor(delay - 1);
    await press();
    await staysClosed(name);

    await press();
    await ready.waitFor();
    await page.clock.runFor(delay);
    assert(await ready.isVisible(), `${name}: the third press keeps it open`);
    await press();
    await closed();
    await leave();
  }

  // Start fresh for touch alone, without hovering or focusing the button.
  await page.reload();
  assert(!(await button.evaluate((el) => el.matches(':hover, :focus'))));
  for (let i = 0; i < 2; i++) {
    await button.tap();
    await ready.waitFor();
    await page.clock.runFor(delay);
    assert(await ready.isVisible());
    await button.tap();
    await closed();
    await page.clock.runFor(delay);
    assert.equal(await ready.count(), 0);
  }
  await page.close();
}

async function galleryPosition(browser: Browser) {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 768, height: 800 } });
  const preview = page.getByTitle('Preview').contentFrame();
  const phone = page.getByRole('button', { name: 'Phone width' });
  // The shell is usable before the iframe has mounted.
  await page.route('**/gallery.html?preview', async route => {
    await phone.click();
    await route.continue();
  }, { times: 1 });
  await page.goto(`${url}/gallery.html?entry=Dialog`);
  const at = async (name: string, width: number) => {
    const entry = preview.locator('#' + name);
    await poll(() => entry.evaluate(async (el, expected) => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      return innerWidth === expected && Math.abs(el.getBoundingClientRect().top) < 2;
    }, width), { message: `${name} at ${width}px` });
  };
  await at('Dialog', 384);
  await phone.click();
  await at('Dialog', 768);
  assert.equal(new URL(page.url()).searchParams.get('entry'), 'Dialog');

  // Crossing the touch breakpoint should not replay the original link.
  await preview.locator('#RequestCard').evaluate(el => el.scrollIntoView());
  await at('RequestCard', 768);
  await page.setViewportSize({ width: 1200, height: 800 });
  await at('RequestCard', 1200);
  await phone.click();
  await at('RequestCard', 384);
  assert.equal(new URL(page.url()).searchParams.get('entry'), 'RequestCard');
  await page.reload();
  await at('RequestCard', 384);
  await page.close();
}

async function checkSpinner(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true });
  await page.goto(`${url}/gallery.html?entry=Spinner`);
  const preview = page.getByTitle('Preview').contentFrame();
  const root = preview.locator('html');
  const entry = preview.locator('#Spinner');
  const spinner = entry.getByRole('progressbar', { name: 'Connecting to oodi' });
  const moving = () =>
    spinner.evaluate((el) => el.getAnimations({ subtree: true }).some((a) => a.playState === 'running'));
  await poll(moving);
  const start = await spinner.screenshot();
  await poll(async () => !start.equals(await spinner.screenshot()), { message: 'the spinner changes visible dots' });

  await entry.evaluate((el) => { el.style.transform = 'translateY(-100vh)'; });
  await poll(async () => !(await moving()), { message: 'offscreen spinners stop' });
  await entry.evaluate((el) => el.style.removeProperty('transform'));
  await poll(moving);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert(!(await moving()));
  const still = await spinner.screenshot();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await poll(moving);
  await root.evaluate((el) => el.setAttribute('data-no-animations', ''));
  assert(!(await moving()));
  assert(still.equals(await spinner.screenshot()), 'both opt-outs keep the same frame');

  if (browser.browserType().name() === 'chromium') {
    await page.emulateMedia({ forcedColors: 'active' });
    const button = entry.getByRole('button', { name: 'Syncing' });
    for (const indicator of [spinner, button.locator('[data-spinner]')]) {
      const visible = await indicator.screenshot();
      await indicator.locator('[data-level="lit"]').evaluate((el) => { el.style.visibility = 'hidden'; });
      assert(!visible.equals(await indicator.screenshot()), 'forced colors keep the bright dots visible');
    }
  }
  await page.close();
}

/** Read every dot of the running segments. The clock is paused, so the step is exact. */
function readChevrons(root: Locator) {
  return root.evaluate((el) => ({
    step: Math.floor(performance.now() / 92),
    segments: [...el.querySelectorAll('[data-group="running"] > g')].map((segment) => {
      const dots = [...segment.children].flatMap((path) =>
        [...path.getAttribute('d')!.matchAll(/M([\d.]+) ([\d.]+)/g)].map(([, x, y]) => ({
          x: Math.floor(Number(x) / 3),
          y: Math.floor(Number(y) / 3),
          opacity: Number(getComputedStyle(path).strokeOpacity),
        })),
      );
      const start = Math.min(...dots.map(({ x }) => x));
      return { width: segment.children.length - 1, dots: dots.map((dot) => ({ ...dot, x: dot.x - start })) };
    }),
  }));
}

async function checkChevrons(browser: Browser, scheme: 'dark' | 'light', phone: boolean) {
  const page = await browser.newPage({ viewport: { width: phone ? 390 : 1200, height: 900 }, hasTouch: phone });
  await page.clock.install({ time: 0 });
  await page.goto(`${url}/gallery.html?entry=EpicProgress&scheme=oodi-default-${scheme}${phone ? '&phone=1' : ''}`);
  const preview = page.getByTitle('Preview').contentFrame();
  const root = preview.locator('html');
  await preview.locator(`html[data-theme="${scheme}"]`).waitFor();
  const moves = async (main: Locator) =>
    (await readChevrons(main)).segments.some(({ dots }) => dots.some(({ opacity }) => opacity < 1));
  for (const [i, name] of ['EpicProgress', 'TaskProgress'].entries()) {
    const main = preview.locator(`[data-entry="${name}"]`);
    await main.evaluate((el) => el.scrollIntoView());
    await poll(() => moves(main), { message: `${name} moves` });
    await page.clock.pauseAt(60_000 * (i + 1));
    // Sizes only: the gallery can still be settling its scroll position.
    const sizes = () => main.locator('svg, [role="img"], [role="group"]').evaluateAll((all) =>
      all.map((el) => [el.clientWidth, el.clientHeight]));
    const layout = await sizes();
    const first = await readChevrons(main);
    assert(first.segments.length > 2);
    if (name === 'EpicProgress') assert(first.segments.some(({ width }) => width === 1), 'a single column');
    const still = main.locator('path:not([data-group="running"] path)');
    const others = () => still.evaluateAll((paths) => paths.map((path) => path.outerHTML));
    const before = await others();
    if (name === 'EpicProgress') {
      const swatches = await main.getByRole('group', { name: 'Epic progress' }).first().locator('span > svg > path')
        .evaluateAll((paths) => paths.map((path) => path.getAttribute('d')!.split('M').length - 1));
      assert.deepEqual(swatches, [24, 24, 24, 24], 'legends fill three rows in every state');
    }
    for (let n = 0; n < 24; n++) {
      const { step, segments } = await readChevrons(main);
      assert.equal(step, first.step + n);
      segments.forEach(({ width, dots }, j) => {
        assert.equal(dots.length, 3 * width);
        for (const { x, y, opacity } of dots) {
          const d = (((step - x - Math.abs(y - 1)) % 8) + 8) % 8;
          const expected = d === 0 ? 0.3 : d === 1 ? 0.62 : 1;
          assert.equal(opacity, expected, `${name} segment ${j} dot ${x},${y} at step ${step}`);
        }
      });
      if (n === 5 && process.env.OODI_TEST_SHOTS) {
        const file = `${name}-${browser.browserType().name()}-${scheme}-${phone ? 'phone' : 'desktop'}.png`;
        await main.screenshot({ path: `${process.env.OODI_TEST_SHOTS}/${file}` });
      }
      await page.clock.runFor(92);
    }
    assert.deepEqual(await others(), before, 'other segments and legends stay still');
    assert.deepEqual(await sizes(), layout, 'motion leaves the layout alone');

    // Both opt-outs show solid dots until motion returns.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await poll(async () => !(await moves(main)), { message: 'reduced motion shows solid dots' });
    await page.clock.runFor(920);
    assert(!(await moves(main)));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await poll(() => moves(main));
    await root.evaluate((el) => el.setAttribute('data-no-animations', ''));
    await poll(async () => !(await moves(main)), { message: 'animations = false shows solid dots' });
    await page.clock.runFor(920);
    assert(!(await moves(main)));
    await root.evaluate((el) => el.removeAttribute('data-no-animations'));
    await poll(() => moves(main));

    // Out of view, a full pass changes nothing.
    const advances = async () => {
      const { segments } = await readChevrons(main);
      await page.clock.runFor(92);
      return JSON.stringify(segments) !== JSON.stringify((await readChevrons(main)).segments);
    };
    assert(await advances());
    await main.evaluate((el) => { el.style.transform = 'translateY(-300vh)'; });
    await poll(async () => !(await advances()), { message: 'offscreen plots stop' });
    const { segments: stopped } = await readChevrons(main);
    await page.clock.runFor(9200);
    assert.deepEqual((await readChevrons(main)).segments, stopped);
    await main.evaluate((el) => el.style.removeProperty('transform'));
    await poll(advances, { message: 'plots back in view move' });
    await page.clock.resume();
  }
  await page.close();
}

const browser = await launchBrowser();
try {
  const other = await launchBrowser(webkit);
  try {
    // Both engines together cover each scheme at each width.
    for (const [engine, desktop, touch] of [[browser, 'dark', 'light'], [other, 'light', 'dark']] as const) {
      const name = engine.browserType().name();
      await step(`gallery links and touch resizing in ${name}`, () => galleryPosition(engine));
      await step(`Spinner motion and visibility in ${name}`, () => checkSpinner(engine));
      await step(`progress chevrons in ${desktop} on desktop in ${name}`, () => checkChevrons(engine, desktop, false));
      await step(`progress chevrons in ${touch} on a phone in ${name}`, () => checkChevrons(engine, touch, true));
      await step(`pressing a tooltip takes precedence over hover in ${name}`, () => tooltipPresses(engine));
    }
  } finally {
    await other.close();
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (/^\/(api|ws)\b/.test(new URL(request.url()).pathname)) errors.push('Unexpected backend request');
  });
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname.startsWith('/ws')) errors.push('Unexpected app socket');
  });
  await page.goto(`${url}/gallery.html`);
  const scheme = page.getByRole('combobox', { name: 'Scheme' });
  const phone = page.getByRole('button', { name: 'Phone width' });
  const preview = page.getByTitle('Preview').contentFrame();
  const body = preview.locator('body');
  const section = (name: string) => preview.locator(`[data-entry="${name}"]`);
  await section('Colors').waitFor();
  const entries = await preview.locator('[data-entry]').evaluateAll(all => all.map(el => el.id));
  const scales = ['Colors', 'Type', 'Spacing', 'Radius'];
  const discovered = readdirSync(new URL('./src/ui/gallery/', import.meta.url))
    .filter(file => file.endsWith('.gallery.tsx'))
    .map(file => file.split('.gallery.tsx')[0])
    .map(name => scales.includes(name) ? 'Component / ' + name : name);
  assert.deepEqual(entries.slice(0, 4), scales);
  assert.deepEqual(entries.slice(4).sort(), discovered.sort());
  assert.deepEqual(await body.locator('[id]').evaluateAll(all => {
    const ids = all.map(el => el.id);
    return ids.filter((id, i) => ids.indexOf(id) !== i);
  }), []);
  let main = section('Colors');
  const show = async (name: string) => {
    main = section(name);
    await page.mouse.move(0, 0);
    await main.evaluate(el => {
      el.focus({ preventScroll: true });
      el.scrollIntoView();
    });
  };
  const landed = (name: string) =>
    poll(() => section(name).evaluate(el => Math.abs(el.getBoundingClientRect().top) < 2), { message: 'jump to ' + name });
  await landed('Colors');
  assert.equal(await body.evaluate(el => document.activeElement === el), true, 'examples leave focus alone');
  assert.equal(await body.getByRole('dialog').count(), 0);
  for (const mode of ['dark', 'light'] as const) {
    await step(`${mode} gallery`, async () => {
      await scheme.selectOption(`oodi-default-${mode}`);
      if (mode === 'light') {
        await phone.click();
        await page.reload();
      }
      await preview.locator(`html[data-theme="${mode}"]`).waitFor();
      await checkContrast(page.getByRole('banner'), `${mode} toolbar`);
      // Check each role across all mounted entries in a single browser call.
      await checkNames(preview.locator('[data-entry]'), mode);
      for (const name of entries) {
        await show(name);
        const context = `${mode} ${name}`;
        const heading = main.getByRole('heading', { name, exact: true }).first();
        const link = await heading.getByRole('link').getAttribute('href');
        assert.equal(new URL(link!, url).searchParams.get('entry'), name);
        if (name === 'SideNav') {
          const arm = main.getByRole('button', { name: 'Arm prefix' });
          await arm.click();
          const key = main.getByRole('navigation', { name: 'As a list' }).getByRole('link', { name: /Epics/ }).locator('kbd');
          assert(await key.evaluate(el => {
            const size = parseFloat(getComputedStyle(el).fontSize);
            const icons = [...el.querySelectorAll('svg')];
            return icons.length === 2 && icons.every(icon => {
              const { width, height } = icon.getBoundingClientRect();
              return Math.abs(width - size) < 0.1 && Math.abs(height - size) < 0.1;
            });
          }), 'armed key symbols follow the text size inside a navigation item');
          await arm.click();
        }
        if (name === 'KeyCap') {
          const enter = main.getByRole('img', { name: 'Enter', exact: true }).first();
          assert.equal(await enter.locator('svg[aria-hidden="true"]').count(), 1);
          const overlay = main.getByRole('group', { name: 'Key overlay' }).getByRole('img', { name: 'Command+Enter' });
          assert.equal(await overlay.locator('svg[aria-hidden="true"]').count(), 2);
        }
        if (name === 'KeyHint') {
          const arrows = main.getByRole('button', { name: /shift\+(up|down): group headings/ });
          assert.equal(await arrows.getByRole('img', { name: 'Shift+Up' }).locator('svg').count(), 2);
          assert(await arrows.evaluateAll(([up, down]) => {
            const first = up.getBoundingClientRect();
            const second = down.getBoundingClientRect();
            const key = up.querySelector('kbd')!.getBoundingClientRect();
            return first.right < second.left && key.left - first.left === 2 && first.right - key.right === 2;
          }));
          const down = main.getByRole('button', { name: 'ctrl+d: scroll' });
          assert.equal(await down.textContent(), '^d');
          assert(await down.locator('kbd').evaluate((key) => {
            const style = getComputedStyle(key);
            return style.fontWeight === '500' && style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderBottomWidth === '0px';
          }));
          const prefix = main.getByRole('img', { name: /^(Ctrl|Control)\+a$/ });
          assert.equal(await prefix.innerText(), '^a');
          assert.equal(await prefix.evaluate((key) => getComputedStyle(key).fontWeight), '600');
        }
        if (name === 'ViewerHints') {
          const first = main.getByRole('button', { name: 'enter: open' });
          assert(await first.evaluate(button => {
            const { left, top, height } = button.getBoundingClientRect();
            return button.querySelector('kbd')!.getBoundingClientRect().left - left === 4 &&
              button.contains(document.elementFromPoint(left + 1, top + height / 2));
          }), 'first hint has room for its hover background');
          const toggle = main.getByRole('button', { name: '?: all keys' });
          await toggle.click();
          assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
          assert(await main.getByRole('button', { name: 'p: paste' }).isDisabled());
          await toggle.click();
        }
        if (name === 'Timeline' && process.env.OODI_TEST_SHOTS) {
          await main.screenshot({ path: `${process.env.OODI_TEST_SHOTS}/timeline-${mode}.png` });
        }
        if (name === 'Dialog') {
          if (process.env.OODI_TEST_SHOTS) {
            const device = mode === 'dark' ? 'desktop' : 'phone';
            await page.screenshot({ path: `${process.env.OODI_TEST_SHOTS}/gallery-${device}-${mode}.png` });
          }
          await main.getByRole('button', { name: 'Size L', exact: true }).click();
          const dialog = body.getByRole('dialog', { name: 'A dialog in size L' });
          await dialog.waitFor();
          await checkNames(dialog, context);
          await checkContrast(dialog, context);
          await dialog.getByRole('button', { name: 'Done' }).click();
          await dialog.waitFor({ state: 'detached' });
          await landed(name);
        }
        const { width, size, overflow } = await main.evaluate((el) => ({
          width: innerWidth,
          size: getComputedStyle(el).fontSize,
          overflow: document.documentElement.scrollWidth > innerWidth,
        }));
        assert(!overflow, context);
        assert(mode === 'light' ? width === 384 && size === '16px' : width > 768 && size === '14px', context);
        if (name === 'Colors') {
          const primary = main.locator('summary').filter({ hasText: 'primary' }).first();
          assert.match(await primary.innerText(), /\d+\.\d+:1/);
          await primary.click();
          await page.mouse.move(0, 0);
          await main.getByText('body, hovered', { exact: false }).first().waitFor();
        }
        if (name === 'RequestCard') {
          const button = (name: string) => main.getByRole('button', { name, exact: true }).first();
          const reason = main.getByRole('textbox', { name: 'Reason for denying (optional)' });
          const selected = button('Browser tests');
          await selected.press('Space');
          assert.equal(await selected.getAttribute('aria-pressed'), 'true');
          for (const forcedColors of ['none', 'active'] as const) {
            await page.emulateMedia({ forcedColors, colorScheme: mode });
            const tabTo = async (target: Locator, back = false) => {
              await page.keyboard.press(tabKey(page, back));
              await checkChoiceFocus(target, `${context}, forced colors ${forcedColors}`);
            };
            await reason.focus();
            await tabTo(button('Allow once'));
            await tabTo(button('Always allow'));
            await tabTo(button('Allow once'), true);
            await button('Lint').focus();
            await tabTo(selected);
            await page.keyboard.press(tabKey(page));
            await tabTo(selected, true);
          }
          await page.emulateMedia({ forcedColors: null, colorScheme: null });
        }
        if (name === 'EmptyState') {
          const eyes = main.locator('[data-terminal-eyes][aria-hidden="true"]');
          assert.deepEqual(await eyes.evaluateAll((marks) => marks.map((mark) => mark.checkVisibility())), [true, false]);
          const state = (name: string) => main.getByRole('heading', { name }).locator('../..');
          assert.equal(await state('No usage received yet').locator(':scope > [aria-live="polite"]').count(), 1);
          await state('No epics yet').locator(':scope > span[aria-hidden] > svg').waitFor();
          await main.getByRole('button', { name: 'New epic' }).waitFor();
          await main.getByRole('button', { name: 'Clear filter' }).waitFor();
        }
        if (name === 'StatPlot') {
          const levels = (title: string) =>
            main.getByRole('region', { name: title }).locator('[data-level]').evaluateAll((paths) =>
              paths.map((path) => ({ d: path.getAttribute('d'), opacity: path.getAttribute('stroke-opacity') })),
            );
          const live = await levels('Cores');
          const stale = await levels('Stale');
          assert.deepEqual(stale.map((p) => p.d), live.map((p) => p.d), 'stale dots hold the last reading');
          assert.deepEqual(live.map((p) => p.opacity), ['0.13', '0.35', '1']);
          assert.deepEqual(stale.map((p) => p.opacity), ['0.13', '0.13', '0.35']);
          await main.getByRole('img', { name: 'Network upload and download rates' }).hover();
          await preview.getByRole('tooltip').filter({ hasText: 'Sent above the middle row' }).waitFor();
        }
        if (name === 'Spinner') {
          const layoutOf = (spinners: Locator) =>
            spinners.evaluateAll((els) =>
              els.map((el) => {
                const [box, grid] = [el, el.querySelector('svg')!].map((part) => part.getBoundingClientRect());
                return [box.width, box.height, grid.width, grid.height, grid.x - box.x, grid.y - box.y];
              }),
            );
          // Whole dots at the plots' 3px pitch, centered in the box.
          assert.deepEqual(await layoutOf(main.getByRole('progressbar')), [
            [14, 14, 12, 12, 1, 1],
            [20, 20, 18, 18, 1, 1],
            [36, 36, 36, 36, 0, 0],
          ]);
          const button = main.getByRole('button', { name: 'Syncing' });
          assert.equal(await button.locator('[data-spinner]').getAttribute('aria-hidden'), 'true');
          // The size of a button's icons leaves the dots alone.
          assert.deepEqual(await layoutOf(button.locator('[data-spinner]')), [[14, 14, 12, 12, 1, 1]]);
          assert.equal(
            await button.locator('[data-level="lit"]').evaluate((el) => getComputedStyle(el).stroke),
            await button.evaluate((el) => getComputedStyle(el).color),
          );
        }
        if (name === 'LoadingText') {
          const statuses = main.getByRole('status');
          assert.equal(await statuses.count(), 7);
          assert.equal(await main.getByRole('progressbar').count(), 0);
          const sizes = await statuses.locator('[data-spinner][aria-hidden="true"]').evaluateAll((els) =>
            els.map((el) => {
              const { width, height } = el.getBoundingClientRect();
              return [width, height];
            }),
          );
          assert.deepEqual(sizes, [14, 14, 20, 14, 36].map((side) => [side, side]));
          const inline = statuses.getByText('Reconnecting…', { exact: true }).first();
          const medium = statuses.getByText('Collecting host information…');
          const error = statuses.getByText('Could not connect');
          const reserved = statuses.getByText('Checking this browser…');
          assert.equal((await reserved.boundingBox())!.x, (await medium.boundingBox())!.x);
          for (const label of [inline, medium, reserved, error]) {
            const line = await label.evaluate(el => {
              const block = el.parentElement!.parentElement!;
              return [block.getBoundingClientRect().height, parseFloat(getComputedStyle(block).lineHeight)];
            });
            assert(Math.abs(line[0] - line[1]) < 0.1, `${context} line height ${line}`);
          }
          assert.equal((await error.boundingBox())!.x, (await inline.locator('..').boundingBox())!.x);
          const narrow = statuses.getByText('Reconnecting…', { exact: true }).last();
          assert(await narrow.evaluate(el => el.clientWidth < el.scrollWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
          const compact = statuses.getByText('Reconnecting, on a narrow rail');
          assert((await compact.boundingBox())!.width <= 1);
          assert.equal(await statuses.filter({ hasText: 'Could not connect' }).locator('[data-spinner]').count(), 0);
        }
        if (name === 'StatusIcon') {
          for (const state of ['pending', 'running', 'done', 'error']) {
            const icon = main.getByRole(state === 'running' ? 'progressbar' : 'img', { name: state, exact: true });
            const box = (await icon.boundingBox())!;
            assert.deepEqual([box.width, box.height], [14, 14]);
          }
          assert.equal(await main.locator('[data-spinner]').count(), 1);
        }
        if (name === 'QrCode') {
          const code = main.getByRole('img', { name: 'QR code' });
          assert.equal(await code.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
          assert.equal(await code.locator('path').evaluate((el) => getComputedStyle(el).fill), 'rgb(0, 0, 0)');
        }
        if (name === 'Slider') await sliderContrast(main, context);
        if (name === 'Type') {
          const identifier = main.getByText('type-body', { exact: true });
          const [family, weight] = await identifier.evaluate((el) => {
            const css = getComputedStyle(el);
            return [css.fontFamily, css.fontWeight];
          });
          assert(family.includes(CONFIG_DEFAULTS.terminal.fontFamily));
          assert.equal(weight, String(CONFIG_DEFAULTS.terminal.fontWeight));
        }
        if (name === 'States') {
          const fields = main.getByRole('textbox', { name: 'Session name', exact: true });
          assert.equal(await fields.count(), 7);
          const [rest, hover, focus, pressed] = await fields.evaluateAll((fields) =>
            fields.map((field) => {
              const css = getComputedStyle(field);
              return {
                veil: css.backgroundImage,
                outline: css.outlineStyle,
                border: css.borderColor,
                label: getComputedStyle((field as HTMLInputElement).labels![0]).color,
              };
            }),
          );
          assert.notEqual(hover.veil, rest.veil);
          assert.notEqual(pressed.veil, hover.veil);
          assert.notEqual(pressed.veil, rest.veil);
          assert.equal(focus.outline, 'solid');
          assert.notEqual(focus.label, rest.label);
          assert.notEqual(hover.border, rest.border);
          await fields.first().hover();
          assert.equal(await fields.first().evaluate((el) => getComputedStyle(el).borderColor), hover.border);
          await fields.first().focus();
          assert.equal(
            await fields.first().evaluate((el) => getComputedStyle((el as HTMLInputElement).labels![0]).color),
            focus.label,
          );
          await fields.first().blur();
          await page.mouse.move(0, 0);
          assert(await fields.nth(4).isDisabled());
          assert.equal(await fields.nth(5).getAttribute('aria-busy'), 'true');
          assert.equal(await fields.nth(6).getAttribute('aria-invalid'), 'true');
        }
        // Sample the blinking caret in its visible phase.
        if (name === 'Caret') await page.emulateMedia({ reducedMotion: 'reduce' });
        await checkContrast(main, context);
        if (name === 'Caret') await page.emulateMedia({ reducedMotion: null });
        assert.equal(
          await main.locator(':is(button, a) :is(button, a, input)').count(),
          0,
          `${context}: nested controls`,
        );
      }
    });
  }
  await step('task checkboxes have names and Markdown links retain their text', async () => {
    await show('MarkdownBody');
    assert(await main.getByRole('checkbox', { name: 'Compile', exact: true }).isChecked());
    assert(await main.getByRole('checkbox', { name: 'Check types', exact: true }).isChecked());
    assert(!(await main.getByRole('checkbox', { name: 'Test', exact: true }).isChecked()));
    assert.equal(await main.locator('img').count(), 0);
    const link = main.getByRole('link', { name: 'log image', exact: true });
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
  });
  await step('diff counts and shapes survive forced colors', async () => {
    await show('Diff');
    await page.emulateMedia({ forcedColors: 'active' });
    // Sample the center row of each column. Only additions fill all three rows.
    for (const [name, counts, top, middle] of [
      ['0 additions, 0 deletions', '+0-0', '', ''],
      ['1 addition, 0 deletions', '+1', '#########', '#########'],
      ['0 additions, 9 deletions', '-9', '#########', '.........'],
      ['1 addition, 1 deletion', '+1-1', '####.####', '####.....'],
      ['12345 additions, 1 deletion', '+12345-1', '#######.#', '#######..'],
      ['1 addition, 12345 deletions', '+1-12345', '#.#######', '#........'],
    ] as const) {
      const stat = main.getByRole('img', { name, exact: true });
      assert.equal(await stat.textContent(), counts);
      const grid = stat.locator('svg[aria-hidden="true"]');
      const rows = await grid.evaluateAll((plots) => plots.flatMap((plot) => {
        const paths = [...plot.querySelectorAll('path')];
        return [1.5, 4.5, 7.5].map((y) => Array.from({ length: 9 }, (_, x) =>
          paths.some((path) => path.isPointInStroke(new DOMPoint(3 * x + 1.5, y))) ? '#' : '.'
        ).join(''));
      }));
      assert.deepEqual(rows, top ? [top, middle, top] : [], name);
    }
    const mixed = main.getByRole('img', { name: '12345 additions, 1 deletion' });
    const before = await mixed.screenshot();
    const deletion = mixed.locator('path').last();
    await deletion.evaluate((path) => { path.style.visibility = 'hidden'; });
    assert(!before.equals(await mixed.screenshot()), 'the lone deletion is visible');
    await deletion.evaluate((path) => { path.style.visibility = ''; });
    await page.emulateMedia({ forcedColors: 'none' });
  });
  await step('diff signs and lines on every surface', async () => {
    await show('Diff');
    for (const mode of ['dark', 'light']) {
      await scheme.selectOption(`muted-${mode}`);
      await preview.locator(`html[data-theme="${mode}"]`).waitFor();
      await checkContrast(main, `muted-${mode} diff`);
    }
  });
  await step('scroll between live examples and keep the reading position across reflows', async () => {
    await show('States');
    const field = main.getByRole('textbox').first();
    await field.fill('still here');
    await show('Dialog');
    await main.evaluate(el => scrollBy(0, el.getBoundingClientRect().height / 4));
    const samePlace = () => poll(() => main.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return Math.abs(rect.top + rect.height / 4) < 2;
    }), { message: 'still a quarter of the way through Dialog' });
    await scheme.selectOption('oodi-default-dark');
    await preview.locator('html[data-theme="dark"]').waitFor();
    await samePlace();
    await phone.click();
    await poll(() => main.evaluate(() => innerWidth > 768));
    await samePlace();
    await phone.click();
    await poll(() => main.evaluate(() => innerWidth === 384));
    await samePlace();
    await scheme.selectOption('oodi-default-light');
    await preview.locator('html[data-theme="light"]').waitFor();
    await show('States');
    assert.equal(await field.inputValue(), 'still here');
  });
  await step('a loading button keeps its width, focus and name, and ignores presses', async () => {
    await show('Button');
    const save = main.getByRole('button', { name: 'Save', exact: true });
    const finish = main.getByRole('button', { name: 'Finish', exact: true });
    assert.match((await describes(save))!, /^Save the draft \(.+\+Enter\)$/);
    // A shortcut alone is a tooltip too.
    assert.equal(await describes(main.getByRole('button', { name: 'Close', exact: true })), 'Esc');
    const width = () => save.evaluate((el) => el.getBoundingClientRect().width);
    const before = await width();
    await save.focus();
    await page.keyboard.press('Enter');
    await main.getByText('Saved 1×', { exact: false }).waitFor();
    assert.equal(await save.getAttribute('aria-busy'), 'true');
    assert.equal(await width(), before);
    // A press that got through would submit the form.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await save.click({ force: true });
    assert(await save.evaluate((el) => el === document.activeElement));
    await main.getByText('Saved 1×', { exact: false }).waitFor();
    await finish.click();
    assert.equal(await save.getAttribute('aria-busy'), null);
    // Now that nothing loads, it is disabled, with the focus still on it.
    assert.equal(await finish.getAttribute('aria-disabled'), 'true');
    assert(await finish.evaluate((el) => el === document.activeElement));
    await save.click();
    await main.getByText('Saved 2×', { exact: false }).waitFor();
  });
  await step('text gives way to the button or badge beside it', async () => {
    for (const [name, label] of [
      ['Button', 'Reopen epic'],
      ['Badge', 'Epic 44'],
    ]) {
      await show(name);
      const cut = (text: string) =>
        main.getByText(text, { exact: false }).evaluate((el) => el.scrollWidth > el.clientWidth);
      assert(!(await cut(label)), name);
      assert(await cut(name === 'Button' ? 'Text beside a button' : 'A title gives way'), name);
    }
  });
  await step('tooltips show on hover, without repeating the name to screen readers', async () => {
    await show('IconButton');
    const icon = (name: string) => main.getByRole('button', { name, exact: true });
    assert.equal(await describes(icon('Close')), 'Esc');
    assert.equal(await describes(icon('Live pane')), null);
    await icon('Close').hover();
    const tooltip = body.getByRole('tooltip');
    await tooltip.filter({ hasText: 'CloseEsc' }).waitFor();
    await icon('Close search').hover();
    await tooltip.waitFor({ state: 'detached' });
    await show('Tooltip');
    const save = main.getByRole('button', { name: 'Save', exact: true });
    // One from the keyboard stays when a mouse that rested on its button leaves.
    const run = main.getByRole('button', { name: 'Run', exact: true });
    const background = tooltip.filter({ hasText: 'Runs in the background' });
    await run.hover();
    await background.waitFor();
    await save.focus();
    await page.keyboard.press('Shift+Tab');
    await focused(run);
    await background.waitFor();
    // As when the user is about to press a shortcut.
    await page.keyboard.press('Shift');
    await page.keyboard.press('Control');
    for (let i = 0; i < 3; i++) {
      await page.mouse.move(0, i);
      await run.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    assert.equal(await background.and(body.locator('[data-open]')).count(), 1);
    await page.keyboard.press('Shift+Tab');
    await background.waitFor({ state: 'detached' });
    // Also why a button is disabled, and by keyboard.
    await run.focus();
    await page.keyboard.press('Tab');
    assert(await hasFocus(save));
    await tooltip.filter({ hasText: 'Nothing changed yet' }).waitFor();
    // Run's own, as Tab came last before it got the focus.
    await background.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await tooltip.waitFor({ state: 'detached' });
    // A press by keyboard opens and closes one with `onPress`.
    const ready = tooltip.filter({ hasText: 'fake: ready' });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await focused(main.getByRole('button', { name: 'A press, or a tap' }));
    await ready.waitFor();
    await page.keyboard.press('Escape');
    for (const key of ['Enter', 'Space']) {
      await ready.waitFor({ state: 'detached' });
      await page.keyboard.press(key);
      await ready.waitFor();
      await page.keyboard.press(key);
    }
    await ready.waitFor({ state: 'detached' });
    // Text that is cut off, but not text that fits.
    const title = 'A task with a title that is much longer than its row';
    await main.getByText('Text that is cut off').hover();
    await main.getByText(title).hover();
    // Screen readers have it already, so it is hidden from them.
    const full = body.locator('[role="tooltip"][aria-hidden="true"]').filter({ hasText: title });
    await full.waitFor();
    await checkContrast(full, 'a tooltip');
    // Among small buttons, one that covers the next lets the pointer through.
    const [pane, covered] = [1, 3].map((n) => main.getByRole('button', { name: `Pane ${n}`, exact: true }));
    await pane.hover();
    const covering = tooltip.filter({ hasText: 'Switch to pane 1' });
    await covering.waitFor();
    const [over, at] = await Promise.all([covering, covered].map(async (el) => (await el.boundingBox())!));
    assert(over.y < at.y + at.height && over.y + over.height > at.y, 'the tooltip covers the next line');
    await covered.hover();
    await tooltip.filter({ hasText: 'Switch to pane 3' }).waitFor();
    await page.mouse.move(0, 0);
    await full.waitFor({ state: 'detached' });
  });
  /** Keys pressed before the next frame. Returns what then has the focus. */
  const pressQuickly = (keys: (string | KeyboardEventInit)[]) =>
    body.evaluate(async (body, keys) => {
      const view = body.ownerDocument.defaultView!;
      const { requestAnimationFrame } = view;
      const held: FrameRequestCallback[] = [];
      view.requestAnimationFrame = (callback) => -held.push(callback);
      for (const init of keys.map((key) => (typeof key === 'string' ? { key } : key))) {
        const { key } = init;
        const target = body.ownerDocument.activeElement as HTMLElement;
        const goesOn = target.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
        // As the browser does for a real one, but not with one that ends a conversion.
        if (goesOn && typeof init.isComposing !== 'boolean' && !init.keyCode && key === 'Enter' && target.matches('button')) target.click();
        // React renders in between, as it does between real keys.
        await new Promise((done) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = done;
          port2.postMessage(null);
        });
      }
      const last = body.ownerDocument.activeElement?.textContent;
      view.requestAnimationFrame = requestAnimationFrame;
      for (const callback of held) requestAnimationFrame(callback);
      return last;
    }, keys);
  await step('menus: arrow keys, choices, and disabled items', async () => {
    await show('Menu');
    const status = main.getByRole('status').first();
    const open = async (name: string) => {
      await main.getByRole('button', { name, exact: true }).focus();
      await page.keyboard.press('Enter');
      const menu = body.getByRole('menu', { name });
      await menu.waitFor();
      return menu;
    };
    const actions = await open('Task actions');
    await focused(actions.getByRole('menuitem', { name: 'Rename' }));
    await checkContrast(actions, 'a menu');
    // Focus reaches a disabled item, which says why, and picks nothing.
    await page.keyboard.press('ArrowDown');
    const archive = actions.getByRole('menuitem', { name: 'Archive' });
    await focused(archive);
    assert(await archive.evaluate((el) => {
      const css = getComputedStyle(el);
      return css.outlineStyle === 'solid' && css.outlineWidth === '2px' && Number(css.opacity) < 1;
    }), 'the disabled item stays dim and shows keyboard focus');
    await page.keyboard.press('Enter');
    assert.equal(await status.innerText(), 'Nothing picked yet');
    await page.keyboard.press('d');
    await focused(actions.getByRole('menuitem', { name: 'Delete' }));
    await page.keyboard.press('Enter');
    await actions.waitFor({ state: 'detached' });
    assert.equal(await status.innerText(), 'Delete');
    // The menu is outside the part of the screen that became inert.
    const portaled = await open('Task actions');
    await main.evaluate((el) => el.setAttribute('inert', ''));
    await portaled.waitFor({ state: 'detached' });
    await main.evaluate((el) => el.removeAttribute('inert'));
    assert.equal(await portaled.count(), 0);
    // Escape gives the focus back at once.
    await focused((await open('Long menu')).getByRole('menuitem', { name: 'Item 1', exact: true }));
    assert.equal(await pressQuickly(['Escape']), 'Long menu');
    await body.getByRole('menu').waitFor({ state: 'detached' });
    const view = await open('View');
    await checkNames(view, 'a menu');
    await checkContrast(view, 'a menu with groups');
    const closedTasks = view.getByRole('menuitemcheckbox', { name: 'Show closed tasks' });
    await closedTasks.click();
    assert.equal(await closedTasks.getAttribute('aria-checked'), 'true');
    await view.getByRole('menuitemradio', { name: 'By name' }).click();
    await view.waitFor({ state: 'detached' });
    const radio = (await open('View')).getByRole('menuitemradio', { name: 'By name' });
    assert.equal(await radio.getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    // One longer than the window scrolls.
    const long = await open('Long menu');
    const fits = await long.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight && el.scrollHeight > el.clientHeight;
    });
    assert(fits);
    await page.keyboard.press('Escape');
    await long.waitFor({ state: 'detached' });
    for (const state of ['disabled', 'loading']) {
      const button = main.getByRole('button', { name: `Actions, ${state}` });
      await button.click({ force: true });
      await button.press('Enter');
      await button.press('ArrowDown');
      assert.equal(await body.getByRole('menu').count(), 0, state);
    }
  });
  await step('selectors: names, keyboard, search, and states that keep them closed', async () => {
    await show('Selector');
    const field = (name: string | RegExp) => main.getByRole('combobox', { name, exact: true });
    const picks = main.getByRole('status').filter({ hasText: 'picked' });
    const branch = field('Base branch');
    await branch.focus();
    await page.keyboard.press('ArrowDown');
    const portal = body.locator(':scope > :not(#root)');
    const list = portal.getByRole('listbox');
    await list.waitFor();
    assert.equal(await portal.getByRole('listbox', { name: 'Base branch' }).count(), 1);
    await focused(list.getByRole('option', { name: 'main' }));
    await checkContrast(list, 'options');
    // The current one counts as a pick, too.
    await page.keyboard.press('Enter');
    await list.waitFor({ state: 'hidden' });
    assert.equal(await picks.innerText(), '1 picked');
    await focused(branch);
    await page.keyboard.press('Enter');
    // The list shows before it has the keyboard.
    await focused(list.getByRole('option', { name: 'main' }));
    await page.keyboard.press('d');
    await focused(list.getByRole('option', { name: 'design-system' }));
    await page.keyboard.press('Enter');
    await list.waitFor({ state: 'hidden' });
    assert.match(await branch.innerText(), /design-system/);
    // Typed ahead, before the list has the keyboard. An Enter that ends a conversion picks nothing.
    for (const sign of [{ isComposing: true }, { keyCode: 229 }]) {
      assert.match((await pressQuickly(['Enter', 'm', { key: 'Enter', ...sign }]))!, /design-system/, 'on the trigger');
      await focused(list.getByRole('option', { name: 'main' }));
      assert.match(await branch.innerText(), /design-system/);
      await page.keyboard.press('Escape');
      await list.waitFor({ state: 'hidden' });
    }
    await pressQuickly(['Enter', 'm', 'Enter']);
    await list.waitFor({ state: 'hidden' });
    assert.match(await branch.innerText(), /main/);
    const repository = field('Repository');
    await repository.click();
    const search = portal.getByRole('searchbox', { name: 'Find a repository' });
    await focused(search);
    assert.equal(await search.evaluate((el) => getComputedStyle(el.parentElement!).outlineStyle), 'none');
    await page.keyboard.type('repo-42');
    await list.getByRole('option', { name: 'repo-41' }).waitFor({ state: 'detached' });
    assert(!(await takesConversion(search)));
    await focused(search);
    await page.keyboard.press('Enter');
    await search.waitFor({ state: 'hidden' });
    assert.match(await repository.innerText(), /repo-42/);
    await repository.click();
    await focused(search);
    assert.equal(await search.inputValue(), '');
    await page.keyboard.press('Escape');
    // Typing on the closed one opens and filters it, and picks nothing.
    await search.waitFor({ state: 'hidden' });
    await focused(repository);
    assert(!(await takesConversion(repository, { key: 'r' })));
    assert.equal(await search.count(), 0);
    await page.keyboard.type('repo-17');
    await list.getByRole('option', { name: 'repo-16' }).waitFor({ state: 'detached' });
    assert.equal(await search.inputValue(), 'repo-17');
    assert.match(await repository.innerText(), /repo-42/);
    await search.fill('');
    await page.keyboard.type('nothing like it');
    await portal.getByText('Nothing found').waitFor();
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'hidden' });
    await field('Tags').click();
    await portal.getByText('No tags yet').waitFor();
    await page.keyboard.press('Escape');
    // A disabled one doesn't hold up its form.
    const profile = field('Profile');
    const valid = () =>
      main.getByRole('form', { name: 'Task' }).evaluate((el) => (el as HTMLFormElement).checkValidity());
    assert.equal(await profile.getAttribute('aria-required'), 'true');
    assert.equal(await field('Unused profile').getAttribute('aria-required'), null);
    assert.equal(await valid(), false);
    await profile.click();
    await list.getByRole('option', { name: 'main' }).click();
    await list.waitFor({ state: 'hidden' });
    assert.equal(await valid(), true);
    for (const state of ['disabled', 'loading']) {
      const selector = field(`Branch, ${state}`);
      const before = await selector.innerText();
      await selector.click({ force: true });
      for (const key of ['Enter', 'ArrowDown', 'm']) await page.keyboard.press(key);
      assert.equal(await list.filter({ visible: true }).count(), 0, state);
      assert.equal(await selector.innerText(), before, state);
      const tint = await selector.evaluate((el) => el.matches(':hover') && getComputedStyle(el).backgroundImage);
      assert.equal(tint, 'none', `${state}: no tint under the mouse`);
      assert(await hasFocus(selector), `${state} keeps focus`);
    }
    assert.equal(await messageOf(field('Branch, disabled')), 'The task runs already');
    assert.equal(await messageOf(field('Unused profile')), 'The draft has one For the next task');
    assert.equal(await field('Branch, invalid').getAttribute('aria-invalid'), 'true');
  });
  await step('keyboard toggles and immediate settings', async () => {
    await show('IconButton');
    const live = main.getByRole('button', { name: 'Live pane', pressed: true });
    await live.press('Space');
    await main.getByRole('button', { name: 'Live pane', pressed: false }).waitFor();
    await show('Switch');
    const wrap = (state: string) => main.getByRole('switch', { name: `Wrap lines, ${state}` });
    await wrap('rest').press('Space');
    assert(await wrap('rest').isChecked());
    await wrap('rest').press('Enter');
    assert(!(await wrap('rest').isChecked()));
    await main.getByText('Wrap lines, rest', { exact: true }).click();
    assert(await wrap('rest').isChecked());
    for (const state of ['disabled', 'loading']) {
      const control = wrap(state);
      assert(await control.isDisabled());
      await control.click({ force: true });
      assert(await control.isChecked());
      await control.press('Space');
      assert(await control.isChecked());
      assert(await hasFocus(control));
    }
    assert.equal(await wrap('loading').getAttribute('aria-busy'), 'true');
  });
  await step('slider steps, endpoints, formatted values and errors', async () => {
    await show('Slider');
    const slider = main.getByRole('slider', { name: 'Layer opacity' });
    for (const [key, value] of [
      ['Home', '0'],
      ['ArrowRight', '0.01'],
      ['PageUp', '0.11'],
      ['End', '1'],
      ['ArrowDown', '0.99'],
    ]) {
      await slider.press(key);
      assert.equal(await slider.getAttribute('aria-valuenow'), value);
    }
    assert.equal(await slider.getAttribute('aria-valuetext'), '99%');
    await main.getByText('99%', { exact: true }).waitFor();
    assert(await main.getByRole('slider', { name: 'Font size, disabled' }).isDisabled());
    const invalid = main.getByRole('slider', { name: 'Font size, invalid' });
    assert.equal(await invalid.getAttribute('aria-invalid'), 'true');
    assert.equal(await messageOf(invalid), 'Choose a smaller size.');
  });
  for (const colorScheme of ['light', 'dark'] as const) {
    for (const theme of ['dark', 'light']) {
      await step(`Switch and Slider in forced ${colorScheme} with oodi ${theme}`, async () => {
        await page.emulateMedia({ forcedColors: 'active', colorScheme, reducedMotion: 'reduce' });
        await scheme.selectOption(`oodi-default-${theme}`);
        await preview.locator(`html[data-theme="${theme}"]`).waitFor();
        const cue = (ink: string, fill: string, name: string) =>
          assert(contrastRatio(ink, fill) >= 3, `${name}: ${ink} on ${fill}`);

        await page.reload();
        await show('Switch');
        const toggle = main.getByRole('switch', { name: 'Wrap lines, rest' });
        await main.getByRole('switch', { name: 'Include document, rest' }).press('Tab');
        await focused(toggle);
        // The two positions are 16px apart. Space must move the visible thumb as well as the state.
        for (const dx of [-8, 8]) {
          assert.equal(await toggle.isChecked(), dx > 0);
          const pixel = await controlPixels(toggle);
          assert.equal(pixel(-dx), pixel(0), 'the opposite position is empty');
          cue(pixel(dx), pixel(-dx), 'switch thumb');
          cue(pixel(0, -14), pixel(0, -12), 'switch focus');
          await toggle.press('Space');
        }
        for (const state of ['disabled', 'loading']) {
          for (const [label, dx] of [['Include document', 8], ['Wrap lines', -8]] as const) {
            const control = main.getByRole('switch', { name: `${label}, ${state}` });
            assert(await control.isDisabled());
            await control.press('Space');
            assert(await hasFocus(control));
            assert.equal(await control.isChecked(), dx > 0);
            const pixel = await controlPixels(control);
            assert.equal(pixel(-dx), pixel(0), 'the opposite position is empty');
            if (state === 'loading') {
              assert.equal(await control.getAttribute('aria-busy'), 'true');
              // The still spinner has a bright dot below the center and a dim one in the top right corner.
              cue(pixel(dx + 1, 1), pixel(dx + 4, -5), 'loading dots');
              cue(pixel(dx + 1, 1), pixel(-dx), 'loading position');
              const [radius, corner] = await control.locator('[data-spinner]').evaluate((el) => {
                const [box, grid] = [el, el.querySelector('svg')!].map((part) => part.getBoundingClientRect());
                // From the center to the edge of a corner dot.
                return [box.width / 2, Math.SQRT2 * (grid.width / 2 - 1.5) + 1.23];
              });
              assert(radius >= corner, `the thumb's radius ${radius} covers the corner dots at ${corner}`);
            } else {
              cue(pixel(dx), pixel(-dx), 'disabled switch thumb');
            }
          }
        }

        await show('Slider');
        const slider = main.getByRole('slider', { name: 'Layer opacity' });
        await slider.press('ArrowRight');
        assert.equal(await slider.getAttribute('aria-valuenow'), '0.61');
        assert.equal(await slider.getAttribute('aria-valuetext'), '61%');
        const enabled = await controlPixels(slider.locator('..'));
        cue(enabled(0), enabled(18), 'solid slider thumb');
        cue(enabled(0, -12), enabled(0, -10), 'slider focus');
        const disabled = main.getByRole('slider', { name: 'Font size, disabled' });
        assert(await disabled.isDisabled());
        await disabled.locator('../..').locator('[data-slider-track]').click();
        assert.equal(await disabled.getAttribute('aria-valuenow'), '14');
        const hollow = await controlPixels(disabled.locator('..'));
        assert.equal(hollow(0), hollow(18), 'disabled thumb has a hollow center');
        cue(hollow(0, -8), hollow(0), 'disabled slider edge');
      });
    }
  }
  await page.emulateMedia({ forcedColors: null, colorScheme: null, reducedMotion: null });
  await step('number fields step, clamp and clear', async () => {
    await show('NumberInput');
    const count = main.getByRole('textbox', { name: 'Recent windows, rest' });
    await count.press('Home');
    assert.equal(await count.inputValue(), '1');
    assert(await main.getByRole('button', { name: 'Decrease Recent windows, rest' }).isDisabled());
    await count.press('ArrowUp');
    assert.equal(await count.inputValue(), '2');
    await count.press('End');
    assert.equal(await count.inputValue(), '24');
    await count.fill('30');
    await count.press('Tab');
    assert.equal(await count.inputValue(), '24');
    const deferred = main.getByRole('textbox', { name: 'Recent windows on Enter or blur' });
    await deferred.fill('0');
    assert.equal(await count.inputValue(), '24');
    assert(!(await takesConversion(deferred)));
    assert.equal(await deferred.inputValue(), '0');
    assert.equal(await count.inputValue(), '24');
    await deferred.press('Enter');
    assert(await hasFocus(deferred));
    assert.equal(await deferred.inputValue(), '1');
    assert.equal(await count.inputValue(), '1');
    await deferred.press('ArrowUp');
    assert.equal(await count.inputValue(), '2');
    await main.getByRole('button', { name: 'Increase Recent windows on Enter or blur' }).click();
    assert.equal(await count.inputValue(), '3');
    await deferred.fill('99');
    assert.equal(await count.inputValue(), '3');
    await deferred.press('Tab');
    assert.equal(await count.inputValue(), '24');
    await count.fill('');
    assert.equal(await messageOf(count), 'Enter a window count.');
    assert.equal(await count.getAttribute('aria-invalid'), 'true');
    const position = main.getByRole('textbox', { name: 'Position X' });
    await position.press('ArrowDown');
    assert.equal(await position.inputValue(), '0.49');
    await main.getByRole('button', { name: 'Increase Position X' }).click();
    assert.equal(await position.inputValue(), '0.5');
  });
  await step('disclosure and step actions with the keyboard', async () => {
    await show('Collapsible');
    const closed = main.getByRole('button', { name: 'Closed epics', exact: true });
    await closed.press('Enter');
    assert.equal(await closed.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Tab');
    await focused(main.getByRole('button', { name: 'Hide closed epics' }));
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Space');
    assert.equal(await closed.getAttribute('aria-expanded'), 'false');
    await closed.press('Enter');
    await main.getByRole('button', { name: 'Hide closed epics' }).press('Enter');
    await focused(closed);
    assert.equal(await closed.getAttribute('aria-expanded'), 'false');
    const disabled = main.getByRole('button', { name: 'Plan, disabled' });
    await disabled.press('Enter');
    assert.equal(await disabled.getAttribute('aria-expanded'), 'true');
    await show('Stepper');
    const steps = main.getByRole('list', { name: 'Task T435 steps' });
    const items = steps.getByRole('listitem');
    assert.equal(await items.count(), 3);
    assert.equal(await items.filter({ hasText: 'Implement' }).getAttribute('aria-current'), 'step');
    for (const [shape, name] of Object.entries({
      pending: 'Planned', working: 'In progress', attention: 'Needs you', ready: 'Ready', error: 'Failed', done: 'Done',
    })) {
      const mark = main.getByRole('img', { name, exact: true });
      assert.equal(await mark.getAttribute('data-state-shape'), shape);
      assert.equal(await mark.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
    }
    await steps.getByRole('button', { name: 'Remove review' }).press('Enter');
    assert.equal(await items.count(), 2);
  });
  await step('timeline patterns, adjacent buttons and forced colors', async () => {
    await show('Timeline');
    const legend = main.locator('[data-timeline-legend] svg[aria-hidden="true"]');
    /** The dots of a plot's levels, as `column row`, and how the unlit ones look. */
    const read = (plots: Locator) => plots.evaluateAll(plots => plots.map(plot => {
      const { width, height } = (plot as SVGSVGElement).viewBox.baseVal;
      const level = (name: string) => {
        const path = plot.querySelector(`path[data-level="${name}"]`);
        const dots = [...(path?.getAttribute('d') ?? '').matchAll(/M([\d.]+) ([\d.]+)/g)];
        return dots.map(([, x, y]) => `${Math.floor(Number(x) / 3)} ${Math.floor(Number(y) / 3)}`);
      };
      const unlit = plot.querySelector('path[data-level="unlit"]');
      return {
        cols: Math.round(width / 3), rows: Math.round(height / 3), lit: level('lit'), unlit: level('unlit'),
        look: unlit && [getComputedStyle(unlit).stroke, unlit.getAttribute('stroke-opacity')],
      };
    }));
    const neutral = await main.evaluate(el => {
      const sample = el.appendChild(document.createElement('span'));
      sample.className = 'text-primary';
      const { color } = getComputedStyle(sample);
      sample.remove();
      return color;
    });
    /** Every column has all rows once, either lit or unlit, and the same ones lit as the others. */
    const checkPlots = (plots: Awaited<ReturnType<typeof read>>) => plots.forEach((plot, i) => {
      const { cols, rows, lit, unlit, look } = plot;
      assert.equal(rows, 3, `rows of plot ${i}`);
      const all = Array.from({ length: cols * rows }, (_, i) => `${Math.floor(i / rows)} ${i % rows}`);
      assert.deepEqual([...lit, ...unlit].sort(), all.sort(), `plot ${i}`);
      const first = lit.filter(dot => dot.startsWith('0 ')).length;
      assert(first > 0 && lit.length === first * cols, `lit rows of plot ${i}`);
      if (unlit.length) assert.deepEqual(look, [neutral, '0.13'], `unlit dots of plot ${i}`);
    });
    const legends = await read(legend);
    checkPlots(legends);
    const patterns = legends.map(({ lit }) => lit.filter(dot => dot.startsWith('0 ')).map(dot => dot.at(-1)).join(''));
    assert.deepEqual(patterns, ['1', '012', '02', '012', '012', '02', '012', '012', '02', '02', '1', '012']);
    const arrows = main.getByRole('group', { name: 'Delivery' }).locator('[data-timeline-continues]');
    assert.equal(await arrows.count(), 2);
    for (const arrow of await arrows.all()) {
      const centered = await arrow.evaluate(el => {
        const mark = el.getBoundingClientRect();
        const bar = el.closest('button')!.getBoundingClientRect();
        return Math.abs(mark.y + mark.height / 2 - bar.y - bar.height / 2) < 1;
      });
      assert(centered, 'each continuation mark sits on the bar it belongs to');
    }
    const short = main.getByRole('group', { name: 'Short steps' }).getByRole('button');
    assert.equal(await short.count(), 6);
    const steps = await read(short.locator('svg[aria-hidden="true"]'));
    checkPlots(steps);
    assert(steps.filter(({ cols }) => cols === 1).length >= 2, 'steps of one column');
    const delivery = main.getByRole('group', { name: 'Delivery' });
    const bars = await read(delivery.locator('button svg[viewBox$=" 9"]'));
    assert.equal(bars.length, 10);
    checkPlots(bars);
    for (const row of [delivery, main.getByRole('group', { name: 'Report', exact: true })]) {
      assert.equal((await row.boundingBox())!.height, 24);
    }
    await delivery.getByRole('button', { name: 'Implementing, part 2' }).hover();
    await body.getByRole('tooltip').filter({ hasText: '9:34 – 10:17' }).waitFor();
    const boxes = await short.evaluateAll(buttons => buttons.map(button => {
      const { left, right } = button.getBoundingClientRect();
      return { left, right, dots: button.querySelector('svg[aria-hidden="true"] path[data-level="lit"]')?.getAttribute('d') };
    }));
    boxes.forEach(({ left, right, dots }, i) => {
      assert(dots && right > left);
      if (i) assert(left > boxes[i - 1].right);
    });
    const wait = delivery.getByRole('button', { name: 'Waiting on you' });
    await wait.hover();
    await body.getByRole('tooltip').filter({ hasText: '9:51 – 10:03' }).waitFor();
    await page.mouse.move(0, 0);
    await page.emulateMedia({ forcedColors: 'active' });
    const review = short.nth(3);
    const visible = await review.screenshot();
    await review.locator('svg').evaluate(el => { el.style.visibility = 'hidden'; });
    assert(!visible.equals(await review.screenshot()), 'forced colors show the review pattern');
    await review.locator('svg').evaluate(el => { el.style.visibility = ''; });
    await page.emulateMedia({ forcedColors: 'none' });
  });
  await step('progress names and values also when the label is hidden', async () => {
    await show('ProgressBar');
    const usage = main.getByRole('progressbar', { name: 'Five hours' });
    assert.equal(await usage.getAttribute('aria-valuenow'), '24.5');
    assert.equal(await usage.getAttribute('aria-valuetext'), '24.5% used');
    assert.equal(await main.getByRole('progressbar', { name: 'Indexing' }).getAttribute('aria-valuenow'), '75');
    for (const [name, value] of [['Uploading', '0'], ['Starting', '0.1'], ['Finishing', '99.99'], ['Disk', '100']]) {
      const bar = main.getByRole('progressbar', { name, exact: true });
      assert.equal(await bar.getAttribute('aria-valuenow'), value);
      assert.equal(await bar.getAttribute('aria-valuetext'), `${value}%`);
      const plot = bar.locator('svg[aria-hidden="true"]');
      assert.equal(!!(await plot.locator('[data-level="lit"]').getAttribute('d')), value !== '0');
      assert.equal(!!(await plot.locator('[data-level="unlit"]').getAttribute('d')), value !== '100');
    }
    await page.emulateMedia({ forcedColors: 'active' });
    const plot = usage.locator('svg');
    const filled = await plot.screenshot();
    await plot.locator('[data-level="lit"]').evaluate((el) => { el.style.visibility = 'hidden'; });
    assert(!filled.equals(await plot.screenshot()), 'forced colors show progress');
    await show('EpicProgress');
    const large = main.getByText(/999,997 of 1,000,000 finished/).locator('..');
    const groups = large.locator('svg[aria-hidden="true"] [data-group]');
    assert.deepEqual(await groups.evaluateAll((paths) => paths.map((p) => p.dataset.group)), ['finished', 'running', 'needs', 'remaining']);
    // Hold the running dots still between the screenshots.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await poll(() => groups.nth(1).locator('path').evaluateAll((paths) =>
      paths.every((path) => getComputedStyle(path).strokeOpacity === '1')));
    const before = await large.screenshot();
    await groups.nth(2).evaluate((el) => { el.style.visibility = 'hidden'; });
    assert(!before.equals(await large.screenshot()), 'one decision is visible even in forced colors');
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: null });
    const legend = main.getByRole('group', { name: 'Epic progress' }).first();
    assert.deepEqual(await legend.getByText(/^\d+ /).allTextContents(), ['4 finished', '3 running', '1 needs you', '2 remaining']);
    await phone.click();
    await poll(() => main.evaluate(() => innerWidth > 768));
    await show('TaskProgress');
    assert.equal(await main.getByRole('img', { name: /^Task progress/ }).count(), 6);
    const review = main.getByRole('img', { name: /Review 1 running, Checks/ });
    const segments = review.locator('svg[aria-hidden="true"] [data-group]');
    assert.deepEqual(await segments.evaluateAll(paths => paths.map(p => p.dataset.group)),
      ['finished', 'finished', 'finished', 'running', 'remaining', 'remaining']);
    const widths = await segments.evaluateAll(paths => paths.map(p => p.getBoundingClientRect().width));
    assert(Math.max(...widths) - Math.min(...widths) < 1);
    const label = (await review.getByText('Review 1').boundingBox())!;
    const segment = (await segments.nth(3).boundingBox())!;
    assert(Math.abs(label.x + label.width / 2 - segment.x - segment.width / 2) < 2, 'centered label');
    const narrow = main.getByRole('img', { name: /Fix checks finished, Checks running/ });
    assert.equal(await narrow.getByText('Fix checks').isVisible(), false);
    assert(await narrow.evaluate(el => el.scrollWidth <= el.clientWidth));
    await phone.click();
    await poll(() => main.evaluate(() => innerWidth === 384));
  });
  await step('text fields: names, descriptions, and errors', async () => {
    await show('TextInput');
    const field = (name: string) => main.getByRole('textbox', { name, exact: true });
    const describedBy = (locator: Locator) =>
      locator.evaluate((el) =>
        (el.getAttribute('aria-describedby') ?? '')
          .split(' ')
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .trim(),
      );
    assert.equal(await describedBy(field('Session name, rest')), 'Shown in the tab.');
    assert.equal(await describedBy(field('Session name, invalid')), 'Enter a session name.');
    assert.equal(await field('Session name, invalid').getAttribute('aria-invalid'), 'true');
    assert.equal(await field('Session name, rest').getAttribute('aria-invalid'), null);
    assert(await field('Session name, disabled').isDisabled());
    const ring = (name: string) => field(name).evaluate((el) => getComputedStyle(el.parentElement!).outlineStyle);
    assert.equal(await ring('Session name, focus'), 'solid');
    assert.equal(await ring('Session name, rest'), 'none');
    const color = field('Layer color value');
    await main.getByRole('img', { name: 'Valid' }).waitFor();
    const swatch = main.getByLabel('Pick layer color');
    await page.keyboard.press('Shift');
    await swatch.focus();
    assert.equal(await swatch.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
    assert.equal(await ring('Layer color value'), 'none', 'the color swatch has its own ring');
    await page.keyboard.press('Tab');
    assert(await hasFocus(color));
    await color.blur();
    await color.locator('..').click({ position: { x: 3, y: 12 } });
    assert(await hasFocus(color));
    const search = main.getByRole('searchbox', { name: 'Search', exact: true });
    // Its icon belongs to the field.
    await search.locator('..').click({ position: { x: 8, y: 12 } });
    assert(await hasFocus(search));
    await main.getByRole('button', { name: 'Clear Search' }).click();
    assert.equal(await search.inputValue(), '');
    assert(await hasFocus(search));
    assert.equal(await main.getByRole('button', { name: 'Clear Read only' }).count(), 0);
    await main.getByRole('button', { name: 'About Host' }).click();
    await body.getByRole('tooltip').filter({ hasText: 'reach this one' }).waitFor();
    await page.keyboard.press('Escape');
    await body.getByRole('tooltip').waitFor({ state: 'detached' });
    await show('TextArea');
    const prompt = field('Prompt');
    const height = () => prompt.evaluate((el) => el.clientHeight);
    const before = await height();
    await prompt.fill('line\n'.repeat(8));
    assert((await height()) > before);
    // Never lower than its rows.
    const notes = field('Notes');
    const lines = () =>
      notes.evaluate((el) => {
        const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(el);
        return (el.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)) / parseFloat(lineHeight);
      });
    for (const [text, count] of [
      ['', 5],
      ['line\n'.repeat(7) + 'line', 8],
      ['one', 5],
    ] as const) {
      await notes.fill(text);
      assert.equal(Math.round((await lines()) * 10) / 10, count, `${count} lines`);
    }
  });
  await step('window tabs: arrows move the focus and Enter opens', async () => {
    await show('TabStrip');
    const windows = main.getByRole('group', { name: 'Many windows' });
    const current = windows.locator('[aria-current="true"]');
    const server = windows.getByRole('button', { name: /server/ });
    await windows.getByRole('button', { name: /logs/ }).focus();
    await page.keyboard.press('ArrowLeft');
    await focused(server);
    assert.equal(await current.innerText(), '1 · logs');
    await page.keyboard.press('Enter');
    await current.filter({ hasText: '0 · server' }).waitFor();
  });
  await step('tabs: arrows move, Enter opens, and the row scrolls to the open one', async () => {
    await show('Tabs');
    const list = main.getByRole('tablist', { name: 'What to create' });
    const tab = (name: string) => list.getByRole('tab', { name });
    const panel = (name: string) => main.getByRole('tabpanel', { name });
    await tab('Task').focus();
    // Arrows only move, and go around.
    await page.keyboard.press('ArrowLeft');
    await focused(tab('Epic'));
    await panel('Task').getByText('The form for a new task.').waitFor();
    assert.equal(await tab('Epic').getAttribute('aria-selected'), 'false');
    await page.keyboard.press('Enter');
    await panel('Epic').getByText('The form for a new epic.').waitFor();
    assert.equal(await tab('Epic').getAttribute('aria-controls'), await panel('Epic').getAttribute('id'));
    await page.keyboard.press('End');
    await focused(tab('Workspace'));
    await page.keyboard.press('ArrowRight');
    await focused(tab('Epic'));
    await page.keyboard.press('ArrowLeft');
    await focused(tab('Workspace'));
    await page.keyboard.press('Home');
    await focused(tab('Epic'));
    await tab('Task').click();
    // Tab leaves the row from the focused tab, either way, without opening it. Back in, it goes to the open one.
    await page.keyboard.press('ArrowRight');
    await focused(tab('Workspace'));
    await page.keyboard.press('Shift+Tab');
    assert(!(await isWithin(list)), 'Shift+Tab leaves the row');
    await page.keyboard.press('Tab');
    await focused(tab('Task'));
    await page.keyboard.press('ArrowLeft');
    await focused(tab('Epic'));
    await page.keyboard.press('Tab');
    assert(!(await isWithin(list)), 'Tab leaves the row');
    await page.keyboard.press('Shift+Tab');
    await focused(tab('Task'));
    // Without an open one, the first that can open. Disabled ones are skipped, and don't open.
    const report = main.getByRole('tablist', { name: 'Report' });
    const reportTab = (name: string) => report.getByRole('tab', { name });
    assert.deepEqual(await report.locator('[tabindex="0"]').allInnerTexts(), ['Summary']);
    await reportTab('Summary').focus();
    await page.keyboard.press('ArrowRight');
    await focused(reportTab('Files'));
    await page.keyboard.press('ArrowRight');
    await focused(reportTab('Summary'));
    await page.keyboard.press('End');
    await focused(reportTab('Files'));
    await page.keyboard.press('Home');
    await focused(reportTab('Summary'));
    const files = main.getByRole('tablist', { name: 'Open files' });
    const last = files.getByRole('tab').last();
    await last.evaluate((el: HTMLElement) => el.click());
    const isInView = () =>
      last.evaluate((el) => el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right + 1);
    await poll(isInView);
    // A path with a space still names its panel.
    const opened = panel('notes/open questions.md');
    await opened.waitFor();
    assert.equal(await last.getAttribute('aria-controls'), await opened.getAttribute('id'));
  });
  await step('tabs that close: ×, the middle button, and Delete, which keeps the focus in the row', async () => {
    const edited = main.getByRole('tablist', { name: 'Edited files' });
    const names = () => edited.getByRole('tab').allInnerTexts();
    const close = (name: string) => edited.getByRole('tab', { name }).locator('[data-tab-close]');
    // Not a disabled one.
    const moving = edited.getByRole('tab', { name: 'moving.md' });
    assert.equal(await moving.getAttribute('aria-keyshortcuts'), null);
    assert.equal(await close('moving.md').count(), 0);
    // One with unsaved changes stays.
    await edited.getByRole('tab', { name: 'draft.md' }).focus();
    await page.keyboard.press('Delete');
    await focused(edited.getByRole('tab', { name: 'draft.md' }));
    await edited.getByRole('tab', { name: 'main.rs' }).focus();
    await page.keyboard.press('Delete');
    await focused(edited.getByRole('tab', { name: 'notes.md' }));
    assert.deepEqual(await names(), ['notes.md', 'draft.md', 'moving.md']);
    const dot = close('draft.md').getByRole('img', { name: 'Unsaved' });
    await dot.waitFor();
    await edited.getByRole('tab', { name: 'draft.md' }).hover();
    await dot.waitFor({ state: 'hidden' });
    await edited.getByRole('tab', { name: 'draft.md' }).click({ button: 'middle' });
    await close('notes.md').click();
    assert.deepEqual(await names(), ['draft.md', 'moving.md']);
  });
  await step('an error inside a field: named, and shown by a press that keeps the focus', async () => {
    await show('TextInput');
    const find = main.getByRole('textbox', { name: 'Find', exact: true });
    const icon = main.getByRole('button', { name: 'Not a valid regular expression' });
    const tooltip = preview.getByRole('tooltip').filter({ hasText: 'Not a valid regular expression' });
    await find.focus();
    await icon.click();
    await tooltip.waitFor();
    await focused(find);
    await icon.click();
    await tooltip.waitFor({ state: 'hidden' });
    await find.fill('a');
    await icon.waitFor({ state: 'detached' });
  });
  await step('segmented controls: arrows choose, and a shown default can be picked', async () => {
    await show('SegmentedControl');
    const control = (name: string) => main.getByRole('radiogroup', { name, exact: true });
    const picks = main.getByRole('status').filter({ hasText: 'picked' });
    const [first, second] = ['Pull request', 'Report'].map((name) =>
      control('Outcome, rest').getByRole('radio', { name }),
    );
    await first.click();
    assert.equal(await picks.innerText(), '1 picked');
    await page.keyboard.press('ArrowRight');
    await focused(second);
    assert.equal(await second.getAttribute('aria-checked'), 'true');
    await page.keyboard.press('ArrowDown');
    await focused(first);
    await page.keyboard.press('End');
    await focused(second);
    assert.equal(await picks.innerText(), '4 picked');
    const disabled = control('Outcome, disabled').getByRole('radio');
    await disabled.first().click({ force: true });
    await page.keyboard.press('ArrowRight');
    await focused(disabled.first());
    assert.equal(await picks.innerText(), '4 picked');
    assert.equal(await messageOf(control('Outcome, disabled')), 'The task runs already');
    // Without a choice, the first is the tab stop, and nothing is checked.
    const side = control('Side');
    assert.equal(await messageOf(side), 'Which version to keep.');
    assert.equal(await side.getAttribute('aria-invalid'), null);
    assert.equal(await control('Outcome, rest').getAttribute('aria-describedby'), null);
    assert.equal(await messageOf(control('Outcome, invalid')), 'Choose what the task delivers.');
    assert.equal(await control('Outcome, invalid').getAttribute('aria-invalid'), 'true');
    assert.equal(await side.getByRole('radio', { checked: true }).count(), 0);
    assert.equal(await side.locator('[tabindex="0"]').innerText(), 'Pull request');

    const layout = control('Tasks layout');
    const list = layout.getByRole('radio', { name: 'List', exact: true });
    const timeline = layout.getByRole('radio', { name: 'Timeline', exact: true });
    assert.equal(await layout.innerText(), '');
    assert.equal(await layout.locator('svg').count(), 2);
    await list.hover();
    await body.getByRole('tooltip').filter({ hasText: 'List' }).waitFor();
    await list.click();
    await page.keyboard.press('ArrowRight');
    await focused(timeline);
    assert(await timeline.isChecked());
    await body.getByRole('tooltip').filter({ hasText: 'Timeline' }).waitFor();
  });
  await step('checkboxes: label, Space, messages, and what keeps them as they are', async () => {
    await show('Checkbox');
    const box = (name: string) => main.getByRole('checkbox', { name, exact: true });
    const planner = box('Start a planner');
    assert(await planner.isChecked());
    await main.getByText('Start a planner').click();
    assert(!(await planner.isChecked()));
    await page.keyboard.press('Space');
    assert(await planner.isChecked());
    // The parent hears nothing, as its state may differ from what the box shows.
    const changes = main.getByRole('status').filter({ hasText: 'changed' });
    for (const [name, checked] of [
      ['Plan first', true],
      ['Review the plan', false],
    ] as const) {
      const disabled = box(`${name}, disabled`);
      await disabled.click({ force: true });
      assert.equal(await changes.innerText(), '0 changed', `${name}: a click`);
      await page.keyboard.press('Space');
      assert.equal(await changes.innerText(), '0 changed', `${name}: Space`);
      assert.equal(await disabled.isChecked(), checked);
      assert(await hasFocus(disabled));
    }
    assert.equal(await messageOf(box('Plan first, disabled')), 'The task runs already');
    assert.equal(await describes(main.locator('label').filter({ hasText: 'Plan first, disabled' })), null);
    await box('Plan first, rest').click();
    assert.equal(await changes.innerText(), '1 changed');
    await box('Plan first, rest').click();
    const described = (name: string) => messageOf(box(name));
    assert.equal(await described('Keep the workspace'), 'Its branch and worktree stay until you delete them.');
    assert.equal(await described('Plan first, invalid'), 'This agent can’t plan.');
    assert.equal(await box('Plan first, invalid').getAttribute('aria-invalid'), 'true');
    const all = box('All files');
    const mixed = () => all.evaluate((el: HTMLInputElement) => el.indeterminate);
    assert(await mixed());
    await all.click();
    assert(!(await mixed()) && (await all.isChecked()));
  });
  await step('running totals follow the keyboard and pointer', async () => {
    await show('RunningTotalChart');
    const chart = main.getByRole('img', { name: 'Requests, running total' });
    // The axis can have the same number.
    const total = (n: number) => main.getByText(String(n), { exact: true }).and(main.locator('span')).waitFor();
    await page.mouse.move(0, 0);
    await chart.focus();
    await page.keyboard.press('ArrowLeft');
    await total(13);
    await page.keyboard.press('ArrowRight');
    await total(22);
    await chart.hover();
    await total(8);
    await page.mouse.move(0, 0);
    await total(22);
    await main.getByText('None in this range').waitFor();
  });
  await step('links say when they leave oodi, and banners go away', async () => {
    await show('Link');
    await main.getByRole('button', { name: 'notes/rest.md' }).waitFor();
    const away = main.getByRole('link', { name: 'its Subscriber Agreement (opens in a new tab)' });
    assert.equal(await away.getAttribute('target'), '_blank');
    assert.equal(await main.getByRole('link', { name: 'T432', exact: true }).getAttribute('target'), null);
    // Cut off, hovering shows it in full, without another link for Tab.
    const cut = main.getByRole('link', { name: 'A link that is cut off' });
    await cut.hover();
    const full = body.getByRole('tooltip', { includeHidden: true }).filter({ hasText: 'A link that is cut off' });
    await full.waitFor();
    await cut.focus();
    await page.keyboard.press('Tab');
    assert(await full.isVisible(), 'the full title still shows');
    assert(!(await isWithin(full)), 'Tab skips the full title');
    await page.mouse.move(0, 0);
    await show('Banner');
    const dismiss = main.getByRole('button', { name: 'Dismiss', exact: true });
    assert.equal(await dismiss.locator('[data-state-shape]').count(), 0);
    await dismiss.press('Enter');
    await main.getByText('It can be dismissed').waitFor({ state: 'detached' });
  });
  await step('messages use one mark per level, named only on the toast', async () => {
    await page.emulateMedia({ forcedColors: 'active' });
    await show('Banner');
    const marks = new Map<string, string>();
    for (const status of ['info', 'success', 'error', 'warning']) {
      const shape = status === 'warning' ? 'attention' : status;
      const mark = main.locator(`[data-status="${status}"]`).first().locator('[data-state-shape]');
      assert.equal(await mark.getAttribute('data-state-shape'), shape);
      assert.equal(await mark.getAttribute('aria-hidden'), 'true');
      marks.set(shape, await mark.innerHTML());
    }
    assert.equal(new Set(marks.values()).size, 4);
    await show('Toast');
    const body = main.locator('[data-btm-toast]').first();
    await body.focus();
    assert(await body.evaluate((el) => {
      const dot = el.querySelector('[data-state-shape]')!;
      return dot.getBoundingClientRect().left - el.getBoundingClientRect().left >= 8;
    }), 'the toast focus marker has room beside the state dot');
    for (const [shape, paths] of marks) {
      const toast = main.locator(`[data-toast="${shape}"]`);
      const mark = toast.getByRole('img');
      assert.equal(await mark.innerHTML(), paths);
      assert.equal(await mark.getAttribute('aria-label'), shape === 'attention' ? 'Needs you' : shape[0].toUpperCase() + shape.slice(1));
    }
    await show('ProblemCard');
    for (const [name, shape] of [[/Checks failed/, 'error'], [/The agent stopped/, 'attention']] as const) {
      const mark = main.getByRole('region', { name }).locator('[data-state-shape]');
      assert.equal(await mark.getAttribute('aria-hidden'), 'true');
      assert.equal(await mark.innerHTML(), marks.get(shape));
    }
    await page.emulateMedia({ forcedColors: null });
  });
  await step('dialogs: names, contrast, and focus', async () => {
    await show('Dialog');
    for (const size of ['S', 'M', 'L', 'XL']) {
      const opener = main.getByRole('button', { name: `Size ${size}`, exact: true });
      const before = await main.evaluate(() => scrollY);
      await opener.click();
      const dialog = body.getByRole('dialog', { name: `A dialog in size ${size}` });
      await dialog.waitFor();
      await focused(dialog.getByRole('heading'));
      await checkNames(dialog, `dialog ${size}`);
      await checkContrast(dialog, `dialog ${size}`);
      const { width, full } = await dialog.evaluate((el) => {
        const { width, height } = el.getBoundingClientRect();
        return { width, full: width === innerWidth && height === innerHeight };
      });
      // The phone width is still on.
      assert.equal(full, size.endsWith('L'), `${size} is ${width}px wide`);
      await dialog.getByRole('button', { name: 'Done' }).click();
      await dialog.waitFor({ state: 'detached' });
      await focused(opener);
      assert.equal(await main.evaluate(() => scrollY), before);
    }
    // A confirmation over a form gives the focus back to it, or closes both and gives it to the form's button.
    const opener = main.getByRole('button', { name: 'New task', exact: true });
    await opener.click();
    const form = body.getByRole('dialog', { name: 'New task' });
    const field = form.getByRole('textbox', { name: 'Name' });
    await field.fill('Fix it');
    const discard = body.getByRole('alertdialog', { name: 'Discard task?' });
    for (const answer of ['Cancel', 'Discard task']) {
      await page.keyboard.press('Escape');
      await focused(discard.getByRole('button', { name: 'Cancel' }));
      await discard.getByRole('button', { name: answer }).click();
      await discard.waitFor({ state: 'detached' });
      await focused(answer === 'Cancel' ? field : opener);
    }
    assert.equal(await form.count(), 0);
  });
  await step('palettes: names, contrast, and focus', async () => {
    await show('Palette');
    const palette = body.getByRole('dialog', { name: 'Commands' });
    const query = palette.getByRole('combobox', { name: 'Search commands' });
    for (const name of ['Open palette', 'Open wide palette']) {
      const opener = main.getByRole('button', { name, exact: true });
      await opener.click();
      await focused(query);
      const strip = () => query.evaluate((el) => getComputedStyle(el.parentElement!).outlineStyle);
      assert.equal(await strip(), 'none');
      const result = palette.getByRole('option', { selected: true });
      await expectSelectionTint(result);
      await page.emulateMedia({ forcedColors: 'active' });
      assert.equal(await strip(), 'solid');
      assert.equal(await result.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
      await page.emulateMedia({ forcedColors: null });
      await checkNames(palette, name);
      await checkContrast(palette, name);
      await query.fill('split');
      await palette.getByRole('option').nth(1).waitFor({ state: 'detached' });
      await page.keyboard.press('Enter');
      await palette.waitFor({ state: 'detached' });
      await main.getByText('Split pane ran.').waitFor();
      await focused(opener);
    }
  });
  await step('request cards keep the choices and free text separate', async () => {
    await show('RequestCard');
    const status = main.getByRole('status');
    const result = async () => JSON.parse(await status.innerText());
    const button = (name: string) => main.getByRole('button', { name, exact: true });
    await main.getByRole('textbox', { name: 'Reason for denying (optional)' }).fill('  Keep this private  ');
    await button('Deny').click();
    assert.deepEqual(await result(), { option_id: 'deny', text: 'Keep this private', answers: {} });
    await button('Allow once').click();
    assert.equal((await result()).text, null);
    const writeIn = main.getByRole('textbox', { name: 'Other answer' }).first();
    await writeIn.fill('Green');
    assert(!(await takesConversion(writeIn)));
    assert.equal((await result()).option_id, 'allow');
    await writeIn.press('Enter');
    assert.deepEqual((await result()).answers, { color: 'Green' });
    await writeIn.fill('');
    await button('Amber').first().click();
    assert.deepEqual((await result()).answers, { color: 'Amber' });

    const answer = button('Answer').first();
    assert(await answer.isDisabled());
    await button('Lint').first().click();
    await button('Browser tests').first().click();
    await checkContrast(main, 'selected answers on a question card');
    await button('Lint').first().click();
    assert.equal(await button('Lint').first().getAttribute('aria-pressed'), 'false');
    await main.getByRole('textbox', { name: 'Other answer' }).nth(1).fill('A, B');
    await button('Blue').last().click();
    assert(await answer.isDisabled());
    await main.getByRole('textbox', { name: 'Your answer' }).fill('  All done  ');
    await answer.click();
    assert.deepEqual(await result(), {
      option_id: null, text: null,
      answers: { constructor: 'A, B', color: 'Blue', note: 'All done' },
      selections: { constructor: ['Browser tests'] },
    });
    await button('Skip').first().click();
    assert.deepEqual(await result(), { option_id: null, text: null, answers: {} });
    assert(await button('Browser tests').last().isDisabled());
    assert(await button('Skip').last().isDisabled());
  });
  await step('a request on a page answers as its card does', async () => {
    await show('RequestPage');
    const result = async () => JSON.parse(await main.getByRole('status').innerText());
    const form = main.getByRole('region', { name: 'Question' }).filter({ hasText: 'Which checks should run?' });
    const button = (name: string) => form.getByRole('button', { name, exact: true });
    const send = button('Send answers');
    await button('Browser').click();
    assert(await send.isDisabled());
    await form.getByRole('textbox', { name: 'Or in words' }).fill('  Lint  ');
    assert.equal(await button('Browser').getAttribute('aria-pressed'), 'true');
    await form.getByRole('textbox', { name: 'Your answer' }).fill('Settings');
    await send.click();
    assert.deepEqual(await result(), {
      option_id: null, text: null,
      answers: { checks: 'Lint', name: 'Settings' },
      selections: { checks: ['Browser'] },
    });
    await button('Skip').click();
    assert.deepEqual(await result(), { option_id: null, text: null, answers: {} });
    const permission = main.getByRole('region', { name: 'Permission' });
    await permission.getByRole('button', { name: 'Answer in words' }).click();
    await permission.getByRole('textbox').fill('Use the cache');
    await permission.getByRole('button', { name: 'Deny and send' }).click();
    assert.deepEqual(await result(), { option_id: 'deny', text: 'Use the cache', answers: {} });
    assert(await main.getByRole('button', { name: 'Skip' }).last().isDisabled());
  });
  await step('a composer: suggestions, sent texts, and focus', async () => {
    await show('Composer');
    const message = main.getByRole('combobox', { name: 'Message', exact: true });
    await message.focus();
    await page.keyboard.type('@c');
    const files = body.getByRole('listbox', { name: 'Files' });
    await files.waitFor();
    await checkNames(files, 'files');
    await checkContrast(files, 'files');
    assert(await files.evaluate((el) => el.scrollWidth <= el.clientWidth), 'long names are cut off');
    await page.keyboard.press('Enter');
    assert.equal(await message.inputValue(), '@docs/engineering/chat.md ');
    await page.keyboard.press('Enter');
    assert.equal(await message.inputValue(), '');
    await page.keyboard.press('ArrowUp');
    assert.equal(await message.inputValue(), '@docs/engineering/chat.md ');
    // A press beside the text focuses it.
    await message.blur();
    const box = main.locator('[data-composer]').first();
    const { height } = (await box.boundingBox())!;
    await box.click({ position: { x: 8, y: height - 8 } });
    await focused(message);
    const off = main.getByRole('combobox', { name: 'Draft, disabled' });
    await off.focus();
    await focused(off);
  });
  await step('options: a press runs one, but not a disabled one', async () => {
    await show('ListRow');
    const option = (name: RegExp) => main.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name });
    const ran = (name: string) => main.getByText(`${name} ran.`, { exact: true }).waitFor();
    await option(/^Rename symbol/).click();
    await ran('Rename symbol');
    const off = option(/^Stage hunk/);
    assert.equal(await off.getAttribute('aria-disabled'), 'true');
    assert.notEqual(await off.evaluate((el) => getComputedStyle(el.querySelector('div div')!).cursor), 'pointer');
    await off.click({ force: true });
    await ran('Rename symbol');
  });
  await step('a row opens beside its own controls, not around them', async () => {
    await show('ListRow');
    const tasks = main.getByRole('list', { name: 'Rows that open' });
    await tasks.getByRole('button', { name: /T434/ }).click();
    assert.match(await tasks.locator('[aria-current="true"]').innerText(), /T434/);
    const agent = main.getByRole('list', { name: 'Agents' }).getByRole('listitem');
    const status = main.getByRole('status');
    const open = agent.getByRole('button', { name: /Implement the core components/ });
    const chat = agent.getByRole('button', { name: 'Chat', exact: true });
    await chat.click();
    assert.match(await status.innerText(), /^Its chat is open/);
    // The scheme's step left the phone width on, where the controls are below.
    const [row, name, control] = await Promise.all([agent, open, chat].map(async (el) => (await el.boundingBox())!));
    assert(control.y >= name.y + name.height);
    await page.mouse.click(row.x + row.width - 4, control.y + control.height / 2);
    assert.match(await status.innerText(), /^Its chat is open/);
    await open.click();
    assert.match(await status.innerText(), /^The agent is open/);
    await phone.click();
    await preview.locator('html').evaluate(() => innerWidth > 768 || new Promise((done) => (onresize = done)));
    const wide = await Promise.all([open, chat].map(async (el) => (await el.boundingBox())!));
    assert(wide[1].x >= wide[0].x + wide[0].width);
    await phone.click();
    // Its text shows in full on hover, though the row's button reaches over its end.
    const linked = main.getByRole('list', { name: 'With a link below their age' });
    const cutOff = linked.getByText('Dialogs, menus, selectors, tooltips and text fields');
    assert(await cutOff.evaluate((el) => el.scrollWidth > el.clientWidth), 'the title is cut off');
    await cutOff.hover();
    await preview.locator('[role="tooltip"]').filter({ hasText: 'Dialogs, menus' }).waitFor();
    await page.mouse.move(0, 0);
    // The age at a row's end opens the row, the link below it doesn't, and both stay beside the text.
    const last = linked.getByRole('listitem').filter({ hasText: 'Investigate chat scrolling' });
    // `force`: the row's button lies over it.
    await last.getByText('1d', { exact: true }).click({ force: true });
    assert.equal(await last.locator('[aria-current="true"]').count(), 1);
    await linked.getByRole('listitem').filter({ hasText: 'Dialogs, menus' }).getByRole('link').click();
    assert.equal(await last.locator('[aria-current="true"]').count(), 1);
    const first = linked.getByRole('listitem').filter({ hasText: 'Core components' });
    const [title, age, below] = await Promise.all(
      [
        first.getByText('Core components'),
        first.getByText('3m', { exact: true }),
        first.getByRole('button', { name: 'Go to pane' }),
      ].map(async (el) => (await el.boundingBox())!),
    );
    assert(age.x >= title.x + title.width && age.y < title.y + title.height, 'the age is beside the title');
    assert(below.y >= title.y + title.height, 'the controls are below');
  });
  await step('tables: the area around them scrolls, and only some columns truncate', async () => {
    await show('Table');
    const area = main.getByRole('group', { name: 'Port list' });
    const table = area.getByRole('table', { name: 'Ports', exact: true });
    // The phone width is still on.
    const sizes = await area.evaluate((el) => {
      const [address, process] = [1, 3].map((column) => {
        const cell = el.querySelector('tbody tr:nth-child(3)')!.children[column];
        return {
          width: cell.getBoundingClientRect().width,
          cut: cell.firstElementChild!.scrollWidth > cell.clientWidth,
        };
      });
      const fit = [...el.querySelectorAll('tbody tr')].flatMap((row) => [row.children[2], row.children[4]]);
      return {
        address,
        process,
        wide: el.scrollWidth > el.clientWidth,
        fits: fit.every((c) => c.scrollWidth <= c.clientWidth),
        // Also text in parts, as `{host}:{port}` is.
        cutsParts: el.querySelector('tbody tr')!.children[3].firstElementChild?.matches('.truncate'),
      };
    });
    assert(sizes.wide && sizes.fits && sizes.cutsParts, JSON.stringify(sizes));
    assert(sizes.address.cut && sizes.address.width >= 96 && sizes.process.width >= 96, JSON.stringify(sizes));
    // The names stay in view, and nothing shows through them.
    const names = table.getByRole('columnheader', { name: 'Port', exact: true });
    const top = async () => (await names.boundingBox())!.y;
    const before = await top();
    await area.evaluate((el) => el.scrollTo(0, 120));
    assert.equal(await top(), before);
    await area.evaluate((el) => el.scrollTo(0, 0));
    // A name sorts by its column, and again the other way around.
    const first = () => table.getByRole('rowheader').first().innerText();
    const sortBy = (name: string) => table.getByRole('button', { name, exact: true }).click();
    assert.equal(await names.getAttribute('aria-sort'), 'ascending');
    await sortBy('Port');
    assert.equal(await names.getAttribute('aria-sort'), 'descending');
    assert.match(await first(), /9011/);
    await sortBy('Process');
    assert.equal(await names.getAttribute('aria-sort'), null);
    assert.equal(await table.locator('[aria-sort]').innerText(), 'Process');
    await sortBy('Port');
    // A row's own controls don't select it.
    const selected = table.locator('tr[aria-selected="true"]');
    assert.match(await selected.innerText(), /8004/);
    await table.getByRole('button', { name: 'Show connections for port 5173' }).click();
    await table.getByRole('table', { name: 'Connections for port 5173' }).waitFor();
    assert.match(await selected.innerText(), /8004/);
    await table.getByRole('cell', { name: '127.0.0.1', exact: true }).first().click();
    assert.match(await selected.innerText(), /5173/);
  });
  await step('scroll areas are a tab stop only while they scroll, and keep the focus', async () => {
    await show('ScrollArea');
    const area = main.getByRole('group', { name: 'Branches' });
    const stop = (index: string) =>
      poll(async () => (await area.getAttribute('tabindex')) === index, { message: `tabindex ${index}` });
    await stop('-1');
    const height = () => main.evaluate(() => document.scrollingElement!.scrollHeight);
    const before = await height();
    await main.getByRole('button', { name: 'Fill' }).click();
    await stop('0');
    assert.equal(await height(), before, 'hidden text in it adds nothing to the page');
    await main.getByRole('button', { name: 'Empty' }).focus();
    await page.keyboard.press('Tab');
    assert(await hasFocus(area));
    await page.keyboard.press('End');
    await poll(() => area.evaluate((el) => el.scrollTop > 0));
    await main.getByRole('button', { name: 'Empty' }).evaluate((el: HTMLElement) => el.click());
    await stop('-1');
    assert(await hasFocus(area));
    assert.equal(await main.getByRole('group', { name: 'Commit' }).getAttribute('tabindex'), '0');
  });
  await step('cards: a press anywhere but on their controls, and the keyboard', async () => {
    await show('Card');
    const card = (name: string) => main.getByRole('button', { name, exact: true });
    const status = main.getByRole('status');
    const says = async (text: string) => assert.equal(await status.innerText(), text);
    await card('notes › main').click();
    await says('notes › main is selected, muted 0×');
    // On content that is positioned too, which its button covers.
    const { x, y } = (await main.getByText('$ just dev').nth(1).boundingBox())!;
    await page.mouse.click(x + 20, y + 15);
    await says('oodi › task-436 is selected, muted 0×');
    assert.equal(await card('oodi › task-436').getAttribute('aria-current'), 'true');
    assert.equal(await card('notes › main').getAttribute('aria-current'), null);
    await main.getByRole('button', { name: 'Mute notes › main' }).click();
    await says('oodi › task-436 is selected, muted 1×');
    await main.getByRole('button', { name: 'Actions for notes › main' }).click();
    await body.getByRole('menuitem', { name: 'Unmute' }).click();
    await says('oodi › task-436 is selected, muted 0×');
    await main.getByText('Follow', { exact: true }).nth(2).click();
    assert(await main.getByRole('checkbox', { name: 'Follow' }).nth(2).isChecked());
    await says('oodi › task-436 is selected, muted 0×');
    await card('notes › main').focus();
    await page.keyboard.press('Enter');
    await says('notes › main is selected, muted 0×');
    const border = (name: string) => card(name).evaluate((el) => getComputedStyle(el).borderTopWidth);
    assert.equal(await border('notes › main'), '2px');
    assert.equal(await border('Agent 1'), '0px');
    await page.emulateMedia({ forcedColors: 'active' });
    assert.equal(await border('Agent 1'), '2px');
    assert.equal(await border('Agent 2'), '0px');
    await page.emulateMedia({ forcedColors: 'none' });
    assert.equal(await main.locator('[data-pane-tinted]').count(), 2);
  });
  await step('code: copies as given, scrolls, and says how it went', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await show('CodeBlock');
    const copied = () => page.evaluate(() => navigator.clipboard.readText());
    const toggle = main.getByRole('button', { name: 'src/owner.rs', exact: true });
    const source = main.getByRole('group', { name: 'src/owner.rs' });
    await toggle.press('Space');
    await source.waitFor({ state: 'hidden' });
    assert(await hasFocus(toggle));
    await toggle.press('Enter');
    await source.waitFor();
    await main.getByRole('button', { name: 'Copy src/owner.rs' }).click();
    await main.getByText('Copied', { exact: true }).waitFor();
    // Reading needs the focus in this document, not in the preview's.
    await scheme.focus();
    const code = await copied();
    assert(code.startsWith("/// A pane's owner") && code.endsWith('}\n}'), code);
    // Without the API, as over plain HTTP.
    await main.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
    const copy = main.getByRole('button', { name: 'Copy frontend/src/lib/drafts.ts' });
    await copy.click();
    await main.getByText('Copied', { exact: true }).last().waitFor();
    assert(await hasFocus(copy), 'copying gives the focus back');
    await scheme.focus();
    assert.match(await copied(), /^ export function save\(\) \{\n- {2}write\(draft\);\n\+/);
    await main.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'));
    // Selected by hand, an empty line of a diff has nothing hidden in it.
    const selected = await main.getByRole('group', { name: 'frontend/src/lib/drafts.ts' }).evaluate((el) => {
      getSelection()!.selectAllChildren(el.querySelector('code')!);
      return getSelection()!.toString();
    });
    assert.match(selected, /write\(changes\(draft\)\);\n\n }/);
    const output = main.getByRole('group', { name: 'Output' });
    assert(await output.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
    assert(await main.getByRole('group', { name: 'Long line' }).evaluate((el) => el.scrollWidth > el.clientWidth));
    assert(await main.getByRole('group', { name: 'Command' }).evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert(await main.getByRole('group', { name: 'Wrapped' }).evaluate((el) => el.scrollWidth <= el.clientWidth));
    // In the scheme's colors.
    const [comment, keyword] = await Promise.all(
      ["/// A pane's owner", 'pub'].map((text) =>
        main
          .getByText(text, { exact: false })
          .first()
          .evaluate((el) => getComputedStyle(el).color),
      ),
    );
    assert.notEqual(comment, keyword);
  });
  await step('code: copies without HTTPS in WebKit, which needs a selection for it', async () => {
    const other = await launchBrowser(webkit);
    try {
      const page = await other.newPage({ viewport: { width: 768, height: 800 } });
      page.setDefaultTimeout(10_000);
      await page.goto(`${url}/gallery.html?entry=CodeBlock`);
      const main = page.getByTitle('Preview').contentFrame().locator('#CodeBlock');
      await poll(() => main.evaluate(async el => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
        return Math.abs(el.getBoundingClientRect().top) < 2;
      }), { message: 'WebKit keeps the anchor through font loading' });
      const copy = main.getByRole('button', { name: 'Copy frontend/src/lib/drafts.ts' });
      await copy.waitFor();
      const copied = main.evaluate((el) => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
        return new Promise<string>((resolve) =>
          el.ownerDocument.addEventListener('copy', (event) => resolve((event.target as HTMLTextAreaElement).value), {
            once: true,
          }),
        );
      });
      await copy.click();
      await main.getByText('Copied', { exact: true }).waitFor();
      assert.match(await copied, /^ export function save\(\) \{\n- {2}write\(draft\);\n\+/);
    } finally {
      await other.close();
    }
  });
  await step('breadcrumbs: links, buttons, menus, and where the user is', async () => {
    await show('Breadcrumbs');
    const location = main.getByRole('navigation', { name: 'Location' });
    await location.getByRole('link', { name: 'Sessions' }).waitFor();
    assert.equal(await location.locator('[aria-current="page"]').innerText(), 'task-436');
    await location.getByRole('button', { name: 'oodi' }).click();
    await body.getByRole('menuitem', { name: 'notes' }).click();
    await location.getByRole('button', { name: 'notes' }).waitFor();
    const path = main.getByRole('navigation', { name: 'Current directory', exact: true });
    assert.equal(await path.getByRole('listitem').count(), 8);
    await path.getByRole('button', { name: 'repos' }).click();
    assert.equal(await path.locator('[aria-current="page"]').innerText(), 'repos');
    assert.equal(await path.getByRole('button', { name: 'repos' }).count(), 0);
  });
  await step('tokens and thumbnails can be removed', async () => {
    for (const entry of ['Badge', 'Token']) {
      await show(entry);
      if (entry === 'Badge') {
        const count = main.getByRole('link', { name: '2 need you', exact: true });
        await count.waitFor();
        assert.equal(await count.locator('[data-state-shape]').count(), 0);
      }
      for (const [label, shape] of [['Needs you', 'attention'], ['Failed', 'error']]) {
        const mark = main.getByText(label, { exact: true }).first().locator('..').locator('[data-state-shape]');
        assert.equal(await mark.getAttribute('data-state-shape'), shape);
        assert.equal(await mark.getAttribute('aria-hidden'), 'true');
      }
    }
    await main.getByRole('button', { name: 'Remove This session' }).click();
    await main.getByText('All sessions').waitFor();
    await main.getByRole('link', { name: 'PR 647, rest (opens in a new tab)' }).waitFor();
    assert.equal(await main.getByText('System session').evaluate((el) => el.clientWidth), 1);
    await show('Thumbnail');
    const status = main.getByRole('status');
    const remove = main.getByRole('button', { name: 'Remove desktop.png' });
    const visible = () => remove.evaluate((el) => el.checkVisibility({ opacityProperty: true }));
    await page.mouse.move(0, 0);
    assert(!(await visible()));
    await remove.focus();
    assert(await visible(), 'the keyboard finds it');
    await main.getByRole('img', { name: 'broken.heic' }).first().hover();
    assert.equal(await status.innerText(), 'broken.heic');
    await remove.click();
    await remove.waitFor({ state: 'detached' });
    assert.equal(await main.getByRole('img', { name: 'desktop.png' }).count(), 1);
  });
  await step('avatars fall back to initials, and times keep up with the clock', async () => {
    await show('Avatar');
    const member = (name: string) => main.getByRole('listitem').filter({ hasText: name });
    await member('Grace Hopper').locator('img').waitFor();
    assert.equal(await member('Grace Hopper').getByText('GH', { exact: true }).count(), 0);
    await member('Ada Lovelace').getByText('AL', { exact: true }).waitFor();
    await member('linus').getByText('L', { exact: true }).waitFor();
    assert.equal(await main.locator('[data-member-avatar="Edsger"]').innerText(), 'E');
    assert.equal(await member('Edsger').locator('img').count(), 0);
    await page.clock.install();
    await page.reload();
    await show('Timestamp');
    const now = main.locator('time').first();
    assert.equal(await now.innerText(), 'now');
    await page.clock.fastForward(130_000);
    await main.getByText('2 minutes ago', { exact: true }).waitFor();
    assert.match((await describes(now))!, /\d{4}.*\d:\d\d:\d\d/);
  });
  await step('identifiers take the terminal font and weight, unless they are emphasized', async () => {
    await show('Text');
    const weights = await main
      .getByText('feature/login', { exact: true })
      .evaluateAll((all) => all.map((el) => getComputedStyle(el).fontWeight));
    assert.deepEqual(weights, [String(CONFIG_DEFAULTS.terminal.fontWeight), '600']);
    // A role with a weight of its own keeps it.
    const mono = CONFIG_DEFAULTS.terminal.fontFamily;
    const look = (text: string) =>
      main.getByText(text, { exact: true }).evaluate((el) => {
        const { fontFamily, fontWeight } = getComputedStyle(el);
        return { family: fontFamily.split(',')[0].replaceAll('"', ''), weight: fontWeight };
      });
    assert.deepEqual(await look('feature/label'), { family: mono, weight: '500' });
    assert.deepEqual(await look('feature/large'), { family: mono, weight: '600' });
    assert.deepEqual(await look('Bold'), { family: 'Geist Variable', weight: '700' });
    const plain = main.getByText('Three tasks need you', { exact: true }).first();
    assert.equal(await plain.evaluate((el) => getComputedStyle(el).fontWeight), '400');
    // The same inside chrome that is mono as a whole.
    await plain.evaluate((el) => el.parentElement!.classList.add('btm-mono'));
    assert.equal(
      await plain.evaluate((el) => getComputedStyle(el).fontWeight),
      String(CONFIG_DEFAULTS.terminal.fontWeight),
    );
    await show('Heading');
    assert.deepEqual(await look('feature/login'), { family: mono, weight: '700' });
  });
  await step('state silhouettes stay distinct on selected rows and in forced colors', async () => {
    await show('StateDot');
    await main.getByRole('img', { name: 'Agent blocked' }).waitFor();
    await main.getByRole('img', { name: 'Task failed' }).waitFor();
    for (const forcedColors of ['none', 'active'] as const) {
      await page.emulateMedia({ forcedColors });
      const dots = main.locator('[data-state-shape][aria-hidden="true"]');
      const marks = await dots.evaluateAll(all => all.map(dot => {
        const { width, height } = dot.getBoundingClientRect();
        if (width !== 8 || height !== 8 || dot.getAnimations({ subtree: true }).length)
          throw new Error(dot.outerHTML);
        return dot.innerHTML;
      }));
      assert.equal(marks.length, 16);
      assert.equal(new Set(marks).size, 7, 'work and info share a disc');
      assert.deepEqual(marks.slice(0, 8), marks.slice(8));
      const info = main.getByRole('img', { name: 'Update available' });
      assert.notEqual(await info.innerHTML(), await main.getByRole('img', { name: 'Success' }).innerHTML());
    }
    await page.emulateMedia({ forcedColors: null });
  });
  await step('gallery links survive reload and reject unknown choices', async () => {
    await page.goto(`${url}/gallery.html?entry=States&scheme=oodi-default-light&phone=1`);
    await landed('States');
    await page.reload();
    await landed('States');
    const index = page.getByRole('navigation', { name: 'Gallery sections' });
    await index.getByRole('link', { name: 'Overlays' }).press('Enter');
    await landed('Dialog');
    await focused(section('Dialog'));
    await section('Dialog').getByRole('button', { name: 'Size L', exact: true }).click();
    const dialog = body.getByRole('dialog', { name: 'A dialog in size L' });
    await dialog.waitFor();
    await page.goBack();
    await dialog.waitFor({ state: 'detached' });
    await landed('States');
    await focused(section('States'));
    await page.goForward();
    await landed('Dialog');
    await section('Menu').getByRole('button', { name: 'View', exact: true }).click();
    const menu = body.getByRole('menu', { name: 'View' });
    await menu.waitFor();
    await index.getByRole('link', { name: 'Forms' }).click();
    await menu.waitFor({ state: 'detached' });
    await landed('States');
    await focused(section('States'));
    assert.equal(await scheme.inputValue(), 'oodi-default-light');
    assert.equal(await phone.getAttribute('aria-pressed'), 'true');
    await page.goto(`${url}/gallery.html?entry=constructor&scheme=unknown&phone=no`);
    await landed('Colors');
    assert.equal(await scheme.inputValue(), 'oodi-default-dark');
    assert.equal(await phone.getAttribute('aria-pressed'), 'false');
  });
  await step('checks include portaled controls, faded text and placeholders', async () => {
    await body.evaluate((el) => {
      const portal = document.createElement('div');
      portal.id = 'probe';
      el.append(portal);
    });
    const probe = preview.locator('#probe');
    for (const role of ['img', 'option', 'searchbox', 'dialog']) {
      await probe.evaluate((el, role) => el.setAttribute('role', role), role);
      await assert.rejects(checkNames(body, 'portal'), new RegExp('unnamed ' + role));
    }
    await probe.evaluate((el) => {
      el.removeAttribute('role');
      el.innerHTML = '<span role="img" aria-hidden="true"></span>';
    });
    await checkNames(body, 'decorative icon');
    for (const html of [
      '<p style="opacity:0.2">Faded</p>',
      '<div style="opacity:0.2"><span style="background:var(--color-background-body)">Faded</span></div>',
      '<style>#probe input::placeholder {color:var(--color-text-disabled)}</style><input placeholder="Faded">',
      '<span style="color:color(srgb 0.95 0.95 0.95); background:white">Faded</span>',
    ]) {
      await probe.evaluate((el, html) => {
        el.innerHTML = html;
      }, html);
      await assert.rejects(checkContrast(probe, 'portal'), /"Faded"/);
    }
    await probe.evaluate((el) => el.remove());
  });
  await step('other palettes and touch type on a narrow device', async () => {
    const touch = await browser.newPage({ hasTouch: true, viewport: { width: 360, height: 720 } });
    await touch.goto(`${url}/gallery.html?entry=Slider`);
    const catalog = touch.getByTitle('Preview').contentFrame();
    let frame = catalog.locator('#Slider');
    const visit = async (name: string) => {
      frame = catalog.locator('#' + name);
      await frame.evaluate(el => el.scrollIntoView());
    };
    const schemes = touch.getByRole('combobox', { name: 'Scheme' });
    await poll(() => frame.evaluate(el => Math.abs(el.getBoundingClientRect().top) < 2));
    assert(await touch.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.OODI_TEST_SHOTS) {
      await touch.screenshot({ path: `${process.env.OODI_TEST_SHOTS}/gallery-touch-dark.png` });
    }
    const opacity = frame.getByRole('slider', { name: 'Layer opacity' });
    await opacity.waitFor();
    for (const name of ['muted-light', 'muted-dark']) {
      await schemes.selectOption(name);
      await catalog.locator(`html[data-theme="${name.split('-')[1]}"]`).waitFor();
      const value = await frame.evaluate((el) =>
        getComputedStyle(el).getPropertyValue('--color-background-body').trim(),
      );
      assert.equal(value, name === 'muted-dark' ? '#1b2e2a' : '#fafcfa');
      if (name === 'muted-light') {
        const [accent, track] = await frame.evaluate((el) =>
          ['--color-accent', '--color-track'].map((token) => getComputedStyle(el).getPropertyValue(token).trim()),
        );
        assert(contrastRatio(accent, track) < 3, 'the ordinary accent would not do on this track');
      }
      await sliderContrast(frame, name);
    }
    await frame
      .locator('[data-slider-track]')
      .first()
      .tap({ position: { x: 1, y: 2 } });
    assert.equal(await opacity.getAttribute('aria-valuenow'), '0');
    const session = await touch.context().newCDPSession(touch);
    const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const thumb = await frame.locator('[data-slider-thumb]').first().boundingBox();
    assert(thumb);
    const center = thumb.y + thumb.height / 2;
    await finger('touchStart', thumb.x + thumb.width / 2, center);
    await finger('touchMove', thumb.x + 65, center);
    await finger('touchMove', thumb.x + 110, center);
    await poll(async () => Number(await opacity.getAttribute('aria-valuenow')) > 0.2, { message: 'horizontal drag' });
    await finger('touchEnd');

    const pen = { x: thumb.x + 1, y: center, button: 'left', pointerType: 'pen' } as const;
    const dragged = await opacity.getAttribute('aria-valuenow');
    await session.send('Input.dispatchMouseEvent', { ...pen, type: 'mousePressed', buttons: 1 });
    assert.equal(await opacity.getAttribute('aria-valuenow'), dragged);
    await session.send('Input.dispatchMouseEvent', { ...pen, type: 'mouseReleased', buttons: 0 });
    assert.equal(await opacity.getAttribute('aria-valuenow'), '0');

    // Both fingers of a pinch land on the track. Neither one should set the value.
    const pinch = (type: 'touchStart' | 'touchMove', offsets: number[]) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: offsets.map((offset, id) => ({ id, x: thumb.x + offset, y: center })),
      });
    await pinch('touchStart', [45, 110]);
    await pinch('touchMove', [43, 160]);
    await finger('touchEnd');
    assert.equal(await opacity.getAttribute('aria-valuenow'), '0');

    // Scroll from the track, including a little horizontal movement. Even a transient change dirties Settings.
    const size = frame.getByRole('slider', { name: 'Font size, hover' });
    const track = await frame
      .locator('[data-field]')
      .filter({ hasText: 'Font size, hover' })
      .locator('[data-slider-track]')
      .boundingBox();
    assert(track);
    const x = track.x + track.width * 0.8;
    const y = track.y + track.height / 2;
    const before = await size.evaluate(() => window.scrollY);
    await finger('touchStart', x, y);
    assert.equal(await size.getAttribute('aria-valuenow'), '14');
    for (const dy of [3, 12, 35, 80, 140, 200]) await finger('touchMove', x + dy / 10, y - dy);
    await finger('touchEnd');
    await poll(() => size.evaluate((_, top) => window.scrollY > top, before), { message: 'scroll over slider' });
    assert.equal(await size.getAttribute('aria-valuenow'), '14');
    await session.detach();

    await visit('KeyHint');
    const arrows = frame.getByRole('button', { name: /shift\+(up|down): group headings/ });
    assert(await arrows.evaluateAll(([up, down]) => {
      const first = up.getBoundingClientRect();
      const second = down.getBoundingClientRect();
      return first.height >= 44 && first.width >= 36 && first.right < second.left &&
        up.querySelector('kbd')!.getBoundingClientRect().left - first.left >= 8;
    }));
    await visit('Stepper');
    const steps = frame.getByRole('list', { name: 'Task T435 steps' });
    // Measure in document coordinates while the swipe is still coasting.
    const middle = (item: Locator) => item.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return scrollY + rect.y + rect.height / 2;
    });
    for (const [label, end] of [
      ['Plan', steps.getByText('2m')],
      ['Review', steps.getByRole('button', { name: 'Remove review' })],
    ] as const) {
      const title = steps.getByText(label, { exact: true });
      const dot = steps.getByRole('listitem').filter({ hasText: label }).getByRole('img');
      const line = await middle(title);
      const height = await end.evaluate((el) => el.parentElement!.getBoundingClientRect().height);
      assert(label === 'Review' ? height >= 44 : height < 44, `${label}: ${height}`);
      assert(Math.abs(line - (await middle(end))) <= 1, label);
      assert(Math.abs(line - (await middle(dot))) <= 1, label);
    }
    await visit('Type');
    const bodyType = frame.getByText('type-body', { exact: true });
    assert.equal(await bodyType.evaluate((el) => el.nextElementSibling!.textContent), '1rem · 400');
    // Small buttons take presses beyond their edge, and rows are as high as a finger needs.
    await visit('Button');
    const small = frame.getByRole('button', { name: 'Cancel', exact: true }).first();
    const reach = await small.evaluate((el) => {
      el.scrollIntoView({ block: 'center' });
      const { x, y, width, height } = el.getBoundingClientRect();
      const hit = (dy: number) => document.elementFromPoint(x + width / 2, y + height / 2 + dy) === el;
      return { height, inside: hit(-21) && hit(21), outside: hit(-24) || hit(24) };
    });
    assert.deepEqual(reach, { height: 28, inside: true, outside: false });
    await visit('ListRow');
    const row = frame.getByRole('list', { name: 'Rows that open' }).getByRole('button').first();
    assert((await row.boundingBox())!.height >= 44);
    const denseRow = frame.getByRole('list', { name: 'Changed files' }).getByRole('button').first();
    assert((await denseRow.boundingBox())!.height >= 44, 'dense rows keep the touch target');
    // Presses at a small control's edge don't reach the next row's, or the next line's.
    // A wide tablet has the smaller type, and so the lowest rows.
    for (const [list, count, width, type] of [
      ['Agents', 5, 360, '16px'],
      ['Access tokens', 2, 1200, '14px'],
    ] as const) {
      await touch.setViewportSize({ width, height: 720 });
      await frame.evaluate(async (el, type) => {
        while (getComputedStyle(el).fontSize !== type) await new Promise(requestAnimationFrame);
      }, type);
      const buttons = frame.getByRole('list', { name: list }).getByRole('button');
      assert.equal(await buttons.count(), count);
      const misses = await buttons.evaluateAll((all) => {
        all[0].scrollIntoView({ block: 'center' });
        return all.flatMap((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          const hits = [y + 1, y + height - 1].map((edge) => document.elementFromPoint(x + width / 2, edge));
          return hits.every((hit) => hit && el.contains(hit)) ? [] : [el.textContent || el.ariaLabel];
        });
      });
      assert.deepEqual(misses, [], list);
    }
    // Nor to the row below a table's header, or the next row's button.
    await visit('Table');
    const ports = frame.getByRole('table', { name: 'Ports', exact: true });
    await ports.waitFor();
    const taken = await ports.evaluate((el) => {
      const area = el.closest('[role="group"]')!;
      area.scrollIntoView({ block: 'center' });
      const middle = area.getBoundingClientRect().x + area.clientWidth / 2;
      const rows = [...el.querySelectorAll('tr')].slice(0, 4);
      return rows.flatMap((row) => {
        const { y, height } = row.getBoundingClientRect();
        // At the sort button or a row's own, where its reach is, and beside it.
        const button = row.querySelector('button')!.getBoundingClientRect();
        const hits = [button.x + button.width / 2, middle].flatMap((at) =>
          [y + 1, y + height - 1].map((edge) => document.elementFromPoint(at, edge)),
        );
        return height >= 44 && hits.every((hit) => row.contains(hit)) ? [] : [`${height}: ${row.textContent}`];
      });
    });
    assert.deepEqual(taken, []);
    // Nor to the crumbs on the line above or below.
    await touch.setViewportSize({ width: 360, height: 720 });
    await visit('Breadcrumbs');
    const crumbs = frame.getByRole('navigation', { name: 'Current directory', exact: true }).getByRole('button');
    await crumbs.first().waitFor();
    const reached = await crumbs.evaluateAll((all) => {
      const lines = new Set(all.map((el) => el.getBoundingClientRect().y));
      const own = all.filter((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        const hits = [y + 1, y + height - 1].map((edge) => document.elementFromPoint(x + width / 2, edge));
        return hits.every((hit) => hit && el.contains(hit));
      });
      return { lines: lines.size, all: all.length, own: own.length };
    });
    assert(reached.lines > 1 && reached.own === reached.all, JSON.stringify(reached));
    await touch.close();
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
