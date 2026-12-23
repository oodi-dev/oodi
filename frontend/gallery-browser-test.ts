/** Run with `just test-browser-files gallery-browser-test.ts` or Vite alone. */
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import { launchBrowser, step } from './browser-test-utils';
import { contrastRatio } from './src/ui/color';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';

// Read rendered text and controls, including translucent fills and the hover/press veils.
async function checkContrast(root: Locator, context: string) {
  const samples = await root.evaluate((root) => {
    const rgb = (value: string) => value.match(/[\d.]+/g)!.map(Number);
    const over = (ink: number[], fill: number[]) => {
      const alpha = ink[3] ?? 1;
      return fill.map((v, i) => Math.round(ink[i] * alpha + v * (1 - alpha)));
    };
    const hex = (rgb: number[]) => '#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join('');
    const samples = [];
    for (const el of root.querySelectorAll('*')) {
      if (!el.checkVisibility() || el.closest(':disabled, [aria-disabled="true"]')) continue;
      const text =
        el instanceof HTMLInputElement || el instanceof HTMLSelectElement
          ? el.value
          : Array.from(el.childNodes)
              .filter((n) => n.nodeType === Node.TEXT_NODE)
              .map((n) => n.textContent)
              .join('')
              .trim();
      if (!text) continue;
      const layers = [];
      for (let node: Element | null = el; node; node = node.parentElement) {
        const css = getComputedStyle(node);
        const veil = css.backgroundImage.match(/^linear-gradient\((rgba?\([^)]+\))/);
        if (veil) layers.push(rgb(veil[1]));
        const fill = rgb(css.backgroundColor);
        layers.push(fill);
        if ((fill[3] ?? 1) === 1) break;
      }
      const background = layers.reduceRight((fill, color) => over(color, fill), [255, 255, 255]);
      samples.push({ text, ink: hex(over(rgb(getComputedStyle(el).color), background)), fill: hex(background) });
    }
    return samples;
  });
  assert(samples.length, context);
  for (const { text, ink, fill } of samples) {
    const ratio = contrastRatio(ink, fill);
    assert(ratio >= 4.5, `${context} "${text}" ${ink} on ${fill}: ${ratio.toFixed(2)} < 4.5`);
  }
}

const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (/^\/(api|ws)\b/.test(new URL(request.url()).pathname)) errors.push('Unexpected backend request');
  });
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname.startsWith('/ws')) errors.push('Unexpected app socket');
  });
  await page.goto(`${url}/gallery.html`);
  const entry = page.getByRole('combobox', { name: 'Entry' });
  const scheme = page.getByRole('combobox', { name: 'Scheme' });
  const phone = page.getByRole('button', { name: 'Phone width' });
  const preview = page.getByTitle('Preview').contentFrame();
  const main = preview.getByRole('main');
  await preview.getByRole('heading', { name: 'Colors', exact: true }).waitFor();
  const entries = await entry.getByRole('option').allTextContents();
  assert.deepEqual(entries.slice(0, 4), ['Colors', 'Type', 'Spacing', 'Radius']);
  assert(entries.includes('States'));
  for (const mode of ['dark', 'light']) {
    await step(`${mode} gallery`, async () => {
      await scheme.selectOption(`oodi-default-${mode}`);
      if (mode === 'light') await phone.click();
      await preview.locator(`html[data-theme="${mode}"]`).waitFor();
      await checkContrast(page.getByRole('banner'), `${mode} toolbar`);
      for (const name of entries) {
        await entry.selectOption(name);
        await preview.getByRole('heading', { name, exact: true, level: 2 }).first().waitFor();
        const context = `${mode} ${name}`;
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
        if (name === 'States') {
          const fields = main.getByRole('textbox', { name: 'Session name', exact: true });
          assert.equal(await fields.count(), 7);
          const [rest, hover, focus, pressed] = await fields.evaluateAll((fields) =>
            fields.map((field) => {
              const css = getComputedStyle(field);
              return { veil: css.backgroundImage, outline: css.outlineStyle };
            }),
          );
          assert.notEqual(hover.veil, rest.veil);
          assert.notEqual(pressed.veil, hover.veil);
          assert.notEqual(pressed.veil, rest.veil);
          assert.equal(focus.outline, 'solid');
          assert(await fields.nth(4).isDisabled());
          assert.equal(await fields.nth(5).getAttribute('aria-busy'), 'true');
          assert.equal(await fields.nth(6).getAttribute('aria-invalid'), 'true');
        }
        for (const role of [
          'button',
          'textbox',
          'combobox',
          'checkbox',
          'radio',
          'switch',
          'link',
          'slider',
          'progressbar',
        ] as const) {
          assert.equal(await main.getByRole(role, { name: /^$/ }).count(), 0, `${context}: unnamed ${role}`);
        }
        await checkContrast(main, context);
      }
    });
  }
  await step('bundled palettes and touch type on a narrow device', async () => {
    const touch = await browser.newPage({ hasTouch: true, viewport: { width: 360, height: 720 } });
    await touch.goto(`${url}/gallery.html`);
    const frame = touch.getByTitle('Preview').contentFrame();
    const schemes = touch.getByRole('combobox', { name: 'Scheme' });
    for (const name of ['kauz-light', 'kauz-dark']) {
      await schemes.selectOption(name);
      await frame.locator(`html[data-theme="${name.split('-')[1]}"]`).waitFor();
      const value = await frame
        .getByRole('main')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('--color-background-body').trim());
      assert.equal(value, name === 'kauz-dark' ? '#0e333e' : '#ffffff');
    }
    await touch.getByRole('combobox', { name: 'Entry' }).selectOption('Type');
    const body = frame.getByText('type-body', { exact: true });
    assert.equal(await body.evaluate((el) => el.nextElementSibling!.textContent), '1rem · 400');
    await touch.close();
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
